mod analytics_handlers;
mod citizen_handlers;
mod foundation_handlers;
mod handlers;
mod ops_handlers;

use std::process::ExitCode;

use laravel::{Application, routing::Router};
use sqlx::postgres::PgPoolOptions;
use suarakota_core::auth::AuthClient;
use suarakota_core::config::CoreConfig;
use suarakota_core::migrations::run_app_migrations;
use suarakota_core::s3::S3Client;

use crate::handlers::AppState;

fn api_routes(route: &mut Router) {
    route.prefix("/v1").group(|route| {
        route.get("/health/live", handlers::health_live);
        route.get("/health/ready", foundation_handlers::health_ready);
        route.get("/categories", foundation_handlers::list_categories);
        route.get("/public/summary", foundation_handlers::public_summary);
        route.get(
            "/public/incidents",
            foundation_handlers::list_public_incidents,
        );
        route.get("/public/incidents/nearby", handlers::nearby_incidents);
        route.get(
            "/public/incidents/{public_ref}",
            foundation_handlers::get_public_incident_detail,
        );
        route.post(
            "/public/incidents/{public_ref}/reopen-requests",
            citizen_handlers::create_reopen_request,
        );
        route.get("/me/context", foundation_handlers::me_context);
        route.get("/me/reports", citizen_handlers::list_my_reports);
        route.get("/me/reports/{id}", citizen_handlers::get_my_report_detail);
        route.get(
            "/me/reopen-requests",
            citizen_handlers::list_my_reopen_requests,
        );
        route.get("/me/notifications", citizen_handlers::list_my_notifications);
        route.post(
            "/me/notifications/{id}/read",
            citizen_handlers::mark_notification_read,
        );
        route.post("/media/staged", handlers::stage_media);
        route.get("/media/{id}", handlers::get_media);
        route.post("/reports", handlers::create_report);

        // Operator & internal routes
        route.get("/ops/queue", ops_handlers::ops_queue);
        route.get("/ops/my-assignments", ops_handlers::ops_my_assignments);
        route.get("/ops/incidents/{id}", ops_handlers::ops_incident_detail);
        route.get(
            "/ops/incidents/{id}/candidates",
            ops_handlers::ops_incident_candidates,
        );
        route.post("/ops/incidents/{id}/claim", handlers::claim_incident);
        route.post(
            "/ops/incidents/{id}/release",
            ops_handlers::release_incident,
        );
        route.post("/ops/incidents/{id}/verify", ops_handlers::verify_incident);
        route.post("/ops/incidents/{id}/reject", ops_handlers::reject_incident);
        route.post("/ops/incidents/{id}/start", ops_handlers::start_incident);
        route.post(
            "/ops/incidents/{id}/updates",
            ops_handlers::post_incident_update,
        );
        route.post(
            "/ops/incidents/{id}/resolve",
            ops_handlers::resolve_incident,
        );
        route.post("/ops/incidents/{id}/override", handlers::override_priority);
        route.post(
            "/ops/incidents/{id}/priority-override",
            ops_handlers::set_priority_override,
        );
        route.post(
            "/ops/incidents/{id}/priority-override/revoke",
            ops_handlers::revoke_priority_override,
        );
        route.post("/ops/reports/{id}/review", ops_handlers::review_report);
        route.post("/ops/media/{id}/moderate", ops_handlers::moderate_media);
        route.post(
            "/ops/reopen-requests/{id}/decision",
            ops_handlers::decide_reopen_request,
        );
        route.get(
            "/analytics/overview",
            analytics_handlers::analytics_overview,
        );
        route.get(
            "/analytics/timeseries",
            analytics_handlers::analytics_timeseries,
        );
        route.get(
            "/analytics/categories",
            analytics_handlers::analytics_categories,
        );
        route.get(
            "/analytics/geospatial",
            analytics_handlers::analytics_geospatial,
        );
        route.get(
            "/analytics/operators",
            analytics_handlers::analytics_operators,
        );
        route.get(
            "/analytics/incidents/{id}",
            analytics_handlers::analytics_incident_detail,
        );
        route.get(
            "/analytics/export",
            analytics_handlers::analytics_export_csv,
        );
    });
}

fn main() -> ExitCode {
    let cfg = match CoreConfig::load() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("Configuration error: {e}");
            return ExitCode::FAILURE;
        }
    };

    let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
    let pool = match rt.block_on(
        PgPoolOptions::new()
            .max_connections(25)
            .connect(&cfg.database_core_url),
    ) {
        Ok(p) => p,
        Err(e) => {
            eprintln!("Database connection error: {e}");
            return ExitCode::FAILURE;
        }
    };

    if let Err(e) = rt.block_on(run_app_migrations(&pool)) {
        eprintln!("App migrations failed: {e}");
        return ExitCode::FAILURE;
    }
    drop(rt);

    let state = AppState {
        pool,
        auth: AuthClient::new(
            cfg.auth_service_url.clone(),
            cfg.internal_auth_token.clone(),
        ),
        s3: S3Client::new(
            cfg.s3_endpoint.clone(),
            cfg.s3_bucket.clone(),
            cfg.s3_region.clone(),
            cfg.s3_access_key.clone(),
            cfg.s3_secret_key.clone(),
        ),
        cfg: cfg.clone(),
    };

    Application::configure()
        .with_envs([
            ("APP_URL", "http://127.0.0.1:8088"),
            ("SERVER_HOST", cfg.server_host.as_str()),
            ("SERVER_PORT", cfg.server_port.as_str()),
            ("DB_CONNECTION", "postgres"),
            ("DATABASE_URL", cfg.database_core_url.as_str()),
        ])
        .with_middleware(|middleware, _| {
            middleware.trust_hosts(["127.0.0.1", "localhost", "host.docker.internal"]);
        })
        .with_services(move |app| {
            app.instance(state);
        })
        .with_routing(|routing, _| {
            routing.api(api_routes);
        })
        .run()
}
