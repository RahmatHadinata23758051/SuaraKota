use std::collections::BTreeMap;

use axum::extract::Query;
use chrono::Utc;
use laravel::container::Inject;
use laravel::http::{HeaderMap, IntoResponse, Json, Response, StatusCode};
use laravel::routing::Params;
use serde::Deserialize;
use sqlx::Row;
use uuid::Uuid;

use suarakota_core::domain::dto::{
    ActorContextDto, ApiCollection, ApiCollectionMeta, ApiMeta, ApiSuccess, PublicCategoryDto,
    PublicIncidentDetailDto, PublicIncidentSummaryDto, PublicLocationDto, PublicMediaRefDto,
    PublicSummaryDto, PublicTimelineItemDto, decode_cursor, encode_cursor,
};
use suarakota_core::domain::policy::{self, IncidentStatus};

use crate::handlers::{AppState, authenticate, json_error, policy_err_response};

fn ok_meta() -> ApiMeta {
    ApiMeta {
        request_id: Uuid::new_v4().to_string(),
    }
}

pub async fn health_ready(state: Inject<AppState>) -> Response {
    match sqlx::query_scalar::<_, i32>("SELECT 1")
        .fetch_one(&state.pool)
        .await
    {
        Ok(_) => (
            StatusCode::OK,
            Json(serde_json::json!({ "status": "ready" })),
        )
            .into_response(),
        Err(_) => (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({ "status": "unavailable" })),
        )
            .into_response(),
    }
}

pub async fn list_categories(state: Inject<AppState>) -> Response {
    let rows = sqlx::query(
        r#"
        SELECT code, label, ai_enabled
        FROM app.categories
        WHERE enabled = true
        ORDER BY code ASC
        "#,
    )
    .fetch_all(&state.pool)
    .await;

    match rows {
        Ok(rows) => {
            let items: Vec<PublicCategoryDto> = rows
                .into_iter()
                .map(|r| PublicCategoryDto {
                    code: r.get("code"),
                    label: r.get("label"),
                    ai_enabled: r.get("ai_enabled"),
                })
                .collect();
            (
                StatusCode::OK,
                Json(ApiSuccess {
                    data: items,
                    meta: ok_meta(),
                }),
            )
                .into_response()
        }
        Err(e) => json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to load categories: {e}"),
        ),
    }
}

pub async fn public_summary(state: Inject<AppState>) -> Response {
    let rows = sqlx::query(
        r#"
        SELECT status, count(*)::bigint AS cnt
        FROM app.incidents
        WHERE visibility = 'published'
          AND status IN ('verified', 'in_progress', 'resolved')
        GROUP BY status
        "#,
    )
    .fetch_all(&state.pool)
    .await;

    match rows {
        Ok(rows) => {
            let mut by_status = BTreeMap::new();
            by_status.insert("verified".to_string(), 0_i64);
            by_status.insert("in_progress".to_string(), 0_i64);
            by_status.insert("resolved".to_string(), 0_i64);

            let mut total = 0_i64;
            for r in rows {
                let st: String = r.get("status");
                let cnt: i64 = r.get("cnt");
                by_status.insert(st, cnt);
                total += cnt;
            }

            (
                StatusCode::OK,
                Json(ApiSuccess {
                    data: PublicSummaryDto {
                        total_published: total,
                        by_status,
                        generated_at: Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string(),
                    },
                    meta: ok_meta(),
                }),
            )
                .into_response()
        }
        Err(e) => json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to load public summary: {e}"),
        ),
    }
}

#[derive(Deserialize)]
pub struct PublicIncidentsQuery {
    pub category: Option<String>,
    pub status: Option<String>,
    pub bbox: Option<String>,
    pub limit: Option<i64>,
    pub cursor: Option<String>,
}

pub async fn list_public_incidents(
    state: Inject<AppState>,
    Query(q): Query<PublicIncidentsQuery>,
) -> Response {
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

    if let Some(ref st) = q.status {
        match IncidentStatus::parse(st) {
            Some(
                IncidentStatus::Verified | IncidentStatus::InProgress | IncidentStatus::Resolved,
            ) => {}
            _ => {
                return json_error(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "INVALID_STATUS_FILTER",
                    "Public incident status filter must be verified, in_progress, or resolved",
                );
            }
        }
    }

    let bbox_bounds = match q.bbox.as_deref() {
        Some(raw) if !raw.trim().is_empty() => match policy::parse_bbox(raw) {
            Ok(b) => Some(b),
            Err(err) => return policy_err_response(err),
        },
        _ => None,
    };

    let (min_lng, min_lat, max_lng, max_lat) = match bbox_bounds {
        Some((a, b, c, d)) => (Some(a), Some(b), Some(c), Some(d)),
        None => (None, None, None, None),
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
            i.id,
            i.public_ref,
            c.code AS category,
            COALESCE(i.public_title, c.label) AS title,
            ST_Y(COALESCE(i.public_location, i.location)::geometry) AS lat,
            ST_X(COALESCE(i.public_location, i.location)::geometry) AS lng,
            i.status,
            to_char(i.published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS published_at,
            to_char(i.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
            to_char(i.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts,
            COALESCE(
                (SELECT count(DISTINCT r.citizen_id)
                 FROM app.reports r
                 WHERE r.incident_id = i.id
                   AND r.cycle = i.cycle
                   AND r.review_state = 'accepted'),
                0
            )::bigint AS community_count
        FROM app.incidents i
        INNER JOIN app.categories c ON c.id = i.category_id
        WHERE i.visibility = 'published'
          AND i.status IN ('verified', 'in_progress', 'resolved')
          AND ($1::text IS NULL OR c.code = $1)
          AND ($2::text IS NULL OR i.status = $2)
          AND (
              $3::text IS NULL
              OR (i.created_at, i.id) < ($3::timestamptz, $4::uuid)
          )
          AND (
              $5::double precision IS NULL
              OR ST_Intersects(
                  COALESCE(i.public_location, i.location)::geometry,
                  ST_MakeEnvelope($5, $6, $7, $8, 4326)
              )
          )
        ORDER BY i.created_at DESC, i.id DESC
        LIMIT $9
        "#,
    )
    .bind(q.category.as_deref())
    .bind(q.status.as_deref())
    .bind(cursor_ts.as_deref())
    .bind(cursor_id)
    .bind(min_lng)
    .bind(min_lat)
    .bind(max_lng)
    .bind(max_lat)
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
                    let id: Uuid = r.get("id");
                    encode_cursor(&ts, id)
                })
            } else {
                None
            };

            let items: Vec<PublicIncidentSummaryDto> = rows
                .into_iter()
                .map(|r| PublicIncidentSummaryDto {
                    public_ref: r.get("public_ref"),
                    category: r.get("category"),
                    title: r.get("title"),
                    location: PublicLocationDto {
                        lat: r.get("lat"),
                        lng: r.get("lng"),
                    },
                    status: r.get("status"),
                    published_at: r.get("published_at"),
                    created_at: r.get("created_at"),
                    community_count: r.get("community_count"),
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
            format!("Failed to list public incidents: {e}"),
        ),
    }
}

pub async fn get_public_incident_detail(
    state: Inject<AppState>,
    Params(public_ref): Params<String>,
) -> Response {
    let row = sqlx::query(
        r#"
        SELECT
            i.id,
            i.public_ref,
            c.code AS category,
            COALESCE(i.public_title, c.label) AS title,
            ST_Y(COALESCE(i.public_location, i.location)::geometry) AS lat,
            ST_X(COALESCE(i.public_location, i.location)::geometry) AS lng,
            i.status,
            to_char(i.published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS published_at,
            to_char(COALESCE(i.published_at, i.updated_at, i.created_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS fallback_update_at,
            COALESCE(
                (SELECT count(DISTINCT r.citizen_id)
                 FROM app.reports r
                 WHERE r.incident_id = i.id
                   AND r.cycle = i.cycle
                   AND r.review_state = 'accepted'),
                0
            )::bigint AS community_count
        FROM app.incidents i
        INNER JOIN app.categories c ON c.id = i.category_id
        WHERE i.public_ref = $1
          AND i.visibility = 'published'
          AND i.status IN ('verified', 'in_progress', 'resolved')
        "#,
    )
    .bind(public_ref.trim())
    .fetch_optional(&state.pool)
    .await;

    let inc_row = match row {
        Ok(Some(r)) => r,
        Ok(None) => return json_error(StatusCode::NOT_FOUND, "NOT_FOUND", "Incident not found"),
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to load incident detail: {e}"),
            );
        }
    };

    let incident_id: Uuid = inc_row.get("id");

    let timeline_rows = sqlx::query(
        r#"
        SELECT
            status_snapshot AS status,
            summary,
            to_char(published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS published_at
        FROM app.public_updates
        WHERE incident_id = $1
          AND revoked_at IS NULL
        ORDER BY app.public_updates.published_at ASC
        "#,
    )
    .bind(incident_id)
    .fetch_all(&state.pool)
    .await;

    let timeline: Vec<PublicTimelineItemDto> = match timeline_rows {
        Ok(rows) => rows
            .into_iter()
            .map(|r| PublicTimelineItemDto {
                status: r.get("status"),
                summary: r.get("summary"),
                published_at: r.get("published_at"),
            })
            .collect(),
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to load public timeline: {e}"),
            );
        }
    };

    let media_rows = sqlx::query(
        r#"
        SELECT DISTINCT m.id, m.kind, m.created_at
        FROM app.media m
        LEFT JOIN app.reports r ON r.id = m.report_id
        WHERE m.moderation_state = 'approved'
          AND (
              m.incident_id = $1
              OR (r.incident_id = $1 AND r.review_state = 'accepted')
          )
          AND NOT (
              m.kind = 'report_photo'
              AND EXISTS (
                  SELECT 1 FROM app.media d
                  WHERE d.derivative_of = m.id
                    AND d.kind = 'ai_annotated'
                    AND d.moderation_state = 'approved'
              )
          )
        ORDER BY m.created_at ASC
        "#,
    )
    .bind(incident_id)
    .fetch_all(&state.pool)
    .await;

    let media: Vec<PublicMediaRefDto> = match media_rows {
        Ok(rows) => rows
            .into_iter()
            .map(|r| PublicMediaRefDto {
                id: r.get("id"),
                kind: r.get("kind"),
            })
            .collect(),
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to load public media: {e}"),
            );
        }
    };

    let last_update_at = timeline
        .last()
        .map(|t| t.published_at.clone())
        .unwrap_or_else(|| inc_row.get("fallback_update_at"));

    (
        StatusCode::OK,
        Json(ApiSuccess {
            data: PublicIncidentDetailDto {
                public_ref: inc_row.get("public_ref"),
                category: inc_row.get("category"),
                title: inc_row.get("title"),
                location: PublicLocationDto {
                    lat: inc_row.get("lat"),
                    lng: inc_row.get("lng"),
                },
                status: inc_row.get("status"),
                published_at: inc_row.get("published_at"),
                last_update_at,
                community_count: inc_row.get("community_count"),
                timeline,
                media,
            },
            meta: ok_meta(),
        }),
    )
        .into_response()
}

pub async fn me_context(state: Inject<AppState>, headers: HeaderMap) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };

    (
        StatusCode::OK,
        Json(ApiSuccess {
            data: ActorContextDto {
                subject: actor.subject,
                role: actor.role,
                email_verified: actor.email_verified,
                mfa_verified_in_session: actor.mfa_verified_in_session,
            },
            meta: ok_meta(),
        }),
    )
        .into_response()
}
