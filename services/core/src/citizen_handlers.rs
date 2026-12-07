use axum::extract::Query;
use laravel::container::Inject;
use laravel::http::{HeaderMap, IntoResponse, Json, Response, StatusCode};
use laravel::routing::Params;
use serde::Deserialize;
use sqlx::Row;
use uuid::Uuid;

use suarakota_core::domain::dto::{
    ApiCollection, ApiCollectionMeta, ApiMeta, ApiSuccess, CitizenLinkedIncidentDto,
    CitizenMediaRefDto, CitizenReportDetailDto, CitizenReportLocationDto, CitizenReportSummaryDto,
    PublicTimelineItemDto, decode_cursor, encode_cursor,
};
use suarakota_core::domain::policy;

use crate::handlers::{AppState, authenticate, json_error, policy_err_response};

#[derive(Deserialize)]
pub struct MyReportsQuery {
    pub limit: Option<i64>,
    pub cursor: Option<String>,
}

pub async fn list_my_reports(
    state: Inject<AppState>,
    headers: HeaderMap,
    Query(q): Query<MyReportsQuery>,
) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };
    if let Err(resp) = policy::require_citizen(&actor).map_err(policy_err_response) {
        return resp;
    }

    let limit = match q.limit {
        Some(l) if !(1..=100).contains(&l) => {
            return json_error(
                StatusCode::UNPROCESSABLE_ENTITY,
                "INVALID_LIMIT",
                "Pagination limit must be between 1 and 100",
            );
        }
        Some(l) => l,
        None => 20,
    };

    let cursor_parts = match q.cursor.as_deref() {
        Some(raw) if !raw.is_empty() => match decode_cursor(raw) {
            Some(parts) => Some(parts),
            None => {
                return json_error(
                    StatusCode::BAD_REQUEST,
                    "INVALID_CURSOR",
                    "Malformed pagination cursor",
                );
            }
        },
        _ => None,
    };

    let (cursor_ts, cursor_id) = match cursor_parts {
        Some((ts, id)) => (Some(ts), Some(id)),
        None => (None, None),
    };

    let rows = sqlx::query(
        r#"
        SELECT
            r.id AS report_id,
            r.reference,
            c.code AS category,
            c.label AS category_label,
            r.review_state,
            r.review_reason,
            r.description,
            ST_Y(r.location::geometry) AS lat,
            ST_X(r.location::geometry) AS lng,
            r.gps_accuracy_m,
            r.location_source,
            to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
            to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts,
            i.public_ref,
            i.status AS incident_status,
            i.visibility AS incident_visibility,
            i.public_title AS incident_title
        FROM app.reports r
        INNER JOIN app.categories c ON c.id = r.category_id
        INNER JOIN app.incidents i ON i.id = r.incident_id
        WHERE r.citizen_id = $1
          AND (
              $2::text IS NULL
              OR (r.created_at, r.id) < ($2::timestamptz, $3::uuid)
          )
        ORDER BY r.created_at DESC, r.id DESC
        LIMIT $4
        "#,
    )
    .bind(&actor.subject)
    .bind(cursor_ts.as_deref())
    .bind(cursor_id)
    .bind(limit + 1)
    .fetch_all(&state.pool)
    .await;

    match rows {
        Ok(mut rows) => {
            let has_more = rows.len() as i64 > limit;
            if has_more {
                rows.truncate(limit as usize);
            }
            let next_cursor = if has_more {
                rows.last().map(|r| {
                    let ts: String = r.get("cursor_ts");
                    let id: Uuid = r.get("report_id");
                    encode_cursor(&ts, id)
                })
            } else {
                None
            };

            let items: Vec<CitizenReportSummaryDto> = rows
                .into_iter()
                .map(|r| {
                    let visibility: String = r.get("incident_visibility");
                    let public_title: Option<String> = r.get("incident_title");
                    CitizenReportSummaryDto {
                        report_id: r.get("report_id"),
                        reference: r.get("reference"),
                        category: r.get("category"),
                        category_label: r.get("category_label"),
                        review_state: r.get("review_state"),
                        review_reason: r.get("review_reason"),
                        description: r.get("description"),
                        location: CitizenReportLocationDto {
                            lat: r.get("lat"),
                            lng: r.get("lng"),
                            accuracy_m: r.get("gps_accuracy_m"),
                            source: r.get("location_source"),
                        },
                        created_at: r.get("created_at"),
                        incident: CitizenLinkedIncidentDto {
                            public_ref: r.get("public_ref"),
                            status: r.get("incident_status"),
                            visibility: visibility.clone(),
                            title: if visibility == "published" {
                                public_title
                            } else {
                                None
                            },
                        },
                    }
                })
                .collect();

            (
                StatusCode::OK,
                Json(ApiCollection {
                    data: items,
                    meta: ApiCollectionMeta {
                        request_id: Uuid::new_v4().to_string(),
                        next_cursor,
                    },
                }),
            )
                .into_response()
        }
        Err(e) => json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to list citizen reports: {e}"),
        ),
    }
}

pub async fn get_my_report_detail(
    state: Inject<AppState>,
    headers: HeaderMap,
    Params(report_id): Params<Uuid>,
) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };
    if let Err(resp) = policy::require_citizen(&actor).map_err(policy_err_response) {
        return resp;
    }

    let row = sqlx::query(
        r#"
        SELECT
            r.id AS report_id,
            r.reference,
            r.incident_id,
            c.code AS category,
            c.label AS category_label,
            r.review_state,
            r.review_reason,
            r.description,
            ST_Y(r.location::geometry) AS lat,
            ST_X(r.location::geometry) AS lng,
            r.gps_accuracy_m,
            r.location_source,
            to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
            i.public_ref,
            i.status AS incident_status,
            i.visibility AS incident_visibility,
            i.public_title AS incident_title
        FROM app.reports r
        INNER JOIN app.categories c ON c.id = r.category_id
        INNER JOIN app.incidents i ON i.id = r.incident_id
        WHERE r.id = $1 AND r.citizen_id = $2
        "#,
    )
    .bind(report_id)
    .bind(&actor.subject)
    .fetch_optional(&state.pool)
    .await;

    let r = match row {
        Ok(Some(row)) => row,
        Ok(None) => return json_error(StatusCode::NOT_FOUND, "NOT_FOUND", "Report not found"),
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to fetch report detail: {e}"),
            );
        }
    };

    let incident_id: Uuid = r.get("incident_id");
    let visibility: String = r.get("incident_visibility");
    let public_title: Option<String> = r.get("incident_title");

    let media_rows = sqlx::query(
        r#"
        SELECT id, kind, moderation_state, width, height
        FROM app.media
        WHERE report_id = $1 AND owner_subject = $2
        ORDER BY created_at ASC
        "#,
    )
    .bind(report_id)
    .bind(&actor.subject)
    .fetch_all(&state.pool)
    .await;

    let media: Vec<CitizenMediaRefDto> = match media_rows {
        Ok(rows) => rows
            .into_iter()
            .map(|m| CitizenMediaRefDto {
                id: m.get("id"),
                kind: m.get("kind"),
                moderation_state: m.get("moderation_state"),
                width: m.get("width"),
                height: m.get("height"),
            })
            .collect(),
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to load report media: {e}"),
            );
        }
    };

    let public_timeline: Vec<PublicTimelineItemDto> = if visibility == "published" {
        let tl_rows = sqlx::query(
            r#"
            SELECT
                status_snapshot AS status,
                summary,
                to_char(published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS published_at
            FROM app.public_updates
            WHERE incident_id = $1 AND revoked_at IS NULL
            ORDER BY published_at ASC
            "#,
        )
        .bind(incident_id)
        .fetch_all(&state.pool)
        .await;

        match tl_rows {
            Ok(rows) => rows
                .into_iter()
                .map(|t| PublicTimelineItemDto {
                    status: t.get("status"),
                    summary: t.get("summary"),
                    published_at: t.get("published_at"),
                })
                .collect(),
            Err(e) => {
                return json_error(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "DB_ERROR",
                    format!("Failed to load incident timeline: {e}"),
                );
            }
        }
    } else {
        Vec::new()
    };

    (
        StatusCode::OK,
        Json(ApiSuccess {
            data: CitizenReportDetailDto {
                report_id: r.get("report_id"),
                reference: r.get("reference"),
                category: r.get("category"),
                category_label: r.get("category_label"),
                review_state: r.get("review_state"),
                review_reason: r.get("review_reason"),
                description: r.get("description"),
                location: CitizenReportLocationDto {
                    lat: r.get("lat"),
                    lng: r.get("lng"),
                    accuracy_m: r.get("gps_accuracy_m"),
                    source: r.get("location_source"),
                },
                created_at: r.get("created_at"),
                incident: CitizenLinkedIncidentDto {
                    public_ref: r.get("public_ref"),
                    status: r.get("incident_status"),
                    visibility,
                    title: public_title,
                },
                media,
                public_timeline,
            },
            meta: ApiMeta {
                request_id: Uuid::new_v4().to_string(),
            },
        }),
    )
        .into_response()
}
