use std::collections::BTreeMap;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::Serialize;
use uuid::Uuid;

pub fn decode_cursor(raw: &str) -> Option<(String, Uuid)> {
    let bytes = URL_SAFE_NO_PAD.decode(raw).ok()?;
    let decoded = String::from_utf8(bytes).ok()?;
    let (ts, id_str) = decoded.split_once('|')?;
    let id = Uuid::parse_str(id_str).ok()?;
    Some((ts.to_owned(), id))
}

pub fn encode_cursor(ts_micros: &str, id: Uuid) -> String {
    URL_SAFE_NO_PAD.encode(format!("{ts_micros}|{id}").as_bytes())
}

#[derive(Debug, Clone, Serialize)]
pub struct ApiMeta {
    pub request_id: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ApiSuccess<T: Serialize> {
    pub data: T,
    pub meta: ApiMeta,
}

#[derive(Debug, Clone, Serialize)]
pub struct ApiCollectionMeta {
    pub request_id: String,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ApiCollection<T: Serialize> {
    pub data: Vec<T>,
    pub meta: ApiCollectionMeta,
}

#[derive(Debug, Clone, Serialize)]
pub struct PublicCategoryDto {
    pub code: String,
    pub label: String,
    pub ai_enabled: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct PublicSummaryDto {
    pub total_published: i64,
    pub by_status: BTreeMap<String, i64>,
    pub generated_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PublicLocationDto {
    pub lat: f64,
    pub lng: f64,
}

/// Strictly allowlisted Public Incident DTO (never includes PII, raw media keys, or internal scores).
#[derive(Debug, Clone, Serialize)]
pub struct PublicIncidentSummaryDto {
    pub public_ref: String,
    pub category: String,
    pub title: String,
    pub location: PublicLocationDto,
    pub status: String,
    pub published_at: Option<String>,
    pub created_at: String,
    pub community_count: i64,
}

/// Authenticated actor context returned by `/api/v1/me/context`.
#[derive(Debug, Clone, Serialize)]
pub struct ActorContextDto {
    pub subject: String,
    pub role: String,
    pub email_verified: bool,
    pub mfa_verified_in_session: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct PublicTimelineItemDto {
    pub status: String,
    pub summary: String,
    pub published_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PublicMediaRefDto {
    pub id: Uuid,
    pub kind: String,
}

/// Strictly allowlisted Public Incident Detail DTO (`GET /api/v1/public/incidents/{public_ref}`).
#[derive(Debug, Clone, Serialize)]
pub struct PublicIncidentDetailDto {
    pub public_ref: String,
    pub category: String,
    pub title: String,
    pub location: PublicLocationDto,
    pub status: String,
    pub published_at: Option<String>,
    pub last_update_at: String,
    pub community_count: i64,
    pub timeline: Vec<PublicTimelineItemDto>,
    pub media: Vec<PublicMediaRefDto>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CitizenReportLocationDto {
    pub lat: f64,
    pub lng: f64,
    pub accuracy_m: Option<f64>,
    pub source: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct CitizenLinkedIncidentDto {
    pub public_ref: String,
    pub status: String,
    pub visibility: String,
    pub title: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CitizenReportSummaryDto {
    pub report_id: Uuid,
    pub reference: String,
    pub category: String,
    pub category_label: String,
    pub review_state: String,
    pub review_reason: Option<String>,
    pub description: Option<String>,
    pub location: CitizenReportLocationDto,
    pub created_at: String,
    pub incident: CitizenLinkedIncidentDto,
}

#[derive(Debug, Clone, Serialize)]
pub struct CitizenMediaRefDto {
    pub id: Uuid,
    pub display_media_id: Uuid,
    pub kind: String,
    pub moderation_state: String,
    pub width: i32,
    pub height: i32,
    pub derivative_of: Option<Uuid>,
    pub annotated_media_id: Option<Uuid>,
    pub annotated_media_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CitizenReportDetailDto {
    pub report_id: Uuid,
    pub reference: String,
    pub category: String,
    pub category_label: String,
    pub review_state: String,
    pub review_reason: Option<String>,
    pub description: Option<String>,
    pub location: CitizenReportLocationDto,
    pub created_at: String,
    pub incident: CitizenLinkedIncidentDto,
    pub media: Vec<CitizenMediaRefDto>,
    pub public_timeline: Vec<PublicTimelineItemDto>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CitizenReopenSummaryDto {
    pub reopen_request_id: Uuid,
    pub incident_id: Uuid,
    pub public_ref: String,
    pub incident_status: String,
    pub cycle: i32,
    pub reason: String,
    pub status: String,
    pub decision_reason: Option<String>,
    pub decided_at: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct CitizenNotificationDto {
    pub id: Uuid,
    pub incident_id: Option<Uuid>,
    pub public_ref: Option<String>,
    pub kind: String,
    pub title: String,
    pub message: String,
    pub safe_payload: serde_json::Value,
    pub read_at: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct NotificationCollectionMeta {
    pub request_id: String,
    pub next_cursor: Option<String>,
    pub unread_count: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct NotificationCollection {
    pub data: Vec<CitizenNotificationDto>,
    pub meta: NotificationCollectionMeta,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_incident_dto_strictly_excludes_pii_and_internal_fields() {
        let dto = PublicIncidentSummaryDto {
            public_ref: "SK-0001".to_string(),
            category: "road_damage".to_string(),
            title: "Lubang Jalan".to_string(),
            location: PublicLocationDto {
                lat: -5.4,
                lng: 105.25,
            },
            status: "verified".to_string(),
            published_at: Some("2026-12-07T00:00:00Z".to_string()),
            created_at: "2026-12-07T00:00:00Z".to_string(),
            community_count: 1,
        };

        let val = serde_json::to_value(&dto).expect("serialize public DTO");
        let obj = val.as_object().expect("JSON object");
        let allowed = [
            "public_ref",
            "category",
            "title",
            "location",
            "status",
            "published_at",
            "created_at",
            "community_count",
        ];
        for key in obj.keys() {
            assert!(allowed.contains(&key.as_str()), "Unexpected key {key}");
        }
        for forbidden in [
            "citizen_id",
            "email",
            "phone",
            "raw_storage_key",
            "system_priority",
            "effective_priority",
            "operator_id",
            "internal_note",
        ] {
            assert!(
                !obj.contains_key(forbidden),
                "Forbidden key {forbidden} leaked"
            );
        }
    }

    #[test]
    fn public_incident_detail_dto_strictly_excludes_pii_and_internal_fields() {
        let dto = PublicIncidentDetailDto {
            public_ref: "SK-0002".to_string(),
            category: "waste".to_string(),
            title: "Tumpukan Sampah".to_string(),
            location: PublicLocationDto {
                lat: -5.4,
                lng: 105.25,
            },
            status: "in_progress".to_string(),
            published_at: Some("2026-12-07T00:00:00Z".to_string()),
            last_update_at: "2026-12-07T01:00:00Z".to_string(),
            community_count: 2,
            timeline: vec![PublicTimelineItemDto {
                status: "in_progress".to_string(),
                summary: "Sedang dibersihkan".to_string(),
                published_at: "2026-12-07T01:00:00Z".to_string(),
            }],
            media: vec![PublicMediaRefDto {
                id: Uuid::nil(),
                kind: "report_photo".to_string(),
            }],
        };

        let val = serde_json::to_value(&dto).expect("serialize public detail DTO");
        let obj = val.as_object().expect("JSON object");
        let allowed = [
            "public_ref",
            "category",
            "title",
            "location",
            "status",
            "published_at",
            "last_update_at",
            "community_count",
            "timeline",
            "media",
        ];
        for key in obj.keys() {
            assert!(allowed.contains(&key.as_str()), "Unexpected key {key}");
        }
        for forbidden in [
            "citizen_id",
            "email",
            "phone",
            "raw_storage_key",
            "system_priority",
            "effective_priority",
            "operator_id",
            "internal_note",
        ] {
            assert!(
                !obj.contains_key(forbidden),
                "Forbidden key {forbidden} leaked"
            );
        }
    }

    #[test]
    fn citizen_notification_dto_excludes_forbidden_pii_keys() {
        let dto = CitizenNotificationDto {
            id: Uuid::nil(),
            incident_id: Some(Uuid::nil()),
            public_ref: Some("SK-0001".to_string()),
            kind: "incident_verified".to_string(),
            title: "Laporan Terverifikasi".to_string(),
            message: "Insiden telah diverifikasi.".to_string(),
            safe_payload: serde_json::json!({
                "public_ref": "SK-0001",
                "status": "verified",
            }),
            read_at: None,
            created_at: "2026-12-08T01:00:00Z".to_string(),
        };
        let val = serde_json::to_value(&dto).expect("serialize notification DTO");
        let obj = val.as_object().expect("JSON object");
        for forbidden in [
            "citizen_id",
            "email",
            "phone",
            "operator_id",
            "raw_storage_key",
        ] {
            assert!(
                !obj.contains_key(forbidden),
                "Forbidden key {forbidden} leaked"
            );
        }
    }
}
