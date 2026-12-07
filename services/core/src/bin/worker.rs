use std::env;
use std::time::Duration;

use reqwest::Client;
use serde::Deserialize;
use sqlx::postgres::PgPoolOptions;
use sqlx::{PgPool, Row};
use suarakota_core::config::CoreConfig;
use uuid::Uuid;

#[derive(Debug, Deserialize)]
struct AiResponse {
    model_version: String,
    status: String,
    features: Option<serde_json::Value>,
    objects: Option<serde_json::Value>,
    quality_flags: Option<serde_json::Value>,
    visual_score: Option<f64>,
    explanation: String,
}

async fn process_one_job(pool: &PgPool, http: &Client, cfg: &CoreConfig) -> Result<bool, String> {
    let mut tx = pool
        .begin()
        .await
        .map_err(|e| format!("worker begin tx failed: {e}"))?;

    let row = sqlx::query(
        r#"
        SELECT id, payload, attempts, max_attempts
        FROM app.outbox_jobs
        WHERE id = (
            SELECT id
            FROM app.outbox_jobs
            WHERE (state = 'queued' AND next_run_at <= now())
               OR (state = 'leased' AND leased_until < now())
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
            leased_until = now() + interval '15 seconds'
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

    let report_id: Uuid = payload["report_id"]
        .as_str()
        .and_then(|s| Uuid::parse_str(s).ok())
        .ok_or_else(|| "Missing report_id in payload".to_string())?;
    let incident_id: Uuid = payload["incident_id"]
        .as_str()
        .and_then(|s| Uuid::parse_str(s).ok())
        .ok_or_else(|| "Missing incident_id in payload".to_string())?;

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
        Ok(resp) if resp.status().is_success() => {
            let ai: AiResponse = resp
                .json()
                .await
                .map_err(|e| format!("Invalid AI response JSON: {e}"))?;

            let mut commit_tx = pool
                .begin()
                .await
                .map_err(|e| format!("worker persist begin failed: {e}"))?;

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
            .map_err(|e| format!("worker fencing update failed: {e}"))?;

            if fenced.rows_affected() == 0 {
                commit_tx.rollback().await.ok();
                return Err(format!("Stale fencing token for job {job_id}"));
            }

            sqlx::query(
                r#"
                INSERT INTO app.assessments
                    (report_id, model_version, status, features, objects, quality_flags, visual_score, explanation, job_id, fencing_token)
                VALUES
                    ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                ON CONFLICT (job_id) DO NOTHING
                "#,
            )
            .bind(report_id)
            .bind(&ai.model_version)
            .bind(&ai.status)
            .bind(&ai.features)
            .bind(&ai.objects)
            .bind(&ai.quality_flags)
            .bind(ai.visual_score)
            .bind(&ai.explanation)
            .bind(job_id)
            .bind(lease_token)
            .execute(&mut *commit_tx)
            .await
            .map_err(|e| format!("worker assessment insert failed: {e}"))?;

            // Advisory AI: update system_priority; NEVER overwrite active manual override or incident status
            sqlx::query(
                r#"
                UPDATE app.incidents
                SET system_priority = $1,
                    effective_priority = CASE
                        WHEN manual_override_active THEN effective_priority
                        ELSE COALESCE($1, effective_priority)
                    END
                WHERE id = $2
                "#,
            )
            .bind(ai.visual_score)
            .bind(incident_id)
            .execute(&mut *commit_tx)
            .await
            .map_err(|e| format!("worker score update failed: {e}"))?;

            commit_tx
                .commit()
                .await
                .map_err(|e| format!("worker persist commit failed: {e}"))?;
            Ok(true)
        }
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

    let http = Client::builder().timeout(Duration::from_secs(10)).build()?;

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
