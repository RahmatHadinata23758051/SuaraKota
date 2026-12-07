"""SuaraKota Milestone M1 Foundations integration & fresh-install test suite."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import struct
import subprocess
import time
import urllib.parse
import uuid

import httpx
import pytest

ROOT_DIR = Path(__file__).resolve().parents[2]
AUTH_DIR = ROOT_DIR / "services" / "auth"
CORE_DIR = ROOT_DIR / "services" / "core"
SCHEMAS_SQL = ROOT_DIR / "infra" / "postgres" / "init" / "01-schemas.sql"

MIGRATE_BIN = CORE_DIR / "target" / "debug" / "suarakota-migrate.exe"
if not MIGRATE_BIN.exists():
    MIGRATE_BIN = CORE_DIR / "target" / "release" / "suarakota-migrate.exe"

CADDY_URL = "http://127.0.0.1:8088"
AUTH_DIRECT_URL = "http://127.0.0.1:3001"
CORE_DIRECT_URL = "http://127.0.0.1:3000"
MAILPIT_URL = "http://127.0.0.1:8025"


def psql_exec(sql: str, container: str = "suarakota-postgres", user: str = "postgres") -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [
            "docker",
            "exec",
            "-i",
            container,
            "psql",
            "-U",
            user,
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


def generate_totp(secret_b32: str) -> str:
    counter = int(time.time()) // 30
    padded = secret_b32.upper() + "=" * ((8 - len(secret_b32) % 8) % 8)
    key = base64.b32decode(padded)
    msg = struct.pack(">Q", counter)
    digest = hmac.new(key, msg, hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    code = struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF
    return f"{code % 1_000_000:06d}"


def extract_totp_secret(totp_uri: str) -> str:
    parsed = urllib.parse.urlparse(totp_uri)
    return urllib.parse.parse_qs(parsed.query)["secret"][0]


def test_fresh_install_migrations_and_append_only_triggers_t24() -> None:
    """T24 + FR-16: Clean PostGIS install, idempotent migration rerun, append-only audit triggers."""
    assert MIGRATE_BIN.exists(), f"suarakota-migrate binary not found at {MIGRATE_BIN}"
    container_name = f"suarakota-m1-fresh-{uuid.uuid4().hex[:8]}"
    fresh_port = "15439"

    subprocess.run(
        [
            "docker",
            "run",
            "-d",
            "--rm",
            "--name",
            container_name,
            "-e",
            "POSTGRES_DB=suarakota",
            "-e",
            "POSTGRES_USER=postgres",
            "-e",
            "POSTGRES_PASSWORD=sk_dev_postgres_admin_change_me",
            "-p",
            f"127.0.0.1:{fresh_port}:5432",
            "-v",
            f"{SCHEMAS_SQL}:/docker-entrypoint-initdb.d/01-schemas.sql:ro",
            "postgis/postgis:16-3.4-alpine",
        ],
        check=True,
        capture_output=True,
        text=True,
    )

    try:
        ready = False
        for _ in range(45):
            chk = psql_exec("SELECT 1;", container=container_name, user="suarakota_core")
            if chk.returncode == 0 and chk.stdout.strip() == "1":
                ready = True
                break
            time.sleep(1)
        assert ready, "Fresh PostGIS container did not become ready with suarakota_core role"

        env_fresh = os.environ.copy()
        env_fresh["DATABASE_AUTH_URL"] = (
            f"postgres://suarakota_auth:sk_dev_auth_pass_change_me@127.0.0.1:{fresh_port}/suarakota"
        )
        env_fresh["DATABASE_CORE_URL"] = (
            f"postgres://suarakota_core:sk_dev_core_pass_change_me@127.0.0.1:{fresh_port}/suarakota"
        )

        auth_mig = subprocess.run(
            ["npx", "tsx", "src/migrate.ts"],
            cwd=str(AUTH_DIR),
            env=env_fresh,
            shell=True,
            text=True,
            capture_output=True,
            check=False,
        )
        assert auth_mig.returncode == 0, f"Auth migrate failed: {auth_mig.stderr}\n{auth_mig.stdout}"

        # Run core migration twice to prove idempotency + checksum verification
        for attempt in range(2):
            core_mig = subprocess.run(
                [str(MIGRATE_BIN)],
                cwd=str(CORE_DIR),
                env=env_fresh,
                text=True,
                capture_output=True,
                check=False,
            )
            assert core_mig.returncode == 0, f"Core migrate #{attempt+1} failed: {core_mig.stderr}\n{core_mig.stdout}"

        tables_res = psql_exec(
            """
            SELECT table_name FROM information_schema.tables
            WHERE table_schema = 'app'
            ORDER BY table_name;
            """,
            container=container_name,
        )
        assert tables_res.returncode == 0
        app_tables = set(tables_res.stdout.splitlines())
        expected_app_tables = {
            "assessments",
            "assignments",
            "audit_events",
            "categories",
            "idempotency_keys",
            "incidents",
            "media",
            "model_versions",
            "notifications",
            "outbox_jobs",
            "priority_overrides",
            "public_updates",
            "reopen_requests",
            "reports",
            "schema_migrations",
            "score_history",
            "scoring_versions",
            "status_events",
        }
        assert expected_app_tables.issubset(app_tables), f"Missing app tables: {expected_app_tables - app_tables}"

        # Verify append-only trigger on app.audit_events
        app_audit_id = str(uuid.uuid4())
        ins_app = psql_exec(
            f"INSERT INTO app.audit_events (id, actor_role, action, entity_type) VALUES ('{app_audit_id}', 'system', 'm1_test', 'migration');",
            container=container_name,
            user="suarakota_core",
        )
        assert ins_app.returncode == 0, ins_app.stderr
        upd_app = psql_exec(
            f"UPDATE app.audit_events SET action = 'tampered' WHERE id = '{app_audit_id}';",
            container=container_name,
            user="suarakota_core",
        )
        assert upd_app.returncode != 0 and "append-only" in upd_app.stderr.lower()
        del_app = psql_exec(
            f"DELETE FROM app.audit_events WHERE id = '{app_audit_id}';",
            container=container_name,
            user="suarakota_core",
        )
        assert del_app.returncode != 0 and "append-only" in del_app.stderr.lower()

        # Verify append-only trigger on auth.auth_audit_events
        auth_audit_id = str(uuid.uuid4())
        ins_auth = psql_exec(
            f"INSERT INTO auth.auth_audit_events (id, action, actor_source, correlation_id) VALUES ('{auth_audit_id}', 'm1_test', 'test', '{uuid.uuid4()}');",
            container=container_name,
            user="suarakota_auth",
        )
        assert ins_auth.returncode == 0, ins_auth.stderr
        upd_auth = psql_exec(
            f"UPDATE auth.auth_audit_events SET action = 'tampered' WHERE id = '{auth_audit_id}';",
            container=container_name,
            user="suarakota_auth",
        )
        assert upd_auth.returncode != 0 and "append-only" in upd_auth.stderr.lower()
    finally:
        subprocess.run(["docker", "stop", container_name], check=False, capture_output=True)


def test_foundation_health_categories_and_public_dto_boundary_t01_t14() -> None:
    """T01 + T14: Public readiness, categories, summary, and public incidents DTO isolation."""
    with httpx.Client(headers={"Origin": CADDY_URL}, timeout=15.0) as client:
        r_ready_core = client.get(f"{CADDY_URL}/api/v1/health/ready")
        assert r_ready_core.status_code == 200
        assert r_ready_core.json() == {"status": "ready"}

        r_ready_auth = client.get(f"{AUTH_DIRECT_URL}/health/ready")
        assert r_ready_auth.status_code == 200
        assert r_ready_auth.json() == {"status": "ready"}

        r_cats = client.get(f"{CADDY_URL}/api/v1/categories")
        assert r_cats.status_code == 200
        cats = r_cats.json()["data"]
        codes = {c["code"] for c in cats}
        assert {"road_damage", "waste", "drainage"}.issubset(codes)

        r_sum = client.get(f"{CADDY_URL}/api/v1/public/summary")
        assert r_sum.status_code == 200
        sum_data = r_sum.json()["data"]
        assert "total_published" in sum_data
        assert {"verified", "in_progress", "resolved"}.issubset(sum_data["by_status"].keys())

        # Insert one published and one private incident to verify public listing filter & allowlist
        uid = uuid.uuid4().hex[:8]
        pub_id = str(uuid.uuid4())
        priv_id = str(uuid.uuid4())
        ins = psql_exec(
            f"""
            INSERT INTO app.incidents (id, public_ref, category_id, location, status, visibility, public_title, published_at)
            SELECT '{pub_id}', 'SK-PUB-{uid}', id, ST_SetSRID(ST_MakePoint(105.25, -5.40), 4326)::geography, 'verified', 'published', 'Jalan Berlubang Publik', now()
            FROM app.categories WHERE code = 'road_damage';
            INSERT INTO app.incidents (id, public_ref, category_id, location, status, visibility, public_title)
            SELECT '{priv_id}', 'SK-PRV-{uid}', id, ST_SetSRID(ST_MakePoint(105.25, -5.40), 4326)::geography, 'submitted', 'private', 'Rahasia Warga'
            FROM app.categories WHERE code = 'road_damage';
            """,
            user="suarakota_core",
        )
        assert ins.returncode == 0, ins.stderr

        try:
            r_inc = client.get(f"{CADDY_URL}/api/v1/public/incidents?limit=50")
            assert r_inc.status_code == 200
            items = r_inc.json()["data"]
            refs = {it["public_ref"] for it in items}
            assert f"SK-PUB-{uid}" in refs
            assert f"SK-PRV-{uid}" not in refs

            sample = next(it for it in items if it["public_ref"] == f"SK-PUB-{uid}")
            assert set(sample.keys()) == {
                "public_ref",
                "category",
                "title",
                "location",
                "status",
                "published_at",
                "created_at",
                "community_count",
            }
            assert set(sample["location"].keys()) == {"lat", "lng"}
        finally:
            psql_exec(
                f"DELETE FROM app.incidents WHERE id IN ('{pub_id}', '{priv_id}');",
                user="suarakota_core",
            )


def test_signup_blocks_role_escalation_and_cli_audits_t15_fr17() -> None:
    """FR-02 + FR-17 + T15: Browser role escalation denied; CLI provisioning audited without secrets."""
    uid = uuid.uuid4().hex[:8]
    citizen_email = f"m1.citizen.{uid}@suarakota.local"
    password = "TestPassword123!"

    with httpx.Client(headers={"Origin": CADDY_URL}, timeout=15.0) as client:
        # Unauthenticated /me/context must fail closed with 401
        r_anon = client.get(f"{CADDY_URL}/api/v1/me/context")
        assert r_anon.status_code == 401

        # Attempt browser role escalation during citizen sign-up
        r_signup = client.post(
            f"{CADDY_URL}/api/auth/sign-up/email",
            json={
                "email": citizen_email,
                "password": password,
                "name": "Warga M1 Test",
                "phone": "081234567890",
                "role": "operator",
            },
        )
        assert r_signup.status_code in (200, 201), r_signup.text

        # Verify DB forced role to 'citizen'
        role_chk = psql_exec(f"SELECT role FROM auth.\"user\" WHERE email = '{citizen_email}';")
        assert role_chk.returncode == 0
        assert role_chk.stdout.strip() == "citizen"

        # Fetch Mailpit link and verify email
        verify_url = None
        for _ in range(15):
            msgs = client.get(f"{MAILPIT_URL}/api/v1/messages").json().get("messages", [])
            match = next(
                (m for m in msgs if any(t.get("Address") == citizen_email for t in m.get("To", []))),
                None,
            )
            if match:
                detail = client.get(f"{MAILPIT_URL}/api/v1/message/{match['ID']}").json()
                found = re.search(r"https?://[^\s]+", detail.get("Text", ""))
                if found:
                    verify_url = found.group(0)
                    break
            time.sleep(0.5)
        assert verify_url, "Verification email not found in Mailpit"
        assert client.get(verify_url, follow_redirects=False).status_code in (200, 302)

        assert client.post(
            f"{CADDY_URL}/api/auth/sign-in/email",
            json={"email": citizen_email, "password": password},
        ).status_code == 200
        jwt_tok = client.get(f"{CADDY_URL}/api/auth/token").json()["token"]
        r_ctx = client.get(
            f"{CADDY_URL}/api/v1/me/context",
            headers={"Authorization": f"Bearer {jwt_tok}"},
        )
        assert r_ctx.status_code == 200
        ctx = r_ctx.json()["data"]
        assert ctx["role"] == "citizen"
        assert ctx["email_verified"] is True
        assert ctx["mfa_verified_in_session"] is False

        # Provision an operator via CLI and confirm audit record + live MFA gate on /me/context
        op_email = f"m1.op.{uid}@suarakota.local"
        created = provision_cli(
            "--action",
            "create",
            "--email",
            op_email,
            "--name",
            "Operator M1",
            "--phone",
            "081299998888",
            "--role",
            "operator",
            "--password",
            password,
            "--reason",
            "m1_integration_test",
        )
        assert created["role"] == "operator"
        assert "audit_correlation" in created

        audit_chk = psql_exec(
            f"SELECT action, target_role, reason FROM auth.auth_audit_events WHERE correlation_id = '{created['audit_correlation']}';"
        )
        assert audit_chk.returncode == 0
        assert "provision_create|operator|m1_integration_test" in audit_chk.stdout

        # Operator logs in WITHOUT TOTP first -> /me/context shows mfa_verified_in_session = False
        op_client = httpx.Client(headers={"Origin": CADDY_URL}, timeout=15.0)
        assert op_client.post(
            f"{CADDY_URL}/api/auth/sign-in/email",
            json={"email": op_email, "password": password},
        ).status_code == 200
        op_jwt_pre = op_client.get(f"{CADDY_URL}/api/auth/token").json()["token"]
        r_op_ctx_pre = op_client.get(
            f"{CADDY_URL}/api/v1/me/context",
            headers={"Authorization": f"Bearer {op_jwt_pre}"},
        )
        assert r_op_ctx_pre.status_code == 200
        assert r_op_ctx_pre.json()["data"]["role"] == "operator"
        assert r_op_ctx_pre.json()["data"]["mfa_verified_in_session"] is False

        # Enable + verify TOTP, then sign in a fresh session and check /me/context shows mfa_verified_in_session = True
        r_en = op_client.post(
            f"{CADDY_URL}/api/auth/two-factor/enable",
            json={"password": password},
        )
        assert r_en.status_code == 200, r_en.text
        secret = extract_totp_secret(r_en.json()["totpURI"])
        r_ver = op_client.post(
            f"{CADDY_URL}/api/auth/two-factor/verify-totp",
            json={"code": generate_totp(secret)},
        )
        assert r_ver.status_code == 200, r_ver.text
        op_client.close()

        op_client_mfa = httpx.Client(headers={"Origin": CADDY_URL}, timeout=15.0)
        try:
            r_login_mfa = op_client_mfa.post(
                f"{CADDY_URL}/api/auth/sign-in/email",
                json={"email": op_email, "password": password},
            )
            assert r_login_mfa.status_code == 200, r_login_mfa.text
            assert r_login_mfa.json().get("twoFactorRedirect") is True
            r_totp_mfa = op_client_mfa.post(
                f"{CADDY_URL}/api/auth/two-factor/verify-totp",
                json={"code": generate_totp(secret)},
            )
            assert r_totp_mfa.status_code == 200, r_totp_mfa.text
            op_jwt_post = op_client_mfa.get(f"{CADDY_URL}/api/auth/token").json()["token"]
            r_op_ctx_post = op_client_mfa.get(
                f"{CADDY_URL}/api/v1/me/context",
                headers={"Authorization": f"Bearer {op_jwt_post}"},
            )
            assert r_op_ctx_post.status_code == 200
            assert r_op_ctx_post.json()["data"]["mfa_verified_in_session"] is True
        finally:
            op_client_mfa.close()

        # List CLI action must not emit password hashes
        listed = provision_cli("--action", "list")
        assert listed["action"] == "list"
        assert "password" not in json.dumps(listed).lower()

        deactivated = provision_cli(
            "--action", "deactivate", "--email", op_email, "--reason", "m1_cleanup"
        )
        assert deactivated["action"] == "deactivate"
