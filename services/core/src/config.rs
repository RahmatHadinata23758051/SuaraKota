use std::env;
use std::path::Path;

#[derive(Clone, Debug)]
pub struct CoreConfig {
    pub database_core_url: String,
    pub database_worker_url: String,
    pub s3_endpoint: String,
    pub s3_bucket: String,
    pub s3_region: String,
    pub s3_access_key: String,
    pub s3_secret_key: String,
    pub auth_service_url: String,
    pub ai_service_url: String,
    pub internal_auth_token: String,
    pub internal_ai_token: String,
    pub server_host: String,
    pub server_port: String,
}

impl CoreConfig {
    pub fn load() -> Result<Self, String> {
        let candidates = [
            Path::new("../../infra/.env"),
            Path::new("infra/.env"),
            Path::new(".env"),
        ];
        for p in candidates {
            if p.exists() {
                let _ = dotenvy::from_path(p);
                break;
            }
        }

        Ok(Self {
            database_core_url: req_env("DATABASE_CORE_URL")?,
            database_worker_url: req_env("DATABASE_WORKER_URL")?,
            s3_endpoint: env::var("S3_ENDPOINT").unwrap_or_else(|_| "http://127.0.0.1:9000".into()),
            s3_bucket: env::var("S3_BUCKET").unwrap_or_else(|_| "suarakota-private".into()),
            s3_region: env::var("S3_REGION").unwrap_or_else(|_| "us-east-1".into()),
            s3_access_key: req_env("S3_ACCESS_KEY")?,
            s3_secret_key: req_env("S3_SECRET_KEY")?,
            auth_service_url: env::var("AUTH_SERVICE_URL")
                .unwrap_or_else(|_| "http://127.0.0.1:3001".into()),
            ai_service_url: env::var("AI_SERVICE_URL")
                .unwrap_or_else(|_| "http://127.0.0.1:8000".into()),
            internal_auth_token: req_env("INTERNAL_AUTH_SERVICE_TOKEN")?,
            internal_ai_token: req_env("INTERNAL_AI_SERVICE_TOKEN")?,
            server_host: env::var("SERVER_HOST").unwrap_or_else(|_| "127.0.0.1".into()),
            server_port: env::var("CORE_PORT")
                .or_else(|_| env::var("SERVER_PORT"))
                .unwrap_or_else(|_| "3000".into()),
        })
    }
}

fn req_env(name: &str) -> Result<String, String> {
    env::var(name).map_err(|_| format!("Missing required env var: {name}"))
}
