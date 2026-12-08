"""SuaraKota Milestone M7 Security Hardening & Negative Threat Tests (T20, NFR-04/05)."""

from __future__ import annotations

import io
import os
from pathlib import Path
import re
import subprocess
import time
import uuid

import httpx
from PIL import Image

ROOT_DIR = Path(__file__).resolve().parents[2]
CADDY_URL = "http://127.0.0.1:8088"
AI_DIRECT_URL = "http://127.0.0.1:8000"
MAILPIT_URL = "http://127.0.0.1:8025"


def _load_env_var(name: str, default: str) -> str:
    env_file = ROOT_DIR / "infra" / ".env"
    if env_file.exists():
        for line in env_file.read_text(encoding="utf-8").splitlines():
            if line.startswith(f"{name}="):
                return line.split("=", 1)[1].strip()
    return os.environ.get(name, default)


def _psql_exec(sql: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [
            "docker",
            "exec",
            "-i",
            "suarakota-postgres",
            "psql",
            "-U",
            "postgres",
            "-d",
            "suarakota",
            "-v",
            "ON_ERROR_STOP=1",
            "-t",
            "-A",
        ],
        input=sql,
        text=True,
        capture_output=True,
        check=False,
    )


def _register_verified_citizen(email: str, password: str, extra_fields: dict | None = None) -> tuple[httpx.Client, str]:
    client = httpx.Client(headers={"Origin": CADDY_URL}, timeout=15.0)
    body = {"email": email, "password": password, "name": "Warga Uji M7", "phone": "081200007777"}
    if extra_fields:
        body.update(extra_fields)
    r_su = client.post(f"{CADDY_URL}/api/auth/sign-up/email", json=body)
    assert r_su.status_code in (200, 201), r_su.text

    verify_url = None
    for _ in range(15):
        msgs = httpx.get(f"{MAILPIT_URL}/api/v1/messages", timeout=5.0).json().get("messages", [])
        match = next((m for m in msgs if any(t.get("Address") == email for t in m.get("To", []))), None)
        if match:
            detail = httpx.get(f"{MAILPIT_URL}/api/v1/message/{match['ID']}", timeout=5.0).json()
            found = re.search(r"https?://[^\s]+", detail.get("Text", ""))
            if found:
                verify_url = found.group(0)
                break
        time.sleep(0.4)
    assert verify_url
    assert client.get(verify_url, follow_redirects=False).status_code in (200, 302)
    assert client.post(f"{CADDY_URL}/api/auth/sign-in/email", json={"email": email, "password": password}).status_code == 200
    tok = client.get(f"{CADDY_URL}/api/auth/token").json()["token"]
    return client, tok


def test_m7_security_headers_and_internal_ingress_blocked() -> None:
    """NFR-04: Caddy emits defense-in-depth security headers, strips Server header, and blocks /internal/*."""
    res = httpx.get(f"{CADDY_URL}/api/v1/categories", timeout=10.0)
    assert res.status_code == 200, res.text
    assert res.headers.get("x-content-type-options") == "nosniff"
    assert res.headers.get("x-frame-options") == "DENY"
    assert res.headers.get("referrer-policy") == "strict-origin-when-cross-origin"
    assert "default-src 'self'" in res.headers.get("content-security-policy", "")
    assert "server" not in res.headers

    for internal_path in ("/internal/auth/introspect", "/internal/inference", "/internal/models"):
        blocked = httpx.get(f"{CADDY_URL}{internal_path}", timeout=5.0)
        assert blocked.status_code == 403, f"Expected 403 on {internal_path}, got {blocked.status_code}"


def test_m7_malicious_upload_svg_html_oversize_and_path_traversal_t20() -> None:
    """T20: Reject SVG, HTML polyglots, oversize uploads, and neutralize filename path traversal."""
    uid = uuid.uuid4().hex[:8]
    client, tok = _register_verified_citizen(f"m7up-{uid}@suarakota.local", "CitizenPass!23")
    try:
        svg_bytes = b'<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>'
        r_svg = httpx.post(
            f"{CADDY_URL}/api/v1/media/staged",
            headers={"Authorization": f"Bearer {tok}"},
            files={"file": ("evil.svg", svg_bytes, "image/svg+xml")},
            timeout=10.0,
        )
        assert r_svg.status_code in (400, 415, 422), r_svg.text

        r_svg_spoof = httpx.post(
            f"{CADDY_URL}/api/v1/media/staged",
            headers={"Authorization": f"Bearer {tok}"},
            files={"file": ("spoof.png", svg_bytes, "image/png")},
            timeout=10.0,
        )
        assert r_svg_spoof.status_code in (400, 415, 422), r_svg_spoof.text

        html_bytes = b"<!doctype html><html><script>alert('xss')</script></html>"
        r_html = httpx.post(
            f"{CADDY_URL}/api/v1/media/staged",
            headers={"Authorization": f"Bearer {tok}"},
            files={"file": ("poly.jpg", html_bytes, "image/jpeg")},
            timeout=10.0,
        )
        assert r_html.status_code in (400, 415, 422), r_html.text

        oversize_bytes = b"\x89PNG\r\n\x1a\n" + (b"\x00" * (11 * 1024 * 1024))
        r_big = httpx.post(
            f"{CADDY_URL}/api/v1/media/staged",
            headers={"Authorization": f"Bearer {tok}"},
            files={"file": ("big.png", oversize_bytes, "image/png")},
            timeout=20.0,
        )
        assert r_big.status_code in (400, 413, 422), r_big.text

        buf = io.BytesIO()
        Image.new("RGB", (128, 128), (40, 80, 120)).save(buf, format="PNG")
        r_trav = httpx.post(
            f"{CADDY_URL}/api/v1/media/staged",
            headers={"Authorization": f"Bearer {tok}"},
            files={"file": ("../../etc/passwd.png", buf.getvalue(), "image/png")},
            timeout=10.0,
        )
        assert r_trav.status_code == 201, r_trav.text
        media_id = r_trav.json()["data"]["media_id"]
        stored_key = _psql_exec(f"SELECT raw_storage_key FROM app.media WHERE id = '{media_id}';").stdout.strip()
        assert stored_key.startswith("raw/")
        assert ".." not in stored_key and "passwd" not in stored_key
    finally:
        client.close()


def test_m7_ai_ssrf_and_unauthorized_internal_rejected_t20() -> None:
    """T20: AI inference rejects missing service token and SSRF/traversal S3 keys."""
    unauth = httpx.post(
        f"{AI_DIRECT_URL}/internal/inference",
        json={
            "schema_version": "1.0",
            "job_id": str(uuid.uuid4()),
            "report_id": str(uuid.uuid4()),
            "category": "road_damage",
            "model_version": "synthetic-poc-1",
            "s3_key": "raw/sample.png",
            "sha256": "0" * 64,
        },
        timeout=5.0,
    )
    assert unauth.status_code == 401, unauth.text

    ai_token = _load_env_var("INTERNAL_AI_SERVICE_TOKEN", "dev_only_internal_ai_token_change_me")
    for bad_key in (
        "http://169.254.169.254/latest/meta-data",
        "../secret.png",
        "/etc/passwd",
        "raw/../../secret",
    ):
        res = httpx.post(
            f"{AI_DIRECT_URL}/internal/inference",
            headers={"x-internal-service-token": ai_token},
            json={
                "schema_version": "1.0",
                "job_id": str(uuid.uuid4()),
                "report_id": str(uuid.uuid4()),
                "category": "road_damage",
                "model_version": "synthetic-poc-1",
                "s3_key": bad_key,
                "sha256": "0" * 64,
            },
            timeout=5.0,
        )
        assert res.status_code in (400, 422), f"Expected 400/422 for {bad_key}, got {res.status_code}: {res.text}"


def test_m7_sqli_xss_cross_origin_and_forged_role_t20() -> None:
    """T20: Cross-origin sign-up rejected, client role injection ignored, forged JWT denied, and SQLi/XSS parameterized."""
    uid = uuid.uuid4().hex[:8]

    cross_origin = httpx.post(
        f"{CADDY_URL}/api/auth/sign-up/email",
        headers={"Origin": "https://evil.example"},
        json={
            "email": f"m7evil-{uid}@suarakota.local",
            "password": "CitizenPass!23",
            "name": "Evil Origin",
            "phone": "081200001111",
        },
        timeout=10.0,
    )
    assert cross_origin.status_code == 403, cross_origin.text

    # Client supplies role="operator" during signup -> server ignores and provisions citizen
    client, tok = _register_verified_citizen(
        f"m7role-{uid}@suarakota.local",
        "CitizenPass!23",
        extra_fields={"role": "operator"},
    )
    try:
        ctx = httpx.get(
            f"{CADDY_URL}/api/v1/me/context",
            headers={"Authorization": f"Bearer {tok}"},
            timeout=10.0,
        )
        assert ctx.status_code == 200 and ctx.json()["data"]["role"] == "citizen"

        # Unsigned/forged Bearer JWT on internal endpoint -> 401
        forged = httpx.get(
            f"{CADDY_URL}/api/v1/ops/queue",
            headers={"Authorization": "Bearer eyJhbGciOiJub25lIn0.eyJzdWIiOiJvcCIsInJvbGUiOiJvcGVyYXRvciJ9."},
            timeout=10.0,
        )
        assert forged.status_code == 401, forged.text

        # Parameterized SQLi + XSS payload stored literally without executing SQL or breaking table
        buf = io.BytesIO()
        Image.new("RGB", (128, 128), (120, 60, 40)).save(buf, format="PNG")
        up = httpx.post(
            f"{CADDY_URL}/api/v1/media/staged",
            headers={"Authorization": f"Bearer {tok}"},
            files={"file": ("safe.png", buf.getvalue(), "image/png")},
            timeout=10.0,
        )
        assert up.status_code == 201, up.text
        sqli_xss = "<script>alert('m7')</script>'; DROP TABLE app.incidents; --"
        rep = httpx.post(
            f"{CADDY_URL}/api/v1/reports",
            headers={"Authorization": f"Bearer {tok}", "Idempotency-Key": f"m7sqli-{uid}"},
            json={
                "category": "drainage",
                "location": {"lat": -6.7100, "lng": 106.9100, "accuracy_m": 10.0, "source": "gps"},
                "description": sqli_xss,
                "media_ids": [up.json()["data"]["media_id"]],
            },
            timeout=10.0,
        )
        assert rep.status_code == 201, rep.text
        inc_count = int(_psql_exec("SELECT count(*) FROM app.incidents;").stdout.strip())
        assert inc_count >= 1
    finally:
        client.close()
