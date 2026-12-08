use std::env;
use std::time::Duration;

use reqwest::Client;
use serde::Deserialize;
use sqlx::postgres::PgPoolOptions;
use sqlx::{PgPool, Row};
use suarakota_core::config::CoreConfig;
use uuid::Uuid;

#[derive(Debug, Deserialize)]
struct AnnotatedImageMeta {
    s3_key: String,
    sha256: String,
    mime: String,
    bytes: i64,
    width: i32,
    height: i32,
}

#[derive(Debug, Deserialize)]
struct AiResponse {
    model_version: String,
    scoring_version: Option<String>,
    status: String,
    features: Option<serde_json::Value>,
    objects: Option<serde_json::Value>,
    quality_flags: Option<serde_json::Value>,
    visual_score: Option<f64>,
    vsi_components: Option<serde_json::Value>,
    annotated_image: Option<AnnotatedImageMeta>,
    error_code: Option<String>,
    explanation: String,
}

async fn persist_ai_success(
    pool: &PgPool,
    job_id: Uuid,
    lease_token: Uuid,
    report_id: Uuid,
    incident_id: Uuid,
    payload: &serde_json::Value,
    ai: &AiResponse,
) -> Result<(), (String, String)> {
    let mut commit_tx = pool.begin().await.map_err(|e| {
        (
            "WORKER_DB_TX_ERROR".to_string(),
            format!("worker persist begin failed: {e}"),
        )
    })?;

    // Fencing check: only the holder of the active lease_token may finalize this job
    let fenced = sqlx::query(
        r#"
        UPDATE app.outbox_jobs
        SET state = 'succeeded', last_error_code = NULL
        WHERE id = $1 AND lease_token = $2 AND state = 'leased'
        "#,
    )
    .bind(job_id)
    .bind(lease_token)
    .execute(&mut *commit_tx)
    .await
    .map_err(|e| {
        (
            "WORKER_DB_FENCE_ERROR".to_string(),
            format!("worker fencing update failed: {e}"),
        )
    })?;

    if fenced.rows_affected() == 0 {
        commit_tx.rollback().await.ok();
        return Err((
            "STALE_FENCING_TOKEN".to_string(),
            format!("Stale fencing token for job {job_id}"),
        ));
    }

    let input_media_id: Option<Uuid> = payload["input_media_id"]
        .as_str()
        .and_then(|s| Uuid::parse_str(s).ok());
    let category_str = payload["category"].as_str().unwrap_or("");
    let model_version_id: Option<Uuid> = sqlx::query_scalar(
        r#"
        SELECT mv.id
        FROM app.model_versions mv
        INNER JOIN app.categories c ON c.id = mv.category_id
        WHERE c.code = $1 AND mv.version = $2
        LIMIT 1
        "#,
    )
    .bind(category_str)
    .bind(&ai.model_version)
    .fetch_optional(&mut *commit_tx)
    .await
    .unwrap_or(None);

    let mut enriched_features = ai.features.clone();
    if ai.vsi_components.is_some() || ai.scoring_version.is_some() {
        let mut map = match enriched_features {
            Some(serde_json::Value::Object(m)) => m,
            _ => serde_json::Map::new(),
        };
        if let Some(sv) = &ai.scoring_version {
            map.insert("scoring_version".to_string(), serde_json::json!(sv));
        }
        if let Some(comp) = &ai.vsi_components {
            map.insert("vsi_components".to_string(), comp.clone());
        }
        enriched_features = Some(serde_json::Value::Object(map));
    }

    let annotated_media_id: Option<Uuid> = if let Some(ann) = &ai.annotated_image {
        sqlx::query_scalar(
            "SELECT app.register_ai_annotated_media($1, $2, $3, $4, $5, $6, $7, $8, $9)",
        )
        .bind(report_id)
        .bind(incident_id)
        .bind(input_media_id)
        .bind(&ann.s3_key)
        .bind(&ann.sha256)
        .bind(&ann.mime)
        .bind(ann.bytes)
        .bind(ann.width)
        .bind(ann.height)
        .fetch_optional(&mut *commit_tx)
        .await
        .map_err(|e| {
            (
                "WORKER_MEDIA_REGISTER_ERROR".to_string(),
                format!("worker annotated media register failed: {e}"),
            )
        })?
    } else {
        None
    };

    let inserted_assessment_id: Option<Uuid> = sqlx::query_scalar(
        r#"
        INSERT INTO app.assessments
            (report_id, input_media_id, annotated_media_id, model_version_id, model_version, status, features, objects, quality_flags, error_code, visual_score, explanation, job_id, fencing_token)
        VALUES
            ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
        ON CONFLICT (job_id) DO NOTHING
        RETURNING id
        "#,
    )
    .bind(report_id)
    .bind(input_media_id)
    .bind(annotated_media_id)
    .bind(model_version_id)
    .bind(&ai.model_version)
    .bind(&ai.status)
    .bind(&enriched_features)
    .bind(&ai.objects)
    .bind(&ai.quality_flags)
    .bind(&ai.error_code)
    .bind(ai.visual_score)
    .bind(&ai.explanation)
    .bind(job_id)
    .bind(lease_token)
    .fetch_optional(&mut *commit_tx)
    .await
    .map_err(|e| ("WORKER_ASSESSMENT_INSERT_ERROR".to_string(), format!("worker assessment insert failed: {e}")))?;

    // Advisory AI: update system_priority; NEVER overwrite active manual override, existing valid score with NULL, or incident status
    let updated_inc = sqlx::query(
        r#"
        UPDATE app.incidents
        SET system_priority = COALESCE($1, system_priority),
            effective_priority = CASE
                WHEN manual_override_active THEN effective_priority
                ELSE COALESCE($1, effective_priority)
            END
        WHERE id = $2
        RETURNING system_priority, effective_priority
        "#,
    )
    .bind(ai.visual_score)
    .bind(incident_id)
    .fetch_one(&mut *commit_tx)
    .await
    .map_err(|e| {
        (
            "WORKER_SCORE_UPDATE_ERROR".to_string(),
            format!("worker score update failed: {e}"),
        )
    })?;

    if let Some(assessment_id) = inserted_assessment_id {
        let cycle: i32 = sqlx::query_scalar("SELECT cycle FROM app.reports WHERE id = $1")
            .bind(report_id)
            .fetch_one(&mut *commit_tx)
            .await
            .unwrap_or(1);
        let new_effective: Option<f64> = updated_inc.get("effective_priority");
        let components = ai
            .vsi_components
            .clone()
            .unwrap_or_else(|| serde_json::json!({}));

        sqlx::query(
            r#"
            INSERT INTO app.score_history
                (incident_id, cycle, assessment_id, components, system_score, effective_score, actor_subject, source)
            VALUES
                ($1, $2, $3, $4, $5, $6, 'worker:ai', 'system')
            "#,
        )
        .bind(incident_id)
        .bind(cycle)
        .bind(assessment_id)
        .bind(components)
        .bind(ai.visual_score)
        .bind(new_effective)
        .execute(&mut *commit_tx)
        .await
        .map_err(|e| ("WORKER_HISTORY_INSERT_ERROR".to_string(), format!("worker score_history insert failed: {e}")))?;
    }

    commit_tx.commit().await.map_err(|e| {
        (
            "WORKER_COMMIT_ERROR".to_string(),
            format!("worker persist commit failed: {e}"),
        )
    })?;
    Ok(())
}

async fn process_one_job(pool: &PgPool, http: &Client, cfg: &CoreConfig) -> Result<bool, String> {
    let mut tx = pool
        .begin()
        .await
        .map_err(|e| format!("worker begin tx failed: {e}"))?;

    // Finalize expired poison jobs that exhausted retries so they never loop forever.
    sqlx::query(
        r#"
        UPDATE app.outbox_jobs
        SET state = 'failed',
            last_error_code = COALESCE(last_error_code, 'LEASE_EXPIRED_MAX_ATTEMPTS'),
            leased_until = NULL
        WHERE state = 'leased'
          AND leased_until < now()
          AND attempts >= max_attempts
        "#,
    )
    .execute(&mut *tx)
    .await
    .map_err(|e| format!("worker poison sweep failed: {e}"))?;

    let row = sqlx::query(
        r#"
        SELECT id, payload, attempts, max_attempts
        FROM app.outbox_jobs
        WHERE id = (
            SELECT id
            FROM app.outbox_jobs
            WHERE (
                (state = 'queued' AND next_run_at <= now())
                OR (state = 'leased' AND leased_until < now())
            )
            AND attempts < max_attempts
            ORDER BY next_run_at ASC
            FOR UPDATE SKIP LOCKED
            LIMIT 1
        )
        "#,
    )
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| format!("worker select job failed: {e}"))?;

    let Some(row) = row else {
        tx.commit().await.map_err(|e| e.to_string())?;
        return Ok(false);
    };

    let job_id: Uuid = row.get("id");
    let payload: serde_json::Value = row.get("payload");
    let attempts: i32 = row.get::<i32, _>("attempts") + 1;
    let max_attempts: i32 = row.get("max_attempts");
    let lease_token = Uuid::new_v4();

    sqlx::query(
        r#"
        UPDATE app.outbox_jobs
        SET state = 'leased',
            attempts = $1,
            lease_token = $2,
            leased_until = now() + interval '45 seconds'
        WHERE id = $3
        "#,
    )
    .bind(attempts)
    .bind(lease_token)
    .bind(job_id)
    .execute(&mut *tx)
    .await
    .map_err(|e| format!("worker lease update failed: {e}"))?;

    tx.commit()
        .await
        .map_err(|e| format!("worker lease commit failed: {e}"))?;

    let Some(report_id) = payload["report_id"]
        .as_str()
        .and_then(|s| Uuid::parse_str(s).ok())
    else {
        mark_retry_or_fail(
            pool,
            job_id,
            lease_token,
            max_attempts,
            max_attempts,
            "INVALID_PAYLOAD_REPORT_ID",
        )
        .await?;
        return Ok(true);
    };
    let Some(incident_id) = payload["incident_id"]
        .as_str()
        .and_then(|s| Uuid::parse_str(s).ok())
    else {
        mark_retry_or_fail(
            pool,
            job_id,
            lease_token,
            max_attempts,
            max_attempts,
            "INVALID_PAYLOAD_INCIDENT_ID",
        )
        .await?;
        return Ok(true);
    };

    let ai_url = format!(
        "{}/internal/inference",
        cfg.ai_service_url.trim_end_matches('/')
    );
    let infer_res = http
        .post(&ai_url)
        .header("x-internal-service-token", &cfg.internal_ai_token)
        .json(&serde_json::json!({
            "schema_version": "1.0",
            "job_id": job_id.to_string(),
            "report_id": report_id.to_string(),
            "category": payload["category"],
            "model_version": payload["model_version"],
            "s3_key": payload["s3_key"],
            "sha256": payload["sha256"],
        }))
        .send()
        .await;

    match infer_res {
        Ok(resp) if resp.status().is_success() => match resp.json::<AiResponse>().await {
            Ok(ai) => {
                if let Err((err_code, msg)) = persist_ai_success(
                    pool,
                    job_id,
                    lease_token,
                    report_id,
                    incident_id,
                    &payload,
                    &ai,
                )
                .await
                {
                    eprintln!("Job {job_id} persist failed ({err_code}): {msg}");
                    mark_retry_or_fail(
                        pool,
                        job_id,
                        lease_token,
                        attempts,
                        max_attempts,
                        &err_code,
                    )
                    .await?;
                }
                Ok(true)
            }
            Err(e) => {
                eprintln!("Job {job_id} invalid AI JSON: {e}");
                mark_retry_or_fail(
                    pool,
                    job_id,
                    lease_token,
                    attempts,
                    max_attempts,
                    "AI_INVALID_JSON",
                )
                .await?;
                Ok(true)
            }
        },
        Ok(resp) => {
            let err_code = format!("AI_HTTP_{}", resp.status().as_u16());
            mark_retry_or_fail(pool, job_id, lease_token, attempts, max_attempts, &err_code)
                .await?;
            Ok(true)
        }
        Err(_) => {
            mark_retry_or_fail(
                pool,
                job_id,
                lease_token,
                attempts,
                max_attempts,
                "AI_TRANSPORT_ERROR",
            )
            .await?;
            Ok(true)
        }
    }
}

async fn mark_retry_or_fail(
    pool: &PgPool,
    job_id: Uuid,
    lease_token: Uuid,
    attempts: i32,
    max_attempts: i32,
    err_code: &str,
) -> Result<(), String> {
    if attempts >= max_attempts {
        sqlx::query(
            r#"
            UPDATE app.outbox_jobs
            SET state = 'failed', last_error_code = $1, leased_until = NULL
            WHERE id = $2 AND lease_token = $3 AND state = 'leased'
            "#,
        )
        .bind(err_code)
        .bind(job_id)
        .bind(lease_token)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    } else {
        let backoff_secs = 2_i32.pow(attempts as u32);
        sqlx::query(
            r#"
            UPDATE app.outbox_jobs
            SET state = 'queued',
                last_error_code = $1,
                leased_until = NULL,
                next_run_at = now() + make_interval(secs => $2)
            WHERE id = $3 AND lease_token = $4 AND state = 'leased'
            "#,
        )
        .bind(err_code)
        .bind(backoff_secs)
        .bind(job_id)
        .bind(lease_token)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let cfg = CoreConfig::load()?;
    let once = env::args().any(|a| a == "--once");

    let pool = PgPoolOptions::new()
        .max_connections(5)
        .connect(&cfg.database_worker_url)
        .await?;

    let http = Client::builder().timeout(Duration::from_secs(30)).build()?;

    if once {
        let processed = process_one_job(&pool, &http, &cfg).await?;
        println!("worker --once processed={processed}");
        return Ok(());
    }

    println!(
        "SuaraKota outbox worker running against {}",
        cfg.ai_service_url
    );
    loop {
        match process_one_job(&pool, &http, &cfg).await {
            Ok(true) => continue,
            Ok(false) => tokio::time::sleep(Duration::from_millis(250)).await,
            Err(e) => {
                eprintln!("Worker error: {e}");
                tokio::time::sleep(Duration::from_millis(500)).await;
            }
        }
    }
}
