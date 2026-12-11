use axum::extract::Query;
use laravel::container::Inject;
use laravel::http::{HeaderMap, IntoResponse, Json, Response, StatusCode};
use laravel::routing::Params;
use serde::Deserialize;
use sqlx::{Postgres, Row, Transaction};
use uuid::Uuid;

use suarakota_core::auth::VerifiedActor;
use suarakota_core::domain::dto::{ApiMeta, ApiSuccess};
use suarakota_core::domain::policy::{self, IncidentStatus};
use suarakota_core::domain::priority;
use suarakota_core::notifications::{notify_incident_citizens_tx, notify_single_citizen_tx};
use suarakota_core::priority_engine::{fetch_priority_snapshot, recompute_incident_priority_tx};

use crate::handlers::{AppState, authenticate, json_error, policy_err_response};

fn ok_meta(correlation_id: Uuid) -> ApiMeta {
    ApiMeta {
        request_id: correlation_id.to_string(),
    }
}

struct LockedIncident {
    public_ref: String,
    status: String,
    visibility: String,
    cycle: i32,
    revision: i64,
    assignment_id: Uuid,
    assignment_purpose: String,
}

async fn lock_owned_incident(
    tx: &mut Transaction<'_, Postgres>,
    incident_id: Uuid,
    expected_revision: Option<i64>,
    actor: &VerifiedActor,
) -> Result<LockedIncident, Response> {
    let inc = sqlx::query(
        r#"
        SELECT id, public_ref, status, visibility, cycle, revision
        FROM app.incidents
        WHERE id = $1
        FOR UPDATE
        "#,
    )
    .bind(incident_id)
    .fetch_optional(&mut **tx)
    .await
    .map_err(|e| {
        json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to lock incident: {e}"),
        )
    })?;

    let Some(inc_row) = inc else {
        return Err(json_error(
            StatusCode::NOT_FOUND,
            "NOT_FOUND",
            "Incident not found",
        ));
    };

    let assign_row = sqlx::query(
        r#"
        SELECT id, operator_id, purpose
        FROM app.assignments
        WHERE incident_id = $1 AND released_at IS NULL
        FOR UPDATE
        "#,
    )
    .bind(incident_id)
    .fetch_optional(&mut **tx)
    .await
    .map_err(|e| {
        json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to lock active assignment: {e}"),
        )
    })?;

    let (assignment_id, owner_subject, assignment_purpose) = match assign_row {
        Some(r) => (
            Some(r.get::<Uuid, _>("id")),
            Some(r.get::<String, _>("operator_id")),
            r.get::<String, _>("purpose"),
        ),
        None => (None, None, String::new()),
    };

    policy::can_mutate_owned_incident(actor, owner_subject.as_deref())
        .map_err(policy_err_response)?;

    let revision: i64 = inc_row.get("revision");
    if let Some(exp) = expected_revision
        && revision != exp
    {
        return Err(json_error(
            StatusCode::CONFLICT,
            "STALE_REVISION",
            "Incident revision mismatch; muat ulang data terbaru",
        ));
    }

    Ok(LockedIncident {
        public_ref: inc_row.get("public_ref"),
        status: inc_row.get("status"),
        visibility: inc_row.get("visibility"),
        cycle: inc_row.get("cycle"),
        revision,
        assignment_id: assignment_id.expect("owner check guarantees assignment exists"),
        assignment_purpose,
    })
}

#[allow(clippy::too_many_arguments)]
async fn insert_audit(
    tx: &mut Transaction<'_, Postgres>,
    actor: &VerifiedActor,
    action: &str,
    entity_type: &str,
    entity_id: Uuid,
    safe_diff: serde_json::Value,
    reason_code: Option<&str>,
    correlation_id: Uuid,
) -> Result<(), Response> {
    sqlx::query(
        r#"
        INSERT INTO app.audit_events
            (actor_subject, actor_role, action, entity_type, entity_id, safe_diff, reason_code, correlation_id)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        "#,
    )
    .bind(&actor.subject)
    .bind(&actor.role)
    .bind(action)
    .bind(entity_type)
    .bind(entity_id)
    .bind(safe_diff)
    .bind(reason_code)
    .bind(correlation_id)
    .execute(&mut **tx)
    .await
    .map(|_| ())
    .map_err(|e| {
        json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to write audit event: {e}"),
        )
    })
}

#[allow(clippy::too_many_arguments)]
async fn insert_status_event(
    tx: &mut Transaction<'_, Postgres>,
    incident_id: Uuid,
    cycle: i32,
    from_status: &str,
    to_status: &str,
    actor_subject: &str,
    reason: Option<&str>,
    correlation_id: Uuid,
) -> Result<(), Response> {
    sqlx::query(
        r#"
        INSERT INTO app.status_events
            (incident_id, cycle, from_status, to_status, actor_subject, reason, correlation_id)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        "#,
    )
    .bind(incident_id)
    .bind(cycle)
    .bind(from_status)
    .bind(to_status)
    .bind(actor_subject)
    .bind(reason)
    .bind(correlation_id)
    .execute(&mut **tx)
    .await
    .map(|_| ())
    .map_err(|e| {
        json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to write status event: {e}"),
        )
    })
}

fn ensure_transition(from_raw: &str, to: IncidentStatus) -> Result<(), Response> {
    let from = IncidentStatus::parse(from_raw).ok_or_else(|| {
        json_error(
            StatusCode::CONFLICT,
            "INVALID_STATE",
            "Unknown incident status",
        )
    })?;
    if !from.can_transition(to) {
        return Err(json_error(
            StatusCode::CONFLICT,
            "INVALID_TRANSITION",
            format!(
                "Transisi status dari '{from_raw}' ke '{}' tidak diizinkan",
                to.as_str()
            ),
        ));
    }
    Ok(())
}

#[derive(Deserialize)]
pub struct OpsQueueQuery {
    pub category: Option<String>,
    pub status: Option<String>,
    pub limit: Option<i64>,
    pub sort: Option<String>,
}

pub async fn ops_queue(
    state: Inject<AppState>,
    headers: HeaderMap,
    Query(q): Query<OpsQueueQuery>,
) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };
    if let Err(resp) = policy::require_staff_mfa(&actor).map_err(policy_err_response) {
        return resp;
    }

    let limit = q.limit.unwrap_or(20).clamp(1, 100);

    let rows = sqlx::query(
        r#"
        SELECT
            i.id,
            i.public_ref,
            c.code AS category,
            c.label AS category_label,
            i.status,
            i.visibility,
            i.cycle,
            i.revision,
            i.public_title,
            i.system_priority,
            i.effective_priority,
            (i.effective_priority IS NULL) AS unknown_score,
            i.critical_flag,
            to_char(i.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
            (SELECT count(*)::bigint FROM app.reports r WHERE r.incident_id = i.id) AS report_count,
            (SELECT count(DISTINCT r.citizen_id)::bigint FROM app.reports r WHERE r.incident_id = i.id AND r.cycle = i.cycle AND r.review_state = 'accepted') AS distinct_accepted_citizens,
            round((GREATEST(0.0, EXTRACT(EPOCH FROM (now() - i.created_at)) / 86400.0))::numeric, 2)::double precision AS elapsed_open_days,
            (SELECT count(*)::bigint FROM app.reopen_requests rr WHERE rr.incident_id = i.id AND rr.status = 'pending') AS pending_reopen_count
        FROM app.incidents i
        INNER JOIN app.categories c ON c.id = i.category_id
        WHERE NOT EXISTS (
            SELECT 1 FROM app.assignments a
            WHERE a.incident_id = i.id AND a.released_at IS NULL
        )
        AND (
            i.status IN ('submitted', 'under_review', 'verified', 'in_progress')
            OR (
                i.status = 'resolved'
                AND EXISTS (
                    SELECT 1 FROM app.reopen_requests rr
                    WHERE rr.incident_id = i.id AND rr.status = 'pending'
                )
            )
        )
        AND ($1::text IS NULL OR c.code = $1)
        AND ($2::text IS NULL OR i.status = $2)
        ORDER BY
            CASE WHEN $4::text = 'priority' THEN i.critical_flag END DESC NULLS LAST,
            CASE WHEN $4::text = 'priority' THEN i.effective_priority END DESC NULLS LAST,
            CASE WHEN $4::text = 'priority' THEN i.created_at END ASC NULLS LAST,
            CASE WHEN $4::text = 'priority' THEN i.id END ASC NULLS LAST,
            i.created_at DESC,
            i.id DESC
        LIMIT $3
        "#,
    )
    .bind(q.category.as_deref().filter(|s| !s.is_empty()))
    .bind(q.status.as_deref().filter(|s| !s.is_empty()))
    .bind(limit)
    .bind(q.sort.as_deref().filter(|s| !s.is_empty()))
    .fetch_all(&state.pool)
    .await;

    match rows {
        Ok(rows) => {
            let items: Vec<serde_json::Value> = rows
                .into_iter()
                .map(|r| {
                    serde_json::json!({
                        "id": r.get::<Uuid, _>("id"),
                        "public_ref": r.get::<String, _>("public_ref"),
                        "category": r.get::<String, _>("category"),
                        "category_label": r.get::<String, _>("category_label"),
                        "status": r.get::<String, _>("status"),
                        "visibility": r.get::<String, _>("visibility"),
                        "cycle": r.get::<i32, _>("cycle"),
                        "revision": r.get::<i64, _>("revision"),
                        "public_title": r.get::<Option<String>, _>("public_title"),
                        "system_priority": r.get::<Option<f64>, _>("system_priority"),
                        "effective_priority": r.get::<Option<f64>, _>("effective_priority"),
                        "unknown_score": r.get::<bool, _>("unknown_score"),
                        "critical_flag": r.get::<bool, _>("critical_flag"),
                        "report_count": r.get::<i64, _>("report_count"),
                        "distinct_accepted_citizens": r.get::<i64, _>("distinct_accepted_citizens"),
                        "elapsed_open_days": r.get::<f64, _>("elapsed_open_days"),
                        "pending_reopen_count": r.get::<i64, _>("pending_reopen_count"),
                        "created_at": r.get::<String, _>("created_at"),
                    })
                })
                .collect();

            (
                StatusCode::OK,
                Json(ApiSuccess {
                    data: items,
                    meta: ok_meta(Uuid::new_v4()),
                }),
            )
                .into_response()
        }
        Err(e) => json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Queue query failed: {e}"),
        ),
    }
}

pub async fn ops_my_assignments(state: Inject<AppState>, headers: HeaderMap) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };
    if let Err(resp) = policy::require_operator_mfa(&actor).map_err(policy_err_response) {
        return resp;
    }

    let rows = sqlx::query(
        r#"
        SELECT
            a.id AS assignment_id,
            a.purpose,
            to_char(a.claimed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS claimed_at,
            to_char(a.released_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS released_at,
            a.release_reason,
            i.id AS incident_id,
            i.public_ref,
            c.code AS category,
            c.label AS category_label,
            i.status,
            i.visibility,
            i.cycle,
            i.revision,
            i.public_title,
            i.effective_priority,
            i.critical_flag
        FROM app.assignments a
        INNER JOIN app.incidents i ON i.id = a.incident_id
        INNER JOIN app.categories c ON c.id = i.category_id
        WHERE a.operator_id = $1
        ORDER BY (a.released_at IS NOT NULL) ASC, a.claimed_at DESC, i.created_at DESC
        LIMIT 50
        "#,
    )
    .bind(&actor.subject)
    .fetch_all(&state.pool)
    .await;

    match rows {
        Ok(rows) => {
            let items: Vec<serde_json::Value> = rows
                .into_iter()
                .map(|r| {
                    serde_json::json!({
                        "assignment_id": r.get::<Uuid, _>("assignment_id"),
                        "purpose": r.get::<String, _>("purpose"),
                        "claimed_at": r.get::<String, _>("claimed_at"),
                        "released_at": r.get::<Option<String>, _>("released_at"),
                        "release_reason": r.get::<Option<String>, _>("release_reason"),
                        "incident_id": r.get::<Uuid, _>("incident_id"),
                        "public_ref": r.get::<String, _>("public_ref"),
                        "category": r.get::<String, _>("category"),
                        "category_label": r.get::<String, _>("category_label"),
                        "status": r.get::<String, _>("status"),
                        "visibility": r.get::<String, _>("visibility"),
                        "cycle": r.get::<i32, _>("cycle"),
                        "revision": r.get::<i64, _>("revision"),
                        "public_title": r.get::<Option<String>, _>("public_title"),
                        "effective_priority": r.get::<Option<f64>, _>("effective_priority"),
                        "critical_flag": r.get::<bool, _>("critical_flag"),
                    })
                })
                .collect();

            (
                StatusCode::OK,
                Json(ApiSuccess {
                    data: items,
                    meta: ok_meta(Uuid::new_v4()),
                }),
            )
                .into_response()
        }
        Err(e) => json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("My assignments query failed: {e}"),
        ),
    }
}

pub async fn ops_incident_detail(
    state: Inject<AppState>,
    headers: HeaderMap,
    Params(incident_id): Params<Uuid>,
) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };
    if let Err(resp) = policy::require_staff_mfa(&actor).map_err(policy_err_response) {
        return resp;
    }

    let inc_row = sqlx::query(
        r#"
        SELECT
            i.id,
            i.public_ref,
            c.code AS category,
            c.label AS category_label,
            ST_Y(i.location::geometry) AS lat,
            ST_X(i.location::geometry) AS lng,
            i.status,
            i.visibility,
            i.cycle,
            i.revision,
            i.public_title,
            i.agency_text,
            i.system_priority,
            i.effective_priority,
            i.manual_override_active,
            i.critical_flag,
            to_char(i.published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS published_at,
            to_char(i.verified_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS verified_at,
            to_char(i.resolved_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS resolved_at,
            to_char(i.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
        FROM app.incidents i
        INNER JOIN app.categories c ON c.id = i.category_id
        WHERE i.id = $1
        "#,
    )
    .bind(incident_id)
    .fetch_optional(&state.pool)
    .await;

    let inc = match inc_row {
        Ok(Some(r)) => r,
        Ok(None) => return json_error(StatusCode::NOT_FOUND, "NOT_FOUND", "Incident not found"),
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to fetch ops incident: {e}"),
            );
        }
    };

    let active_assign = sqlx::query(
        r#"
        SELECT id, operator_id, purpose,
               to_char(claimed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS claimed_at
        FROM app.assignments
        WHERE incident_id = $1 AND released_at IS NULL
        "#,
    )
    .bind(incident_id)
    .fetch_optional(&state.pool)
    .await
    .ok()
    .flatten()
    .map(|a| {
        let op_id: String = a.get("operator_id");
        serde_json::json!({
            "assignment_id": a.get::<Uuid, _>("id"),
            "operator_id": op_id,
            "is_mine": op_id == actor.subject,
            "purpose": a.get::<String, _>("purpose"),
            "claimed_at": a.get::<String, _>("claimed_at"),
        })
    });

    let reports_rows = sqlx::query(
        r#"
        SELECT
            r.id,
            r.reference,
            r.cycle,
            r.review_state,
            r.review_reason,
            r.description,
            ST_Y(r.location::geometry) AS lat,
            ST_X(r.location::geometry) AS lng,
            r.gps_accuracy_m,
            r.location_source,
            to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
        FROM app.reports r
        WHERE r.incident_id = $1
        ORDER BY r.created_at ASC
        "#,
    )
    .bind(incident_id)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let is_observer = actor.role == "observer";

    let reports: Vec<serde_json::Value> = reports_rows
        .into_iter()
        .map(|r| {
            let desc_val = if is_observer {
                serde_json::Value::Null
            } else {
                serde_json::json!(r.get::<Option<String>, _>("description"))
            };
            serde_json::json!({
                "id": r.get::<Uuid, _>("id"),
                "reference": r.get::<String, _>("reference"),
                "cycle": r.get::<i32, _>("cycle"),
                "review_state": r.get::<String, _>("review_state"),
                "review_reason": r.get::<Option<String>, _>("review_reason"),
                "description": desc_val,
                "lat": r.get::<f64, _>("lat"),
                "lng": r.get::<f64, _>("lng"),
                "gps_accuracy_m": r.get::<Option<f64>, _>("gps_accuracy_m"),
                "location_source": r.get::<String, _>("location_source"),
                "created_at": r.get::<String, _>("created_at"),
            })
        })
        .collect();

    let media_rows = sqlx::query(
        r#"
        SELECT DISTINCT m.id, m.report_id, m.incident_id, m.reopen_request_id, m.derivative_of,
               m.kind, m.moderation_state, m.width, m.height, m.created_at,
               (
                   SELECT d.id
                   FROM app.media d
                   WHERE d.derivative_of = m.id
                     AND d.kind = 'ai_annotated'
                     AND (NOT $2 OR d.moderation_state = 'approved')
                   ORDER BY d.created_at DESC
                   LIMIT 1
               ) AS annotated_media_id
        FROM app.media m
        LEFT JOIN app.reports r ON r.id = m.report_id
        LEFT JOIN app.reopen_requests rr ON rr.id = m.reopen_request_id
        WHERE (m.incident_id = $1 OR r.incident_id = $1 OR rr.incident_id = $1)
          AND m.kind <> 'ai_annotated'
        ORDER BY m.created_at ASC
        "#,
    )
    .bind(incident_id)
    .bind(is_observer)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let media: Vec<serde_json::Value> = media_rows
        .into_iter()
        .filter(|m| !is_observer || m.get::<String, _>("moderation_state") == "approved")
        .map(|m| {
            let id: Uuid = m.get("id");
            let annotated_media_id: Option<Uuid> = m.get("annotated_media_id");
            serde_json::json!({
                "id": id,
                "display_media_id": annotated_media_id.unwrap_or(id),
                "annotated_media_id": annotated_media_id,
                "annotated_media_url": annotated_media_id.map(|aid| format!("/api/v1/media/{aid}")),
                "report_id": m.get::<Option<Uuid>, _>("report_id"),
                "incident_id": m.get::<Option<Uuid>, _>("incident_id"),
                "reopen_request_id": m.get::<Option<Uuid>, _>("reopen_request_id"),
                "derivative_of": m.get::<Option<Uuid>, _>("derivative_of"),
                "kind": m.get::<String, _>("kind"),
                "moderation_state": m.get::<String, _>("moderation_state"),
                "width": m.get::<i32, _>("width"),
                "height": m.get::<i32, _>("height"),
            })
        })
        .collect();

    let reopen_rows = sqlx::query(
        r#"
        SELECT id, cycle, reason, status, decision_reason,
               to_char(decided_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS decided_at,
               to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
        FROM app.reopen_requests
        WHERE incident_id = $1
        ORDER BY created_at DESC
        "#,
    )
    .bind(incident_id)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let reopen_requests: Vec<serde_json::Value> = reopen_rows
        .into_iter()
        .map(|rr| {
            let reason_val = if is_observer {
                "[disamarkan untuk observer]".to_string()
            } else {
                rr.get::<String, _>("reason")
            };
            serde_json::json!({
                "id": rr.get::<Uuid, _>("id"),
                "cycle": rr.get::<i32, _>("cycle"),
                "reason": reason_val,
                "status": rr.get::<String, _>("status"),
                "decision_reason": rr.get::<Option<String>, _>("decision_reason"),
                "decided_at": rr.get::<Option<String>, _>("decided_at"),
                "created_at": rr.get::<String, _>("created_at"),
            })
        })
        .collect();

    let status_rows = sqlx::query(
        r#"
        SELECT id, cycle, from_status, to_status, actor_subject, reason,
               to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS occurred_at
        FROM app.status_events
        WHERE incident_id = $1
        ORDER BY occurred_at ASC
        "#,
    )
    .bind(incident_id)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let status_events: Vec<serde_json::Value> = status_rows
        .into_iter()
        .map(|se| {
            serde_json::json!({
                "id": se.get::<Uuid, _>("id"),
                "cycle": se.get::<i32, _>("cycle"),
                "from_status": se.get::<Option<String>, _>("from_status"),
                "to_status": se.get::<String, _>("to_status"),
                "actor_subject": se.get::<Option<String>, _>("actor_subject"),
                "reason": se.get::<Option<String>, _>("reason"),
                "occurred_at": se.get::<String, _>("occurred_at"),
            })
        })
        .collect();

    let audit_rows = sqlx::query(
        r#"
        SELECT id, actor_subject, actor_role, action, entity_type, entity_id, safe_diff, reason_code,
               to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS occurred_at
        FROM app.audit_events
        WHERE entity_id = $1
           OR safe_diff->>'incident_id' = $2
        ORDER BY occurred_at DESC
        LIMIT 50
        "#,
    )
    .bind(incident_id)
    .bind(incident_id.to_string())
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let audit_events: Vec<serde_json::Value> = audit_rows
        .into_iter()
        .map(|ae| {
            serde_json::json!({
                "id": ae.get::<Uuid, _>("id"),
                "actor_subject": ae.get::<Option<String>, _>("actor_subject"),
                "actor_role": ae.get::<String, _>("actor_role"),
                "action": ae.get::<String, _>("action"),
                "entity_type": ae.get::<String, _>("entity_type"),
                "entity_id": ae.get::<Option<Uuid>, _>("entity_id"),
                "safe_diff": ae.get::<Option<serde_json::Value>, _>("safe_diff"),
                "reason_code": ae.get::<Option<String>, _>("reason_code"),
                "occurred_at": ae.get::<String, _>("occurred_at"),
            })
        })
        .collect();

    let assessment_rows = sqlx::query(
        r#"
        SELECT a.id, a.report_id, a.input_media_id, a.annotated_media_id,
               a.model_version, a.status, a.visual_score,
               a.features, a.objects, a.quality_flags, a.explanation,
               to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
        FROM app.assessments a
        INNER JOIN app.reports r ON r.id = a.report_id
        WHERE r.incident_id = $1
        ORDER BY a.created_at DESC
        "#,
    )
    .bind(incident_id)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let assessments: Vec<serde_json::Value> = assessment_rows
        .into_iter()
        .map(|ar| {
            let annotated_media_id: Option<Uuid> = ar.get("annotated_media_id");
            serde_json::json!({
                "id": ar.get::<Uuid, _>("id"),
                "report_id": ar.get::<Uuid, _>("report_id"),
                "input_media_id": ar.get::<Option<Uuid>, _>("input_media_id"),
                "annotated_media_id": annotated_media_id,
                "annotated_media_url": annotated_media_id.map(|id| format!("/api/v1/media/{id}")),
                "model_version": ar.get::<String, _>("model_version"),
                "status": ar.get::<String, _>("status"),
                "visual_score": ar.get::<Option<f64>, _>("visual_score"),
                "features": ar.get::<Option<serde_json::Value>, _>("features"),
                "objects": ar.get::<Option<serde_json::Value>, _>("objects"),
                "quality_flags": ar.get::<Option<serde_json::Value>, _>("quality_flags"),
                "explanation": ar.get::<String, _>("explanation"),
                "created_at": ar.get::<String, _>("created_at"),
            })
        })
        .collect();

    let priority_breakdown = fetch_priority_snapshot(&state.pool, incident_id)
        .await
        .ok()
        .flatten()
        .map(|snap| snap.breakdown);

    (
        StatusCode::OK,
        Json(ApiSuccess {
            data: serde_json::json!({
                "id": inc.get::<Uuid, _>("id"),
                "public_ref": inc.get::<String, _>("public_ref"),
                "category": inc.get::<String, _>("category"),
                "category_label": inc.get::<String, _>("category_label"),
                "location": {
                    "lat": inc.get::<f64, _>("lat"),
                    "lng": inc.get::<f64, _>("lng"),
                },
                "status": inc.get::<String, _>("status"),
                "visibility": inc.get::<String, _>("visibility"),
                "cycle": inc.get::<i32, _>("cycle"),
                "revision": inc.get::<i64, _>("revision"),
                "public_title": inc.get::<Option<String>, _>("public_title"),
                "agency_text": inc.get::<Option<String>, _>("agency_text"),
                "system_priority": inc.get::<Option<f64>, _>("system_priority"),
                "effective_priority": inc.get::<Option<f64>, _>("effective_priority"),
                "manual_override_active": inc.get::<bool, _>("manual_override_active"),
                "critical_flag": inc.get::<bool, _>("critical_flag"),
                "priority_breakdown": priority_breakdown,
                "published_at": inc.get::<Option<String>, _>("published_at"),
                "verified_at": inc.get::<Option<String>, _>("verified_at"),
                "resolved_at": inc.get::<Option<String>, _>("resolved_at"),
                "created_at": inc.get::<String, _>("created_at"),
                "active_assignment": active_assign,
                "reports": reports,
                "media": media,
                "assessments": assessments,
                "reopen_requests": reopen_requests,
                "status_events": status_events,
                "audit_events": audit_events,
            }),
            meta: ok_meta(Uuid::new_v4()),
        }),
    )
        .into_response()
}

#[derive(Deserialize)]
pub struct OpsCandidatesQuery {
    pub radius_m: Option<f64>,
}

pub async fn ops_incident_candidates(
    state: Inject<AppState>,
    headers: HeaderMap,
    Params(incident_id): Params<Uuid>,
    Query(q): Query<OpsCandidatesQuery>,
) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };
    if let Err(resp) = policy::require_operator_mfa(&actor).map_err(policy_err_response) {
        return resp;
    }

    let radius = q.radius_m.unwrap_or(25.0).clamp(5.0, 100.0);

    let rows = sqlx::query(
        r#"
        SELECT
            other.id,
            other.public_ref,
            other.status,
            other.visibility,
            other.public_title,
            ST_Distance(target.location, other.location) AS distance_m
        FROM app.incidents target
        INNER JOIN app.incidents other
            ON other.category_id = target.category_id
           AND other.id <> target.id
           AND other.status IN ('submitted', 'under_review', 'verified', 'in_progress')
           AND ST_DWithin(target.location, other.location, $2)
        WHERE target.id = $1
        ORDER BY distance_m ASC
        LIMIT 20
        "#,
    )
    .bind(incident_id)
    .bind(radius)
    .fetch_all(&state.pool)
    .await;

    match rows {
        Ok(rows) => {
            let items: Vec<serde_json::Value> = rows
                .into_iter()
                .map(|r| {
                    serde_json::json!({
                        "id": r.get::<Uuid, _>("id"),
                        "public_ref": r.get::<String, _>("public_ref"),
                        "status": r.get::<String, _>("status"),
                        "visibility": r.get::<String, _>("visibility"),
                        "public_title": r.get::<Option<String>, _>("public_title"),
                        "distance_m": r.get::<f64, _>("distance_m"),
                    })
                })
                .collect();
            (
                StatusCode::OK,
                Json(ApiSuccess {
                    data: items,
                    meta: ok_meta(Uuid::new_v4()),
                }),
            )
                .into_response()
        }
        Err(e) => json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Internal candidate query failed: {e}"),
        ),
    }
}

#[derive(Deserialize)]
pub struct ReleaseInput {
    pub revision: i64,
    pub reason: String,
}

pub async fn release_incident(
    state: Inject<AppState>,
    headers: HeaderMap,
    Params(incident_id): Params<Uuid>,
    axum::Json(input): axum::Json<ReleaseInput>,
) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };
    if let Err(resp) = policy::require_operator_mfa(&actor).map_err(policy_err_response) {
        return resp;
    }

    let reason = input.reason.trim();
    if reason.is_empty() {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "REASON_REQUIRED",
            "Release reason is required",
        );
    }

    let mut tx = match state.pool.begin().await {
        Ok(tx) => tx,
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to start tx: {e}"),
            );
        }
    };

    let inc = match lock_owned_incident(&mut tx, incident_id, Some(input.revision), &actor).await {
        Ok(v) => v,
        Err(resp) => return resp,
    };

    if let Err(e) = sqlx::query(
        r#"
        UPDATE app.assignments
        SET released_at = now(), release_reason = $1
        WHERE id = $2 AND released_at IS NULL
        "#,
    )
    .bind(reason)
    .bind(inc.assignment_id)
    .execute(&mut *tx)
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to close assignment: {e}"),
        );
    }

    let next_revision = inc.revision + 1;
    if let Err(e) = sqlx::query(
        r#"
        UPDATE app.incidents SET revision = $1, updated_at = now() WHERE id = $2
        "#,
    )
    .bind(next_revision)
    .bind(incident_id)
    .execute(&mut *tx)
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to bump revision: {e}"),
        );
    }

    let corr = Uuid::new_v4();
    if let Err(resp) = insert_audit(
        &mut tx,
        &actor,
        "incident.released",
        "incident",
        incident_id,
        serde_json::json!({
            "assignment_id": inc.assignment_id,
            "status_preserved": inc.status,
            "reason": reason,
        }),
        None,
        corr,
    )
    .await
    {
        return resp;
    }

    if let Err(e) = tx.commit().await {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Commit failed: {e}"),
        );
    }

    (
        StatusCode::OK,
        Json(ApiSuccess {
            data: serde_json::json!({
                "incident_id": incident_id,
                "status": inc.status,
                "revision": next_revision,
                "released": true
            }),
            meta: ok_meta(corr),
        }),
    )
        .into_response()
}

#[derive(Deserialize)]
pub struct ReviewReportInput {
    pub decision: String,
    pub reason: Option<String>,
}

pub async fn review_report(
    state: Inject<AppState>,
    headers: HeaderMap,
    Params(report_id): Params<Uuid>,
    axum::Json(input): axum::Json<ReviewReportInput>,
) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };
    if let Err(resp) = policy::require_operator_mfa(&actor).map_err(policy_err_response) {
        return resp;
    }

    let decision = input.decision.trim();
    if decision != "accepted" && decision != "rejected" {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "INVALID_DECISION",
            "Decision must be accepted or rejected",
        );
    }
    let reason = input
        .reason
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if decision == "rejected" && reason.is_none() {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "REASON_REQUIRED",
            "Rejection reason is required",
        );
    }

    let mut tx = match state.pool.begin().await {
        Ok(tx) => tx,
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to begin tx: {e}"),
            );
        }
    };

    let rep = sqlx::query(
        r#"
        SELECT r.incident_id, r.review_state, r.citizen_id, i.public_ref
        FROM app.reports r
        INNER JOIN app.incidents i ON i.id = r.incident_id
        WHERE r.id = $1
        FOR UPDATE OF r
        "#,
    )
    .bind(report_id)
    .fetch_optional(&mut *tx)
    .await;

    let (incident_id, prev_state, report_citizen_id, inc_public_ref): (
        Uuid,
        String,
        String,
        String,
    ) = match rep {
        Ok(Some(r)) => (
            r.get("incident_id"),
            r.get("review_state"),
            r.get("citizen_id"),
            r.get("public_ref"),
        ),
        Ok(None) => return json_error(StatusCode::NOT_FOUND, "NOT_FOUND", "Report not found"),
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to lock report: {e}"),
            );
        }
    };

    if let Err(resp) = lock_owned_incident(&mut tx, incident_id, None, &actor).await {
        return resp;
    }

    if let Err(e) = sqlx::query(
        r#"
        UPDATE app.reports
        SET review_state = $1, review_reason = $2, reviewed_by = $3, reviewed_at = now(), updated_at = now()
        WHERE id = $4
        "#,
    )
    .bind(decision)
    .bind(reason)
    .bind(&actor.subject)
    .bind(report_id)
    .execute(&mut *tx)
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to update report: {e}"),
        );
    }

    let accepted_remaining: i64 = if decision == "rejected" {
        sqlx::query_scalar(
            r#"
            SELECT count(*)::bigint
            FROM app.reports r
            INNER JOIN app.incidents i ON i.id = r.incident_id
            WHERE r.incident_id = $1 AND r.cycle = i.cycle AND r.review_state = 'accepted'
            "#,
        )
        .bind(incident_id)
        .fetch_one(&mut *tx)
        .await
        .unwrap_or(0)
    } else {
        0
    };
    let force_clear = decision == "rejected" && accepted_remaining == 0;

    let prio_outcome = match recompute_incident_priority_tx(
        &mut tx,
        incident_id,
        &actor.subject,
        "recompute",
        None,
        force_clear,
    )
    .await
    {
        Ok(o) => o,
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to recompute incident priority: {e}"),
            );
        }
    };

    let corr = Uuid::new_v4();
    if let Err(resp) = insert_audit(
        &mut tx,
        &actor,
        "report.reviewed",
        "report",
        report_id,
        serde_json::json!({
            "incident_id": incident_id,
            "from": prev_state,
            "to": decision,
            "reason": reason,
        }),
        None,
        corr,
    )
    .await
    {
        return resp;
    }

    let mut review_note_payload = serde_json::json!({
        "public_ref": inc_public_ref,
        "report_id": report_id,
        "review_state": decision,
        "title": if decision == "accepted" { "Laporan Diterima" } else { "Laporan Ditolak" },
        "message": if decision == "accepted" {
            format!("Laporan Anda pada insiden {} telah diterima.", inc_public_ref)
        } else {
            format!("Laporan Anda pada insiden {} ditolak.", inc_public_ref)
        },
    });
    if decision == "rejected"
        && let Some(r_txt) = reason
    {
        review_note_payload["reason"] = serde_json::json!(r_txt);
    }
    if let Err(e) = notify_single_citizen_tx(
        &mut tx,
        &report_citizen_id,
        Some(incident_id),
        &format!("report_{decision}"),
        &format!("report:{report_id}:review:{decision}"),
        review_note_payload,
    )
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to notify report review: {e}"),
        );
    }

    if let Err(e) = tx.commit().await {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Commit failed: {e}"),
        );
    }

    (
        StatusCode::OK,
        Json(ApiSuccess {
            data: serde_json::json!({
                "report_id": report_id,
                "incident_id": incident_id,
                "review_state": decision,
                "review_reason": reason,
                "priority_breakdown": prio_outcome.breakdown
            }),
            meta: ok_meta(corr),
        }),
    )
        .into_response()
}

#[derive(Deserialize)]
pub struct ModerateMediaInput {
    pub decision: String,
    pub reason: Option<String>,
    pub incident_id: Option<Uuid>,
}

pub async fn moderate_media(
    state: Inject<AppState>,
    headers: HeaderMap,
    Params(media_id): Params<Uuid>,
    axum::Json(input): axum::Json<ModerateMediaInput>,
) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };
    if let Err(resp) = policy::require_operator_mfa(&actor).map_err(policy_err_response) {
        return resp;
    }

    let decision = input.decision.trim();
    if !matches!(decision, "approved" | "rejected" | "revoked") {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "INVALID_DECISION",
            "Decision must be approved, rejected, or revoked",
        );
    }
    let reason = input
        .reason
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if (decision == "rejected" || decision == "revoked") && reason.is_none() {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "REASON_REQUIRED",
            "Reason is required when rejecting or revoking media",
        );
    }

    let mut tx = match state.pool.begin().await {
        Ok(tx) => tx,
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to start tx: {e}"),
            );
        }
    };

    let m_row = sqlx::query(
        r#"
        SELECT
            m.owner_subject,
            m.state,
            m.moderation_state,
            m.incident_id,
            r.incident_id AS report_incident_id,
            rr.incident_id AS reopen_incident_id
        FROM app.media m
        LEFT JOIN app.reports r ON r.id = m.report_id
        LEFT JOIN app.reopen_requests rr ON rr.id = m.reopen_request_id
        WHERE m.id = $1
        FOR UPDATE OF m
        "#,
    )
    .bind(media_id)
    .fetch_optional(&mut *tx)
    .await;

    let m = match m_row {
        Ok(Some(row)) => row,
        Ok(None) => return json_error(StatusCode::NOT_FOUND, "NOT_FOUND", "Media not found"),
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to lock media: {e}"),
            );
        }
    };

    let media_state: String = m.get("state");
    let media_owner: String = m.get("owner_subject");
    let prev_mod: String = m.get("moderation_state");

    let existing_inc_id = m
        .get::<Option<Uuid>, _>("incident_id")
        .or_else(|| m.get::<Option<Uuid>, _>("report_incident_id"))
        .or_else(|| m.get::<Option<Uuid>, _>("reopen_incident_id"));

    let (target_incident_id, attach_proof) = match existing_inc_id {
        Some(inc_id) => (inc_id, false),
        None => {
            if media_state == "staged" && media_owner == actor.subject {
                let Some(inc_id) = input.incident_id else {
                    return json_error(
                        StatusCode::UNPROCESSABLE_ENTITY,
                        "INCIDENT_ID_REQUIRED",
                        "incident_id is required to commit staged operator proof media",
                    );
                };
                (inc_id, true)
            } else {
                return json_error(
                    StatusCode::CONFLICT,
                    "MEDIA_UNBOUND",
                    "Media cannot be moderated outside an owned incident",
                );
            }
        }
    };

    if let Err(resp) = lock_owned_incident(&mut tx, target_incident_id, None, &actor).await {
        return resp;
    }

    let upd = if attach_proof {
        sqlx::query(
            r#"
            UPDATE app.media
            SET state = 'committed', kind = 'handling_proof', incident_id = $1,
                moderation_state = $2, approved_by = $3, approved_at = now(), updated_at = now()
            WHERE id = $4
            "#,
        )
        .bind(target_incident_id)
        .bind(decision)
        .bind(&actor.subject)
        .bind(media_id)
        .execute(&mut *tx)
        .await
    } else {
        sqlx::query(
            r#"
            UPDATE app.media
            SET moderation_state = $1, approved_by = $2, approved_at = now(), updated_at = now()
            WHERE id = $3
            "#,
        )
        .bind(decision)
        .bind(&actor.subject)
        .bind(media_id)
        .execute(&mut *tx)
        .await
    };

    if let Err(e) = upd {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to update media moderation: {e}"),
        );
    }

    if !attach_proof
        && let Err(e) = sqlx::query(
            r#"
            UPDATE app.media
            SET moderation_state = $1, approved_by = $2, approved_at = now(), updated_at = now()
            WHERE derivative_of = $3 AND kind = 'ai_annotated'
            "#,
        )
        .bind(decision)
        .bind(&actor.subject)
        .bind(media_id)
        .execute(&mut *tx)
        .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to sync annotated media moderation: {e}"),
        );
    }

    let corr = Uuid::new_v4();
    if let Err(resp) = insert_audit(
        &mut tx,
        &actor,
        "media.moderated",
        "media",
        media_id,
        serde_json::json!({
            "incident_id": target_incident_id,
            "from": prev_mod,
            "to": decision,
            "reason": reason,
            "attached_as_proof": attach_proof,
        }),
        None,
        corr,
    )
    .await
    {
        return resp;
    }

    if let Err(e) = tx.commit().await {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Commit failed: {e}"),
        );
    }

    (
        StatusCode::OK,
        Json(ApiSuccess {
            data: serde_json::json!({
                "media_id": media_id,
                "incident_id": target_incident_id,
                "moderation_state": decision
            }),
            meta: ok_meta(corr),
        }),
    )
        .into_response()
}

#[derive(Deserialize)]
pub struct VerifyIncidentInput {
    pub revision: i64,
    pub public_title: String,
    pub public_summary: String,
    #[serde(default)]
    pub approve_report_ids: Vec<Uuid>,
    #[serde(default)]
    pub approve_media_ids: Vec<Uuid>,
}

pub async fn verify_incident(
    state: Inject<AppState>,
    headers: HeaderMap,
    Params(incident_id): Params<Uuid>,
    axum::Json(input): axum::Json<VerifyIncidentInput>,
) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };
    if let Err(resp) = policy::require_operator_mfa(&actor).map_err(policy_err_response) {
        return resp;
    }

    let title = input.public_title.trim();
    let summary = input.public_summary.trim();
    if title.is_empty() || summary.is_empty() {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "PUBLIC_FIELDS_REQUIRED",
            "public_title and public_summary are required to publish a verified incident",
        );
    }

    let mut tx = match state.pool.begin().await {
        Ok(tx) => tx,
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to start tx: {e}"),
            );
        }
    };

    let inc = match lock_owned_incident(&mut tx, incident_id, Some(input.revision), &actor).await {
        Ok(v) => v,
        Err(resp) => return resp,
    };

    if let Err(resp) = ensure_transition(&inc.status, IncidentStatus::Verified) {
        return resp;
    }

    if !input.approve_report_ids.is_empty()
        && let Err(e) = sqlx::query(
            r#"
            UPDATE app.reports
            SET review_state = 'accepted', reviewed_by = $1, reviewed_at = now(), updated_at = now()
            WHERE incident_id = $2 AND id = ANY($3)
            "#,
        )
        .bind(&actor.subject)
        .bind(incident_id)
        .bind(&input.approve_report_ids)
        .execute(&mut *tx)
        .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to accept reports: {e}"),
        );
    }

    let accepted_cnt: i64 = sqlx::query_scalar(
        r#"
        SELECT count(*)::bigint
        FROM app.reports
        WHERE incident_id = $1 AND review_state = 'accepted'
        "#,
    )
    .bind(incident_id)
    .fetch_one(&mut *tx)
    .await
    .unwrap_or(0);

    if accepted_cnt == 0 {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "ACCEPTED_REPORT_REQUIRED",
            "At least one accepted citizen report is required to verify an incident",
        );
    }

    if !input.approve_media_ids.is_empty()
        && let Err(e) = sqlx::query(
            r#"
            UPDATE app.media m
            SET moderation_state = 'approved', approved_by = $1, approved_at = now(), updated_at = now()
            WHERE (m.id = ANY($2) OR (m.derivative_of = ANY($2) AND m.kind = 'ai_annotated'))
              AND (
                  m.incident_id = $3
                  OR EXISTS (SELECT 1 FROM app.reports r WHERE r.id = m.report_id AND r.incident_id = $3)
              )
            "#,
        )
        .bind(&actor.subject)
        .bind(&input.approve_media_ids)
        .bind(incident_id)
        .execute(&mut *tx)
        .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to approve media: {e}"),
        );
    }

    let next_revision = inc.revision + 1;
    if let Err(e) = sqlx::query(
        r#"
        UPDATE app.incidents
        SET status = 'verified', visibility = 'published', public_title = $1,
            published_at = COALESCE(published_at, now()),
            verified_at = COALESCE(verified_at, now()),
            revision = $2, updated_at = now()
        WHERE id = $3
        "#,
    )
    .bind(title)
    .bind(next_revision)
    .bind(incident_id)
    .execute(&mut *tx)
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to verify incident: {e}"),
        );
    }

    let approved_media_opt = input.approve_media_ids.first().copied();
    if let Err(e) = sqlx::query(
        r#"
        INSERT INTO app.public_updates
            (incident_id, cycle, summary, status_snapshot, approved_media_id, approved_by)
        VALUES ($1, $2, $3, 'verified', $4, $5)
        "#,
    )
    .bind(incident_id)
    .bind(inc.cycle)
    .bind(summary)
    .bind(approved_media_opt)
    .bind(&actor.subject)
    .execute(&mut *tx)
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to insert public update: {e}"),
        );
    }

    let _ = recompute_incident_priority_tx(
        &mut tx,
        incident_id,
        &actor.subject,
        "recompute",
        None,
        false,
    )
    .await;

    let corr = Uuid::new_v4();
    if let Err(resp) = insert_status_event(
        &mut tx,
        incident_id,
        inc.cycle,
        &inc.status,
        "verified",
        &actor.subject,
        Some(summary),
        corr,
    )
    .await
    {
        return resp;
    }

    if let Err(resp) = insert_audit(
        &mut tx,
        &actor,
        "incident.verified",
        "incident",
        incident_id,
        serde_json::json!({
            "incident_id": incident_id,
            "from": inc.status,
            "to": "verified",
            "public_title": title,
            "accepted_reports": accepted_cnt,
        }),
        None,
        corr,
    )
    .await
    {
        return resp;
    }

    if let Err(e) = notify_incident_citizens_tx(
        &mut tx,
        incident_id,
        false,
        "incident_verified",
        &format!("incident:{incident_id}:cycle:{}:status:verified", inc.cycle),
        serde_json::json!({
            "public_ref": inc.public_ref,
            "status": "verified",
            "cycle": inc.cycle,
            "title": "Laporan Terverifikasi",
            "message": format!("Insiden {} telah diverifikasi dan dipublikasikan: {}", inc.public_ref, title),
        }),
    )
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to create verification notifications: {e}"),
        );
    }

    if let Err(e) = tx.commit().await {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Commit failed: {e}"),
        );
    }

    (
        StatusCode::OK,
        Json(ApiSuccess {
            data: serde_json::json!({
                "incident_id": incident_id,
                "status": "verified",
                "visibility": "published",
                "revision": next_revision
            }),
            meta: ok_meta(corr),
        }),
    )
        .into_response()
}

#[derive(Deserialize)]
pub struct RejectIncidentInput {
    pub revision: i64,
    pub reason: String,
    pub public_withdrawal_reason: Option<String>,
}

pub async fn reject_incident(
    state: Inject<AppState>,
    headers: HeaderMap,
    Params(incident_id): Params<Uuid>,
    axum::Json(input): axum::Json<RejectIncidentInput>,
) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };
    if let Err(resp) = policy::require_operator_mfa(&actor).map_err(policy_err_response) {
        return resp;
    }

    let reason = input.reason.trim();
    if reason.is_empty() {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "REASON_REQUIRED",
            "Rejection reason is required",
        );
    }

    let mut tx = match state.pool.begin().await {
        Ok(tx) => tx,
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to start tx: {e}"),
            );
        }
    };

    let inc = match lock_owned_incident(&mut tx, incident_id, Some(input.revision), &actor).await {
        Ok(v) => v,
        Err(resp) => return resp,
    };

    if let Err(resp) = ensure_transition(&inc.status, IncidentStatus::Rejected) {
        return resp;
    }

    let next_visibility = if inc.visibility == "published" {
        "withdrawn"
    } else {
        "private"
    };
    let next_revision = inc.revision + 1;

    if let Err(e) = sqlx::query(
        r#"
        UPDATE app.incidents
        SET status = 'rejected', visibility = $1, revision = $2, updated_at = now()
        WHERE id = $3
        "#,
    )
    .bind(next_visibility)
    .bind(next_revision)
    .bind(incident_id)
    .execute(&mut *tx)
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to reject incident: {e}"),
        );
    }

    if let Err(e) = sqlx::query(
        r#"
        UPDATE app.assignments
        SET released_at = now(), release_reason = 'incident_rejected'
        WHERE id = $1 AND released_at IS NULL
        "#,
    )
    .bind(inc.assignment_id)
    .execute(&mut *tx)
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to close assignment: {e}"),
        );
    }

    if next_visibility == "withdrawn"
        && let Some(withdraw_msg) = input
            .public_withdrawal_reason
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
    {
        let _ = sqlx::query(
            r#"
            INSERT INTO app.public_updates (incident_id, cycle, summary, status_snapshot, approved_by)
            VALUES ($1, $2, $3, 'rejected', $4)
            "#,
        )
        .bind(incident_id)
        .bind(inc.cycle)
        .bind(withdraw_msg)
        .bind(&actor.subject)
        .execute(&mut *tx)
        .await;
    }

    let _ = recompute_incident_priority_tx(
        &mut tx,
        incident_id,
        &actor.subject,
        "recompute",
        None,
        false,
    )
    .await;

    let corr = Uuid::new_v4();
    if let Err(resp) = insert_status_event(
        &mut tx,
        incident_id,
        inc.cycle,
        &inc.status,
        "rejected",
        &actor.subject,
        Some(reason),
        corr,
    )
    .await
    {
        return resp;
    }

    if let Err(resp) = insert_audit(
        &mut tx,
        &actor,
        "incident.rejected",
        "incident",
        incident_id,
        serde_json::json!({
            "incident_id": incident_id,
            "from": inc.status,
            "to": "rejected",
            "visibility": next_visibility,
            "reason": reason,
        }),
        None,
        corr,
    )
    .await
    {
        return resp;
    }

    if let Err(e) = notify_incident_citizens_tx(
        &mut tx,
        incident_id,
        true,
        "incident_rejected",
        &format!("incident:{incident_id}:cycle:{}:status:rejected", inc.cycle),
        serde_json::json!({
            "public_ref": inc.public_ref,
            "status": "rejected",
            "cycle": inc.cycle,
            "title": "Insiden Ditolak",
            "message": format!("Insiden {} ditolak pada tahap verifikasi.", inc.public_ref),
        }),
    )
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to create rejection notifications: {e}"),
        );
    }

    if let Err(e) = tx.commit().await {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Commit failed: {e}"),
        );
    }

    (
        StatusCode::OK,
        Json(ApiSuccess {
            data: serde_json::json!({
                "incident_id": incident_id,
                "status": "rejected",
                "visibility": next_visibility,
                "revision": next_revision
            }),
            meta: ok_meta(corr),
        }),
    )
        .into_response()
}

#[derive(Deserialize)]
pub struct StartIncidentInput {
    pub revision: i64,
    pub agency_text: Option<String>,
    pub reason: Option<String>,
    pub public_summary: Option<String>,
}

pub async fn start_incident(
    state: Inject<AppState>,
    headers: HeaderMap,
    Params(incident_id): Params<Uuid>,
    axum::Json(input): axum::Json<StartIncidentInput>,
) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };
    if let Err(resp) = policy::require_operator_mfa(&actor).map_err(policy_err_response) {
        return resp;
    }

    let agency = input
        .agency_text
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let reason = input
        .reason
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if agency.is_none() && reason.is_none() {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "AGENCY_OR_REASON_REQUIRED",
            "Provide agency_text or reason before starting handling",
        );
    }

    let mut tx = match state.pool.begin().await {
        Ok(tx) => tx,
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to start tx: {e}"),
            );
        }
    };

    let inc = match lock_owned_incident(&mut tx, incident_id, Some(input.revision), &actor).await {
        Ok(v) => v,
        Err(resp) => return resp,
    };

    if let Err(resp) = ensure_transition(&inc.status, IncidentStatus::InProgress) {
        return resp;
    }

    let next_revision = inc.revision + 1;
    if let Err(e) = sqlx::query(
        r#"
        UPDATE app.incidents
        SET status = 'in_progress', agency_text = COALESCE($1, agency_text), revision = $2, updated_at = now()
        WHERE id = $3
        "#,
    )
    .bind(agency)
    .bind(next_revision)
    .bind(incident_id)
    .execute(&mut *tx)
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to start incident: {e}"),
        );
    }

    if let Some(pub_sum) = input
        .public_summary
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        && let Err(e) = sqlx::query(
            r#"
            INSERT INTO app.public_updates (incident_id, cycle, summary, status_snapshot, approved_by)
            VALUES ($1, $2, $3, 'in_progress', $4)
            "#,
        )
        .bind(incident_id)
        .bind(inc.cycle)
        .bind(pub_sum)
        .bind(&actor.subject)
        .execute(&mut *tx)
        .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to insert public update: {e}"),
        );
    }

    let _ = recompute_incident_priority_tx(
        &mut tx,
        incident_id,
        &actor.subject,
        "recompute",
        None,
        false,
    )
    .await;

    let corr = Uuid::new_v4();
    if let Err(resp) = insert_status_event(
        &mut tx,
        incident_id,
        inc.cycle,
        &inc.status,
        "in_progress",
        &actor.subject,
        reason.or(agency),
        corr,
    )
    .await
    {
        return resp;
    }

    if let Err(resp) = insert_audit(
        &mut tx,
        &actor,
        "incident.started",
        "incident",
        incident_id,
        serde_json::json!({
            "incident_id": incident_id,
            "from": inc.status,
            "to": "in_progress",
            "agency_text": agency,
        }),
        None,
        corr,
    )
    .await
    {
        return resp;
    }

    if let Err(e) = notify_incident_citizens_tx(
        &mut tx,
        incident_id,
        false,
        "incident_in_progress",
        &format!(
            "incident:{incident_id}:cycle:{}:status:in_progress",
            inc.cycle
        ),
        serde_json::json!({
            "public_ref": inc.public_ref,
            "status": "in_progress",
            "cycle": inc.cycle,
            "title": "Penanganan Dimulai",
            "message": format!("Insiden {} sedang dalam tahap penanganan.", inc.public_ref),
        }),
    )
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to create in-progress notifications: {e}"),
        );
    }

    if let Err(e) = tx.commit().await {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Commit failed: {e}"),
        );
    }

    (
        StatusCode::OK,
        Json(ApiSuccess {
            data: serde_json::json!({
                "incident_id": incident_id,
                "status": "in_progress",
                "revision": next_revision
            }),
            meta: ok_meta(corr),
        }),
    )
        .into_response()
}

#[derive(Deserialize)]
pub struct PostUpdateInput {
    pub revision: i64,
    pub visibility: String,
    pub summary: String,
    pub approved_media_id: Option<Uuid>,
}

pub async fn post_incident_update(
    state: Inject<AppState>,
    headers: HeaderMap,
    Params(incident_id): Params<Uuid>,
    axum::Json(input): axum::Json<PostUpdateInput>,
) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };
    if let Err(resp) = policy::require_operator_mfa(&actor).map_err(policy_err_response) {
        return resp;
    }

    let vis = input.visibility.trim();
    let summary = input.summary.trim();
    if (vis != "internal" && vis != "public") || summary.is_empty() {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "INVALID_UPDATE",
            "visibility must be internal or public and summary is required",
        );
    }

    let mut tx = match state.pool.begin().await {
        Ok(tx) => tx,
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to start tx: {e}"),
            );
        }
    };

    let inc = match lock_owned_incident(&mut tx, incident_id, Some(input.revision), &actor).await {
        Ok(v) => v,
        Err(resp) => return resp,
    };

    if vis == "public" {
        if inc.visibility != "published" {
            return json_error(
                StatusCode::CONFLICT,
                "INCIDENT_NOT_PUBLISHED",
                "Public updates require a published incident",
            );
        }
        if let Some(mid) = input.approved_media_id {
            let valid_media: i64 = sqlx::query_scalar(
                r#"
                SELECT count(*)::bigint
                FROM app.media m
                LEFT JOIN app.reports r ON r.id = m.report_id
                WHERE m.id = $1
                  AND m.moderation_state = 'approved'
                  AND (m.incident_id = $2 OR r.incident_id = $2)
                "#,
            )
            .bind(mid)
            .bind(incident_id)
            .fetch_one(&mut *tx)
            .await
            .unwrap_or(0);
            if valid_media == 0 {
                return json_error(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "MEDIA_NOT_APPROVED",
                    "approved_media_id must belong to incident and be approved",
                );
            }
        }

        if let Err(e) = sqlx::query(
            r#"
            INSERT INTO app.public_updates
                (incident_id, cycle, summary, status_snapshot, approved_media_id, approved_by)
            VALUES ($1, $2, $3, $4, $5, $6)
            "#,
        )
        .bind(incident_id)
        .bind(inc.cycle)
        .bind(summary)
        .bind(&inc.status)
        .bind(input.approved_media_id)
        .bind(&actor.subject)
        .execute(&mut *tx)
        .await
        {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to publish update: {e}"),
            );
        }
    }

    let next_revision = inc.revision + 1;
    if let Err(e) =
        sqlx::query(r#"UPDATE app.incidents SET revision = $1, updated_at = now() WHERE id = $2"#)
            .bind(next_revision)
            .bind(incident_id)
            .execute(&mut *tx)
            .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to bump revision: {e}"),
        );
    }

    let corr = Uuid::new_v4();
    if let Err(resp) = insert_audit(
        &mut tx,
        &actor,
        "incident.update_posted",
        "incident",
        incident_id,
        serde_json::json!({
            "incident_id": incident_id,
            "visibility": vis,
            "summary": summary,
        }),
        None,
        corr,
    )
    .await
    {
        return resp;
    }

    if let Err(e) = tx.commit().await {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Commit failed: {e}"),
        );
    }

    (
        StatusCode::OK,
        Json(ApiSuccess {
            data: serde_json::json!({
                "incident_id": incident_id,
                "visibility": vis,
                "revision": next_revision
            }),
            meta: ok_meta(corr),
        }),
    )
        .into_response()
}

#[derive(Deserialize)]
pub struct ResolveIncidentInput {
    pub revision: i64,
    pub proof_media_ids: Vec<Uuid>,
    pub public_summary: String,
}

pub async fn resolve_incident(
    state: Inject<AppState>,
    headers: HeaderMap,
    Params(incident_id): Params<Uuid>,
    axum::Json(input): axum::Json<ResolveIncidentInput>,
) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };
    if let Err(resp) = policy::require_operator_mfa(&actor).map_err(policy_err_response) {
        return resp;
    }

    let summary = input.public_summary.trim();
    if input.proof_media_ids.is_empty() || summary.is_empty() {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "PROOF_MEDIA_REQUIRED",
            "At least one approved proof media ID and public_summary are required",
        );
    }

    let mut tx = match state.pool.begin().await {
        Ok(tx) => tx,
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to start tx: {e}"),
            );
        }
    };

    let inc = match lock_owned_incident(&mut tx, incident_id, Some(input.revision), &actor).await {
        Ok(v) => v,
        Err(resp) => return resp,
    };

    if let Err(resp) = ensure_transition(&inc.status, IncidentStatus::Resolved) {
        return resp;
    }

    let proof_rows = sqlx::query(
        r#"
        SELECT id, incident_id, kind, moderation_state
        FROM app.media
        WHERE id = ANY($1)
        FOR UPDATE
        "#,
    )
    .bind(&input.proof_media_ids)
    .fetch_all(&mut *tx)
    .await;

    match proof_rows {
        Ok(rows) => {
            if rows.len() != input.proof_media_ids.len() {
                return json_error(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "PROOF_NOT_FOUND",
                    "One or more proof media IDs were not found",
                );
            }
            for r in rows {
                let m_inc: Option<Uuid> = r.get("incident_id");
                let m_kind: String = r.get("kind");
                let m_mod: String = r.get("moderation_state");
                if m_inc != Some(incident_id) || m_mod != "approved" || m_kind != "handling_proof" {
                    return json_error(
                        StatusCode::UNPROCESSABLE_ENTITY,
                        "PROOF_NOT_APPROVED",
                        "All resolution proof media must be approved handling_proof assets belonging to this incident",
                    );
                }
            }
        }
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Proof media verification failed: {e}"),
            );
        }
    }

    let next_revision = inc.revision + 1;
    if let Err(e) = sqlx::query(
        r#"
        UPDATE app.incidents
        SET status = 'resolved', resolved_at = now(), revision = $1, updated_at = now()
        WHERE id = $2
        "#,
    )
    .bind(next_revision)
    .bind(incident_id)
    .execute(&mut *tx)
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to resolve incident: {e}"),
        );
    }

    if let Err(e) = sqlx::query(
        r#"
        UPDATE app.assignments
        SET released_at = now(), release_reason = 'incident_resolved'
        WHERE id = $1 AND released_at IS NULL
        "#,
    )
    .bind(inc.assignment_id)
    .execute(&mut *tx)
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to close assignment: {e}"),
        );
    }

    if let Err(e) = sqlx::query(
        r#"
        INSERT INTO app.public_updates
            (incident_id, cycle, summary, status_snapshot, approved_media_id, approved_by)
        VALUES ($1, $2, $3, 'resolved', $4, $5)
        "#,
    )
    .bind(incident_id)
    .bind(inc.cycle)
    .bind(summary)
    .bind(input.proof_media_ids[0])
    .bind(&actor.subject)
    .execute(&mut *tx)
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to insert public resolution update: {e}"),
        );
    }

    let _ = recompute_incident_priority_tx(
        &mut tx,
        incident_id,
        &actor.subject,
        "recompute",
        None,
        false,
    )
    .await;

    let corr = Uuid::new_v4();
    if let Err(resp) = insert_status_event(
        &mut tx,
        incident_id,
        inc.cycle,
        &inc.status,
        "resolved",
        &actor.subject,
        Some(summary),
        corr,
    )
    .await
    {
        return resp;
    }

    if let Err(resp) = insert_audit(
        &mut tx,
        &actor,
        "incident.resolved",
        "incident",
        incident_id,
        serde_json::json!({
            "incident_id": incident_id,
            "from": inc.status,
            "to": "resolved",
            "proof_media_ids": input.proof_media_ids,
        }),
        None,
        corr,
    )
    .await
    {
        return resp;
    }

    if let Err(e) = notify_incident_citizens_tx(
        &mut tx,
        incident_id,
        false,
        "incident_resolved",
        &format!("incident:{incident_id}:cycle:{}:status:resolved", inc.cycle),
        serde_json::json!({
            "public_ref": inc.public_ref,
            "status": "resolved",
            "cycle": inc.cycle,
            "title": "Insiden Selesai Ditangani",
            "message": format!("Insiden {} telah ditandai selesai: {}", inc.public_ref, summary),
        }),
    )
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to create resolution notifications: {e}"),
        );
    }

    if let Err(e) = tx.commit().await {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Commit failed: {e}"),
        );
    }

    (
        StatusCode::OK,
        Json(ApiSuccess {
            data: serde_json::json!({
                "incident_id": incident_id,
                "status": "resolved",
                "revision": next_revision
            }),
            meta: ok_meta(corr),
        }),
    )
        .into_response()
}

#[derive(Deserialize)]
pub struct PriorityOverrideInput {
    pub revision: i64,
    pub score: Option<f64>,
    pub risk: Option<String>,
    pub critical_flag: Option<bool>,
    pub reason: String,
}

pub async fn set_priority_override(
    state: Inject<AppState>,
    headers: HeaderMap,
    Params(incident_id): Params<Uuid>,
    axum::Json(input): axum::Json<PriorityOverrideInput>,
) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };
    if let Err(resp) = policy::require_operator_mfa(&actor).map_err(policy_err_response) {
        return resp;
    }

    let reason = input.reason.trim();
    if reason.is_empty() {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "REASON_REQUIRED",
            "Override reason is required",
        );
    }
    if let Some(sc) = input.score
        && let Err(resp) = policy::validate_score(sc).map_err(policy_err_response)
    {
        return resp;
    }
    let validated_risk = match input
        .risk
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => match priority::validate_risk_level(raw) {
            Ok(v) => Some(v),
            Err(msg) => {
                return json_error(StatusCode::UNPROCESSABLE_ENTITY, "INVALID_RISK", msg);
            }
        },
        None => None,
    };

    let mut tx = match state.pool.begin().await {
        Ok(tx) => tx,
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to start tx: {e}"),
            );
        }
    };

    let inc = match lock_owned_incident(&mut tx, incident_id, Some(input.revision), &actor).await {
        Ok(v) => v,
        Err(resp) => return resp,
    };

    let _ = sqlx::query(
        r#"
        UPDATE app.priority_overrides
        SET revoked_at = now(), revoked_by = $1, revoke_reason = 'superseded'
        WHERE incident_id = $2 AND revoked_at IS NULL
        "#,
    )
    .bind(&actor.subject)
    .bind(incident_id)
    .execute(&mut *tx)
    .await;

    let crit = input.critical_flag.unwrap_or(false);
    if let Err(e) = sqlx::query(
        r#"
        INSERT INTO app.priority_overrides (incident_id, score, risk, critical_flag, reason, actor_subject)
        VALUES ($1, $2, $3, $4, $5, $6)
        "#,
    )
    .bind(incident_id)
    .bind(input.score)
    .bind(validated_risk.as_deref())
    .bind(crit)
    .bind(reason)
    .bind(&actor.subject)
    .execute(&mut *tx)
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to insert priority override: {e}"),
        );
    }

    let history_src = if input.score.is_some() {
        "operator_override"
    } else {
        "recompute"
    };
    let outcome = match recompute_incident_priority_tx(
        &mut tx,
        incident_id,
        &actor.subject,
        history_src,
        Some(reason),
        false,
    )
    .await
    {
        Ok(o) => o,
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to recompute priority after override: {e}"),
            );
        }
    };

    let next_revision = inc.revision + 1;
    if let Err(e) = sqlx::query(
        r#"
        UPDATE app.incidents
        SET critical_flag = $1, revision = $2, updated_at = now()
        WHERE id = $3
        "#,
    )
    .bind(crit)
    .bind(next_revision)
    .bind(incident_id)
    .execute(&mut *tx)
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to update critical flag/revision: {e}"),
        );
    }

    let corr = Uuid::new_v4();
    if let Err(resp) = insert_audit(
        &mut tx,
        &actor,
        "incident.priority_overridden",
        "incident",
        incident_id,
        serde_json::json!({
            "incident_id": incident_id,
            "system_priority": outcome.system_priority,
            "effective_priority": outcome.effective_priority,
            "manual_override_active": outcome.manual_override_active,
            "risk_level": validated_risk,
            "critical_flag": crit,
            "reason": reason,
        }),
        None,
        corr,
    )
    .await
    {
        return resp;
    }

    if let Err(e) = tx.commit().await {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Commit failed: {e}"),
        );
    }

    (
        StatusCode::OK,
        Json(ApiSuccess {
            data: serde_json::json!({
                "incident_id": incident_id,
                "system_priority": outcome.system_priority,
                "effective_priority": outcome.effective_priority,
                "manual_override_active": outcome.manual_override_active,
                "critical_flag": crit,
                "priority_breakdown": outcome.breakdown,
                "revision": next_revision
            }),
            meta: ok_meta(corr),
        }),
    )
        .into_response()
}

#[derive(Deserialize)]
pub struct RevokeOverrideInput {
    pub revision: i64,
    pub reason: String,
}

pub async fn revoke_priority_override(
    state: Inject<AppState>,
    headers: HeaderMap,
    Params(incident_id): Params<Uuid>,
    axum::Json(input): axum::Json<RevokeOverrideInput>,
) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };
    if let Err(resp) = policy::require_operator_mfa(&actor).map_err(policy_err_response) {
        return resp;
    }

    let reason = input.reason.trim();
    if reason.is_empty() {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "REASON_REQUIRED",
            "Revoke reason is required",
        );
    }

    let mut tx = match state.pool.begin().await {
        Ok(tx) => tx,
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to start tx: {e}"),
            );
        }
    };

    let inc = match lock_owned_incident(&mut tx, incident_id, Some(input.revision), &actor).await {
        Ok(v) => v,
        Err(resp) => return resp,
    };

    let _ = sqlx::query(
        r#"
        UPDATE app.priority_overrides
        SET revoked_at = now(), revoked_by = $1, revoke_reason = $2
        WHERE incident_id = $3 AND revoked_at IS NULL
        "#,
    )
    .bind(&actor.subject)
    .bind(reason)
    .bind(incident_id)
    .execute(&mut *tx)
    .await;

    let outcome = match recompute_incident_priority_tx(
        &mut tx,
        incident_id,
        &actor.subject,
        "override_revoked",
        Some(reason),
        false,
    )
    .await
    {
        Ok(o) => o,
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to restore system priority: {e}"),
            );
        }
    };

    let next_revision = inc.revision + 1;
    if let Err(e) = sqlx::query(
        r#"
        UPDATE app.incidents
        SET critical_flag = false, revision = $1, updated_at = now()
        WHERE id = $2
        "#,
    )
    .bind(next_revision)
    .bind(incident_id)
    .execute(&mut *tx)
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to update critical flag/revision: {e}"),
        );
    }

    let corr = Uuid::new_v4();
    if let Err(resp) = insert_audit(
        &mut tx,
        &actor,
        "incident.priority_override_revoked",
        "incident",
        incident_id,
        serde_json::json!({
            "incident_id": incident_id,
            "restored_priority": outcome.effective_priority,
            "reason": reason,
        }),
        None,
        corr,
    )
    .await
    {
        return resp;
    }

    if let Err(e) = tx.commit().await {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Commit failed: {e}"),
        );
    }

    (
        StatusCode::OK,
        Json(ApiSuccess {
            data: serde_json::json!({
                "incident_id": incident_id,
                "system_priority": outcome.system_priority,
                "effective_priority": outcome.effective_priority,
                "manual_override_active": outcome.manual_override_active,
                "critical_flag": false,
                "priority_breakdown": outcome.breakdown,
                "revision": next_revision
            }),
            meta: ok_meta(corr),
        }),
    )
        .into_response()
}

#[derive(Deserialize)]
pub struct DecideReopenInput {
    pub revision: i64,
    pub decision: String,
    pub reason: String,
    pub public_summary: Option<String>,
}

pub async fn decide_reopen_request(
    state: Inject<AppState>,
    headers: HeaderMap,
    Params(reopen_id): Params<Uuid>,
    axum::Json(input): axum::Json<DecideReopenInput>,
) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };
    if let Err(resp) = policy::require_operator_mfa(&actor).map_err(policy_err_response) {
        return resp;
    }

    let decision = input.decision.trim();
    let reason = input.reason.trim();
    if (decision != "approved" && decision != "rejected") || reason.is_empty() {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "INVALID_REOPEN_DECISION",
            "Decision must be approved or rejected and reason is required",
        );
    }

    let mut tx = match state.pool.begin().await {
        Ok(tx) => tx,
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to start tx: {e}"),
            );
        }
    };

    let rr_row = sqlx::query(
        r#"
        SELECT incident_id, status, citizen_id
        FROM app.reopen_requests
        WHERE id = $1
        FOR UPDATE
        "#,
    )
    .bind(reopen_id)
    .fetch_optional(&mut *tx)
    .await;

    let (incident_id, rr_status, reopen_citizen_id): (Uuid, String, String) = match rr_row {
        Ok(Some(r)) => (r.get("incident_id"), r.get("status"), r.get("citizen_id")),
        Ok(None) => {
            return json_error(
                StatusCode::NOT_FOUND,
                "NOT_FOUND",
                "Reopen request not found",
            );
        }
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to lock reopen request: {e}"),
            );
        }
    };

    if rr_status != "pending" {
        return json_error(
            StatusCode::CONFLICT,
            "REOPEN_ALREADY_DECIDED",
            "Reopen request has already been decided",
        );
    }

    let inc = match lock_owned_incident(&mut tx, incident_id, Some(input.revision), &actor).await {
        Ok(v) => v,
        Err(resp) => return resp,
    };

    if inc.status != "resolved" {
        return json_error(
            StatusCode::CONFLICT,
            "INVALID_STATE",
            "Parent incident must be in resolved status",
        );
    }

    if let Err(e) = sqlx::query(
        r#"
        UPDATE app.reopen_requests
        SET status = $1, decided_by = $2, decided_at = now(), decision_reason = $3
        WHERE id = $4
        "#,
    )
    .bind(decision)
    .bind(&actor.subject)
    .bind(reason)
    .bind(reopen_id)
    .execute(&mut *tx)
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to update reopen request: {e}"),
        );
    }

    let corr = Uuid::new_v4();
    let next_revision = inc.revision + 1;

    if decision == "approved" {
        let new_cycle = inc.cycle + 1;
        if let Err(e) = sqlx::query(
            r#"
            UPDATE app.incidents
            SET status = 'under_review', cycle = $1, revision = $2, critical_flag = false, updated_at = now()
            WHERE id = $3
            "#,
        )
        .bind(new_cycle)
        .bind(next_revision)
        .bind(incident_id)
        .execute(&mut *tx)
        .await
        {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to reopen incident: {e}"),
            );
        }

        // Revoke any previous cycle priority override/risk and reset cycle scores until new evidence arrives
        let _ = sqlx::query(
            r#"
            UPDATE app.priority_overrides
            SET revoked_at = now(), revoked_by = $1, revoke_reason = 'reopen_cycle_reset'
            WHERE incident_id = $2 AND revoked_at IS NULL
            "#,
        )
        .bind(&actor.subject)
        .bind(incident_id)
        .execute(&mut *tx)
        .await;

        let _ = recompute_incident_priority_tx(
            &mut tx,
            incident_id,
            &actor.subject,
            "recompute",
            Some("reopen_cycle_reset"),
            true,
        )
        .await;

        if inc.assignment_purpose == "reopen_review" {
            let _ = sqlx::query(r#"UPDATE app.assignments SET purpose = 'handling' WHERE id = $1"#)
                .bind(inc.assignment_id)
                .execute(&mut *tx)
                .await;
        }

        if inc.visibility == "published" {
            let pub_msg = input
                .public_summary
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("Peninjauan ulang disetujui; insiden kembali ditinjau petugas.");
            let _ = sqlx::query(
                r#"
                INSERT INTO app.public_updates (incident_id, cycle, summary, status_snapshot, approved_by)
                VALUES ($1, $2, $3, 'under_review', $4)
                "#,
            )
            .bind(incident_id)
            .bind(new_cycle)
            .bind(pub_msg)
            .bind(&actor.subject)
            .execute(&mut *tx)
            .await;
        }

        if let Err(resp) = insert_status_event(
            &mut tx,
            incident_id,
            new_cycle,
            "resolved",
            "under_review",
            &actor.subject,
            Some(reason),
            corr,
        )
        .await
        {
            return resp;
        }

        if let Err(resp) = insert_audit(
            &mut tx,
            &actor,
            "reopen.approved",
            "reopen_request",
            reopen_id,
            serde_json::json!({
                "incident_id": incident_id,
                "new_cycle": new_cycle,
                "reason": reason,
            }),
            None,
            corr,
        )
        .await
        {
            return resp;
        }

        if let Err(e) = notify_single_citizen_tx(
            &mut tx,
            &reopen_citizen_id,
            Some(incident_id),
            "reopen_approved",
            &format!("reopen:{reopen_id}:decision:approved"),
            serde_json::json!({
                "public_ref": inc.public_ref,
                "reopen_request_id": reopen_id,
                "cycle": new_cycle,
                "decision": "approved",
                "reason": reason,
                "title": "Permintaan Reopen Disetujui",
                "message": format!("Permintaan buka kembali Anda pada insiden {} disetujui (siklus {}).", inc.public_ref, new_cycle),
            }),
        )
        .await
        {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to notify reopen requester: {e}"),
            );
        }

        if let Err(e) = notify_incident_citizens_tx(
            &mut tx,
            incident_id,
            false,
            "incident_reopened",
            &format!("incident:{incident_id}:cycle:{new_cycle}:reopened"),
            serde_json::json!({
                "public_ref": inc.public_ref,
                "status": "under_review",
                "cycle": new_cycle,
                "title": "Insiden Dibuka Kembali",
                "message": format!("Insiden {} dibuka kembali ke tahap peninjauan ulang (siklus {}).", inc.public_ref, new_cycle),
            }),
        )
        .await
        {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to notify reopen followers: {e}"),
            );
        }

        if let Err(e) = tx.commit().await {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Commit failed: {e}"),
            );
        }

        return (
            StatusCode::OK,
            Json(ApiSuccess {
                data: serde_json::json!({
                    "reopen_request_id": reopen_id,
                    "incident_id": incident_id,
                    "decision": "approved",
                    "incident_status": "under_review",
                    "cycle": new_cycle,
                    "revision": next_revision
                }),
                meta: ok_meta(corr),
            }),
        )
            .into_response();
    }

    // decision == "rejected"
    if let Err(e) =
        sqlx::query(r#"UPDATE app.incidents SET revision = $1, updated_at = now() WHERE id = $2"#)
            .bind(next_revision)
            .bind(incident_id)
            .execute(&mut *tx)
            .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to bump revision: {e}"),
        );
    }

    let remaining_pending: i64 = sqlx::query_scalar(
        r#"
        SELECT count(*)::bigint
        FROM app.reopen_requests
        WHERE incident_id = $1 AND status = 'pending'
        "#,
    )
    .bind(incident_id)
    .fetch_one(&mut *tx)
    .await
    .unwrap_or(0);

    if remaining_pending == 0 && inc.assignment_purpose == "reopen_review" {
        let _ = sqlx::query(
            r#"
            UPDATE app.assignments
            SET released_at = now(), release_reason = 'reopen_rejected'
            WHERE id = $1 AND released_at IS NULL
            "#,
        )
        .bind(inc.assignment_id)
        .execute(&mut *tx)
        .await;
    }

    if let Err(resp) = insert_audit(
        &mut tx,
        &actor,
        "reopen.rejected",
        "reopen_request",
        reopen_id,
        serde_json::json!({
            "incident_id": incident_id,
            "reason": reason,
        }),
        None,
        corr,
    )
    .await
    {
        return resp;
    }

    if let Err(e) = notify_single_citizen_tx(
        &mut tx,
        &reopen_citizen_id,
        Some(incident_id),
        "reopen_rejected",
        &format!("reopen:{reopen_id}:decision:rejected"),
        serde_json::json!({
            "public_ref": inc.public_ref,
            "reopen_request_id": reopen_id,
            "cycle": inc.cycle,
            "decision": "rejected",
            "reason": reason,
            "title": "Permintaan Reopen Ditolak",
            "message": format!("Permintaan buka kembali Anda pada insiden {} ditolak.", inc.public_ref),
        }),
    )
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to notify reopen rejection: {e}"),
        );
    }

    if let Err(e) = tx.commit().await {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Commit failed: {e}"),
        );
    }

    (
        StatusCode::OK,
        Json(ApiSuccess {
            data: serde_json::json!({
                "reopen_request_id": reopen_id,
                "incident_id": incident_id,
                "decision": "rejected",
                "incident_status": "resolved",
                "cycle": inc.cycle,
                "revision": next_revision
            }),
            meta: ok_meta(corr),
        }),
    )
        .into_response()
}
