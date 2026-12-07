use axum::http::StatusCode;

use crate::auth::VerifiedActor;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AppRole {
    Citizen,
    Operator,
    Observer,
}

impl AppRole {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "citizen" => Some(Self::Citizen),
            "operator" => Some(Self::Operator),
            "observer" => Some(Self::Observer),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Citizen => "citizen",
            Self::Operator => "operator",
            Self::Observer => "observer",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IncidentStatus {
    Submitted,
    UnderReview,
    Verified,
    Rejected,
    InProgress,
    Resolved,
}

impl IncidentStatus {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "submitted" => Some(Self::Submitted),
            "under_review" => Some(Self::UnderReview),
            "verified" => Some(Self::Verified),
            "rejected" => Some(Self::Rejected),
            "in_progress" => Some(Self::InProgress),
            "resolved" => Some(Self::Resolved),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Submitted => "submitted",
            Self::UnderReview => "under_review",
            Self::Verified => "verified",
            Self::Rejected => "rejected",
            Self::InProgress => "in_progress",
            Self::Resolved => "resolved",
        }
    }

    /// Incident FSM transitions from docs/02-SRS.md Section 3.
    pub fn can_transition(self, target: Self) -> bool {
        matches!(
            (self, target),
            (Self::Submitted, Self::UnderReview)
                | (Self::UnderReview, Self::Verified)
                | (Self::UnderReview, Self::Rejected)
                | (Self::Verified, Self::InProgress)
                | (Self::InProgress, Self::Resolved)
                | (Self::Resolved, Self::UnderReview)
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PolicyError {
    pub status: StatusCode,
    pub code: &'static str,
    pub message: &'static str,
}

pub fn require_citizen(actor: &VerifiedActor) -> Result<(), PolicyError> {
    if AppRole::parse(&actor.role) != Some(AppRole::Citizen) {
        return Err(PolicyError {
            status: StatusCode::FORBIDDEN,
            code: "FORBIDDEN_ROLE",
            message: "Only citizens may perform this action",
        });
    }
    Ok(())
}

pub fn require_verified_citizen(actor: &VerifiedActor) -> Result<(), PolicyError> {
    require_citizen(actor)?;
    if !actor.email_verified {
        return Err(PolicyError {
            status: StatusCode::FORBIDDEN,
            code: "EMAIL_UNVERIFIED",
            message: "Verified email is required before submitting reports",
        });
    }
    Ok(())
}

pub fn require_operator_mfa(actor: &VerifiedActor) -> Result<(), PolicyError> {
    if AppRole::parse(&actor.role) != Some(AppRole::Operator) {
        return Err(PolicyError {
            status: StatusCode::FORBIDDEN,
            code: "FORBIDDEN_ROLE",
            message: "Operator role required",
        });
    }
    if !actor.email_verified {
        return Err(PolicyError {
            status: StatusCode::FORBIDDEN,
            code: "EMAIL_UNVERIFIED",
            message: "Verified email required",
        });
    }
    if !actor.mfa_verified_in_session {
        return Err(PolicyError {
            status: StatusCode::FORBIDDEN,
            code: "MFA_REQUIRED",
            message: "Current session MFA verification required",
        });
    }
    Ok(())
}

pub fn require_observer_mfa(actor: &VerifiedActor) -> Result<(), PolicyError> {
    if AppRole::parse(&actor.role) != Some(AppRole::Observer) {
        return Err(PolicyError {
            status: StatusCode::FORBIDDEN,
            code: "FORBIDDEN_ROLE",
            message: "Observer role required",
        });
    }
    if !actor.email_verified {
        return Err(PolicyError {
            status: StatusCode::FORBIDDEN,
            code: "EMAIL_UNVERIFIED",
            message: "Verified email required",
        });
    }
    if !actor.mfa_verified_in_session {
        return Err(PolicyError {
            status: StatusCode::FORBIDDEN,
            code: "MFA_REQUIRED",
            message: "Current session MFA verification required",
        });
    }
    Ok(())
}

pub fn require_staff_mfa(actor: &VerifiedActor) -> Result<(), PolicyError> {
    match AppRole::parse(&actor.role) {
        Some(AppRole::Operator) | Some(AppRole::Observer) => {}
        _ => {
            return Err(PolicyError {
                status: StatusCode::FORBIDDEN,
                code: "FORBIDDEN_ROLE",
                message: "Observer or operator role required",
            });
        }
    }
    if !actor.email_verified {
        return Err(PolicyError {
            status: StatusCode::FORBIDDEN,
            code: "EMAIL_UNVERIFIED",
            message: "Verified email required",
        });
    }
    if !actor.mfa_verified_in_session {
        return Err(PolicyError {
            status: StatusCode::FORBIDDEN,
            code: "MFA_REQUIRED",
            message: "Current session MFA verification required",
        });
    }
    Ok(())
}

pub fn can_mutate_owned_incident(
    actor: &VerifiedActor,
    owner_subject: Option<&str>,
) -> Result<(), PolicyError> {
    require_operator_mfa(actor)?;
    if owner_subject != Some(actor.subject.as_str()) {
        return Err(PolicyError {
            status: StatusCode::FORBIDDEN,
            code: "NOT_INCIDENT_OWNER",
            message: "Only the assigned operator owner may mutate this incident",
        });
    }
    Ok(())
}

pub fn validate_coordinates(lat: f64, lng: f64) -> Result<(), PolicyError> {
    if !lat.is_finite()
        || !lng.is_finite()
        || !(-90.0..=90.0).contains(&lat)
        || !(-180.0..=180.0).contains(&lng)
    {
        return Err(PolicyError {
            status: StatusCode::BAD_REQUEST,
            code: "INVALID_COORDS",
            message: "Coordinates must be finite WGS84 latitude [-90,90] and longitude [-180,180]",
        });
    }
    Ok(())
}

pub fn validate_score(score: f64) -> Result<(), PolicyError> {
    if !score.is_finite() || !(0.0..=100.0).contains(&score) {
        return Err(PolicyError {
            status: StatusCode::UNPROCESSABLE_ENTITY,
            code: "INVALID_SCORE",
            message: "Priority/severity score must be finite within 0..=100",
        });
    }
    Ok(())
}

pub fn validate_location_source(raw: &str) -> Result<&'static str, PolicyError> {
    match raw {
        "gps" => Ok("gps"),
        "gps_adjusted" => Ok("gps_adjusted"),
        "manual_pin" => Ok("manual_pin"),
        _ => Err(PolicyError {
            status: StatusCode::UNPROCESSABLE_ENTITY,
            code: "INVALID_LOCATION_SOURCE",
            message: "Location source must be gps, gps_adjusted, or manual_pin",
        }),
    }
}

pub fn parse_bbox(raw: &str) -> Result<(f64, f64, f64, f64), PolicyError> {
    let parts: Vec<&str> = raw.split(',').collect();
    if parts.len() != 4 {
        return Err(PolicyError {
            status: StatusCode::BAD_REQUEST,
            code: "INVALID_BBOX",
            message: "bbox must contain 4 numbers: min_lng,min_lat,max_lng,max_lat",
        });
    }
    let parsed: Vec<f64> = parts
        .iter()
        .filter_map(|p| p.trim().parse::<f64>().ok())
        .collect();
    if parsed.len() != 4 {
        return Err(PolicyError {
            status: StatusCode::BAD_REQUEST,
            code: "INVALID_BBOX",
            message: "bbox must contain valid finite coordinates",
        });
    }
    let (min_lng, min_lat, max_lng, max_lat) = (parsed[0], parsed[1], parsed[2], parsed[3]);
    validate_coordinates(min_lat, min_lng).map_err(|_| PolicyError {
        status: StatusCode::BAD_REQUEST,
        code: "INVALID_BBOX",
        message: "bbox minimum coordinates out of WGS84 bounds",
    })?;
    validate_coordinates(max_lat, max_lng).map_err(|_| PolicyError {
        status: StatusCode::BAD_REQUEST,
        code: "INVALID_BBOX",
        message: "bbox maximum coordinates out of WGS84 bounds",
    })?;
    if min_lng >= max_lng || min_lat >= max_lat {
        return Err(PolicyError {
            status: StatusCode::BAD_REQUEST,
            code: "INVALID_BBOX",
            message: "bbox min coordinates must be strictly smaller than max coordinates",
        });
    }
    Ok((min_lng, min_lat, max_lng, max_lat))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn actor(role: &str, email_verified: bool, mfa_verified_in_session: bool) -> VerifiedActor {
        VerifiedActor {
            subject: "usr-1".to_string(),
            session_id: "sess-1".to_string(),
            role: role.to_string(),
            email_verified,
            mfa_verified_in_session,
        }
    }

    #[test]
    fn role_parsing_rejects_guest_or_unknown() {
        assert_eq!(AppRole::parse("citizen"), Some(AppRole::Citizen));
        assert_eq!(AppRole::parse("operator"), Some(AppRole::Operator));
        assert_eq!(AppRole::parse("observer"), Some(AppRole::Observer));
        assert_eq!(AppRole::parse("guest"), None);
        assert_eq!(AppRole::parse("admin"), None);
    }

    #[test]
    fn citizen_requires_verified_email_and_role() {
        assert!(require_verified_citizen(&actor("citizen", true, false)).is_ok());
        assert_eq!(
            require_verified_citizen(&actor("citizen", false, false))
                .unwrap_err()
                .code,
            "EMAIL_UNVERIFIED"
        );
        assert_eq!(
            require_verified_citizen(&actor("operator", true, true))
                .unwrap_err()
                .code,
            "FORBIDDEN_ROLE"
        );
    }

    #[test]
    fn staff_and_operator_fail_closed_without_live_mfa() {
        let op_no_mfa = actor("operator", true, false);
        assert_eq!(
            require_operator_mfa(&op_no_mfa).unwrap_err().code,
            "MFA_REQUIRED"
        );
        assert_eq!(
            require_staff_mfa(&op_no_mfa).unwrap_err().code,
            "MFA_REQUIRED"
        );

        let obs_mfa = actor("observer", true, true);
        assert_eq!(
            require_operator_mfa(&obs_mfa).unwrap_err().code,
            "FORBIDDEN_ROLE"
        );
        assert!(require_observer_mfa(&obs_mfa).is_ok());
        assert!(require_staff_mfa(&obs_mfa).is_ok());
    }

    #[test]
    fn ownership_guard_enforces_assigned_operator() {
        let op = actor("operator", true, true);
        assert!(can_mutate_owned_incident(&op, Some("usr-1")).is_ok());
        assert_eq!(
            can_mutate_owned_incident(&op, Some("usr-2"))
                .unwrap_err()
                .code,
            "NOT_INCIDENT_OWNER"
        );
        assert_eq!(
            can_mutate_owned_incident(&op, None).unwrap_err().code,
            "NOT_INCIDENT_OWNER"
        );
    }

    #[test]
    fn fsm_allows_only_documented_transitions() {
        assert!(IncidentStatus::Submitted.can_transition(IncidentStatus::UnderReview));
        assert!(IncidentStatus::UnderReview.can_transition(IncidentStatus::Verified));
        assert!(IncidentStatus::UnderReview.can_transition(IncidentStatus::Rejected));
        assert!(IncidentStatus::Verified.can_transition(IncidentStatus::InProgress));
        assert!(IncidentStatus::InProgress.can_transition(IncidentStatus::Resolved));
        assert!(IncidentStatus::Resolved.can_transition(IncidentStatus::UnderReview));

        // Forbidden transitions
        assert!(!IncidentStatus::Submitted.can_transition(IncidentStatus::Resolved));
        assert!(!IncidentStatus::Verified.can_transition(IncidentStatus::Resolved));
        assert!(!IncidentStatus::Rejected.can_transition(IncidentStatus::UnderReview));
        assert!(!IncidentStatus::Resolved.can_transition(IncidentStatus::Verified));
    }

    #[test]
    fn validates_coords_and_score_bounds() {
        assert!(validate_coordinates(-5.4, 105.25).is_ok());
        assert!(validate_coordinates(91.0, 105.25).is_err());
        assert!(validate_coordinates(f64::NAN, 105.25).is_err());
        assert!(validate_score(0.0).is_ok());
        assert!(validate_score(100.0).is_ok());
        assert!(validate_score(-0.1).is_err());
        assert!(validate_score(100.1).is_err());
    }

    #[test]
    fn validates_location_source_and_bbox() {
        assert_eq!(validate_location_source("gps"), Ok("gps"));
        assert_eq!(validate_location_source("gps_adjusted"), Ok("gps_adjusted"));
        assert_eq!(validate_location_source("manual_pin"), Ok("manual_pin"));
        assert_eq!(
            validate_location_source("spoofed").unwrap_err().code,
            "INVALID_LOCATION_SOURCE"
        );

        let bbox = parse_bbox("105.20,-5.45,105.30,-5.35").expect("valid bbox");
        assert_eq!(bbox, (105.2, -5.45, 105.3, -5.35));
        assert_eq!(parse_bbox("105.2,-5.4").unwrap_err().code, "INVALID_BBOX");
        assert_eq!(
            parse_bbox("105.3,-5.45,105.2,-5.35").unwrap_err().code,
            "INVALID_BBOX"
        );
        assert_eq!(
            parse_bbox("NaN,-5.45,105.3,-5.35").unwrap_err().code,
            "INVALID_BBOX"
        );
        assert!(require_citizen(&actor("citizen", false, false)).is_ok());
        assert!(require_citizen(&actor("operator", true, true)).is_err());
    }
}
