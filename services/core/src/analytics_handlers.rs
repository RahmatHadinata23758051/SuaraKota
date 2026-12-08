use std::collections::BTreeMap;

use axum::body::Body;
use axum::extract::Query;
use axum::http::header;
use chrono::{Duration, FixedOffset, Utc};
use laravel::container::Inject;
use laravel::http::{HeaderMap, IntoResponse, Json, Response, StatusCode};
use laravel::routing::Params;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use sqlx::Row;
use uuid::Uuid;

use suarakota_core::domain::analytics::{self, ANALYTICS_CSV_HEADERS, AnalyticsDateRange};
use suarakota_core::domain::dto::{ApiMeta, ApiSuccess};
use suarakota_core::domain::policy::{self, IncidentStatus};
use suarakota_core::priority_engine::fetch_priority_snapshot;

use crate::handlers::{AppState, authenticate, json_error, policy_err_response};

#[derive(Deserialize)]
pub struct AnalyticsQuery {
    pub from: Option<String>,
    pub to: Option<String>,
    pub category: Option<String>,
    pub status: Option<String>,
    pub bbox: Option<String>,
    pub cell_deg: Option<f64>,
}

struct ParsedFilters {
    range: AnalyticsDateRange,
    category: Option<String>,
    status: Option<String>,
    bbox: Option<(f64, f64, f64, f64)>,
    cell_deg: f64,
}

fn parse_analytics_filters(q: &AnalyticsQuery) -> Result<ParsedFilters, Response> {
    let range =
        analytics::parse_analytics_date_range(q.from.as_deref(), q.to.as_deref(), Utc::now())
            .map_err(policy_err_response)?;

    let category = q
        .category
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let status = match q.status.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => match IncidentStatus::parse(raw) {
            Some(st) => Some(st.as_str().to_string()),
            None => {
                return Err(json_error(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "INVALID_STATUS",
                    "Unknown incident status filter",
                ));
            }
        },
        None => None,
    };

    let bbox = match q.bbox.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => Some(policy::parse_bbox(raw).map_err(policy_err_response)?),
        None => None,
    };

    let cell_deg = match q.cell_deg {
        Some(val) if !val.is_finite() => {
            return Err(json_error(
                StatusCode::UNPROCESSABLE_ENTITY,
                "INVALID_CELL_SIZE",
                "cell_deg must be a finite coordinate step",
            ));
        }
        Some(val) => val.clamp(0.001, 0.05),
        None => 0.005,
    };

    Ok(ParsedFilters {
        range,
        category,
        status,
        bbox,
        cell_deg,
    })
}

fn bbox_params(bbox: Option<(f64, f64, f64, f64)>) -> (bool, f64, f64, f64, f64) {
    match bbox {
        Some((min_lng, min_lat, max_lng, max_lat)) => (true, min_lng, min_lat, max_lng, max_lat),
        None => (false, 0.0, 0.0, 0.0, 0.0),
    }
}

fn pseudonymize_operator(operator_id: &str) -> String {
    let digest = hex::encode(Sha256::digest(operator_id.as_bytes()));
    format!("OP-{}", digest[..8].to_uppercase())
}

pub async fn analytics_overview(
    state: Inject<AppState>,
    headers: HeaderMap,
    Query(q): Query<AnalyticsQuery>,
) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };
    if let Err(resp) = policy::require_staff_mfa(&actor).map_err(policy_err_response) {
        return resp;
    }
    let f = match parse_analytics_filters(&q) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let (has_bbox, min_lng, min_lat, max_lng, max_lat) = bbox_params(f.bbox);
    let from_iso = f.range.from_utc.to_rfc3339();
    let to_iso = f.range.to_utc.to_rfc3339();

    let inc_stats = sqlx::query(
        r#"
        SELECT
            count(*)::bigint AS incidents_created,
            count(*) FILTER (WHERE i.status <> 'rejected')::bigint AS resolution_denominator,
            count(*) FILTER (WHERE i.status = 'resolved')::bigint AS resolved_count
        FROM app.incidents i
        INNER JOIN app.categories c ON c.id = i.category_id
        WHERE i.created_at >= $1::timestamptz
          AND i.created_at < $2::timestamptz
          AND ($3::text IS NULL OR c.code = $3)
          AND ($4::text IS NULL OR i.status = $4)
          AND ($5 = false OR ST_Intersects(i.location::geometry, ST_MakeEnvelope($6, $7, $8, $9, 4326)))
        "#,
    )
    .bind(&from_iso)
    .bind(&to_iso)
    .bind(f.category.as_deref())
    .bind(f.status.as_deref())
    .bind(has_bbox)
    .bind(min_lng)
    .bind(min_lat)
    .bind(max_lng)
    .bind(max_lat)
    .fetch_one(&state.pool)
    .await;

    let (incidents_created, res_denom, res_count) = match inc_stats {
        Ok(r) => (
            r.get::<i64, _>("incidents_created"),
            r.get::<i64, _>("resolution_denominator"),
            r.get::<i64, _>("resolved_count"),
        ),
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Overview incident stats failed: {e}"),
            );
        }
    };

    let rep_stats = sqlx::query(
        r#"
        SELECT
            count(*)::bigint AS total,
            count(*) FILTER (WHERE r.review_state = 'pending')::bigint AS pending,
            count(*) FILTER (WHERE r.review_state = 'accepted')::bigint AS accepted,
            count(*) FILTER (WHERE r.review_state = 'rejected')::bigint AS rejected
        FROM app.reports r
        INNER JOIN app.categories c ON c.id = r.category_id
        INNER JOIN app.incidents i ON i.id = r.incident_id
        WHERE r.created_at >= $1::timestamptz
          AND r.created_at < $2::timestamptz
          AND ($3::text IS NULL OR c.code = $3)
          AND ($4::text IS NULL OR i.status = $4)
          AND ($5 = false OR ST_Intersects(r.location::geometry, ST_MakeEnvelope($6, $7, $8, $9, 4326)))
        "#,
    )
    .bind(&from_iso)
    .bind(&to_iso)
    .bind(f.category.as_deref())
    .bind(f.status.as_deref())
    .bind(has_bbox)
    .bind(min_lng)
    .bind(min_lat)
    .bind(max_lng)
    .bind(max_lat)
    .fetch_one(&state.pool)
    .await;

    let (rep_total, rep_pending, rep_accepted, rep_rejected) = match rep_stats {
        Ok(r) => (
            r.get::<i64, _>("total"),
            r.get::<i64, _>("pending"),
            r.get::<i64, _>("accepted"),
            r.get::<i64, _>("rejected"),
        ),
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Overview report stats failed: {e}"),
            );
        }
    };

    let backlog_rows = sqlx::query(
        r#"
        SELECT
            i.status,
            count(*)::bigint AS cnt,
            count(*) FILTER (
                WHERE NOT EXISTS (
                    SELECT 1 FROM app.assignments a
                    WHERE a.incident_id = i.id AND a.released_at IS NULL
                )
            )::bigint AS unassigned_cnt
        FROM app.incidents i
        INNER JOIN app.categories c ON c.id = i.category_id
        WHERE i.status NOT IN ('resolved', 'rejected')
          AND ($1::text IS NULL OR c.code = $1)
          AND ($2::text IS NULL OR i.status = $2)
          AND ($3 = false OR ST_Intersects(i.location::geometry, ST_MakeEnvelope($4, $5, $6, $7, 4326)))
        GROUP BY i.status
        "#,
    )
    .bind(f.category.as_deref())
    .bind(f.status.as_deref())
    .bind(has_bbox)
    .bind(min_lng)
    .bind(min_lat)
    .bind(max_lng)
    .bind(max_lat)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let mut backlog_by_status: BTreeMap<String, i64> = BTreeMap::new();
    let mut backlog_total = 0_i64;
    let mut backlog_unassigned = 0_i64;
    for row in backlog_rows {
        let st: String = row.get("status");
        let cnt: i64 = row.get("cnt");
        let unass: i64 = row.get("unassigned_cnt");
        backlog_total += cnt;
        backlog_unassigned += unass;
        backlog_by_status.insert(st, cnt);
    }

    let ttv_rows = sqlx::query(
        r#"
        SELECT
            EXTRACT(EPOCH FROM (i.verified_at - i.created_at))::double precision / 3600.0 AS hours
        FROM app.incidents i
        INNER JOIN app.categories c ON c.id = i.category_id
        WHERE i.created_at >= $1::timestamptz
          AND i.created_at < $2::timestamptz
          AND i.verified_at IS NOT NULL
          AND ($3::text IS NULL OR c.code = $3)
          AND ($4::text IS NULL OR i.status = $4)
          AND ($5 = false OR ST_Intersects(i.location::geometry, ST_MakeEnvelope($6, $7, $8, $9, 4326)))
        "#,
    )
    .bind(&from_iso)
    .bind(&to_iso)
    .bind(f.category.as_deref())
    .bind(f.status.as_deref())
    .bind(has_bbox)
    .bind(min_lng)
    .bind(min_lat)
    .bind(max_lng)
    .bind(max_lat)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let ttv_hours: Vec<f64> = ttv_rows.into_iter().map(|r| r.get("hours")).collect();
    let ttv_stats = analytics::compute_duration_stats(ttv_hours);

    let ttr_rows = sqlx::query(
        r#"
        SELECT
            se.cycle,
            EXTRACT(EPOCH FROM (
                se.occurred_at - COALESCE(
                    (
                        SELECT min(se_open.occurred_at)
                        FROM app.status_events se_open
                        WHERE se_open.incident_id = se.incident_id
                          AND se_open.cycle = se.cycle
                          AND (se_open.from_status = 'resolved' OR se_open.to_status = 'submitted')
                    ),
                    i.created_at
                )
            ))::double precision / 3600.0 AS hours
        FROM app.status_events se
        INNER JOIN app.incidents i ON i.id = se.incident_id
        INNER JOIN app.categories c ON c.id = i.category_id
        WHERE se.to_status = 'resolved'
          AND se.occurred_at >= $1::timestamptz
          AND se.occurred_at < $2::timestamptz
          AND ($3::text IS NULL OR c.code = $3)
          AND ($4::text IS NULL OR i.status = $4)
          AND ($5 = false OR ST_Intersects(i.location::geometry, ST_MakeEnvelope($6, $7, $8, $9, 4326)))
        "#,
    )
    .bind(&from_iso)
    .bind(&to_iso)
    .bind(f.category.as_deref())
    .bind(f.status.as_deref())
    .bind(has_bbox)
    .bind(min_lng)
    .bind(min_lat)
    .bind(max_lng)
    .bind(max_lat)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let mut ttr_hours: Vec<f64> = Vec::with_capacity(ttr_rows.len());
    let mut cycle1_cnt = 0_i64;
    let mut reopen_cycle_cnt = 0_i64;
    for r in ttr_rows {
        let cycle: i32 = r.get("cycle");
        let h: f64 = r.get("hours");
        if cycle <= 1 {
            cycle1_cnt += 1;
        } else {
            reopen_cycle_cnt += 1;
        }
        ttr_hours.push(h);
    }
    let ttr_stats = analytics::compute_duration_stats(ttr_hours);

    let reopen_row = sqlx::query(
        r#"
        SELECT
            count(*)::bigint AS total_requests,
            count(*) FILTER (WHERE rr.status = 'pending')::bigint AS pending,
            count(*) FILTER (WHERE rr.status = 'approved')::bigint AS approved,
            count(*) FILTER (WHERE rr.status = 'rejected')::bigint AS rejected,
            (
                SELECT count(DISTINCT i2.id)::bigint
                FROM app.incidents i2
                INNER JOIN app.categories c2 ON c2.id = i2.category_id
                WHERE i2.cycle > 1
                  AND i2.created_at >= $1::timestamptz
                  AND i2.created_at < $2::timestamptz
                  AND ($3::text IS NULL OR c2.code = $3)
                  AND ($4::text IS NULL OR i2.status = $4)
                  AND ($5 = false OR ST_Intersects(i2.location::geometry, ST_MakeEnvelope($6, $7, $8, $9, 4326)))
            ) AS incidents_with_reopen_cycles
        FROM app.reopen_requests rr
        INNER JOIN app.incidents i ON i.id = rr.incident_id
        INNER JOIN app.categories c ON c.id = i.category_id
        WHERE rr.created_at >= $1::timestamptz
          AND rr.created_at < $2::timestamptz
          AND ($3::text IS NULL OR c.code = $3)
          AND ($4::text IS NULL OR i.status = $4)
          AND ($5 = false OR ST_Intersects(i.location::geometry, ST_MakeEnvelope($6, $7, $8, $9, 4326)))
        "#,
    )
    .bind(&from_iso)
    .bind(&to_iso)
    .bind(f.category.as_deref())
    .bind(f.status.as_deref())
    .bind(has_bbox)
    .bind(min_lng)
    .bind(min_lat)
    .bind(max_lng)
    .bind(max_lat)
    .fetch_one(&state.pool)
    .await;

    let reopen_summary = match reopen_row {
        Ok(r) => serde_json::json!({
            "total_requests": r.get::<i64, _>("total_requests"),
            "pending": r.get::<i64, _>("pending"),
            "approved": r.get::<i64, _>("approved"),
            "rejected": r.get::<i64, _>("rejected"),
            "incidents_with_reopen_cycles": r.get::<i64, _>("incidents_with_reopen_cycles"),
        }),
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Overview reopen stats failed: {e}"),
            );
        }
    };

    let resolution_rate = analytics::compute_resolution_rate(res_count, res_denom);
    let cutoff_utc = f.range.to_utc.format("%Y-%m-%dT%H:%M:%SZ").to_string();

    (
        StatusCode::OK,
        Json(ApiSuccess {
            data: serde_json::json!({
                "cohort": {
                    "from_utc": f.range.from_utc.format("%Y-%m-%dT%H:%M:%SZ").to_string(),
                    "to_utc": cutoff_utc,
                    "from_label": f.range.from_label,
                    "to_label": f.range.to_label,
                    "timezone": "Asia/Jakarta",
                    "category": f.category,
                    "status": f.status,
                    "bbox": f.bbox.map(|b| vec![b.0, b.1, b.2, b.3]),
                },
                "incidents_created": incidents_created,
                "reports_received": {
                    "total": rep_total,
                    "pending": rep_pending,
                    "accepted": rep_accepted,
                    "rejected": rep_rejected,
                },
                "open_backlog": {
                    "total": backlog_total,
                    "unassigned": backlog_unassigned,
                    "by_status": backlog_by_status,
                },
                "resolution": {
                    "resolved_count": res_count,
                    "denominator": res_denom,
                    "resolution_rate": resolution_rate,
                    "cutoff_utc": cutoff_utc,
                },
                "time_to_verify": {
                    "sample_size": ttv_stats.sample_size,
                    "coverage_total": incidents_created,
                    "median_hours": ttv_stats.median_hours,
                    "p90_hours": ttv_stats.p90_hours,
                },
                "time_to_resolve": {
                    "sample_size": ttr_stats.sample_size,
                    "cycle_1_sample_size": cycle1_cnt,
                    "reopen_cycle_sample_size": reopen_cycle_cnt,
                    "median_hours": ttr_stats.median_hours,
                    "p90_hours": ttr_stats.p90_hours,
                },
                "reopen_summary": reopen_summary,
                // Legacy aliases preserved for backward compatibility
                "incidents_total": incidents_created,
                "reports_total": rep_total,
            }),
            meta: ApiMeta {
                request_id: Uuid::new_v4().to_string(),
            },
        }),
    )
        .into_response()
}

pub async fn analytics_timeseries(
    state: Inject<AppState>,
    headers: HeaderMap,
    Query(q): Query<AnalyticsQuery>,
) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };
    if let Err(resp) = policy::require_staff_mfa(&actor).map_err(policy_err_response) {
        return resp;
    }
    let f = match parse_analytics_filters(&q) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let (has_bbox, min_lng, min_lat, max_lng, max_lat) = bbox_params(f.bbox);
    let from_iso = f.range.from_utc.to_rfc3339();
    let to_iso = f.range.to_utc.to_rfc3339();

    let inc_daily = sqlx::query(
        r#"
        SELECT
            to_char((i.created_at AT TIME ZONE 'Asia/Jakarta')::date, 'YYYY-MM-DD') AS bucket,
            count(*)::bigint AS incidents_created,
            count(*) FILTER (WHERE i.verified_at IS NOT NULL)::bigint AS incidents_verified,
            count(*) FILTER (WHERE i.status = 'resolved')::bigint AS incidents_resolved
        FROM app.incidents i
        INNER JOIN app.categories c ON c.id = i.category_id
        WHERE i.created_at >= $1::timestamptz
          AND i.created_at < $2::timestamptz
          AND ($3::text IS NULL OR c.code = $3)
          AND ($4::text IS NULL OR i.status = $4)
          AND ($5 = false OR ST_Intersects(i.location::geometry, ST_MakeEnvelope($6, $7, $8, $9, 4326)))
        GROUP BY bucket
        "#,
    )
    .bind(&from_iso)
    .bind(&to_iso)
    .bind(f.category.as_deref())
    .bind(f.status.as_deref())
    .bind(has_bbox)
    .bind(min_lng)
    .bind(min_lat)
    .bind(max_lng)
    .bind(max_lat)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let rep_daily = sqlx::query(
        r#"
        SELECT
            to_char((r.created_at AT TIME ZONE 'Asia/Jakarta')::date, 'YYYY-MM-DD') AS bucket,
            count(*)::bigint AS reports_received
        FROM app.reports r
        INNER JOIN app.categories c ON c.id = r.category_id
        INNER JOIN app.incidents i ON i.id = r.incident_id
        WHERE r.created_at >= $1::timestamptz
          AND r.created_at < $2::timestamptz
          AND ($3::text IS NULL OR c.code = $3)
          AND ($4::text IS NULL OR i.status = $4)
          AND ($5 = false OR ST_Intersects(r.location::geometry, ST_MakeEnvelope($6, $7, $8, $9, 4326)))
        GROUP BY bucket
        "#,
    )
    .bind(&from_iso)
    .bind(&to_iso)
    .bind(f.category.as_deref())
    .bind(f.status.as_deref())
    .bind(has_bbox)
    .bind(min_lng)
    .bind(min_lat)
    .bind(max_lng)
    .bind(max_lat)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    #[derive(Default)]
    struct BucketAgg {
        incidents_created: i64,
        reports_received: i64,
        incidents_verified: i64,
        incidents_resolved: i64,
    }

    let mut map: BTreeMap<String, BucketAgg> = BTreeMap::new();
    let jkt = FixedOffset::east_opt(7 * 3600).expect("UTC+7");
    let start_date = f.range.from_utc.with_timezone(&jkt).date_naive();
    let end_excl_jkt = (f.range.to_utc - Duration::seconds(1))
        .with_timezone(&jkt)
        .date_naive();
    let mut cur = start_date;
    while cur <= end_excl_jkt {
        map.insert(cur.format("%Y-%m-%d").to_string(), BucketAgg::default());
        match cur.succ_opt() {
            Some(next) => cur = next,
            None => break,
        }
    }

    for r in inc_daily {
        let bucket: String = r.get("bucket");
        let entry = map.entry(bucket).or_default();
        entry.incidents_created = r.get("incidents_created");
        entry.incidents_verified = r.get("incidents_verified");
        entry.incidents_resolved = r.get("incidents_resolved");
    }
    for r in rep_daily {
        let bucket: String = r.get("bucket");
        let entry = map.entry(bucket).or_default();
        entry.reports_received = r.get("reports_received");
    }

    let series: Vec<serde_json::Value> = map
        .into_iter()
        .map(|(date, agg)| {
            serde_json::json!({
                "date": date,
                "incidents_created": agg.incidents_created,
                "reports_received": agg.reports_received,
                "incidents_verified": agg.incidents_verified,
                "incidents_resolved": agg.incidents_resolved,
            })
        })
        .collect();

    (
        StatusCode::OK,
        Json(ApiSuccess {
            data: serde_json::json!({
                "timezone": "Asia/Jakarta",
                "series": series,
            }),
            meta: ApiMeta {
                request_id: Uuid::new_v4().to_string(),
            },
        }),
    )
        .into_response()
}

pub async fn analytics_categories(
    state: Inject<AppState>,
    headers: HeaderMap,
    Query(q): Query<AnalyticsQuery>,
) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };
    if let Err(resp) = policy::require_staff_mfa(&actor).map_err(policy_err_response) {
        return resp;
    }
    let f = match parse_analytics_filters(&q) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let (has_bbox, min_lng, min_lat, max_lng, max_lat) = bbox_params(f.bbox);
    let from_iso = f.range.from_utc.to_rfc3339();
    let to_iso = f.range.to_utc.to_rfc3339();

    let cats = sqlx::query(
        r#"
        SELECT code, label, ai_enabled
        FROM app.categories
        WHERE enabled = true AND ($1::text IS NULL OR code = $1)
        ORDER BY code ASC
        "#,
    )
    .bind(f.category.as_deref())
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let status_rows = sqlx::query(
        r#"
        SELECT c.code AS category, i.status, count(*)::bigint AS cnt
        FROM app.incidents i
        INNER JOIN app.categories c ON c.id = i.category_id
        WHERE i.created_at >= $1::timestamptz
          AND i.created_at < $2::timestamptz
          AND ($3::text IS NULL OR c.code = $3)
          AND ($4::text IS NULL OR i.status = $4)
          AND ($5 = false OR ST_Intersects(i.location::geometry, ST_MakeEnvelope($6, $7, $8, $9, 4326)))
        GROUP BY c.code, i.status
        "#,
    )
    .bind(&from_iso)
    .bind(&to_iso)
    .bind(f.category.as_deref())
    .bind(f.status.as_deref())
    .bind(has_bbox)
    .bind(min_lng)
    .bind(min_lat)
    .bind(max_lng)
    .bind(max_lat)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let backlog_rows = sqlx::query(
        r#"
        SELECT c.code AS category, count(*)::bigint AS open_backlog
        FROM app.incidents i
        INNER JOIN app.categories c ON c.id = i.category_id
        WHERE i.status NOT IN ('resolved', 'rejected')
          AND ($1::text IS NULL OR c.code = $1)
          AND ($2::text IS NULL OR i.status = $2)
          AND ($3 = false OR ST_Intersects(i.location::geometry, ST_MakeEnvelope($4, $5, $6, $7, 4326)))
        GROUP BY c.code
        "#,
    )
    .bind(f.category.as_deref())
    .bind(f.status.as_deref())
    .bind(has_bbox)
    .bind(min_lng)
    .bind(min_lat)
    .bind(max_lng)
    .bind(max_lat)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let report_rows = sqlx::query(
        r#"
        SELECT c.code AS category, count(*)::bigint AS reports_received
        FROM app.reports r
        INNER JOIN app.categories c ON c.id = r.category_id
        INNER JOIN app.incidents i ON i.id = r.incident_id
        WHERE r.created_at >= $1::timestamptz
          AND r.created_at < $2::timestamptz
          AND ($3::text IS NULL OR c.code = $3)
          AND ($4::text IS NULL OR i.status = $4)
          AND ($5 = false OR ST_Intersects(r.location::geometry, ST_MakeEnvelope($6, $7, $8, $9, 4326)))
        GROUP BY c.code
        "#,
    )
    .bind(&from_iso)
    .bind(&to_iso)
    .bind(f.category.as_deref())
    .bind(f.status.as_deref())
    .bind(has_bbox)
    .bind(min_lng)
    .bind(min_lat)
    .bind(max_lng)
    .bind(max_lat)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let mut status_by_cat: BTreeMap<String, BTreeMap<String, i64>> = BTreeMap::new();
    for r in status_rows {
        let cat: String = r.get("category");
        let st: String = r.get("status");
        let cnt: i64 = r.get("cnt");
        status_by_cat.entry(cat).or_default().insert(st, cnt);
    }

    let mut backlog_by_cat: BTreeMap<String, i64> = BTreeMap::new();
    for r in backlog_rows {
        backlog_by_cat.insert(r.get("category"), r.get("open_backlog"));
    }

    let mut reports_by_cat: BTreeMap<String, i64> = BTreeMap::new();
    for r in report_rows {
        reports_by_cat.insert(r.get("category"), r.get("reports_received"));
    }

    let items: Vec<serde_json::Value> = cats
        .into_iter()
        .map(|c| {
            let code: String = c.get("code");
            let by_status = status_by_cat.remove(&code).unwrap_or_default();
            let total: i64 = by_status.values().sum();
            let rejected = *by_status.get("rejected").unwrap_or(&0);
            let resolved = *by_status.get("resolved").unwrap_or(&0);
            let denom = (total - rejected).max(0);
            serde_json::json!({
                "category": code,
                "label": c.get::<String, _>("label"),
                "ai_enabled": c.get::<bool, _>("ai_enabled"),
                "incidents_created": total,
                "reports_received": reports_by_cat.get(&code).copied().unwrap_or(0),
                "open_backlog": backlog_by_cat.get(&code).copied().unwrap_or(0),
                "resolved_count": resolved,
                "resolution_denominator": denom,
                "resolution_rate": analytics::compute_resolution_rate(resolved, denom),
                "by_status": by_status,
            })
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

pub async fn analytics_geospatial(
    state: Inject<AppState>,
    headers: HeaderMap,
    Query(q): Query<AnalyticsQuery>,
) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };
    if let Err(resp) = policy::require_staff_mfa(&actor).map_err(policy_err_response) {
        return resp;
    }
    let f = match parse_analytics_filters(&q) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let (has_bbox, min_lng, min_lat, max_lng, max_lat) = bbox_params(f.bbox);
    let from_iso = f.range.from_utc.to_rfc3339();
    let to_iso = f.range.to_utc.to_rfc3339();

    let cell_rows = sqlx::query(
        r#"
        SELECT
            FLOOR(ST_Y(i.location::geometry) / $10) * $10 AS cell_lat,
            FLOOR(ST_X(i.location::geometry) / $10) * $10 AS cell_lng,
            count(*)::bigint AS incident_count,
            count(*) FILTER (WHERE i.status NOT IN ('resolved', 'rejected'))::bigint AS open_count,
            count(*) FILTER (WHERE i.status = 'resolved')::bigint AS resolved_count
        FROM app.incidents i
        INNER JOIN app.categories c ON c.id = i.category_id
        WHERE i.created_at >= $1::timestamptz
          AND i.created_at < $2::timestamptz
          AND ($3::text IS NULL OR c.code = $3)
          AND ($4::text IS NULL OR i.status = $4)
          AND ($5 = false OR ST_Intersects(i.location::geometry, ST_MakeEnvelope($6, $7, $8, $9, 4326)))
        GROUP BY cell_lat, cell_lng
        ORDER BY incident_count DESC, cell_lat ASC, cell_lng ASC
        LIMIT 200
        "#,
    )
    .bind(&from_iso)
    .bind(&to_iso)
    .bind(f.category.as_deref())
    .bind(f.status.as_deref())
    .bind(has_bbox)
    .bind(min_lng)
    .bind(min_lat)
    .bind(max_lng)
    .bind(max_lat)
    .bind(f.cell_deg)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let cells: Vec<serde_json::Value> = cell_rows
        .into_iter()
        .map(|r| {
            let cell_lat: f64 = r.get("cell_lat");
            let cell_lng: f64 = r.get("cell_lng");
            serde_json::json!({
                "min_lat": (cell_lat * 1_000_000.0).round() / 1_000_000.0,
                "min_lng": (cell_lng * 1_000_000.0).round() / 1_000_000.0,
                "max_lat": ((cell_lat + f.cell_deg) * 1_000_000.0).round() / 1_000_000.0,
                "max_lng": ((cell_lng + f.cell_deg) * 1_000_000.0).round() / 1_000_000.0,
                "center_lat": ((cell_lat + f.cell_deg * 0.5) * 1_000_000.0).round() / 1_000_000.0,
                "center_lng": ((cell_lng + f.cell_deg * 0.5) * 1_000_000.0).round() / 1_000_000.0,
                "incident_count": r.get::<i64, _>("incident_count"),
                "open_count": r.get::<i64, _>("open_count"),
                "resolved_count": r.get::<i64, _>("resolved_count"),
            })
        })
        .collect();

    // Only published safe locations are emitted as individual points
    let point_rows = sqlx::query(
        r#"
        SELECT
            i.id,
            i.public_ref,
            c.code AS category,
            COALESCE(i.public_title, c.label) AS title,
            i.status,
            ST_Y(COALESCE(i.public_location, i.location)::geometry) AS lat,
            ST_X(COALESCE(i.public_location, i.location)::geometry) AS lng
        FROM app.incidents i
        INNER JOIN app.categories c ON c.id = i.category_id
        WHERE i.visibility = 'published'
          AND i.created_at >= $1::timestamptz
          AND i.created_at < $2::timestamptz
          AND ($3::text IS NULL OR c.code = $3)
          AND ($4::text IS NULL OR i.status = $4)
          AND ($5 = false OR ST_Intersects(COALESCE(i.public_location, i.location)::geometry, ST_MakeEnvelope($6, $7, $8, $9, 4326)))
        ORDER BY i.created_at DESC
        LIMIT 200
        "#,
    )
    .bind(&from_iso)
    .bind(&to_iso)
    .bind(f.category.as_deref())
    .bind(f.status.as_deref())
    .bind(has_bbox)
    .bind(min_lng)
    .bind(min_lat)
    .bind(max_lng)
    .bind(max_lat)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let published_points: Vec<serde_json::Value> = point_rows
        .into_iter()
        .map(|r| {
            serde_json::json!({
                "id": r.get::<Uuid, _>("id"),
                "public_ref": r.get::<String, _>("public_ref"),
                "category": r.get::<String, _>("category"),
                "title": r.get::<String, _>("title"),
                "status": r.get::<String, _>("status"),
                "lat": r.get::<f64, _>("lat"),
                "lng": r.get::<f64, _>("lng"),
            })
        })
        .collect();

    (
        StatusCode::OK,
        Json(ApiSuccess {
            data: serde_json::json!({
                "cell_deg": f.cell_deg,
                "cells": cells,
                "published_points": published_points,
            }),
            meta: ApiMeta {
                request_id: Uuid::new_v4().to_string(),
            },
        }),
    )
        .into_response()
}

pub async fn analytics_operators(
    state: Inject<AppState>,
    headers: HeaderMap,
    Query(q): Query<AnalyticsQuery>,
) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };
    if let Err(resp) = policy::require_staff_mfa(&actor).map_err(policy_err_response) {
        return resp;
    }
    let f = match parse_analytics_filters(&q) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let (has_bbox, min_lng, min_lat, max_lng, max_lat) = bbox_params(f.bbox);
    let from_iso = f.range.from_utc.to_rfc3339();
    let to_iso = f.range.to_utc.to_rfc3339();

    let rows = sqlx::query(
        r#"
        SELECT
            a.operator_id,
            a.released_at IS NULL AS is_active,
            a.release_reason,
            i.status AS incident_status,
            CASE
                WHEN a.released_at IS NOT NULL THEN EXTRACT(EPOCH FROM (a.released_at - a.claimed_at))::double precision / 3600.0
                WHEN i.resolved_at IS NOT NULL AND i.resolved_at >= a.claimed_at THEN EXTRACT(EPOCH FROM (i.resolved_at - a.claimed_at))::double precision / 3600.0
                ELSE NULL
            END AS handling_hours
        FROM app.assignments a
        INNER JOIN app.incidents i ON i.id = a.incident_id
        INNER JOIN app.categories c ON c.id = i.category_id
        WHERE a.claimed_at >= $1::timestamptz
          AND a.claimed_at < $2::timestamptz
          AND ($3::text IS NULL OR c.code = $3)
          AND ($4::text IS NULL OR i.status = $4)
          AND ($5 = false OR ST_Intersects(i.location::geometry, ST_MakeEnvelope($6, $7, $8, $9, 4326)))
        "#,
    )
    .bind(&from_iso)
    .bind(&to_iso)
    .bind(f.category.as_deref())
    .bind(f.status.as_deref())
    .bind(has_bbox)
    .bind(min_lng)
    .bind(min_lat)
    .bind(max_lng)
    .bind(max_lat)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    #[derive(Default)]
    struct OpAgg {
        active: i64,
        completed: i64,
        released: i64,
        total: i64,
        durations: Vec<f64>,
    }

    let mut by_op: BTreeMap<String, OpAgg> = BTreeMap::new();
    for r in rows {
        let raw_op: String = r.get("operator_id");
        let pseudo = pseudonymize_operator(&raw_op);
        let entry = by_op.entry(pseudo).or_default();
        entry.total += 1;

        let is_active: bool = r.get("is_active");
        let inc_status: String = r.get("incident_status");
        if is_active {
            entry.active += 1;
        } else if inc_status == "resolved" {
            entry.completed += 1;
        } else {
            entry.released += 1;
        }
        if let Some(h) = r.get::<Option<f64>, _>("handling_hours") {
            entry.durations.push(h);
        }
    }

    let items: Vec<serde_json::Value> = by_op
        .into_iter()
        .map(|(operator_ref, agg)| {
            let stats = analytics::compute_duration_stats(agg.durations);
            serde_json::json!({
                "operator_ref": operator_ref,
                "active_assignments": agg.active,
                "completed_assignments": agg.completed,
                "released_assignments": agg.released,
                "total_assignments": agg.total,
                "duration_sample_size": stats.sample_size,
                "median_handling_hours": stats.median_hours,
                "p90_handling_hours": stats.p90_hours,
            })
        })
        .collect();

    (
        StatusCode::OK,
        Json(ApiSuccess {
            data: serde_json::json!({
                "operators": items,
                "caveat": "Metrik beban kerja operator dihitung dari penugasan internal (bukan jumlah laporan warga) dan tidak disetarakan lintas kompleksitas kasus.",
            }),
            meta: ApiMeta {
                request_id: Uuid::new_v4().to_string(),
            },
        }),
    )
        .into_response()
}

pub async fn analytics_incident_detail(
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
            i.status,
            i.visibility,
            i.cycle,
            i.public_title,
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
                format!("Analytics incident query failed: {e}"),
            );
        }
    };

    let priority_breakdown = fetch_priority_snapshot(&state.pool, incident_id)
        .await
        .ok()
        .flatten()
        .map(|s| s.breakdown);

    let rep_counts = sqlx::query(
        r#"
        SELECT
            count(*)::bigint AS total,
            count(*) FILTER (WHERE review_state = 'pending')::bigint AS pending,
            count(*) FILTER (WHERE review_state = 'accepted')::bigint AS accepted,
            count(*) FILTER (WHERE review_state = 'rejected')::bigint AS rejected
        FROM app.reports
        WHERE incident_id = $1
        "#,
    )
    .bind(incident_id)
    .fetch_one(&state.pool)
    .await;

    let rep_summary = match rep_counts {
        Ok(r) => serde_json::json!({
            "total": r.get::<i64, _>("total"),
            "pending": r.get::<i64, _>("pending"),
            "accepted": r.get::<i64, _>("accepted"),
            "rejected": r.get::<i64, _>("rejected"),
        }),
        Err(_) => serde_json::json!({ "total": 0, "pending": 0, "accepted": 0, "rejected": 0 }),
    };

    let asm_summary = sqlx::query(
        r#"
        SELECT
            count(*)::bigint AS total_assessments,
            count(*) FILTER (WHERE a.status = 'succeeded')::bigint AS succeeded_count,
            count(*) FILTER (WHERE a.status = 'unable_to_assess')::bigint AS unable_count,
            max(a.visual_score) AS max_visual_score,
            (
                SELECT a2.model_version
                FROM app.assessments a2
                INNER JOIN app.reports r2 ON r2.id = a2.report_id
                WHERE r2.incident_id = $1
                ORDER BY a2.created_at DESC
                LIMIT 1
            ) AS latest_model_version
        FROM app.assessments a
        INNER JOIN app.reports r ON r.id = a.report_id
        WHERE r.incident_id = $1
        "#,
    )
    .bind(incident_id)
    .fetch_one(&state.pool)
    .await;

    let severity_summary = match asm_summary {
        Ok(r) => serde_json::json!({
            "assessment_count": r.get::<i64, _>("total_assessments"),
            "succeeded_count": r.get::<i64, _>("succeeded_count"),
            "unable_to_assess_count": r.get::<i64, _>("unable_count"),
            "max_visual_score": r.get::<Option<f64>, _>("max_visual_score"),
            "latest_model_version": r.get::<Option<String>, _>("latest_model_version"),
        }),
        Err(_) => serde_json::json!({}),
    };

    let reopen_counts = sqlx::query(
        r#"
        SELECT
            count(*)::bigint AS total,
            count(*) FILTER (WHERE status = 'pending')::bigint AS pending,
            count(*) FILTER (WHERE status = 'approved')::bigint AS approved,
            count(*) FILTER (WHERE status = 'rejected')::bigint AS rejected
        FROM app.reopen_requests
        WHERE incident_id = $1
        "#,
    )
    .bind(incident_id)
    .fetch_one(&state.pool)
    .await;

    let reopen_summary = match reopen_counts {
        Ok(r) => serde_json::json!({
            "total": r.get::<i64, _>("total"),
            "pending": r.get::<i64, _>("pending"),
            "approved": r.get::<i64, _>("approved"),
            "rejected": r.get::<i64, _>("rejected"),
        }),
        Err(_) => serde_json::json!({ "total": 0, "pending": 0, "approved": 0, "rejected": 0 }),
    };

    let timeline_rows = sqlx::query(
        r#"
        SELECT cycle, from_status, to_status,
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

    let status_timeline: Vec<serde_json::Value> = timeline_rows
        .into_iter()
        .map(|r| {
            serde_json::json!({
                "cycle": r.get::<i32, _>("cycle"),
                "from_status": r.get::<Option<String>, _>("from_status"),
                "to_status": r.get::<String, _>("to_status"),
                "occurred_at": r.get::<String, _>("occurred_at"),
            })
        })
        .collect();

    let visibility: String = inc.get("visibility");
    let raw_title: Option<String> = inc.get("public_title");
    let safe_title = if visibility == "published" {
        raw_title
    } else {
        None
    };

    (
        StatusCode::OK,
        Json(ApiSuccess {
            data: serde_json::json!({
                "id": inc.get::<Uuid, _>("id"),
                "public_ref": inc.get::<String, _>("public_ref"),
                "category": inc.get::<String, _>("category"),
                "category_label": inc.get::<String, _>("category_label"),
                "status": inc.get::<String, _>("status"),
                "visibility": visibility,
                "cycle": inc.get::<i32, _>("cycle"),
                "public_title": safe_title,
                "system_priority": inc.get::<Option<f64>, _>("system_priority"),
                "effective_priority": inc.get::<Option<f64>, _>("effective_priority"),
                "manual_override_active": inc.get::<bool, _>("manual_override_active"),
                "critical_flag": inc.get::<bool, _>("critical_flag"),
                "priority_breakdown": priority_breakdown,
                "severity_summary": severity_summary,
                "report_counts": rep_summary,
                "reopen_summary": reopen_summary,
                "status_timeline": status_timeline,
                "created_at": inc.get::<String, _>("created_at"),
                "published_at": inc.get::<Option<String>, _>("published_at"),
                "verified_at": inc.get::<Option<String>, _>("verified_at"),
                "resolved_at": inc.get::<Option<String>, _>("resolved_at"),
            }),
            meta: ApiMeta {
                request_id: Uuid::new_v4().to_string(),
            },
        }),
    )
        .into_response()
}

pub async fn analytics_export_csv(
    state: Inject<AppState>,
    headers: HeaderMap,
    Query(q): Query<AnalyticsQuery>,
) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };
    if let Err(resp) = policy::require_observer_mfa(&actor).map_err(policy_err_response) {
        return resp;
    }
    let f = match parse_analytics_filters(&q) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let (has_bbox, min_lng, min_lat, max_lng, max_lat) = bbox_params(f.bbox);
    let from_iso = f.range.from_utc.to_rfc3339();
    let to_iso = f.range.to_utc.to_rfc3339();

    let rows = sqlx::query(
        r#"
        SELECT
            i.public_ref,
            c.code AS category,
            i.status,
            i.visibility,
            i.cycle,
            to_char(i.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at_utc,
            to_char(i.verified_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS verified_at_utc,
            to_char(i.resolved_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS resolved_at_utc,
            i.system_priority,
            i.effective_priority,
            i.manual_override_active,
            i.critical_flag,
            (
                SELECT count(DISTINCT r2.citizen_id)::bigint
                FROM app.reports r2
                WHERE r2.incident_id = i.id AND r2.cycle = i.cycle AND r2.review_state = 'accepted'
            ) AS community_count,
            (
                SELECT count(*)::bigint
                FROM app.reports r3
                WHERE r3.incident_id = i.id
            ) AS report_count,
            CASE WHEN i.visibility = 'published' THEN COALESCE(i.public_title, '') ELSE '' END AS public_title
        FROM app.incidents i
        INNER JOIN app.categories c ON c.id = i.category_id
        WHERE i.created_at >= $1::timestamptz
          AND i.created_at < $2::timestamptz
          AND ($3::text IS NULL OR c.code = $3)
          AND ($4::text IS NULL OR i.status = $4)
          AND ($5 = false OR ST_Intersects(i.location::geometry, ST_MakeEnvelope($6, $7, $8, $9, 4326)))
        ORDER BY i.created_at DESC, i.id DESC
        LIMIT 5000
        "#,
    )
    .bind(&from_iso)
    .bind(&to_iso)
    .bind(f.category.as_deref())
    .bind(f.status.as_deref())
    .bind(has_bbox)
    .bind(min_lng)
    .bind(min_lat)
    .bind(max_lng)
    .bind(max_lat)
    .fetch_all(&state.pool)
    .await;

    let rows = match rows {
        Ok(r) => r,
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Analytics CSV export query failed: {e}"),
            );
        }
    };

    let mut lines: Vec<String> = Vec::with_capacity(rows.len() + 1);
    let header_cells: Vec<String> = ANALYTICS_CSV_HEADERS
        .iter()
        .map(|h| (*h).to_string())
        .collect();
    lines.push(analytics::format_csv_row(&header_cells));

    for r in &rows {
        let sys_p = r
            .get::<Option<f64>, _>("system_priority")
            .map(|v| format!("{v:.2}"))
            .unwrap_or_default();
        let eff_p = r
            .get::<Option<f64>, _>("effective_priority")
            .map(|v| format!("{v:.2}"))
            .unwrap_or_default();
        let cells = vec![
            r.get::<String, _>("public_ref"),
            r.get::<String, _>("category"),
            r.get::<String, _>("status"),
            r.get::<String, _>("visibility"),
            r.get::<i32, _>("cycle").to_string(),
            r.get::<String, _>("created_at_utc"),
            r.get::<Option<String>, _>("verified_at_utc")
                .unwrap_or_default(),
            r.get::<Option<String>, _>("resolved_at_utc")
                .unwrap_or_default(),
            sys_p,
            eff_p,
            r.get::<bool, _>("manual_override_active").to_string(),
            r.get::<bool, _>("critical_flag").to_string(),
            r.get::<i64, _>("community_count").to_string(),
            r.get::<i64, _>("report_count").to_string(),
            r.get::<String, _>("public_title"),
        ];
        lines.push(analytics::format_csv_row(&cells));
    }

    let corr = Uuid::new_v4();
    if let Err(e) = sqlx::query(
        r#"
        INSERT INTO app.audit_events
            (actor_subject, actor_role, action, entity_type, entity_id, safe_diff, correlation_id)
        VALUES ($1, $2, 'analytics.exported', 'analytics', NULL, $3, $4)
        "#,
    )
    .bind(&actor.subject)
    .bind(&actor.role)
    .bind(serde_json::json!({
        "row_count": rows.len(),
        "from": f.range.from_label,
        "to": f.range.to_label,
        "category": f.category,
        "status": f.status,
    }))
    .bind(corr)
    .execute(&state.pool)
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to audit analytics export: {e}"),
        );
    }

    let csv_body = format!("{}\n", lines.join("\n"));
    Response::from_http(
        axum::http::Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "text/csv; charset=utf-8")
            .header(
                header::CONTENT_DISPOSITION,
                "attachment; filename=\"suarakota-analytics-export.csv\"",
            )
            .header(header::CACHE_CONTROL, "private, no-store")
            .header("X-Request-Id", corr.to_string())
            .body(Body::from(csv_body))
            .unwrap(),
    )
}
