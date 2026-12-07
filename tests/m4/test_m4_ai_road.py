"""SuaraKota Milestone M4 AI Road end-to-end integration test suite."""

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
CORE_DIR = ROOT_DIR / "services" / "core"
AUTH_DIR = ROOT_DIR / "services" / "auth"
AI_FIXTURES_DIR = ROOT_DIR / "services" / "ai" / "fixtures"
CADDY_URL = "http://127.0.0.1:8088"
AUTH_DIRECT_URL = "http://127.0.0.1:3001"
AI_DIRECT_URL = "http://127.0.0.1:8000"
MAILPIT_URL = "http://127.0.0.1:8025"

WORKER_BIN = CORE_DIR / "target" / "debug" / "suarakota-worker.exe"
REGISTER_MODEL_BIN = CORE_DIR / "target" / "debug" / "suarakota-register-model.exe"
ROAD_FIXTURE_META = AI_FIXTURES_DIR / "road_seg_fixture_meta.json"
REAL_PDD_META = ROOT_DIR / "services" / "ai" / "models" / "road_damage" / "road-pdd2026-v1" / "metadata.json"


def _load_env_var(name: str, default: str = "") -> str:
    val = os.environ.get(name, "")
    if val:
        return val
    env_file = ROOT_DIR / "infra" / ".env"
    if env_file.exists():
        for line in env_file.read_text(encoding="utf-8").splitlines():
            if "=" in line and not line.lstrip().startswith("#"):
                k, v = line.split("=", 1)
                if k.strip() == name:
                    return v.strip().strip('"').strip("'")
    return default


def psql_exec(sql: str, user: str = "postgres") -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [
            "docker",
            "exec",
            "-i",
            "suarakota-postgres",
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


def register_model(meta_path: Path = ROAD_FIXTURE_META, activate: bool = False, deactivate: bool = False) -> dict:
    cmd = [str(REGISTER_MODEL_BIN), "--metadata", str(meta_path)]
    if activate:
        cmd.append("--activate")
    if deactivate:
        cmd.append("--deactivate")
    proc = subprocess.run(cmd, cwd=str(CORE_DIR), text=True, capture_output=True, check=True)
    return json.loads([ln for ln in proc.stdout.splitlines() if ln.strip().startswith("{")][-1])


def run_worker_until_job(job_id: str, max_runs: int = 12) -> str:
    for _ in range(max_runs):
        state = psql_exec(f"SELECT state FROM app.outbox_jobs WHERE id = '{job_id}';").stdout.strip()
        if state in ("succeeded", "failed"):
            return state
        subprocess.run([str(WORKER_BIN), "--once"], cwd=str(CORE_DIR), check=True, capture_output=True, text=True)
    return psql_exec(f"SELECT state FROM app.outbox_jobs WHERE id = '{job_id}';").stdout.strip()


def provision_cli(*args: str) -> dict:
    proc = subprocess.run(
        ["npx", "tsx", "src/cli/provision.ts", "--action", "create", "--phone", "081200000000", *args],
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
    return urllib.parse.parse_qs(urllib.parse.urlparse(totp_uri).query)["secret"][0]


def enroll_and_login_staff_mfa(email: str, password: str) -> tuple[httpx.Client, str]:
    client = httpx.Client(base_url=AUTH_DIRECT_URL, headers={"Origin": AUTH_DIRECT_URL}, timeout=15.0)
    assert client.post("/api/auth/sign-in/email", json={"email": email, "password": password}).status_code == 200
    en = client.post("/api/auth/two-factor/enable", json={"password": password})
    assert en.status_code == 200, en.text
    secret = extract_totp_secret(en.json()["totpURI"])
    assert client.post("/api/auth/two-factor/verify-totp", json={"code": generate_totp(secret)}).status_code == 200
    client.close()

    mfa_client = httpx.Client(base_url=AUTH_DIRECT_URL, headers={"Origin": AUTH_DIRECT_URL}, timeout=15.0)
    r2 = mfa_client.post("/api/auth/sign-in/email", json={"email": email, "password": password})
    assert r2.status_code == 200 and r2.json().get("twoFactorRedirect") is True
    assert mfa_client.post("/api/auth/two-factor/verify-totp", json={"code": generate_totp(secret)}).status_code == 200
    tok = mfa_client.get("/api/auth/token").json()["token"]
    return mfa_client, tok


def register_citizen(email: str, password: str) -> tuple[httpx.Client, str]:
    client = httpx.Client(headers={"Origin": CADDY_URL}, timeout=15.0)
    r_su = client.post(
        f"{CADDY_URL}/api/auth/sign-up/email",
        json={"email": email, "password": password, "name": "Warga M4", "phone": "081298765432"},
    )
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
    return client, client.get(f"{CADDY_URL}/api/auth/token").json()["token"]


def submit_road_report(cit_tok: str, png_path: Path, lat: float, lng: float) -> dict:
    up = httpx.post(
        f"{CADDY_URL}/api/v1/media/staged",
        headers={"Authorization": f"Bearer {cit_tok}"},
        files={"file": (png_path.name, png_path.read_bytes(), "image/png")},
        timeout=15.0,
    )
    assert up.status_code == 201, up.text
    media_id = up.json()["data"]["media_id"]

    sub = httpx.post(
        f"{CADDY_URL}/api/v1/reports",
        headers={"Authorization": f"Bearer {cit_tok}", "Idempotency-Key": f"m4-{uuid.uuid4().hex}"},
        json={
            "category": "road_damage",
            "location": {"lat": lat, "lng": lng, "accuracy_m": 5.0, "source": "gps"},
            "description": "Lubang jalan berbahaya uji M4",
            "media_ids": [media_id],
        },
        timeout=15.0,
    )
    assert sub.status_code == 201, sub.text
    return sub.json()["data"]


def test_m4_internal_models_endpoint_and_router_guards() -> None:
    token = _load_env_var("INTERNAL_AI_SERVICE_TOKEN", "dev_only_internal_ai_token_change_me")
    assert httpx.get(f"{AI_DIRECT_URL}/internal/models", timeout=10.0).status_code == 401
    res = httpx.get(
        f"{AI_DIRECT_URL}/internal/models",
        headers={"x-internal-service-token": token},
        timeout=10.0,
    )
    assert res.status_code == 200, res.text
    versions = {m["model_version"] for m in res.json()["models"]}
    assert {"synthetic-poc-1", "road-seg-fixture-v1"}.issubset(versions)


def test_m4_register_activate_road_model_and_e2e_vsi_scoring() -> None:
    """Register + activate road-seg-fixture-v1, run worker, verify VSI, score_history, ops view, and public DTO isolation."""
    uid = uuid.uuid4().hex[:8]
    reg_res = register_model(activate=True)
    assert reg_res["version"] == "road-seg-fixture-v1"
    assert reg_res["active"] is True

    try:
        op_email = f"m4op-{uid}@suarakota.local"
        provision_cli("--email", op_email, "--password", "StrongPass!23", "--name", "Op M4", "--role", "operator")
        op_client, op_tok = enroll_and_login_staff_mfa(op_email, "StrongPass!23")

        cit_client, cit_tok = register_citizen(f"m4cit-{uid}@suarakota.local", "CitizenPass!23")
        created = submit_road_report(
            cit_tok,
            AI_FIXTURES_DIR / "synthetic_road_pothole_valid.png",
            lat=-6.2100 + (int(uid[:2], 16) % 20) * 0.001,
            lng=106.8200 + (int(uid[2:4], 16) % 20) * 0.001,
        )
        job_id = created["job_id"]
        inc_id = created["incident_id"]
        pub_ref = created["public_ref"]

        final_state = run_worker_until_job(job_id)
        assert final_state == "succeeded"

        asm_json = psql_exec(
            f"SELECT json_build_object('model_version', model_version, 'status', status, 'visual_score', visual_score, 'features', features) "
            f"FROM app.assessments WHERE job_id = '{job_id}';"
        ).stdout.strip()
        asm = json.loads(asm_json)
        assert asm["model_version"] == "road-seg-fixture-v1"
        assert asm["status"] == "succeeded"
        assert 0.0 < float(asm["visual_score"]) <= 100.0
        assert asm["features"]["scoring_version"] == "vsi_road_v1"
        assert asm["features"]["vsi_components"]["A"] > 0

        hist_count = int(psql_exec(f"SELECT count(*) FROM app.score_history WHERE incident_id = '{inc_id}';").stdout.strip())
        assert hist_count >= 1

        # Ops detail exposes advisory AI assessment cleanly
        detail = httpx.get(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}",
            headers={"Authorization": f"Bearer {op_tok}"},
            timeout=10.0,
        )
        assert detail.status_code == 200, detail.text
        assessments = detail.json()["data"]["assessments"]
        assert len(assessments) == 1
        assert assessments[0]["model_version"] == "road-seg-fixture-v1"
        assert assessments[0]["visual_score"] == asm["visual_score"]

        # Public detail must still remain 404 while private / never leak AI visual_score (T14)
        pub = httpx.get(f"{CADDY_URL}/api/v1/public/incidents/{pub_ref}", timeout=10.0)
        assert pub.status_code == 404
        assert "visual_score" not in pub.text

        cit_client.close()
        op_client.close()
    finally:
        register_model(deactivate=True)


def test_m4_real_pdd2026_model_registration_and_e2e() -> None:
    """Register + activate Colab-trained road-pdd2026-v1 ONNX, run real CPU inference via worker, verify DB/ops/public boundary."""
    if not REAL_PDD_META.exists():
        pytest.skip("Real Colab road-pdd2026-v1 artifact not present locally")

    uid = uuid.uuid4().hex[:8]
    reg_res = register_model(meta_path=REAL_PDD_META, activate=True)
    assert reg_res["version"] == "road-pdd2026-v1"
    assert reg_res["license_status"] == "non_commercial_only"
    assert reg_res["active"] is True

    token = _load_env_var("INTERNAL_AI_SERVICE_TOKEN", "dev_only_internal_ai_token_change_me")
    models_resp = httpx.get(
        f"{AI_DIRECT_URL}/internal/models",
        headers={"x-internal-service-token": token},
        timeout=10.0,
    )
    assert models_resp.status_code == 200
    assert any(
        m["model_version"] == "road-pdd2026-v1" and m["artifact_present"]
        for m in models_resp.json()["models"]
    )

    try:
        op_email = f"m4realop-{uid}@suarakota.local"
        provision_cli("--email", op_email, "--password", "StrongPass!23", "--name", "Op M4 Real", "--role", "operator")
        op_client, op_tok = enroll_and_login_staff_mfa(op_email, "StrongPass!23")

        cit_client, cit_tok = register_citizen(f"m4realcit-{uid}@suarakota.local", "CitizenPass!23")
        created = submit_road_report(
            cit_tok,
            AI_FIXTURES_DIR / "synthetic_road_pothole_valid.png",
            lat=-6.4400 + (int(uid[:2], 16) % 20) * 0.001,
            lng=106.7100 + (int(uid[2:4], 16) % 20) * 0.001,
        )
        job_id = created["job_id"]
        inc_id = created["incident_id"]
        pub_ref = created["public_ref"]

        assert run_worker_until_job(job_id) == "succeeded"

        asm = json.loads(
            psql_exec(
                f"SELECT json_build_object('model_version', model_version, 'model_version_id', model_version_id, 'status', status, 'visual_score', visual_score, 'features', features) "
                f"FROM app.assessments WHERE job_id = '{job_id}';"
            ).stdout.strip()
        )
        assert asm["model_version"] == "road-pdd2026-v1"
        assert asm["model_version_id"] is not None
        assert asm["status"] == "succeeded"
        assert 0.0 < float(asm["visual_score"]) <= 100.0
        assert asm["features"]["scoring_version"] == "vsi_road_v1"

        hist_count = int(psql_exec(f"SELECT count(*) FROM app.score_history WHERE incident_id = '{inc_id}';").stdout.strip())
        assert hist_count >= 1

        detail = httpx.get(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}",
            headers={"Authorization": f"Bearer {op_tok}"},
            timeout=10.0,
        )
        assert detail.status_code == 200
        assert detail.json()["data"]["assessments"][0]["model_version"] == "road-pdd2026-v1"

        pub = httpx.get(f"{CADDY_URL}/api/v1/public/incidents/{pub_ref}", timeout=10.0)
        assert pub.status_code == 404

        cit_client.close()
        op_client.close()
    finally:
        register_model(meta_path=REAL_PDD_META, deactivate=True)


def test_m4_quality_gates_unable_to_assess_and_null_score_t07() -> None:
    """T07: Dark / missing-ROI / intact-negative images yield unable_to_assess with visual_score NULL (not 0.0)."""
    uid = uuid.uuid4().hex[:8]
    register_model(activate=True)
    try:
        cit_client, cit_tok = register_citizen(f"m4qa-{uid}@suarakota.local", "CitizenPass!23")

        cases = [
            (AI_FIXTURES_DIR / "synthetic_road_dark.png", "too_dark_underexposed"),
            (AI_FIXTURES_DIR / "synthetic_road_no_roi.png", "missing_road_roi"),
            (AI_FIXTURES_DIR / "synthetic_road_intact_negative.png", "no_reliable_detections"),
        ]
        for idx, (png_path, expected_flag) in enumerate(cases):
            created = submit_road_report(
                cit_tok,
                png_path,
                lat=-6.3500 + idx * 0.01,
                lng=106.7500 + idx * 0.01,
            )
            job_id = created["job_id"]
            inc_id = created["incident_id"]
            assert run_worker_until_job(job_id) == "succeeded"

            asm = json.loads(
                psql_exec(
                    f"SELECT json_build_object('status', status, 'visual_score', visual_score, 'flags', quality_flags) "
                    f"FROM app.assessments WHERE job_id = '{job_id}';"
                ).stdout.strip()
            )
            assert asm["status"] == "unable_to_assess"
            assert asm["visual_score"] is None
            assert expected_flag in asm["flags"]

            # Incident system_priority & effective_priority must stay NULL (never silent 0.0)
            pri = json.loads(
                psql_exec(
                    f"SELECT json_build_object('sys', system_priority, 'eff', effective_priority) "
                    f"FROM app.incidents WHERE id = '{inc_id}';"
                ).stdout.strip()
            )
            assert pri["sys"] is None
            assert pri["eff"] is None

        cit_client.close()
    finally:
        register_model(deactivate=True)


def test_m4_manual_override_preserved_after_road_vsi_t16() -> None:
    """T16: Late AI road VSI updates system_priority & score_history without overwriting active manual override."""
    uid = uuid.uuid4().hex[:8]
    register_model(activate=True)
    try:
        op_email = f"m4ov-{uid}@suarakota.local"
        provision_cli("--email", op_email, "--password", "StrongPass!23", "--name", "Op M4 Ov", "--role", "operator")
        op_client, op_tok = enroll_and_login_staff_mfa(op_email, "StrongPass!23")

        cit_client, cit_tok = register_citizen(f"m4cov-{uid}@suarakota.local", "CitizenPass!23")
        created = submit_road_report(
            cit_tok,
            AI_FIXTURES_DIR / "synthetic_road_pothole_valid.png",
            lat=-6.4200,
            lng=106.6200,
        )
        inc_id = created["incident_id"]
        job_id = created["job_id"]

        # Operator claims and overrides priority BEFORE worker runs AI assessment
        cl = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/claim",
            headers={"Authorization": f"Bearer {op_tok}"},
            json={"revision": 1},
            timeout=10.0,
        )
        assert cl.status_code == 200, cl.text

        rev = cl.json()["data"]["revision"]

        ov = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/priority-override",
            headers={"Authorization": f"Bearer {op_tok}"},
            json={"revision": rev, "score": 96.0, "critical_flag": True, "reason": "Dekat sekolah dasar"},
            timeout=10.0,
        )
        assert ov.status_code == 200, ov.text

        assert run_worker_until_job(job_id) == "succeeded"

        row = json.loads(
            psql_exec(
                f"SELECT json_build_object('status', status, 'sys', system_priority, 'eff', effective_priority, 'ov', manual_override_active) "
                f"FROM app.incidents WHERE id = '{inc_id}';"
            ).stdout.strip()
        )
        assert row["status"] == "under_review"
        assert row["ov"] is True
        assert row["eff"] == 96.0
        assert row["sys"] is not None and row["sys"] != 96.0

        cit_client.close()
        op_client.close()
    finally:
        register_model(deactivate=True)


def test_m4_real_pdd2026_model_registration_and_e2e() -> None:
    """Register + activate Colab-trained road-pdd2026-v1 ONNX, run real CPU inference via worker, verify DB/ops/public boundary."""
    if not REAL_PDD_META.exists():
        pytest.skip("Real Colab road-pdd2026-v1 artifact not present locally")

    uid = uuid.uuid4().hex[:8]
    reg_res = register_model(meta_path=REAL_PDD_META, activate=True)
    assert reg_res["version"] == "road-pdd2026-v1"
    assert reg_res["license_status"] == "non_commercial_only"
    assert reg_res["active"] is True

    token = _load_env_var("INTERNAL_AI_SERVICE_TOKEN", "dev_only_internal_ai_token_change_me")
    models_resp = httpx.get(
        f"{AI_DIRECT_URL}/internal/models",
        headers={"x-internal-service-token": token},
        timeout=10.0,
    )
    assert models_resp.status_code == 200
    assert any(
        m["model_version"] == "road-pdd2026-v1" and m["artifact_present"]
        for m in models_resp.json()["models"]
    )

    try:
        op_email = f"m4realop-{uid}@suarakota.local"
        provision_cli("--email", op_email, "--password", "StrongPass!23", "--name", "Op M4 Real", "--role", "operator")
        op_client, op_tok = enroll_and_login_staff_mfa(op_email, "StrongPass!23")

        cit_client, cit_tok = register_citizen(f"m4realcit-{uid}@suarakota.local", "CitizenPass!23")
        created = submit_road_report(
            cit_tok,
            AI_FIXTURES_DIR / "synthetic_road_pothole_valid.png",
            lat=-6.4400 + (int(uid[:2], 16) % 20) * 0.001,
            lng=106.7100 + (int(uid[2:4], 16) % 20) * 0.001,
        )
        job_id = created["job_id"]
        inc_id = created["incident_id"]
        pub_ref = created["public_ref"]

        assert run_worker_until_job(job_id) == "succeeded"

        asm = json.loads(
            psql_exec(
                f"SELECT json_build_object('model_version', model_version, 'model_version_id', model_version_id, 'status', status, 'visual_score', visual_score, 'features', features) "
                f"FROM app.assessments WHERE job_id = '{job_id}';"
            ).stdout.strip()
        )
        assert asm["model_version"] == "road-pdd2026-v1"
        assert asm["model_version_id"] is not None
        assert asm["status"] == "succeeded"
        assert 0.0 < float(asm["visual_score"]) <= 100.0
        assert asm["features"]["scoring_version"] == "vsi_road_v1"

        hist_count = int(psql_exec(f"SELECT count(*) FROM app.score_history WHERE incident_id = '{inc_id}';").stdout.strip())
        assert hist_count >= 1

        detail = httpx.get(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}",
            headers={"Authorization": f"Bearer {op_tok}"},
            timeout=10.0,
        )
        assert detail.status_code == 200
        assert detail.json()["data"]["assessments"][0]["model_version"] == "road-pdd2026-v1"

        pub = httpx.get(f"{CADDY_URL}/api/v1/public/incidents/{pub_ref}", timeout=10.0)
        assert pub.status_code == 404

        cit_client.close()
        op_client.close()
    finally:
        register_model(meta_path=REAL_PDD_META, deactivate=True)
