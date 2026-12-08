"""SuaraKota Milestone M0 end-to-end real integration test suite."""

from __future__ import annotations

import base64
from concurrent.futures import ThreadPoolExecutor
import hashlib
import hmac
import io
import json
import os
from pathlib import Path
import re
import struct
import subprocess
import time
import urllib.parse
import uuid

import boto3
from botocore.client import Config as BotoConfig
import httpx
from PIL import Image
import pytest

ROOT_DIR = Path(__file__).resolve().parents[2]
AUTH_DIR = ROOT_DIR / "services" / "auth"
CORE_DIR = ROOT_DIR / "services" / "core"
WORKER_BIN = CORE_DIR / "target" / "debug" / "suarakota-worker.exe"
if not WORKER_BIN.exists():
    WORKER_BIN = CORE_DIR / "target" / "release" / "suarakota-worker.exe"

CADDY_URL = "http://127.0.0.1:8088"
AUTH_DIRECT_URL = "http://127.0.0.1:3001"
CORE_DIRECT_URL = "http://127.0.0.1:3000"
AI_DIRECT_URL = "http://127.0.0.1:8000"
MAILPIT_URL = "http://127.0.0.1:8025"
S3_ENDPOINT = "http://127.0.0.1:9000"
INTERNAL_AUTH_TOKEN = "dev_only_internal_auth_token_change_me"
INTERNAL_AI_TOKEN = "dev_only_internal_ai_token_change_me"


def psql_exec(sql: str, user: str = "postgres") -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["docker", "exec", "-i", "suarakota-postgres", "psql", "-U", user, "-d", "suarakota", "-v", "ON_ERROR_STOP=1", "-t", "-A"],
        input=sql,
        text=True,
        capture_output=True,
        check=False,
    )


def provision_cli(*args: str) -> dict:
    proc = subprocess.run(
        ["npx", "tsx", "src/cli/provision.ts", *args],
        cwd=str(AUTH_DIR),
        text=True,
        capture_output=True,
        shell=True,
        check=True,
    )
    last_line = [ln.strip() for ln in proc.stdout.splitlines() if ln.strip().startswith("{")][-1]
    return json.loads(last_line)


def generate_totp(secret_b32: str, for_time: int | None = None) -> str:
    now = int(time.time()) if for_time is None else for_time
    counter = now // 30
    padded = secret_b32.upper() + "=" * ((8 - len(secret_b32) % 8) % 8)
    key = base64.b32decode(padded)
    msg = struct.pack(">Q", counter)
    digest = hmac.new(key, msg, hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    code = struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF
    return f"{code % 1_000_000:06d}"


def extract_totp_secret(totp_uri: str) -> str:
    parsed = urllib.parse.urlparse(totp_uri)
    qs = urllib.parse.parse_qs(parsed.query)
    return qs["secret"][0]


def make_jpeg_with_exif_gps() -> bytes:
    img = Image.new("RGB", (320, 240), color=(80, 90, 100))
    exif = Image.Exif()
    exif[0x010F] = "SuaraKotaTestCamera"
    exif[0x0110] = "M0Probe"
    gps_ifd = exif.get_ifd(0x8825)
    gps_ifd[1] = "S"
    gps_ifd[2] = (5.0, 24.0, 0.0)
    gps_ifd[3] = "E"
    gps_ifd[4] = (105.0, 15.0, 0.0)
    buf = io.BytesIO()
    img.save(buf, format="JPEG", exif=exif.tobytes())
    return buf.getvalue()


def make_valid_road_png() -> bytes:
    fixture = ROOT_DIR / "services" / "ai" / "fixtures" / "synthetic_road_valid.png"
    return fixture.read_bytes()


def fetch_latest_mail_for(email: str) -> str:
    for _ in range(20):
        r = httpx.get(f"{MAILPIT_URL}/api/v1/messages", timeout=5.0)
        r.raise_for_status()
        for msg in r.json().get("messages", []):
            if any(email.lower() == to.get("Address", "").lower() for to in msg.get("To", [])):
                detail = httpx.get(f"{MAILPIT_URL}/api/v1/message/{msg['ID']}", timeout=5.0).json()
                return detail.get("Text", "") or detail.get("HTML", "")
        time.sleep(0.25)
    raise AssertionError(f"Verification email not received in Mailpit for {email}")


def enroll_and_login_staff_mfa(email: str, password: str, auth_base: str = CADDY_URL) -> tuple[httpx.Client, str]:
    client = httpx.Client(base_url=auth_base, headers={"Origin": auth_base}, timeout=15.0)
    r = client.post("/api/auth/sign-in/email", json={"email": email, "password": password})
    assert r.status_code == 200, r.text
    en = client.post("/api/auth/two-factor/enable", json={"password": password})
    assert en.status_code == 200, en.text
    secret = extract_totp_secret(en.json()["totpURI"])
    code = generate_totp(secret)
    vr = client.post("/api/auth/two-factor/verify-totp", json={"code": code})
    assert vr.status_code == 200, vr.text

    # Sign in a fresh session and complete live TOTP challenge
    client2 = httpx.Client(base_url=auth_base, headers={"Origin": auth_base}, timeout=15.0)
    r2 = client2.post("/api/auth/sign-in/email", json={"email": email, "password": password})
    assert r2.status_code == 200, r2.text
    assert r2.json().get("twoFactorRedirect") is True
    vr2 = client2.post("/api/auth/two-factor/verify-totp", json={"code": generate_totp(secret)})
    assert vr2.status_code == 200, vr2.text
    tok = client2.get("/api/auth/token")
    assert tok.status_code == 200, tok.text
    return client2, tok.json()["token"]


def test_caddy_blocks_internal_routes() -> None:
    r = httpx.get(f"{CADDY_URL}/internal/auth/introspect", timeout=5.0)
    assert r.status_code == 403


def test_citizen_email_verification_media_exif_and_idempotency() -> None:
    uid = uuid.uuid4().hex[:8]
    email = f"citizen_{uid}@example.test"
    password = "TestPassword123!"

    c = httpx.Client(base_url=CADDY_URL, headers={"Origin": CADDY_URL}, timeout=10.0)
    su = c.post(
        "/api/auth/sign-up/email",
        json={"email": email, "password": password, "name": "Warga Uji", "phone": "081234567890"},
    )
    assert su.status_code == 200, su.text

    # Unverified citizen cannot sign in / submit
    si_fail = c.post("/api/auth/sign-in/email", json={"email": email, "password": password})
    assert si_fail.status_code in (401, 403), si_fail.text

    mail_text = fetch_latest_mail_for(email)
    m = re.search(r"https?://[^\s]+verify-email[^\s]+", mail_text)
    assert m, f"Verification URL missing in: {mail_text}"
    vr = c.get(m.group(0), follow_redirects=False)
    assert vr.status_code in (200, 302), vr.text

    si_ok = c.post("/api/auth/sign-in/email", json={"email": email, "password": password})
    assert si_ok.status_code == 200, si_ok.text
    jwt_token = c.get("/api/auth/token").json()["token"]
    auth_headers = {"Authorization": f"Bearer {jwt_token}"}

    # T20: Reject SVG disguised upload
    bad_up = c.post(
        "/api/v1/media/staged",
        headers=auth_headers,
        files={"file": ("evil.svg", b"<svg xmlns='http://www.w3.org/2000/svg'></svg>", "image/svg+xml")},
    )
    assert bad_up.status_code == 415, bad_up.text

    # T14: Upload JPEG with EXIF GPS; derivative must strip EXIF and raw S3 object must return 403 anonymously
    jpeg_bytes = make_jpeg_with_exif_gps()
    up = c.post(
        "/api/v1/media/staged",
        headers=auth_headers,
        files={"file": ("exif.jpg", jpeg_bytes, "image/jpeg")},
    )
    assert up.status_code == 201, up.text
    media_id = up.json()["data"]["media_id"]

    deriv = c.get(f"/api/v1/media/{media_id}", headers=auth_headers)
    assert deriv.status_code == 200
    with Image.open(io.BytesIO(deriv.content)) as out_img:
        assert len(out_img.getexif()) == 0, "Derivative still contains EXIF tags!"

    raw_key = psql_exec(f"SELECT raw_storage_key FROM app.media WHERE id = '{media_id}';").stdout.strip()
    assert raw_key.startswith("raw/")
    anon_s3 = httpx.get(f"{S3_ENDPOINT}/suarakota-private/{raw_key}", timeout=5.0)
    assert anon_s3.status_code in (401, 403), f"Raw S3 exposed: {anon_s3.status_code}"

    # T03: Submit report with Idempotency-Key
    idem_key = f"idem-{uid}"
    payload = {
        "category": "road_damage",
        "location": {"lat": -5.4012, "lng": 105.2512, "accuracy_m": 8.0},
        "media_ids": [media_id],
        "description": "Lubang sintetis uji M0",
    }
    r1 = c.post("/api/v1/reports", headers={**auth_headers, "Idempotency-Key": idem_key}, json=payload)
    assert r1.status_code == 201, r1.text
    ref1 = r1.json()["data"]["reference"]

    # Repeat exact same key + payload -> identical reference
    r2 = c.post("/api/v1/reports", headers={**auth_headers, "Idempotency-Key": idem_key}, json=payload)
    assert r2.status_code == 201, r2.text
    assert r2.json()["data"]["reference"] == ref1

    # Reuse key with changed payload -> 409
    changed = {**payload, "description": "Payload berubah"}
    r3 = c.post("/api/v1/reports", headers={**auth_headers, "Idempotency-Key": idem_key}, json=changed)
    assert r3.status_code == 409, r3.text


def test_postgis_nearby_candidates_and_explain() -> None:
    seed_sql = """
    INSERT INTO app.incidents (public_ref, category_id, location, status, visibility, public_title)
    SELECT 'SK-GEO-NEAR', id, ST_SetSRID(ST_MakePoint(105.25008, -5.40000), 4326)::geography, 'verified', 'published', 'Near Same Cat'
    FROM app.categories WHERE code = 'road_damage'
    ON CONFLICT (public_ref) DO UPDATE SET category_id = EXCLUDED.category_id, location = EXCLUDED.location, status = EXCLUDED.status, visibility = EXCLUDED.visibility, public_title = EXCLUDED.public_title;
    INSERT INTO app.incidents (public_ref, category_id, location, status, visibility, public_title)
    SELECT 'SK-GEO-FAR', id, ST_SetSRID(ST_MakePoint(105.25055, -5.40000), 4326)::geography, 'verified', 'published', 'Far Same Cat'
    FROM app.categories WHERE code = 'road_damage'
    ON CONFLICT (public_ref) DO UPDATE SET category_id = EXCLUDED.category_id, location = EXCLUDED.location, status = EXCLUDED.status, visibility = EXCLUDED.visibility, public_title = EXCLUDED.public_title;
    INSERT INTO app.incidents (public_ref, category_id, location, status, visibility, public_title)
    SELECT 'SK-GEO-WASTE', id, ST_SetSRID(ST_MakePoint(105.25003, -5.40000), 4326)::geography, 'verified', 'published', 'Near Diff Cat'
    FROM app.categories WHERE code = 'waste'
    ON CONFLICT (public_ref) DO UPDATE SET category_id = EXCLUDED.category_id, location = EXCLUDED.location, status = EXCLUDED.status, visibility = EXCLUDED.visibility, public_title = EXCLUDED.public_title;
    INSERT INTO app.incidents (public_ref, category_id, location, status, visibility, public_title)
    SELECT 'SK-GEO-PRIV', id, ST_SetSRID(ST_MakePoint(105.25003, -5.40000), 4326)::geography, 'submitted', 'private', 'Private Hidden'
    FROM app.categories WHERE code = 'road_damage'
    ON CONFLICT (public_ref) DO UPDATE SET category_id = EXCLUDED.category_id, location = EXCLUDED.location, status = EXCLUDED.status, visibility = EXCLUDED.visibility, public_title = EXCLUDED.public_title;
    """
    res = psql_exec(seed_sql)
    assert res.returncode == 0, res.stderr

    r = httpx.get(
        f"{CADDY_URL}/api/v1/public/incidents/nearby",
        params={"lat": -5.40000, "lng": 105.25000, "category": "road_damage", "radius_m": 15},
        timeout=5.0,
    )
    assert r.status_code == 200, r.text
    refs = [item["public_ref"] for item in r.json()["data"]]
    assert "SK-GEO-NEAR" in refs
    assert "SK-GEO-FAR" not in refs
    assert "SK-GEO-WASTE" not in refs
    assert "SK-GEO-PRIV" not in refs
    # Ensure strict public DTO (no citizen_id/raw media/internal score)
    first = r.json()["data"][0]
    assert set(first.keys()) == {"public_ref", "category", "title", "status", "location", "distance_m", "created_at"}

    explain = psql_exec(
        "EXPLAIN (ANALYZE, BUFFERS) SELECT id FROM app.incidents WHERE visibility = 'published' AND status IN ('verified','in_progress') AND ST_DWithin(location, ST_SetSRID(ST_MakePoint(105.25000, -5.40000), 4326)::geography, 15.0);"
    )
    assert explain.returncode == 0, explain.stderr
    assert "Execution Time" in explain.stdout


def test_mfa_assurance_observer_jwks_rotation_and_deactivation() -> None:
    uid = uuid.uuid4().hex[:8]
    op_email = f"op_{uid}@example.test"
    obs_email = f"obs_{uid}@example.test"
    pw = "StaffPass123!"

    provision_cli("--action", "create", "--email", op_email, "--name", "Op Uji", "--phone", "0811111111", "--role", "operator", "--password", pw)
    provision_cli("--action", "create", "--email", obs_email, "--name", "Obs Uji", "--phone", "0822222222", "--role", "observer", "--password", pw)

    # Create target incident in DB
    inc_id = str(uuid.uuid4())
    psql_exec(
        f"INSERT INTO app.incidents (id, public_ref, category_id, location, status, visibility) SELECT '{inc_id}', 'SK-MFA-{uid}', id, ST_SetSRID(ST_MakePoint(105.25, -5.40), 4326)::geography, 'submitted', 'private' FROM app.categories WHERE code='road_damage';"
    )

    # Enroll TOTP for operator, then open a SECOND session where TOTP is NOT verified in session (simulate missing live MFA)
    op_client_mfa, op_jwt_mfa = enroll_and_login_staff_mfa(op_email, pw)

    # Create unverified-MFA session row directly or sign in without completing TOTP and fetch token?
    # Better Auth won't issue a session before TOTP once 2FA is enabled, so verify that removing session_mfa_assurance (e.g. trusted-device / unassured session) fails closed with 403!
    psql_exec(f"DELETE FROM auth.session_mfa_assurance WHERE user_id = (SELECT id FROM auth.\"user\" WHERE email = '{op_email}');")
    no_mfa_claim = httpx.post(
        f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/claim",
        headers={"Authorization": f"Bearer {op_jwt_mfa}"},
        json={"revision": 1},
        timeout=5.0,
    )
    assert no_mfa_claim.status_code == 403, no_mfa_claim.text
    assert no_mfa_claim.json()["error"]["code"] == "MFA_REQUIRED"

    # Re-verify TOTP in live session (mark latest session assured for this operator)
    op_row = psql_exec(f"SELECT id FROM auth.\"user\" WHERE email = '{op_email}';").stdout.strip()
    sess_row = psql_exec(f"SELECT id FROM auth.session WHERE \"userId\" = '{op_row}' ORDER BY \"createdAt\" DESC LIMIT 1;").stdout.strip()
    psql_exec(f"INSERT INTO auth.session_mfa_assurance (session_id, user_id, method) VALUES ('{sess_row}', '{op_row}', 'totp') ON CONFLICT (session_id) DO NOTHING;")

    # Test JWKS rotation before claim
    rot = httpx.post(
        f"{AUTH_DIRECT_URL}/internal/auth/rotate-jwks",
        headers={"x-internal-service-token": INTERNAL_AUTH_TOKEN},
        timeout=5.0,
    )
    assert rot.status_code == 200, rot.text
    rotated_jwt = op_client_mfa.get("/api/auth/token").json()["token"]

    ok_claim = httpx.post(
        f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/claim",
        headers={"Authorization": f"Bearer {rotated_jwt}"},
        json={"revision": 1},
        timeout=5.0,
    )
    assert ok_claim.status_code == 200, ok_claim.text

    # Observer with live MFA: analytics 200, claim 403
    _, obs_jwt = enroll_and_login_staff_mfa(obs_email, pw)
    obs_read = httpx.get(
        f"{CADDY_URL}/api/v1/analytics/overview",
        headers={"Authorization": f"Bearer {obs_jwt}"},
        timeout=5.0,
    )
    assert obs_read.status_code == 200, obs_read.text
    obs_write = httpx.post(
        f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/claim",
        headers={"Authorization": f"Bearer {obs_jwt}"},
        json={"revision": 2},
        timeout=5.0,
    )
    assert obs_write.status_code == 403, obs_write.text

    # Forged / tampered JWT -> 401
    forged = rotated_jwt.rsplit(".", 1)[0] + ".invalidsig"
    assert (
        httpx.get(
            f"{CADDY_URL}/api/v1/analytics/overview",
            headers={"Authorization": f"Bearer {forged}"},
            timeout=5.0,
        ).status_code
        == 401
    )

    # Deactivate operator -> live introspection rejects previously valid JWT (401 SESSION_INACTIVE)
    provision_cli("--action", "deactivate", "--email", op_email)
    after_deact = httpx.post(
        f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/override",
        headers={"Authorization": f"Bearer {rotated_jwt}"},
        json={"priority": 80.0, "reason": "After deactivate"},
        timeout=5.0,
    )
    assert after_deact.status_code == 401, after_deact.text


def test_20_concurrent_claims_single_owner() -> None:
    uid = uuid.uuid4().hex[:8]
    pw = "RacePass123!"
    clients: list[httpx.Client] = []
    # Provision 20 distinct operators and keep session clients to refresh short-lived JWTs right before burst
    for i in range(20):
        em = f"race_{uid}_{i}@example.test"
        provision_cli("--action", "create", "--email", em, "--name", f"Race Op {i}", "--phone", "0812000000", "--role", "operator", "--password", pw)
        c, _ = enroll_and_login_staff_mfa(em, pw, auth_base=AUTH_DIRECT_URL)
        clients.append(c)

    try:
        tokens = [c.get("/api/auth/token").json()["token"] for c in clients]

        inc_id = str(uuid.uuid4())
        psql_exec(
            f"INSERT INTO app.incidents (id, public_ref, category_id, location, status, visibility) SELECT '{inc_id}', 'SK-RACE-{uid}', id, ST_SetSRID(ST_MakePoint(105.25, -5.40), 4326)::geography, 'submitted', 'private' FROM app.categories WHERE code='road_damage';"
        )

        def attempt(tok: str) -> int:
            r = httpx.post(
                f"{CORE_DIRECT_URL}/api/v1/ops/incidents/{inc_id}/claim",
                headers={"Authorization": f"Bearer {tok}"},
                json={"revision": 1},
                timeout=10.0,
            )
            return r.status_code

        with ThreadPoolExecutor(max_workers=20) as ex:
            statuses = list(ex.map(attempt, tokens))

        assert statuses.count(200) == 1, f"Expected 1 winner, got: {statuses}"
        assert statuses.count(409) == 19, f"Expected 19 conflicts, got: {statuses}"

        active_count = int(
            psql_exec(f"SELECT count(*) FROM app.assignments WHERE incident_id = '{inc_id}' AND released_at IS NULL;").stdout.strip()
        )
        assert active_count == 1
    finally:
        for c in clients:
            c.close()


def test_outbox_crash_recovery_fencing_ai_outage_and_override() -> None:
    uid = uuid.uuid4().hex[:8]
    # Prepare citizen & operator
    cit_email = f"cit_w_{uid}@example.test"
    op_email = f"op_w_{uid}@example.test"
    pw = "WorkerPass123!"
    provision_cli("--action", "create", "--email", cit_email, "--name", "Cit Worker", "--phone", "0813000000", "--role", "citizen", "--password", pw)
    provision_cli("--action", "create", "--email", op_email, "--name", "Op Worker", "--phone", "0814000000", "--role", "operator", "--password", pw)

    cit_c = httpx.Client(base_url=CADDY_URL, headers={"Origin": CADDY_URL}, timeout=10.0)
    assert cit_c.post("/api/auth/sign-in/email", json={"email": cit_email, "password": pw}).status_code == 200
    cit_jwt = cit_c.get("/api/auth/token").json()["token"]
    cit_h = {"Authorization": f"Bearer {cit_jwt}"}

    # Stage real synthetic road PNG
    up = cit_c.post("/api/v1/media/staged", headers=cit_h, files={"file": ("road.png", make_valid_road_png(), "image/png")})
    assert up.status_code == 201, up.text
    media_id = up.json()["data"]["media_id"]

    rep = cit_c.post(
        "/api/v1/reports",
        headers={**cit_h, "Idempotency-Key": f"w-{uid}"},
        json={
            "category": "road_damage",
            "location": {"lat": -5.402, "lng": 105.252, "accuracy_m": 5.0},
            "media_ids": [media_id],
            "description": "Worker crash & override test",
        },
    )
    assert rep.status_code == 201, rep.text
    inc_id = rep.json()["data"]["incident_id"]
    job_id = rep.json()["data"]["job_id"]
    rep_id = rep.json()["data"]["report_id"]

    # Simulate operator claim + manual override BEFORE late AI completes (T16)
    _, op_jwt = enroll_and_login_staff_mfa(op_email, pw)
    assert (
        httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/claim",
            headers={"Authorization": f"Bearer {op_jwt}"},
            json={"revision": 1},
            timeout=5.0,
        ).status_code
        == 200
    )
    assert (
        httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/override",
            headers={"Authorization": f"Bearer {op_jwt}"},
            json={"priority": 95.0, "reason": "Dekat sekolah"},
            timeout=5.0,
        ).status_code
        == 200
    )

    # Ensure no unrelated earlier test jobs sit ahead in the outbox queue
    psql_exec(f"UPDATE app.outbox_jobs SET state = 'failed', last_error_code = 'TEST_CLEANUP' WHERE id <> '{job_id}' AND state IN ('queued','leased');")

    # Simulate pre-inference crash: mark job leased with expired leased_until and stale token
    stale_token = str(uuid.uuid4())
    psql_exec(
        f"UPDATE app.outbox_jobs SET state = 'leased', lease_token = '{stale_token}', leased_until = now() - interval '1 minute' WHERE id = '{job_id}';"
    )

    # Run worker --once -> reclaims expired lease, calls live AI, saves assessment, preserves manual override!
    w = subprocess.run([str(WORKER_BIN), "--once"], cwd=str(CORE_DIR), text=True, capture_output=True, check=True)
    assert "processed=true" in w.stdout

    row = psql_exec(f"SELECT state, lease_token FROM app.outbox_jobs WHERE id = '{job_id}';").stdout.strip()
    state_val, new_token = row.split("|")
    assert state_val == "succeeded"
    assert new_token != stale_token

    # Prove stale fencing token update fails (0 rows)
    fenced_check = psql_exec(
        f"WITH u AS (UPDATE app.outbox_jobs SET state = 'failed' WHERE id = '{job_id}' AND lease_token = '{stale_token}' RETURNING 1) SELECT count(*) FROM u;"
    ).stdout.strip()
    assert fenced_check == "0"

    # T16: system_priority set by AI, effective_priority stays 95.0!
    prio = psql_exec(f"SELECT system_priority, effective_priority FROM app.incidents WHERE id = '{inc_id}';").stdout.strip()
    sys_p, eff_p = prio.split("|")
    assert float(sys_p) > 0.0
    assert float(eff_p) == 95.0

    # Least-privilege worker DB check: suarakota_worker cannot mutate incident status!
    deny_res = psql_exec(f"UPDATE app.incidents SET status = 'resolved' WHERE id = '{inc_id}';", user="suarakota_worker")
    assert deny_res.returncode != 0
    assert "permission denied" in deny_res.stderr.lower()

    # T06: AI outage preserves report and exhausts 3 attempts -> failed
    outage_job = str(uuid.uuid4())
    psql_exec(
        f"INSERT INTO app.outbox_jobs (id, kind, dedupe_key, payload, state, attempts, max_attempts) VALUES ('{outage_job}', 'ai_assessment', 'outage-{uid}', '{{\"report_id\":\"{rep_id}\",\"incident_id\":\"{inc_id}\",\"category\":\"road_damage\",\"model_version\":\"synthetic-poc-1\",\"s3_key\":\"raw/missing\",\"sha256\":\"0\"}}'::jsonb, 'queued', 0, 3);"
    )
    env_outage = {**os.environ, "AI_SERVICE_URL": "http://127.0.0.1:18999"}
    for _ in range(3):
        psql_exec(f"UPDATE app.outbox_jobs SET next_run_at = now() - interval '1 second' WHERE id = '{outage_job}';")
        subprocess.run([str(WORKER_BIN), "--once"], cwd=str(CORE_DIR), env=env_outage, check=True)
    outage_state = psql_exec(f"SELECT state, attempts FROM app.outbox_jobs WHERE id = '{outage_job}';").stdout.strip()
    assert outage_state == "failed|3"
    rep_still_there = psql_exec(f"SELECT count(*) FROM app.reports WHERE id = '{rep_id}';").stdout.strip()
    assert rep_still_there == "1"
