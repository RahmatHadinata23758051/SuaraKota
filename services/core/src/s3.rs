use chrono::Utc;
use hmac::{Hmac, Mac};
use reqwest::Client;
use sha2::{Digest, Sha256};

type HmacSha256 = Hmac<Sha256>;

#[derive(Clone, Debug)]
pub struct S3Client {
    client: Client,
    endpoint: String,
    bucket: String,
    region: String,
    access_key: String,
    secret_key: String,
}

impl S3Client {
    pub fn new(
        endpoint: String,
        bucket: String,
        region: String,
        access_key: String,
        secret_key: String,
    ) -> Self {
        Self {
            client: Client::new(),
            endpoint: endpoint.trim_end_matches('/').to_owned(),
            bucket,
            region,
            access_key,
            secret_key,
        }
    }

    pub async fn put_object(
        &self,
        key: &str,
        bytes: &[u8],
        content_type: &str,
    ) -> Result<(), String> {
        self.signed_request("PUT", key, bytes, Some(content_type))
            .await
            .map(|_| ())
    }

    pub async fn get_object(&self, key: &str) -> Result<Vec<u8>, String> {
        self.signed_request("GET", key, &[], None).await
    }

    async fn signed_request(
        &self,
        method: &str,
        key: &str,
        payload: &[u8],
        content_type: Option<&str>,
    ) -> Result<Vec<u8>, String> {
        let now = Utc::now();
        let amz_date = now.format("%Y%m%dT%H%M%SZ").to_string();
        let date_stamp = now.format("%Y%m%d").to_string();

        let clean_key = key.trim_start_matches('/');
        let canonical_uri = format!("/{}/{}", self.bucket, clean_key);
        let url = format!("{}{}", self.endpoint, canonical_uri);

        let host = self
            .endpoint
            .strip_prefix("http://")
            .or_else(|| self.endpoint.strip_prefix("https://"))
            .unwrap_or(&self.endpoint)
            .split('/')
            .next()
            .unwrap_or("127.0.0.1:9000");

        let payload_hash = hex::encode(Sha256::digest(payload));

        let canonical_headers = format!(
            "host:{host}\nx-amz-content-sha256:{payload_hash}\nx-amz-date:{amz_date}\n"
        );
        let signed_headers = "host;x-amz-content-sha256;x-amz-date";

        let canonical_request = format!(
            "{method}\n{canonical_uri}\n\n{canonical_headers}\n{signed_headers}\n{payload_hash}"
        );
        let canonical_req_hash = hex::encode(Sha256::digest(canonical_request.as_bytes()));

        let credential_scope = format!("{date_stamp}/{}/s3/aws4_request", self.region);
        let string_to_sign =
            format!("AWS4-HMAC-SHA256\n{amz_date}\n{credential_scope}\n{canonical_req_hash}");

        let k_secret = format!("AWS4{}", self.secret_key);
        let k_date = hmac_sha256(k_secret.as_bytes(), date_stamp.as_bytes());
        let k_region = hmac_sha256(&k_date, self.region.as_bytes());
        let k_service = hmac_sha256(&k_region, b"s3");
        let k_signing = hmac_sha256(&k_service, b"aws4_request");
        let signature = hex::encode(hmac_sha256(&k_signing, string_to_sign.as_bytes()));

        let authorization = format!(
            "AWS4-HMAC-SHA256 Credential={}/{}, SignedHeaders={}, Signature={}",
            self.access_key, credential_scope, signed_headers, signature
        );

        let mut req = match method {
            "PUT" => self.client.put(&url).body(payload.to_vec()),
            "GET" => self.client.get(&url),
            _ => return Err(format!("Unsupported S3 method: {method}")),
        };

        req = req
            .header("host", host)
            .header("x-amz-date", &amz_date)
            .header("x-amz-content-sha256", &payload_hash)
            .header("authorization", authorization);

        if let Some(ct) = content_type {
            req = req.header("content-type", ct);
        }

        let resp = req
            .send()
            .await
            .map_err(|e| format!("S3 transport error: {e}"))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(format!("S3 error HTTP {status}: {text}"));
        }

        let body = resp
            .bytes()
            .await
            .map_err(|e| format!("S3 read body error: {e}"))?;
        Ok(body.to_vec())
    }
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut mac = HmacSha256::new_from_slice(key).expect("HMAC accepts any key size");
    mac.update(data);
    mac.finalize().into_bytes().to_vec()
}
