use std::process::ExitCode;

use sqlx::Row;
use sqlx::postgres::PgPoolOptions;
use suarakota_core::config::CoreConfig;
use suarakota_core::priority_engine::recompute_incident_priority_tx;
use uuid::Uuid;

#[tokio::main]
async fn main() -> ExitCode {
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

    let rows = match sqlx::query(
        r#"
        SELECT id
        FROM app.incidents
        WHERE status NOT IN ('resolved', 'rejected')
        ORDER BY created_at ASC
        "#,
    )
    .fetch_all(&pool)
    .await
    {
        Ok(r) => r,
        Err(e) => {
            eprintln!("Failed querying active incidents: {e}");
            return ExitCode::FAILURE;
        }
    };

    let mut updated = 0usize;
    let mut skipped_incomplete = 0usize;
    let mut preserved_overrides = 0usize;

    for row in rows {
        let inc_id: Uuid = row.get("id");
        let mut tx = match pool.begin().await {
            Ok(t) => t,
            Err(e) => {
                eprintln!("Begin tx failed for {inc_id}: {e}");
                return ExitCode::FAILURE;
            }
        };
        match recompute_incident_priority_tx(
            &mut tx,
            inc_id,
            "cron:aging",
            "recompute",
            None,
            false,
        )
        .await
        {
            Ok(out) => {
                if let Err(e) = tx.commit().await {
                    eprintln!("Commit failed for {inc_id}: {e}");
                    return ExitCode::FAILURE;
                }
                if out.manual_override_active {
                    preserved_overrides += 1;
                } else if out.breakdown.incomplete {
                    skipped_incomplete += 1;
                } else {
                    updated += 1;
                }
            }
            Err(e) => {
                eprintln!("Recompute failed for {inc_id}: {e}");
                return ExitCode::FAILURE;
            }
        }
    }

    println!(
        "{}",
        serde_json::json!({
            "updated_complete": updated,
            "incomplete_manual_triage": skipped_incomplete,
            "manual_overrides_preserved": preserved_overrides,
        })
    );
    ExitCode::SUCCESS
}
