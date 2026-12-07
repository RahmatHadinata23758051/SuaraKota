use sha2::{Digest, Sha256};
use sqlx::{PgPool, Row};

const M1_VERSION: &str = "0001_m1_foundations";
const M1_UP_SQL: &str = include_str!("../migrations/0001_m1_foundations.up.sql");

fn sql_checksum(sql: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(sql.as_bytes());
    hex::encode(hasher.finalize())
}

pub async fn run_app_migrations(pool: &PgPool) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;

    // Serialize concurrent startups running migrations against the same database
    sqlx::query("SELECT pg_advisory_xact_lock(782726682)")
        .execute(&mut *tx)
        .await?;

    sqlx::raw_sql(
        r#"
        CREATE TABLE IF NOT EXISTS app.schema_migrations (
            version text PRIMARY KEY,
            checksum text NOT NULL,
            applied_at timestamptz NOT NULL DEFAULT now()
        );
        "#,
    )
    .execute(&mut *tx)
    .await?;

    let expected_checksum = sql_checksum(M1_UP_SQL);
    let existing = sqlx::query("SELECT checksum FROM app.schema_migrations WHERE version = $1")
        .bind(M1_VERSION)
        .fetch_optional(&mut *tx)
        .await?;

    if let Some(row) = existing {
        let recorded: String = row.get("checksum");
        if recorded != expected_checksum {
            return Err(sqlx::Error::Protocol(format!(
                "Migration checksum mismatch for {M1_VERSION}: expected {expected_checksum}, found {recorded}"
            )));
        }
        tx.commit().await?;
        return Ok(());
    }

    sqlx::raw_sql(M1_UP_SQL).execute(&mut *tx).await?;

    sqlx::query("INSERT INTO app.schema_migrations (version, checksum) VALUES ($1, $2)")
        .bind(M1_VERSION)
        .bind(&expected_checksum)
        .execute(&mut *tx)
        .await?;

    tx.commit().await?;
    Ok(())
}
