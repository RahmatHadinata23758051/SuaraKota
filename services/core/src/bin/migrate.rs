use std::process::ExitCode;

use sqlx::postgres::PgPoolOptions;
use suarakota_core::config::CoreConfig;
use suarakota_core::migrations::run_app_migrations;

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

    if let Err(e) = run_app_migrations(&pool).await {
        eprintln!("App migrations failed: {e}");
        return ExitCode::FAILURE;
    }

    println!("SuaraKota core migrations applied successfully.");
    ExitCode::SUCCESS
}
