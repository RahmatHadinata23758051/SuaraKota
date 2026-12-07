use std::collections::HashMap;
use std::sync::Arc;

use axum::http::StatusCode;
use jsonwebtoken::{Algorithm, DecodingKey, Validation, decode, decode_header};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use tokio::sync::RwLock;

#[derive(Debug, Clone, Deserialize)]
struct JwksResponse {
    keys: Vec<JwkItem>,
}

#[derive(Debug, Clone, Deserialize)]
struct JwkItem {
    kid: String,
    kty: String,
    alg: Option<String>,
    n: Option<String>,
    e: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
struct JwtClaims {
    sub: String,
    sid: String,
    #[allow(dead_code)]
    exp: usize,
    #[allow(dead_code)]
    iss: Option<String>,
    #[allow(dead_code)]
    aud: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IntrospectionResult {
    pub active: bool,
    pub subject: String,
    pub session_id: String,
    pub role: Option<String>,
    pub email_verified: bool,
    pub is_active: bool,
    pub mfa_enrolled: bool,
    pub mfa_verified_in_session: bool,
    pub expires_at: Option<String>,
}

#[derive(Debug, Clone)]
pub struct VerifiedActor {
    pub subject: String,
    pub session_id: String,
    pub role: String,
    pub email_verified: bool,
    pub mfa_verified_in_session: bool,
}

#[derive(Debug, Clone)]
pub struct AuthError {
    pub status: StatusCode,
    pub code: &'static str,
    pub message: String,
}

#[derive(Clone)]
pub struct AuthClient {
    http: Client,
    auth_url: String,
    internal_token: String,
    jwks_cache: Arc<RwLock<HashMap<String, (String, String)>>>,
}

impl AuthClient {
    pub fn new(auth_url: String, internal_token: String) -> Self {
        Self {
            http: Client::builder()
                .timeout(std::time::Duration::from_secs(5))
                .build()
                .expect("reqwest client"),
            auth_url: auth_url.trim_end_matches('/').to_owned(),
            internal_token,
            jwks_cache: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    async fn refresh_jwks(&self) -> Result<(), AuthError> {
        let url = format!("{}/api/auth/jwks", self.auth_url);
        let resp = self.http.get(&url).send().await.map_err(|e| AuthError {
            status: StatusCode::SERVICE_UNAVAILABLE,
            code: "AUTH_UNAVAILABLE",
            message: format!("Identity service unreachable: {e}"),
        })?;
        if !resp.status().is_success() {
            return Err(AuthError {
                status: StatusCode::SERVICE_UNAVAILABLE,
                code: "AUTH_UNAVAILABLE",
                message: "Failed to fetch JWKS".into(),
            });
        }
        let body: JwksResponse = resp.json().await.map_err(|_| AuthError {
            status: StatusCode::SERVICE_UNAVAILABLE,
            code: "AUTH_UNAVAILABLE",
            message: "Invalid JWKS payload".into(),
        })?;

        let mut map = HashMap::new();
        for k in body.keys {
            if k.kty == "RSA"
                && k.alg.as_deref().unwrap_or("RS256") == "RS256"
                && let (Some(n), Some(e)) = (k.n, k.e)
            {
                map.insert(k.kid, (n, e));
            }
        }
        *self.jwks_cache.write().await = map;
        Ok(())
    }

    async fn get_key_for_kid(&self, kid: &str) -> Result<(String, String), AuthError> {
        if let Some(found) = self.jwks_cache.read().await.get(kid).cloned() {
            return Ok(found);
        }
        // Key rotation support: refresh JWKS once on unknown kid
        self.refresh_jwks().await?;
        self.jwks_cache
            .read()
            .await
            .get(kid)
            .cloned()
            .ok_or_else(|| AuthError {
                status: StatusCode::UNAUTHORIZED,
                code: "INVALID_TOKEN",
                message: "Unknown signing key".into(),
            })
    }

    pub async fn authenticate_bearer(
        &self,
        auth_header: Option<&str>,
    ) -> Result<VerifiedActor, AuthError> {
        let raw_token = auth_header
            .and_then(|v| {
                v.strip_prefix("Bearer ")
                    .or_else(|| v.strip_prefix("bearer "))
            })
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .ok_or_else(|| AuthError {
                status: StatusCode::UNAUTHORIZED,
                code: "UNAUTHENTICATED",
                message: "Bearer token required".into(),
            })?;

        let header = decode_header(raw_token).map_err(|_| AuthError {
            status: StatusCode::UNAUTHORIZED,
            code: "INVALID_TOKEN",
            message: "Malformed JWT header".into(),
        })?;
        if header.alg != Algorithm::RS256 {
            return Err(AuthError {
                status: StatusCode::UNAUTHORIZED,
                code: "INVALID_TOKEN",
                message: "Unsupported JWT algorithm".into(),
            });
        }
        let kid = header.kid.ok_or_else(|| AuthError {
            status: StatusCode::UNAUTHORIZED,
            code: "INVALID_TOKEN",
            message: "Missing kid header".into(),
        })?;

        let (n, e) = self.get_key_for_kid(&kid).await?;
        let decoding_key = DecodingKey::from_rsa_components(&n, &e).map_err(|_| AuthError {
            status: StatusCode::UNAUTHORIZED,
            code: "INVALID_TOKEN",
            message: "Invalid RSA JWK".into(),
        })?;

        let mut validation = Validation::new(Algorithm::RS256);
        validation.set_issuer(&["suarakota-auth"]);
        validation.set_audience(&["suarakota-core"]);
        validation.validate_exp = true;

        let token_data =
            decode::<JwtClaims>(raw_token, &decoding_key, &validation).map_err(|_| AuthError {
                status: StatusCode::UNAUTHORIZED,
                code: "INVALID_TOKEN",
                message: "Token signature, issuer, audience, or expiry invalid".into(),
            })?;

        // Never trust JWT claims alone: perform live session & MFA assurance introspection
        let introspect_url = format!("{}/internal/auth/introspect", self.auth_url);
        let resp = self
            .http
            .post(&introspect_url)
            .header("x-internal-service-token", &self.internal_token)
            .json(&serde_json::json!({
                "subject": token_data.claims.sub,
                "session_id": token_data.claims.sid,
            }))
            .send()
            .await
            .map_err(|_| AuthError {
                status: StatusCode::SERVICE_UNAVAILABLE,
                code: "AUTH_INTROSPECTION_UNAVAILABLE",
                message: "Identity assurance unavailable (fail closed)".into(),
            })?;

        if !resp.status().is_success() {
            return Err(AuthError {
                status: StatusCode::SERVICE_UNAVAILABLE,
                code: "AUTH_INTROSPECTION_FAILED",
                message: "Identity introspection failed (fail closed)".into(),
            });
        }

        let live: IntrospectionResult = resp.json().await.map_err(|_| AuthError {
            status: StatusCode::SERVICE_UNAVAILABLE,
            code: "AUTH_INTROSPECTION_INVALID",
            message: "Invalid introspection response".into(),
        })?;

        if !live.active || !live.is_active {
            return Err(AuthError {
                status: StatusCode::UNAUTHORIZED,
                code: "SESSION_INACTIVE",
                message: "Session revoked, expired, or account deactivated".into(),
            });
        }

        let role = live.role.ok_or_else(|| AuthError {
            status: StatusCode::FORBIDDEN,
            code: "MISSING_ROLE",
            message: "Account has no active role".into(),
        })?;

        Ok(VerifiedActor {
            subject: live.subject,
            session_id: live.session_id,
            role,
            email_verified: live.email_verified,
            mfa_verified_in_session: live.mfa_verified_in_session,
        })
    }
}
