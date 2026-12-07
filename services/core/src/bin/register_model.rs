use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use serde::Deserialize;
use sha2::{Digest, Sha256};
use sqlx::Row;
use sqlx::postgres::PgPoolOptions;
use suarakota_core::config::CoreConfig;
use uuid::Uuid;

#[derive(Debug, Deserialize)]
struct ModelMetadata {
    schema_version: String,
    category: String,
    model_version: String,
    kind: Option<String>,
    scoring_version: Option<String>,
    artifact_file: Option<String>,
    artifact_digest: String,
    input_size: Option<Vec<u32>>,
    confidence_threshold: Option<f64>,
    min_component_pixels: Option<u32>,
    labels: serde_json::Value,
    license_status: String,
    dataset_lineage: Option<serde_json::Value>,
    training_metrics_summary: Option<serde_json::Value>,
}

struct CliArgs {
    metadata_path: PathBuf,
    activate: bool,
    deactivate: bool,
    actor: String,
}

fn parse_args() -> Result<CliArgs, String> {
    let args: Vec<String> = env::args().skip(1).collect();
    let mut metadata_path: Option<PathBuf> = None;
    let mut activate = false;
    let mut deactivate = false;
    let mut actor = "cli:admin".to_string();

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--metadata" => {
                i += 1;
                let val = args.get(i).ok_or("--metadata requires a file path")?;
                metadata_path = Some(PathBuf::from(val));
            }
            "--activate" => activate = true,
            "--deactivate" => deactivate = true,
            "--actor" => {
                i += 1;
                let val = args.get(i).ok_or("--actor requires a value")?;
                actor = val.clone();
            }
            other => return Err(format!("Unknown argument: {other}")),
        }
        i += 1;
    }

    if activate && deactivate {
        return Err("Cannot specify both --activate and --deactivate".to_string());
    }
    let metadata_path = metadata_path.ok_or("Missing required --metadata <path> argument")?;
    Ok(CliArgs {
        metadata_path,
        activate,
        deactivate,
        actor,
    })
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let bytes = fs::read(path).map_err(|e| format!("Failed reading {}: {e}", path.display()))?;
    Ok(hex::encode(Sha256::digest(&bytes)))
}

#[tokio::main]
async fn main() -> ExitCode {
    let cli = match parse_args() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("Usage error: {e}");
            eprintln!(
                "Usage: suarakota-register-model --metadata <metadata.json> [--activate | --deactivate] [--actor cli:admin]"
            );
            return ExitCode::FAILURE;
        }
    };

    let raw_meta = match fs::read_to_string(&cli.metadata_path) {
        Ok(s) => s,
        Err(e) => {
            eprintln!(
                "Failed reading metadata {}: {e}",
                cli.metadata_path.display()
            );
            return ExitCode::FAILURE;
        }
    };
    let meta: ModelMetadata = match serde_json::from_str(&raw_meta) {
        Ok(m) => m,
        Err(e) => {
            eprintln!("Invalid metadata JSON: {e}");
            return ExitCode::FAILURE;
        }
    };

    let allowed_license = matches!(
        meta.license_status.as_str(),
        "commercial_approved" | "non_commercial_only" | "pending_audit" | "rejected"
    );
    if !allowed_license {
        eprintln!("Invalid license_status '{}'", meta.license_status);
        return ExitCode::FAILURE;
    }
    if cli.activate && meta.license_status == "rejected" {
        eprintln!("Refusing to activate a model with license_status = rejected");
        return ExitCode::FAILURE;
    }

    let meta_dir = cli.metadata_path.parent().unwrap_or_else(|| Path::new("."));
    let artifact_name = meta.artifact_file.as_deref().unwrap_or("model.onnx");
    let artifact_path = meta_dir.join(artifact_name);
    let actual_digest = match sha256_file(&artifact_path) {
        Ok(d) => d,
        Err(e) => {
            eprintln!("{e}");
            return ExitCode::FAILURE;
        }
    };
    if !actual_digest.eq_ignore_ascii_case(&meta.artifact_digest) {
        eprintln!(
            "Artifact SHA-256 mismatch for {}: expected {}, got {}",
            artifact_path.display(),
            meta.artifact_digest,
            actual_digest
        );
        return ExitCode::FAILURE;
    }

    let cfg = match CoreConfig::load() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("Configuration error: {e}");
            return ExitCode::FAILURE;
        }
    };

    let pool = match PgPoolOptions::new()
        .max_connections(5)
        .connect(&cfg.database_core_url)
        .await
    {
        Ok(p) => p,
        Err(e) => {
            eprintln!("Database connection error: {e}");
            return ExitCode::FAILURE;
        }
    };

    let mut tx = match pool.begin().await {
        Ok(t) => t,
        Err(e) => {
            eprintln!("Failed starting DB tx: {e}");
            return ExitCode::FAILURE;
        }
    };

    let cat_row = sqlx::query("SELECT id FROM app.categories WHERE code = $1")
        .bind(&meta.category)
        .fetch_optional(&mut *tx)
        .await;

    let category_id: Uuid = match cat_row {
        Ok(Some(r)) => r.get("id"),
        Ok(None) => {
            eprintln!("Unknown category '{}' in metadata.json", meta.category);
            return ExitCode::FAILURE;
        }
        Err(e) => {
            eprintln!("Category lookup failed: {e}");
            return ExitCode::FAILURE;
        }
    };

    let config_json = serde_json::json!({
        "kind": meta.kind,
        "scoring_version": meta.scoring_version,
        "artifact_file": artifact_name,
        "input_size": meta.input_size,
        "confidence_threshold": meta.confidence_threshold,
        "min_component_pixels": meta.min_component_pixels,
        "dataset_lineage": meta.dataset_lineage,
        "training_metrics_summary": meta.training_metrics_summary,
    });

    if cli.activate
        && let Err(e) = sqlx::query(
            "UPDATE app.model_versions SET active = false WHERE category_id = $1 AND version <> $2 AND active = true",
        )
        .bind(category_id)
        .bind(&meta.model_version)
        .execute(&mut *tx)
        .await
    {
        eprintln!("Failed deactivating previous active model: {e}");
        return ExitCode::FAILURE;
    }

    let active_value: Option<bool> = if cli.activate {
        Some(true)
    } else if cli.deactivate {
        Some(false)
    } else {
        None
    };

    let upserted = sqlx::query(
        r#"
        INSERT INTO app.model_versions (category_id, version, artifact_digest, schema_version, labels, config, license_status, active)
        VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8, false))
        ON CONFLICT (category_id, version) DO UPDATE
        SET artifact_digest = EXCLUDED.artifact_digest,
            schema_version = EXCLUDED.schema_version,
            labels = EXCLUDED.labels,
            config = EXCLUDED.config,
            license_status = EXCLUDED.license_status,
            active = COALESCE($8, app.model_versions.active)
        RETURNING id, active
        "#,
    )
    .bind(category_id)
    .bind(&meta.model_version)
    .bind(&actual_digest)
    .bind(&meta.schema_version)
    .bind(&meta.labels)
    .bind(&config_json)
    .bind(&meta.license_status)
    .bind(active_value)
    .fetch_one(&mut *tx)
    .await;

    let (model_id, is_active): (Uuid, bool) = match upserted {
        Ok(r) => (r.get("id"), r.get("active")),
        Err(e) => {
            eprintln!("Failed upserting app.model_versions: {e}");
            return ExitCode::FAILURE;
        }
    };

    let action = if cli.activate {
        "model_version_activated"
    } else if cli.deactivate {
        "model_version_deactivated"
    } else {
        "model_version_registered"
    };

    if let Err(e) = sqlx::query(
        r#"
        INSERT INTO app.audit_events (actor_subject, actor_role, action, entity_type, entity_id, safe_diff, correlation_id)
        VALUES ($1, 'system_cli', $2, 'model_version', $3, $4, $5)
        "#,
    )
    .bind(&cli.actor)
    .bind(action)
    .bind(model_id)
    .bind(serde_json::json!({
        "category": meta.category,
        "version": meta.model_version,
        "artifact_digest": actual_digest,
        "license_status": meta.license_status,
        "active": is_active,
    }))
    .bind(Uuid::new_v4())
    .execute(&mut *tx)
    .await
    {
        eprintln!("Failed inserting audit event: {e}");
        return ExitCode::FAILURE;
    }

    if let Err(e) = tx.commit().await {
        eprintln!("Failed committing transaction: {e}");
        return ExitCode::FAILURE;
    }

    println!(
        "{}",
        serde_json::json!({
            "model_version_id": model_id,
            "category": meta.category,
            "version": meta.model_version,
            "artifact_digest": actual_digest,
            "license_status": meta.license_status,
            "active": is_active,
        })
    );
    ExitCode::SUCCESS
}
