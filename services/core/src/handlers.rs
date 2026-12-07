use std::collections::HashSet;
use std::io::Cursor;

use axum::body::Body;
use axum::extract::{Multipart, Query};
use image::{ImageFormat, ImageReader};
use laravel::container::Inject;
use laravel::http::{HeaderMap, IntoResponse, Json, Response, StatusCode, header};
use laravel::routing::Params;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{PgPool, Row};
use uuid::Uuid;

use suarakota_core::auth::{AuthClient, AuthError, VerifiedActor};
use suarakota_core::config::CoreConfig;
use suarakota_core::domain::policy::{self, PolicyError};
use suarakota_core::s3::S3Client;

#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub auth: AuthClient,
    pub s3: S3Client,
    #[allow(dead_code)]
    pub cfg: CoreConfig,
}

#[derive(Serialize)]
struct ErrorEnvelope<'a> {
    error: ErrorBody<'a>,
}

#[derive(Serialize)]
struct ErrorBody<'a> {
    code: &'a str,
    message: String,
    request_id: String,
}

pub fn json_error(status: StatusCode, code: &str, message: impl Into<String>) -> Response {
    let body = ErrorEnvelope {
        error: ErrorBody {
            code,
            message: message.into(),
            request_id: Uuid::new_v4().to_string(),
        },
    };
    (status, Json(body)).into_response()
}

fn auth_err_response(err: AuthError) -> Response {
    json_error(err.status, err.code, err.message)
}

pub(crate) fn policy_err_response(err: PolicyError) -> Response {
    json_error(err.status, err.code, err.message)
}

pub(crate) async fn authenticate(
    state: &AppState,
    headers: &HeaderMap,
) -> Result<VerifiedActor, Response> {
    let auth_header = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok());
    state
        .auth
        .authenticate_bearer(auth_header)
        .await
        .map_err(auth_err_response)
}

fn require_operator_mfa(actor: &VerifiedActor) -> Result<(), Response> {
    policy::require_operator_mfa(actor).map_err(policy_err_response)
}

pub async fn health_live() -> impl IntoResponse {
    (StatusCode::OK, Json(serde_json::json!({ "status": "ok" })))
}

#[derive(Deserialize)]
pub struct NearbyQuery {
    pub lat: f64,
    pub lng: f64,
    pub category: String,
    pub radius_m: Option<f64>,
}

pub async fn nearby_incidents(state: Inject<AppState>, Query(q): Query<NearbyQuery>) -> Response {
    if !(-90.0..=90.0).contains(&q.lat) || !(-180.0..=180.0).contains(&q.lng) {
        return json_error(
            StatusCode::BAD_REQUEST,
            "INVALID_COORDS",
            "Invalid coordinates",
        );
    }
    let radius = q.radius_m.unwrap_or(15.0).clamp(5.0, 100.0);

    let rows = sqlx::query(
        r#"
        SELECT
            i.public_ref,
            c.code AS category,
            COALESCE(i.public_title, c.label) AS title,
            i.status,
            ST_Y(COALESCE(i.public_location, i.location)::geometry) AS lat,
            ST_X(COALESCE(i.public_location, i.location)::geometry) AS lng,
            ST_Distance(
                COALESCE(i.public_location, i.location),
                ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography
            ) AS distance_m,
            to_char(i.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
        FROM app.incidents i
        INNER JOIN app.categories c ON c.id = i.category_id
        WHERE c.code = $3
          AND i.visibility = 'published'
          AND i.status IN ('verified', 'in_progress')
          AND (
              (i.public_location IS NULL AND ST_DWithin(i.location, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography, $4))
              OR (i.public_location IS NOT NULL AND ST_DWithin(i.public_location, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography, $4))
          )
        ORDER BY distance_m ASC, i.id ASC
        LIMIT 20
        "#,
    )
    .bind(q.lng)
    .bind(q.lat)
    .bind(&q.category)
    .bind(radius)
    .fetch_all(&state.pool)
    .await;

    match rows {
        Ok(list) => {
            let items: Vec<serde_json::Value> = list
                .into_iter()
                .map(|r| {
                    serde_json::json!({
                        "public_ref": r.get::<String, _>("public_ref"),
                        "category": r.get::<String, _>("category"),
                        "title": r.get::<String, _>("title"),
                        "status": r.get::<String, _>("status"),
                        "location": {
                            "lat": r.get::<f64, _>("lat"),
                            "lng": r.get::<f64, _>("lng"),
                        },
                        "distance_m": r.get::<f64, _>("distance_m"),
                        "created_at": r.get::<String, _>("created_at"),
                    })
                })
                .collect();
            (
                StatusCode::OK,
                Json(serde_json::json!({
                    "data": items,
                    "meta": { "request_id": Uuid::new_v4().to_string(), "radius_m": radius }
                })),
            )
                .into_response()
        }
        Err(e) => json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Spatial query failed: {e}"),
        ),
    }
}

fn sniff_allowed_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Some("image/jpeg");
    }
    if bytes.len() >= 8 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n" {
        return Some("image/png");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    None
}

pub async fn stage_media(
    state: Inject<AppState>,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };
    if !actor.email_verified {
        return json_error(
            StatusCode::FORBIDDEN,
            "EMAIL_UNVERIFIED",
            "Verified email required",
        );
    }

    const MAX_BYTES: usize = 10 * 1024 * 1024;
    const MAX_PIXELS: u64 = 20_000_000;

    let mut file_bytes: Option<Vec<u8>> = None;
    while let Ok(Some(field)) = multipart.next_field().await {
        if field.name() == Some("file") {
            match field.bytes().await {
                Ok(b) => {
                    if b.len() > MAX_BYTES {
                        return json_error(
                            StatusCode::PAYLOAD_TOO_LARGE,
                            "FILE_TOO_LARGE",
                            "File exceeds 10 MB limit",
                        );
                    }
                    file_bytes = Some(b.to_vec());
                    break;
                }
                Err(_) => {
                    return json_error(
                        StatusCode::BAD_REQUEST,
                        "INVALID_MULTIPART",
                        "Failed to read uploaded file",
                    );
                }
            }
        }
    }

    let raw_bytes = match file_bytes {
        Some(b) if !b.is_empty() => b,
        _ => {
            return json_error(
                StatusCode::BAD_REQUEST,
                "MISSING_FILE",
                "Multipart field 'file' is required",
            );
        }
    };

    let Some(mime) = sniff_allowed_image_mime(&raw_bytes) else {
        return json_error(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "UNSUPPORTED_MEDIA",
            "Only JPEG, PNG, and WebP images are permitted",
        );
    };

    let dim_reader = match ImageReader::new(Cursor::new(&raw_bytes)).with_guessed_format() {
        Ok(r) => r,
        Err(_) => {
            return json_error(
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
                "UNSUPPORTED_MEDIA",
                "Unrecognized image stream",
            );
        }
    };

    let (pre_w, pre_h) = match dim_reader.into_dimensions() {
        Ok(dims) => dims,
        Err(_) => {
            return json_error(
                StatusCode::UNPROCESSABLE_ENTITY,
                "CORRUPT_IMAGE",
                "Failed to read image dimensions",
            );
        }
    };
    if pre_w == 0 || pre_h == 0 || (pre_w as u64) * (pre_h as u64) > MAX_PIXELS {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "IMAGE_TOO_LARGE",
            "Image exceeds 20 megapixels",
        );
    }

    let reader = match ImageReader::new(Cursor::new(&raw_bytes)).with_guessed_format() {
        Ok(r) => r,
        Err(_) => {
            return json_error(
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
                "UNSUPPORTED_MEDIA",
                "Unrecognized image stream",
            );
        }
    };

    let decoded = match reader.decode() {
        Ok(img) => img,
        Err(_) => {
            return json_error(
                StatusCode::UNPROCESSABLE_ENTITY,
                "CORRUPT_IMAGE",
                "Failed to decode image",
            );
        }
    };

    let width = decoded.width();
    let height = decoded.height();
    if width == 0 || height == 0 || (width as u64) * (height as u64) > MAX_PIXELS {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "IMAGE_TOO_LARGE",
            "Image exceeds 20 megapixels",
        );
    }

    // Re-encode to JPEG to strip all EXIF/GPS/XMP metadata from public derivative
    let mut clean_jpeg = Vec::new();
    if decoded
        .to_rgb8()
        .write_to(&mut Cursor::new(&mut clean_jpeg), ImageFormat::Jpeg)
        .is_err()
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "IMAGE_ENCODE_FAILED",
            "Failed to generate sanitized derivative",
        );
    }

    let media_id = Uuid::new_v4();
    let raw_key = format!("raw/{media_id}");
    let derivative_key = format!("derivatives/{media_id}.jpg");
    let raw_sha256 = hex::encode(Sha256::digest(&raw_bytes));
    let derivative_sha256 = hex::encode(Sha256::digest(&clean_jpeg));

    if let Err(e) = state.s3.put_object(&raw_key, &raw_bytes, mime).await {
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "STORAGE_UNAVAILABLE",
            format!("Failed to store raw media: {e}"),
        );
    }
    if let Err(e) = state
        .s3
        .put_object(&derivative_key, &clean_jpeg, "image/jpeg")
        .await
    {
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "STORAGE_UNAVAILABLE",
            format!("Failed to store derivative media: {e}"),
        );
    }

    let inserted = sqlx::query(
        r#"
        INSERT INTO app.media
            (id, owner_subject, raw_storage_key, derivative_storage_key, raw_sha256, derivative_sha256, mime, bytes, width, height, state, moderation_state, expires_at)
        VALUES
            ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'staged', 'pending', now() + interval '1 hour')
        RETURNING to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS expires_at
        "#,
    )
    .bind(media_id)
    .bind(&actor.subject)
    .bind(&raw_key)
    .bind(&derivative_key)
    .bind(&raw_sha256)
    .bind(&derivative_sha256)
    .bind(mime)
    .bind(raw_bytes.len() as i64)
    .bind(width as i32)
    .bind(height as i32)
    .fetch_one(&state.pool)
    .await;

    let expires_at: String = match inserted {
        Ok(row) => row.get("expires_at"),
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to persist media metadata: {e}"),
            );
        }
    };

    (
        StatusCode::CREATED,
        Json(serde_json::json!({
            "data": {
                "media_id": media_id,
                "sha256": raw_sha256,
                "derivative_sha256": derivative_sha256,
                "width": width,
                "height": height,
                "expires_at": expires_at
            },
            "meta": { "request_id": Uuid::new_v4().to_string() }
        })),
    )
        .into_response()
}

pub async fn get_media(
    state: Inject<AppState>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
) -> Response {
    let row = sqlx::query(
        r#"
        SELECT owner_subject, derivative_storage_key, moderation_state
        FROM app.media
        WHERE id = $1
        "#,
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await;

    let row = match row {
        Ok(Some(r)) => r,
        Ok(None) => return json_error(StatusCode::NOT_FOUND, "NOT_FOUND", "Media not found"),
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Media lookup error: {e}"),
            );
        }
    };

    let moderation_state: String = row.get("moderation_state");
    let owner_subject: String = row.get("owner_subject");
    let derivative_key: String = row.get("derivative_storage_key");

    if moderation_state != "approved" {
        let actor = match authenticate(&state, &headers).await {
            Ok(a) => a,
            Err(r) => return r,
        };
        let is_owner = actor.subject == owner_subject;
        let is_op_mfa = actor.role == "operator" && actor.mfa_verified_in_session;
        if !is_owner && !is_op_mfa {
            return json_error(StatusCode::NOT_FOUND, "NOT_FOUND", "Media not found");
        }
    }

    match state.s3.get_object(&derivative_key).await {
        Ok(bytes) => Response::from_http(
            axum::http::Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, "image/jpeg")
                .header(header::CACHE_CONTROL, "private, no-store")
                .body(Body::from(bytes))
                .unwrap(),
        ),
        Err(e) => json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "STORAGE_ERROR",
            format!("Failed to read media derivative: {e}"),
        ),
    }
}

#[derive(Deserialize, Serialize)]
pub struct LocationInput {
    pub lat: f64,
    pub lng: f64,
    pub accuracy_m: Option<f64>,
    #[serde(default)]
    pub source: Option<String>,
}

#[derive(Deserialize, Serialize)]
pub struct CreateReportInput {
    pub category: String,
    pub location: LocationInput,
    pub media_ids: Vec<Uuid>,
    pub description: Option<String>,
    #[serde(default)]
    pub existing_incident_ref: Option<String>,
}

pub async fn create_report(
    state: Inject<AppState>,
    headers: HeaderMap,
    axum::Json(input): axum::Json<CreateReportInput>,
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

    if let Err(err) = policy::validate_coordinates(input.location.lat, input.location.lng) {
        return policy_err_response(err);
    }
    if let Some(acc) = input.location.accuracy_m
        && (!acc.is_finite() || acc < 0.0)
    {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "INVALID_ACCURACY",
            "GPS accuracy must be a finite non-negative number",
        );
    }
    let location_source =
        match policy::validate_location_source(input.location.source.as_deref().unwrap_or("gps")) {
            Ok(s) => s,
            Err(err) => return policy_err_response(err),
        };
    if input.media_ids.is_empty() || input.media_ids.len() > 3 {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "INVALID_MEDIA",
            "Provide 1 to 3 staged media IDs",
        );
    }
    let unique_media: HashSet<Uuid> = input.media_ids.iter().copied().collect();
    if unique_media.len() != input.media_ids.len() {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "DUPLICATE_MEDIA_ID",
            "Duplicate media IDs are not allowed in a single report",
        );
    }
    if let Some(desc) = &input.description
        && desc.len() > 1000
    {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "DESCRIPTION_TOO_LONG",
            "Description must be <= 1000 characters",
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
                format!("Failed to start transaction: {e}"),
            );
        }
    };

    let existing_idem = sqlx::query(
        r#"
        SELECT payload_hash, response_json
        FROM app.idempotency_keys
        WHERE subject = $1 AND operation = 'create_report' AND key = $2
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

    let cat_row = sqlx::query(
        r#"
        SELECT id, ai_enabled
        FROM app.categories
        WHERE code = $1 AND enabled = true
        "#,
    )
    .bind(&input.category)
    .fetch_optional(&mut *tx)
    .await;

    let (category_id, ai_enabled): (Uuid, bool) = match cat_row {
        Ok(Some(r)) => (r.get("id"), r.get("ai_enabled")),
        Ok(None) => {
            return json_error(
                StatusCode::UNPROCESSABLE_ENTITY,
                "INVALID_CATEGORY",
                "Unknown or disabled category",
            );
        }
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Category lookup failed: {e}"),
            );
        }
    };

    let primary_media_id = input.media_ids[0];
    let media_rows = sqlx::query(
        r#"
        SELECT id, owner_subject, state, raw_storage_key, raw_sha256,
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

    let (raw_storage_key, raw_sha256): (String, String) = match media_rows {
        Ok(rows) => {
            if rows.len() != input.media_ids.len() {
                return json_error(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "MEDIA_NOT_FOUND",
                    "One or more staged media IDs were not found",
                );
            }
            let mut primary_pair: Option<(String, String)> = None;
            for r in rows {
                let mid: Uuid = r.get("id");
                let owner: String = r.get("owner_subject");
                let mstate: String = r.get("state");
                let is_expired: bool = r.get("is_expired");
                if owner != actor.subject || mstate != "staged" || is_expired {
                    return json_error(
                        StatusCode::CONFLICT,
                        "INVALID_MEDIA_STATE",
                        "Media does not belong to caller, is already committed, or has expired",
                    );
                }
                if mid == primary_media_id {
                    primary_pair = Some((r.get("raw_storage_key"), r.get("raw_sha256")));
                }
            }
            match primary_pair {
                Some(pair) => pair,
                None => {
                    return json_error(
                        StatusCode::UNPROCESSABLE_ENTITY,
                        "MEDIA_NOT_FOUND",
                        "Primary staged media not found",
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
    };

    let report_id = Uuid::new_v4();
    let report_short = &report_id.to_string()[..8].to_uppercase();
    let report_ref = format!("RPT-{report_short}");
    let correlation_id = Uuid::new_v4();

    let existing_ref_opt = input
        .existing_incident_ref
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let (incident_id, public_ref, incident_status, cycle, linked_existing) = if let Some(ref_code) =
        existing_ref_opt
    {
        let target_row = sqlx::query(
            r#"
            SELECT id, public_ref, category_id, status, visibility, cycle
            FROM app.incidents
            WHERE public_ref = $1
            FOR UPDATE
            "#,
        )
        .bind(ref_code)
        .fetch_optional(&mut *tx)
        .await;

        match target_row {
            Ok(Some(row)) => {
                let target_cat_id: Uuid = row.get("category_id");
                let status: String = row.get("status");
                let visibility: String = row.get("visibility");
                if visibility != "published"
                    || !matches!(status.as_str(), "verified" | "in_progress")
                    || target_cat_id != category_id
                {
                    return json_error(
                        StatusCode::CONFLICT,
                        "TARGET_INCIDENT_INELIGIBLE",
                        "Insiden tujuan sudah tidak dapat dikonfirmasi. Silakan pilih ulang atau buat laporan baru.",
                    );
                }
                (
                    row.get::<Uuid, _>("id"),
                    row.get::<String, _>("public_ref"),
                    status,
                    row.get::<i32, _>("cycle"),
                    true,
                )
            }
            Ok(None) => {
                return json_error(
                    StatusCode::CONFLICT,
                    "TARGET_INCIDENT_INELIGIBLE",
                    "Insiden tujuan tidak ditemukan atau tidak tersedia untuk konfirmasi.",
                );
            }
            Err(e) => {
                return json_error(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "DB_ERROR",
                    format!("Target incident lookup failed: {e}"),
                );
            }
        }
    } else {
        let inc_id = Uuid::new_v4();
        let short = &inc_id.to_string()[..8].to_uppercase();
        let pub_ref = format!("SK-{short}");

        if let Err(e) = sqlx::query(
            r#"
            INSERT INTO app.incidents (id, public_ref, category_id, location, status, visibility)
            VALUES ($1, $2, $3, ST_SetSRID(ST_MakePoint($4, $5), 4326)::geography, 'submitted', 'private')
            "#,
        )
        .bind(inc_id)
        .bind(&pub_ref)
        .bind(category_id)
        .bind(input.location.lng)
        .bind(input.location.lat)
        .execute(&mut *tx)
        .await
        {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to insert incident: {e}"),
            );
        }

        if let Err(e) = sqlx::query(
            r#"
            INSERT INTO app.status_events (incident_id, cycle, from_status, to_status, actor_subject, correlation_id)
            VALUES ($1, 1, NULL, 'submitted', $2, $3)
            "#,
        )
        .bind(inc_id)
        .bind(&actor.subject)
        .bind(correlation_id)
        .execute(&mut *tx)
        .await
        {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to insert initial status event: {e}"),
            );
        }

        (inc_id, pub_ref, "submitted".to_string(), 1_i32, false)
    };

    if let Err(e) = sqlx::query(
        r#"
        INSERT INTO app.reports (id, reference, incident_id, citizen_id, cycle, category_id, location, gps_accuracy_m, location_source, description)
        VALUES ($1, $2, $3, $4, $5, $6, ST_SetSRID(ST_MakePoint($7, $8), 4326)::geography, $9, $10, $11)
        "#,
    )
    .bind(report_id)
    .bind(&report_ref)
    .bind(incident_id)
    .bind(&actor.subject)
    .bind(cycle)
    .bind(category_id)
    .bind(input.location.lng)
    .bind(input.location.lat)
    .bind(input.location.accuracy_m)
    .bind(location_source)
    .bind(&input.description)
    .execute(&mut *tx)
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to insert report: {e}"),
        );
    }

    if let Err(e) = sqlx::query(
        r#"
        UPDATE app.media
        SET state = 'committed', report_id = $1, updated_at = now()
        WHERE id = ANY($2) AND owner_subject = $3 AND state = 'staged'
        "#,
    )
    .bind(report_id)
    .bind(&input.media_ids)
    .bind(&actor.subject)
    .execute(&mut *tx)
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to commit media: {e}"),
        );
    }

    let mut job_id: Option<Uuid> = None;
    let ai_status = if ai_enabled {
        let active_model_version: Option<String> = sqlx::query_scalar(
            r#"
            SELECT version
            FROM app.model_versions
            WHERE category_id = $1 AND active = true
            LIMIT 1
            "#,
        )
        .bind(category_id)
        .fetch_optional(&mut *tx)
        .await
        .unwrap_or(None);

        let selected_model_version = active_model_version
            .or_else(|| std::env::var("AI_DEFAULT_MODEL_VERSION").ok())
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| "synthetic-poc-1".to_string());

        let jid = Uuid::new_v4();
        let dedupe_key = format!("assess:{report_id}:{selected_model_version}");
        let payload = serde_json::json!({
            "job_id": jid,
            "report_id": report_id,
            "incident_id": incident_id,
            "input_media_id": primary_media_id,
            "category": input.category,
            "model_version": selected_model_version,
            "s3_key": raw_storage_key,
            "sha256": raw_sha256,
        });
        if let Err(e) = sqlx::query(
            r#"
            INSERT INTO app.outbox_jobs (id, kind, dedupe_key, payload, state)
            VALUES ($1, 'ai_assessment', $2, $3, 'queued')
            "#,
        )
        .bind(jid)
        .bind(dedupe_key)
        .bind(payload)
        .execute(&mut *tx)
        .await
        {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to enqueue outbox job: {e}"),
            );
        }
        job_id = Some(jid);
        "queued"
    } else {
        "not_applicable"
    };

    if let Err(e) = sqlx::query(
        r#"
        INSERT INTO app.audit_events (actor_subject, actor_role, action, entity_type, entity_id, safe_diff, correlation_id)
        VALUES ($1, $2, 'report.submitted', 'report', $3, $4, $5)
        "#,
    )
    .bind(&actor.subject)
    .bind(&actor.role)
    .bind(report_id)
    .bind(serde_json::json!({
        "incident_id": incident_id,
        "category": input.category,
        "linked_existing": linked_existing,
        "location_source": location_source,
    }))
    .bind(correlation_id)
    .execute(&mut *tx)
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Failed to write audit log: {e}"),
        );
    }

    let response_json = serde_json::json!({
        "data": {
            "report_id": report_id,
            "reference": report_ref,
            "incident_id": incident_id,
            "public_ref": public_ref,
            "report_state": "pending",
            "incident_status": incident_status,
            "linked_existing": linked_existing,
            "ai_job_status": ai_status,
            "job_id": job_id
        },
        "meta": { "request_id": correlation_id.to_string() }
    });

    if let Err(e) = sqlx::query(
        r#"
        INSERT INTO app.idempotency_keys (subject, operation, key, payload_hash, response_json)
        VALUES ($1, 'create_report', $2, $3, $4)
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
            format!("Failed to store idempotency key: {e}"),
        );
    }

    if let Err(e) = tx.commit().await {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Commit failed: {e}"),
        );
    }

    (StatusCode::CREATED, Json(response_json)).into_response()
}

#[derive(Deserialize)]
pub struct ClaimInput {
    pub revision: i64,
}

pub async fn claim_incident(
    state: Inject<AppState>,
    headers: HeaderMap,
    Params(incident_id): Params<Uuid>,
    axum::Json(input): axum::Json<ClaimInput>,
) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };
    if let Err(resp) = require_operator_mfa(&actor) {
        return resp;
    }

    let mut tx = match state.pool.begin().await {
        Ok(tx) => tx,
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to begin claim tx: {e}"),
            );
        }
    };

    let row = sqlx::query(
        r#"
        SELECT status, revision, cycle
        FROM app.incidents
        WHERE id = $1
        FOR UPDATE
        "#,
    )
    .bind(incident_id)
    .fetch_optional(&mut *tx)
    .await;

    let (status, revision, cycle): (String, i64, i32) = match row {
        Ok(Some(r)) => (r.get("status"), r.get("revision"), r.get("cycle")),
        Ok(None) => return json_error(StatusCode::NOT_FOUND, "NOT_FOUND", "Incident not found"),
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Failed to lock incident: {e}"),
            );
        }
    };

    if revision != input.revision {
        return json_error(
            StatusCode::CONFLICT,
            "STALE_REVISION",
            "Incident revision mismatch",
        );
    }
    if status == "rejected" {
        return json_error(
            StatusCode::CONFLICT,
            "INVALID_STATE",
            "Incident is not claimable in rejected state",
        );
    }

    let purpose = if status == "resolved" {
        let pending_reopen: i64 = sqlx::query_scalar(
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

        if pending_reopen == 0 {
            return json_error(
                StatusCode::CONFLICT,
                "INVALID_STATE",
                "Resolved incident without pending reopen request cannot be claimed",
            );
        }
        "reopen_review"
    } else {
        "handling"
    };

    let assignment_id = Uuid::new_v4();
    let assign_res = sqlx::query(
        r#"
        INSERT INTO app.assignments (id, incident_id, operator_id, purpose)
        VALUES ($1, $2, $3, $4)
        "#,
    )
    .bind(assignment_id)
    .bind(incident_id)
    .bind(&actor.subject)
    .bind(purpose)
    .execute(&mut *tx)
    .await;

    if let Err(e) = assign_res {
        if let sqlx::Error::Database(db_err) = &e
            && db_err.code().as_deref() == Some("23505")
        {
            return json_error(
                StatusCode::CONFLICT,
                "INCIDENT_ALREADY_CLAIMED",
                "Laporan sudah diambil operator lain",
            );
        }
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Assignment insert failed: {e}"),
        );
    }

    let next_status = if status == "submitted" {
        "under_review"
    } else {
        status.as_str()
    };
    let next_revision = revision + 1;
    let correlation_id = Uuid::new_v4();

    if let Err(e) = sqlx::query(
        r#"
        UPDATE app.incidents
        SET status = $1, revision = $2, updated_at = now()
        WHERE id = $3
        "#,
    )
    .bind(next_status)
    .bind(next_revision)
    .bind(incident_id)
    .execute(&mut *tx)
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Incident update failed: {e}"),
        );
    }

    if next_status != status
        && let Err(e) = sqlx::query(
            r#"
            INSERT INTO app.status_events (incident_id, cycle, from_status, to_status, actor_subject, correlation_id)
            VALUES ($1, $2, $3, $4, $5, $6)
            "#,
        )
        .bind(incident_id)
        .bind(cycle)
        .bind(&status)
        .bind(next_status)
        .bind(&actor.subject)
        .bind(correlation_id)
        .execute(&mut *tx)
        .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Status event insert failed: {e}"),
        );
    }

    if let Err(e) = sqlx::query(
        r#"
        INSERT INTO app.audit_events (actor_subject, actor_role, action, entity_type, entity_id, safe_diff, correlation_id)
        VALUES ($1, $2, 'incident.claimed', 'incident', $3, $4, $5)
        "#,
    )
    .bind(&actor.subject)
    .bind(&actor.role)
    .bind(incident_id)
    .bind(serde_json::json!({
        "assignment_id": assignment_id,
        "purpose": purpose,
        "from": status,
        "to": next_status
    }))
    .bind(correlation_id)
    .execute(&mut *tx)
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Audit insert failed: {e}"),
        );
    }

    if let Err(e) = tx.commit().await {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Claim commit failed: {e}"),
        );
    }

    (
        StatusCode::OK,
        Json(serde_json::json!({
            "data": {
                "incident_id": incident_id,
                "assignment_id": assignment_id,
                "purpose": purpose,
                "status": next_status,
                "revision": next_revision
            },
            "meta": { "request_id": correlation_id.to_string() }
        })),
    )
        .into_response()
}

#[derive(Deserialize)]
pub struct OverrideInput {
    pub priority: f64,
    pub reason: String,
}

pub async fn override_priority(
    state: Inject<AppState>,
    headers: HeaderMap,
    Params(incident_id): Params<Uuid>,
    axum::Json(input): axum::Json<OverrideInput>,
) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };
    if let Err(resp) = require_operator_mfa(&actor) {
        return resp;
    }
    if !(0.0..=100.0).contains(&input.priority) || input.reason.trim().is_empty() {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "INVALID_OVERRIDE",
            "Priority must be 0..=100 and reason is required",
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

    let assigned = sqlx::query(
        r#"
        SELECT operator_id
        FROM app.assignments
        WHERE incident_id = $1 AND released_at IS NULL
        "#,
    )
    .bind(incident_id)
    .fetch_optional(&mut *tx)
    .await;

    match assigned {
        Ok(Some(r)) => {
            let op: String = r.get("operator_id");
            if op != actor.subject {
                return json_error(
                    StatusCode::FORBIDDEN,
                    "NOT_OWNER",
                    "Only current assigned operator may override priority",
                );
            }
        }
        Ok(None) => {
            return json_error(
                StatusCode::FORBIDDEN,
                "NOT_OWNER",
                "Incident has no active assignment",
            );
        }
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "DB_ERROR",
                format!("Assignment check failed: {e}"),
            );
        }
    }

    if let Err(e) = sqlx::query(
        r#"
        UPDATE app.incidents
        SET effective_priority = $1, manual_override_active = true, revision = revision + 1
        WHERE id = $2
        "#,
    )
    .bind(input.priority)
    .bind(incident_id)
    .execute(&mut *tx)
    .await
    {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Override update failed: {e}"),
        );
    }

    let _ = sqlx::query(
        r#"
        INSERT INTO app.audit_events (actor_subject, actor_role, action, entity_type, entity_id, safe_diff)
        VALUES ($1, $2, 'incident.priority_override', 'incident', $3, $4)
        "#,
    )
    .bind(&actor.subject)
    .bind(&actor.role)
    .bind(incident_id)
    .bind(serde_json::json!({ "effective_priority": input.priority, "reason": input.reason }))
    .execute(&mut *tx)
    .await;

    if let Err(e) = tx.commit().await {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Commit failed: {e}"),
        );
    }

    (
        StatusCode::OK,
        Json(serde_json::json!({
            "data": { "incident_id": incident_id, "effective_priority": input.priority, "manual_override_active": true },
            "meta": { "request_id": Uuid::new_v4().to_string() }
        })),
    )
        .into_response()
}

pub async fn analytics_overview(state: Inject<AppState>, headers: HeaderMap) -> Response {
    let actor = match authenticate(&state, &headers).await {
        Ok(a) => a,
        Err(r) => return r,
    };
    if let Err(resp) = policy::require_staff_mfa(&actor).map_err(policy_err_response) {
        return resp;
    }

    let row = sqlx::query(
        r#"
        SELECT
            (SELECT count(*) FROM app.incidents) AS incidents_total,
            (SELECT count(*) FROM app.reports) AS reports_total,
            (SELECT count(*) FROM app.incidents WHERE status NOT IN ('resolved', 'rejected')) AS open_backlog
        "#,
    )
    .fetch_one(&state.pool)
    .await;

    match row {
        Ok(r) => (
            StatusCode::OK,
            Json(serde_json::json!({
                "data": {
                    "incidents_total": r.get::<i64, _>("incidents_total"),
                    "reports_total": r.get::<i64, _>("reports_total"),
                    "open_backlog": r.get::<i64, _>("open_backlog")
                },
                "meta": { "request_id": Uuid::new_v4().to_string() }
            })),
        )
            .into_response(),
        Err(e) => json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DB_ERROR",
            format!("Analytics query failed: {e}"),
        ),
    }
}
