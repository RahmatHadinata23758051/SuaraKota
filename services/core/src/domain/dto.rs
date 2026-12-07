use std::collections::BTreeMap;

use serde::Serialize;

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
}
