use std::collections::HashSet;

use axum::extract::Query;
use laravel::container::Inject;
use laravel::http::{HeaderMap, IntoResponse, Json, Response, StatusCode};
use laravel::routing::Params;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::Row;
use uuid::Uuid;

use suarakota_core::domain::dto::{
    ApiCollection, ApiCollectionMeta, ApiMeta, ApiSuccess, CitizenLinkedIncidentDto,
    CitizenMediaRefDto, CitizenNotificationDto, CitizenReopenSummaryDto, CitizenReportDetailDto,
    CitizenReportLocationDto, CitizenReportSummaryDto, NotificationCollection,
    NotificationCollectionMeta, PublicTimelineItemDto, decode_cursor, encode_cursor,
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
        SELECT m.id, m.kind, m.moderation_state, m.width, m.height, m.derivative_of,
               (
                   SELECT d.id
                   FROM app.media d
                   WHERE d.derivative_of = m.id
                     AND d.kind = 'ai_annotated'
                   ORDER BY d.created_at DESC
                   LIMIT 1
               ) AS annotated_media_id
        FROM app.media m
        WHERE m.report_id = $1
          AND m.owner_subject = $2
          AND m.kind <> 'ai_annotated'
        ORDER BY m.created_at ASC
        "#,
    )
    .bind(report_id)
    .bind(&actor.subject)
    .fetch_all(&state.pool)
    .await;

    let media: Vec<CitizenMediaRefDto> = match media_rows {
        Ok(rows) => rows
            .into_iter()
            .map(|m| {
                let id: Uuid = m.get("id");
                let annotated_media_id: Option<Uuid> = m.get("annotated_media_id");
                CitizenMediaRefDto {
                    id,
                    display_media_id: annotated_media_id.unwrap_or(id),
                    kind: m.get("kind"),
                    moderation_state: m.get("moderation_state"),
                    width: m.get("width"),
                    height: m.get("height"),
                    derivative_of: m.get("derivative_of"),
                    annotated_media_id,
                    annotated_media_url: annotated_media_id
                        .map(|aid| format!("/api/v1/media/{aid}")),
                }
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

#[derive(Deserialize, Serialize)]
pub struct CreateReopenInput {
    pub reason: String,
    pub media_ids: Vec<Uuid>,
}

pub async fn create_reopen_request(
    state: Inject<AppState>,
    headers: HeaderMap,
    Params(public_ref): Params<String>,
    axum::Json(input): axum::Json<CreateReopenInput>,
) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };
    if let Err(resp) = policy::require_verified_citizen(&actor).map_err(policy_err_response) {
        return resp;
    }

    let Some(idem_key) = headers
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
    else {
        return json_error(
            StatusCode::BAD_REQUEST,
            "MISSING_IDEMPOTENCY_KEY",
            "Idempotency-Key header is required",
        );
    };

    let reason = input.reason.trim();
    if reason.is_empty() || reason.len() > 1000 {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "INVALID_REOPEN_REASON",
            "Reopen reason must be between 1 and 1000 characters",
        );
    }
    if input.media_ids.is_empty() || input.media_ids.len() > 3 {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "INVALID_MEDIA",
            "Provide 1 to 3 fresh staged media IDs",
        );
    }
    let unique_media: HashSet<Uuid> = input.media_ids.iter().copied().collect();
    if unique_media.len() != input.media_ids.len() {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "DUPLICATE_MEDIA_ID",
            "Duplicate media IDs are not allowed",
        );
    }

    let payload_bytes = serde_json::to_vec(&input).unwrap_or_default();
    let payload_hash = hex::encode(Sha256::digest(&payload_bytes));

    let mut tx = match state.pool.begin().await {
        Ok(tx) => tx,
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to begin reopen tx: {e}"),
            );
        }
    };

    let existing_idem = sqlx::query(
        r#"
        SELECT payload_hash, response_json
        FROM app.idempotency_keys
        WHERE subject = $1 AND operation = 'create_reopen' AND key = $2
        FOR UPDATE
        "#,
    )
    .bind(&actor.subject)
    .bind(&idem_key)
    .fetch_optional(&mut *tx)
    .await;

    match existing_idem {
        Ok(Some(row)) => {
            let stored_hash: String = row.get("payload_hash");
            if stored_hash != payload_hash {
                return json_error(
                    StatusCode::CONFLICT,
                    "IDEMPOTENCY_CONFLICT",
                    "Idempotency-Key reused with different payload",
                );
            }
            let stored_resp: serde_json::Value = row.get("response_json");
            let _ = tx.commit().await;
            return (StatusCode::CREATED, Json(stored_resp)).into_response();
        }
        Ok(None) => {}
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Idempotency check failed: {e}"),
            );
        }
    }

    let media_rows = sqlx::query(
        r#"
        SELECT id, owner_subject, state,
               (expires_at IS NOT NULL AND expires_at <= now()) AS is_expired
        FROM app.media
        WHERE id = ANY($1)
        ORDER BY id ASC
        FOR UPDATE
        "#,
    )
    .bind(&input.media_ids)
    .fetch_all(&mut *tx)
    .await;

    match media_rows {
        Ok(rows) => {
            if rows.len() != input.media_ids.len() {
                return json_error(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "MEDIA_NOT_FOUND",
                    "One or more staged media IDs were not found",
                );
            }
            for r in rows {
                let owner: String = r.get("owner_subject");
                let mstate: String = r.get("state");
                let expired: bool = r.get("is_expired");
                if owner != actor.subject || mstate != "staged" || expired {
                    return json_error(
                        StatusCode::CONFLICT,
                        "INVALID_MEDIA_STATE",
                        "Media does not belong to caller, is already committed, or has expired",
                    );
                }
            }
        }
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Media lock failed: {e}"),
            );
        }
    }

    let inc_row = sqlx::query(
        r#"
        SELECT id, public_ref, status, visibility, cycle
        FROM app.incidents
        WHERE public_ref = $1
        FOR UPDATE
        "#,
    )
    .bind(public_ref.trim())
    .fetch_optional(&mut *tx)
    .await;

    let (incident_id, inc_public_ref, inc_status, inc_visibility, inc_cycle): (
        Uuid,
        String,
        String,
        String,
        i32,
    ) = match inc_row {
        Ok(Some(r)) => (
            r.get("id"),
            r.get("public_ref"),
            r.get("status"),
            r.get("visibility"),
            r.get("cycle"),
        ),
        Ok(None) => return json_error(StatusCode::NOT_FOUND, "NOT_FOUND", "Incident not found"),
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to lock incident: {e}"),
            );
        }
    };

    if inc_visibility != "published" || inc_status != "resolved" {
        return json_error(
            StatusCode::CONFLICT,
            "INVALID_STATE",
            "Hanya insiden berstatus Selesai yang dipublikasikan yang dapat diajukan reopen",
        );
    }

    let reopen_id = Uuid::new_v4();
    let ins_reopen = sqlx::query(
        r#"
        INSERT INTO app.reopen_requests (id, incident_id, citizen_id, cycle, reason, status)
        VALUES ($1, $2, $3, $4, $5, 'pending')
        "#,
    )
    .bind(reopen_id)
    .bind(incident_id)
    .bind(&actor.subject)
    .bind(inc_cycle)
    .bind(reason)
    .execute(&mut *tx)
    .await;

    if let Err(e) = ins_reopen {
        if let sqlx::Error::Database(db_err) = &e
            && db_err.code().as_deref() == Some("23505")
        {
            return json_error(
                StatusCode::CONFLICT,
                "REOPEN_ALREADY_PENDING",
                "Anda sudah memiliki permintaan reopen yang sedang ditinjau untuk insiden ini",
            );
        }
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to create reopen request: {e}"),
        );
    }

    if let Err(e) = sqlx::query(
        r#"
        UPDATE app.media
        SET state = 'committed', kind = 'reopen_photo', reopen_request_id = $1, updated_at = now()
        WHERE id = ANY($2) AND owner_subject = $3 AND state = 'staged'
        "#,
    )
    .bind(reopen_id)
    .bind(&input.media_ids)
    .bind(&actor.subject)
    .execute(&mut *tx)
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to commit reopen media: {e}"),
        );
    }

    let correlation_id = Uuid::new_v4();
    if let Err(e) = sqlx::query(
        r#"
        INSERT INTO app.audit_events (actor_subject, actor_role, action, entity_type, entity_id, safe_diff, correlation_id)
        VALUES ($1, $2, 'reopen.requested', 'reopen_request', $3, $4, $5)
        "#,
    )
    .bind(&actor.subject)
    .bind(&actor.role)
    .bind(reopen_id)
    .bind(serde_json::json!({ "incident_id": incident_id, "cycle": inc_cycle }))
    .bind(correlation_id)
    .execute(&mut *tx)
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to audit reopen request: {e}"),
        );
    }

    let response_json = serde_json::json!({
        "data": {
            "reopen_request_id": reopen_id,
            "incident_id": incident_id,
            "public_ref": inc_public_ref,
            "cycle": inc_cycle,
            "status": "pending",
            "incident_status": inc_status
        },
        "meta": { "request_id": correlation_id.to_string() }
    });

    if let Err(e) = sqlx::query(
        r#"
        INSERT INTO app.idempotency_keys (subject, operation, key, payload_hash, response_json)
        VALUES ($1, 'create_reopen', $2, $3, $4)
        "#,
    )
    .bind(&actor.subject)
    .bind(&idem_key)
    .bind(&payload_hash)
    .bind(&response_json)
    .execute(&mut *tx)
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to persist reopen idempotency: {e}"),
        );
    }

    if let Err(e) = tx.commit().await {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Reopen commit failed: {e}"),
        );
    }

    (StatusCode::CREATED, Json(response_json)).into_response()
}

pub async fn list_my_reopen_requests(state: Inject<AppState>, headers: HeaderMap) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };
    if let Err(resp) = policy::require_citizen(&actor).map_err(policy_err_response) {
        return resp;
    }

    let rows = sqlx::query(
        r#"
        SELECT
            rr.id AS reopen_request_id,
            rr.incident_id,
            i.public_ref,
            i.status AS incident_status,
            rr.cycle,
            rr.reason,
            rr.status,
            rr.decision_reason,
            to_char(rr.decided_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS decided_at,
            to_char(rr.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
        FROM app.reopen_requests rr
        INNER JOIN app.incidents i ON i.id = rr.incident_id
        WHERE rr.citizen_id = $1
        ORDER BY rr.created_at DESC
        LIMIT 50
        "#,
    )
    .bind(&actor.subject)
    .fetch_all(&state.pool)
    .await;

    match rows {
        Ok(rows) => {
            let items: Vec<CitizenReopenSummaryDto> = rows
                .into_iter()
                .map(|r| CitizenReopenSummaryDto {
                    reopen_request_id: r.get("reopen_request_id"),
                    incident_id: r.get("incident_id"),
                    public_ref: r.get("public_ref"),
                    incident_status: r.get("incident_status"),
                    cycle: r.get("cycle"),
                    reason: r.get("reason"),
                    status: r.get("status"),
                    decision_reason: r.get("decision_reason"),
                    decided_at: r.get("decided_at"),
                    created_at: r.get("created_at"),
                })
                .collect();

            (
                StatusCode::OK,
                Json(ApiSuccess {
                    data: items,
                    meta: ApiMeta {
                        request_id: Uuid::new_v4().to_string(),
                    },
                }),
            )
                .into_response()
        }
        Err(e) => json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to list reopen requests: {e}"),
        ),
    }
}

#[derive(Deserialize)]
pub struct MyNotificationsQuery {
    pub limit: Option<i64>,
    pub cursor: Option<String>,
    pub unread_only: Option<bool>,
}

pub async fn list_my_notifications(
    state: Inject<AppState>,
    headers: HeaderMap,
    Query(q): Query<MyNotificationsQuery>,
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
    let unread_only = q.unread_only.unwrap_or(false);

    let unread_count: i64 = sqlx::query_scalar(
        r#"
        SELECT count(*)::bigint
        FROM app.notifications
        WHERE citizen_id = $1 AND read_at IS NULL
        "#,
    )
    .bind(&actor.subject)
    .fetch_one(&state.pool)
    .await
    .unwrap_or(0);

    let rows = sqlx::query(
        r#"
        SELECT
            n.id,
            n.incident_id,
            i.public_ref,
            n.kind,
            n.safe_payload,
            to_char(n.read_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS read_at,
            to_char(n.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
            to_char(n.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts
        FROM app.notifications n
        LEFT JOIN app.incidents i ON i.id = n.incident_id
        WHERE n.citizen_id = $1
          AND ($2 = false OR n.read_at IS NULL)
          AND (
              $3::text IS NULL
              OR (n.created_at, n.id) < ($3::timestamptz, $4::uuid)
          )
        ORDER BY n.created_at DESC, n.id DESC
        LIMIT $5
        "#,
    )
    .bind(&actor.subject)
    .bind(unread_only)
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
                    let id: Uuid = r.get("id");
                    encode_cursor(&ts, id)
                })
            } else {
                None
            };

            let items: Vec<CitizenNotificationDto> = rows
                .into_iter()
                .map(|r| {
                    let payload: serde_json::Value = r.get("safe_payload");
                    let title = payload
                        .get("title")
                        .and_then(|v| v.as_str())
                        .unwrap_or("Pembaruan Status")
                        .to_string();
                    let message = payload
                        .get("message")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let payload_pub_ref = payload
                        .get("public_ref")
                        .and_then(|v| v.as_str())
                        .map(str::to_string);
                    let public_ref: Option<String> =
                        r.get::<Option<String>, _>("public_ref").or(payload_pub_ref);

                    CitizenNotificationDto {
                        id: r.get("id"),
                        incident_id: r.get("incident_id"),
                        public_ref,
                        kind: r.get("kind"),
                        title,
                        message,
                        safe_payload: payload,
                        read_at: r.get("read_at"),
                        created_at: r.get("created_at"),
                    }
                })
                .collect();

            (
                StatusCode::OK,
                Json(NotificationCollection {
                    data: items,
                    meta: NotificationCollectionMeta {
                        request_id: Uuid::new_v4().to_string(),
                        next_cursor,
                        unread_count,
                    },
                }),
            )
                .into_response()
        }
        Err(e) => json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to list citizen notifications: {e}"),
        ),
    }
}

pub async fn mark_notification_read(
    state: Inject<AppState>,
    headers: HeaderMap,
    Params(notification_id): Params<Uuid>,
) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };
    if let Err(resp) = policy::require_citizen(&actor).map_err(policy_err_response) {
        return resp;
    }

    let updated = sqlx::query(
        r#"
        UPDATE app.notifications
        SET read_at = COALESCE(read_at, now())
        WHERE id = $1 AND citizen_id = $2
        RETURNING id,
                  to_char(read_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS read_at
        "#,
    )
    .bind(notification_id)
    .bind(&actor.subject)
    .fetch_optional(&state.pool)
    .await;

    match updated {
        Ok(Some(r)) => (
            StatusCode::OK,
            Json(ApiSuccess {
                data: serde_json::json!({
                    "id": r.get::<Uuid, _>("id"),
                    "read_at": r.get::<String, _>("read_at"),
                }),
                meta: ApiMeta {
                    request_id: Uuid::new_v4().to_string(),
                },
            }),
        )
            .into_response(),
        Ok(None) => json_error(StatusCode::NOT_FOUND, "NOT_FOUND", "Notification not found"),
        Err(e) => json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to mark notification read: {e}"),
        ),
    }
}
