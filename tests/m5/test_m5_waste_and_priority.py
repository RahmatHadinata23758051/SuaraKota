"""SuaraKota Milestone M5 AI Waste + Independent Priority Scoring E2E test suite."""

from __future__ import annotations

import base64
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
import zipfile

import httpx
from PIL import Image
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
RECOMPUTE_PRIORITY_BIN = CORE_DIR / "target" / "debug" / "suarakota-recompute-priority.exe"

WASTE_FIXTURE_META = AI_FIXTURES_DIR / "waste_seg_fixture_meta.json"
REAL_DWSD_META = ROOT_DIR / "services" / "ai" / "models" / "waste" / "waste-dwsd-v1" / "metadata.json"
ROAD_PDD_META = ROOT_DIR / "services" / "ai" / "models" / "road_damage" / "road-pdd2026-v1" / "metadata.json"
DWSD_ARCHIVE_PATH = ROOT_DIR / "ml" / "datasets" / "raw" / "dwsd_v1" / "DWSD.zip"


def _load_env_var(name: str, default: str) -> str:
    env_file = ROOT_DIR / "infra" / ".env"
    if env_file.exists():
        for line in env_file.read_text(encoding="utf-8").splitlines():
            if line.startswith(f"{name}="):
                return line.split("=", 1)[1].strip()
    return os.environ.get(name, default)


def _load_dwsd_test_image_bytes(preferred_name: str = "img_105.png") -> tuple[bytes, bool]:
    """Load held-out DWSD test image from local raw archive if available, else synthetic fixture."""
    if DWSD_ARCHIVE_PATH.exists():
        with zipfile.ZipFile(DWSD_ARCHIVE_PATH, "r") as zouter:
            inner_names = [n for n in zouter.namelist() if n.endswith("DSWD.zip")]
            if inner_names:
                inner_bytes = zouter.read(inner_names[0])
                with zipfile.ZipFile(io.BytesIO(inner_bytes), "r") as zinner:
                    target = f"DSWD/Test/Image/{preferred_name}"
                    if target in zinner.namelist():
                        return zinner.read(target), True
                    candidates = sorted(
                        n
                        for n in zinner.namelist()
                        if n.startswith("DSWD/Test/Image/") and n.lower().endswith(".png")
                    )
                    if candidates:
                        return zinner.read(candidates[0]), True
    return (AI_FIXTURES_DIR / "synthetic_waste_pile_valid.png").read_bytes(), False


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


def register_model(meta_path: Path = WASTE_FIXTURE_META, activate: bool = False, deactivate: bool = False) -> dict:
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
        json={"email": email, "password": password, "name": "Warga M5", "phone": "081234500099"},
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


def submit_waste_report(
    cit_tok: str,
    png_bytes: bytes,
    lat: float,
    lng: float,
    existing_incident_ref: str | None = None,
) -> dict:
    up = httpx.post(
        f"{CADDY_URL}/api/v1/media/staged",
        headers={"Authorization": f"Bearer {cit_tok}"},
        files={"file": ("waste.png", png_bytes, "image/png")},
        timeout=15.0,
    )
    assert up.status_code == 201, up.text
    media_id = up.json()["data"]["media_id"]

    payload: dict = {
        "category": "waste",
        "location": {"lat": lat, "lng": lng, "accuracy_m": 6.0, "source": "gps"},
        "description": "Tumpukan sampah uji M5",
        "media_ids": [media_id],
    }
    if existing_incident_ref:
        payload["existing_incident_ref"] = existing_incident_ref

    sub = httpx.post(
        f"{CADDY_URL}/api/v1/reports",
        headers={"Authorization": f"Bearer {cit_tok}", "Idempotency-Key": f"m5-{uuid.uuid4().hex}"},
        json=payload,
        timeout=15.0,
    )
    assert sub.status_code == 201, sub.text
    return sub.json()["data"]


def test_m5_waste_model_e2e_vsi_grid_dispersion_and_quality_gates() -> None:
    """Register + activate waste-seg-fixture-v1, verify VSI_waste A/T/D via worker & quality gates (T07)."""
    uid = uuid.uuid4().hex[:8]
    reg_res = register_model(meta_path=WASTE_FIXTURE_META, activate=True)
    assert reg_res["version"] == "waste-seg-fixture-v1"
    assert reg_res["active"] is True

    try:
        cit_client, cit_tok = register_citizen(f"m5w-{uid}@suarakota.local", "CitizenPass!23")

        valid_rep = submit_waste_report(
            cit_tok,
            (AI_FIXTURES_DIR / "synthetic_waste_pile_valid.png").read_bytes(),
            lat=-6.5100 + (int(uid[:2], 16) % 20) * 0.001,
            lng=106.8100 + (int(uid[2:4], 16) % 20) * 0.001,
        )
        assert run_worker_until_job(valid_rep["job_id"]) == "succeeded"

        asm_ok = json.loads(
            psql_exec(
                f"SELECT json_build_object('model_version', model_version, 'status', status, 'visual_score', visual_score, 'features', features) "
                f"FROM app.assessments WHERE job_id = '{valid_rep['job_id']}';"
            ).stdout.strip()
        )
        assert asm_ok["model_version"] == "waste-seg-fixture-v1"
        assert asm_ok["status"] == "succeeded"
        assert 0.0 < float(asm_ok["visual_score"]) <= 100.0
        assert asm_ok["features"]["scoring_version"] == "vsi_waste_v1"
        assert asm_ok["features"]["vsi_components"]["D"] > 0

        # Clean negative & dark images yield unable_to_assess + NULL score
        for idx, fname in enumerate(("synthetic_waste_clean_negative.png", "synthetic_road_dark.png")):
            neg_rep = submit_waste_report(
                cit_tok,
                (AI_FIXTURES_DIR / fname).read_bytes(),
                lat=-6.5600 + idx * 0.01,
                lng=106.8600 + idx * 0.01,
            )
            assert run_worker_until_job(neg_rep["job_id"]) == "succeeded"
            asm_neg = json.loads(
                psql_exec(
                    f"SELECT json_build_object('status', status, 'visual_score', visual_score) "
                    f"FROM app.assessments WHERE job_id = '{neg_rep['job_id']}';"
                ).stdout.strip()
            )
            assert asm_neg["status"] == "unable_to_assess"
            assert asm_neg["visual_score"] is None

        cit_client.close()
    finally:
        register_model(meta_path=WASTE_FIXTURE_META, deactivate=True)


def test_m5_priority_confirmations_dedupe_risk_aging_and_reopen_reset_t05_fr08_fr19() -> None:
    """T05/FR-08/FR-19: Unique accepted accounts C, risk R without lock, aging CLI, override T16, and Cycle-2 reset."""
    uid = uuid.uuid4().hex[:8]
    register_model(meta_path=WASTE_FIXTURE_META, activate=True)

    try:
        op_email = f"m5op-{uid}@suarakota.local"
        provision_cli("--email", op_email, "--password", "StrongPass!23", "--name", "Op M5", "--role", "operator")
        op_client, op_tok = enroll_and_login_staff_mfa(op_email, "StrongPass!23")

        cit1_client, cit1_tok = register_citizen(f"m5c1-{uid}@suarakota.local", "CitizenPass!23")
        cit2_client, cit2_tok = register_citizen(f"m5c2-{uid}@suarakota.local", "CitizenPass!23")

        valid_bytes = (AI_FIXTURES_DIR / "synthetic_waste_pile_valid.png").read_bytes()
        lat = -6.6200 + (int(uid[:2], 16) % 20) * 0.001
        lng = 106.7200 + (int(uid[2:4], 16) % 20) * 0.001

        r1 = submit_waste_report(cit1_tok, valid_bytes, lat, lng)
        inc_id = r1["incident_id"]
        pub_ref = r1["public_ref"]
        assert run_worker_until_job(r1["job_id"]) == "succeeded"

        # Before review/risk: priority_breakdown MUST be incomplete (no accepted S, no risk R)
        det0 = httpx.get(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}",
            headers={"Authorization": f"Bearer {op_tok}"},
            timeout=10.0,
        ).json()["data"]
        pb0 = det0["priority_breakdown"]
        assert pb0["incomplete"] is True
        assert pb0["priority"] is None
        assert pb0["distinct_accepted_citizens"] == 0

        # Claim, accept r1, and verify/publish so citizens can submit duplicate confirmations against pub_ref
        cl = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/claim",
            headers={"Authorization": f"Bearer {op_tok}"},
            json={"revision": det0["revision"]},
            timeout=10.0,
        )
        assert cl.status_code == 200, cl.text
        rev = cl.json()["data"]["revision"]

        vf = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/verify",
            headers={"Authorization": f"Bearer {op_tok}"},
            json={
                "revision": rev,
                "public_title": "Tumpukan Sampah Pasar Uji M5",
                "public_summary": "Terverifikasi tim operasional",
                "approve_report_ids": [r1["report_id"]],
                "approve_media_ids": [],
            },
            timeout=10.0,
        )
        assert vf.status_code == 200, vf.text
        rev = vf.json()["data"]["revision"]

        # Same citizen confirms again + second citizen confirms (total 3 accepted reports from 2 unique citizens)
        r2 = submit_waste_report(cit1_tok, valid_bytes, lat, lng, existing_incident_ref=pub_ref)
        r3 = submit_waste_report(cit2_tok, valid_bytes, lat, lng, existing_incident_ref=pub_ref)
        assert run_worker_until_job(r2["job_id"]) == "succeeded"
        assert run_worker_until_job(r3["job_id"]) == "succeeded"

        for rep_id in (r2["report_id"], r3["report_id"]):
            rv = httpx.post(
                f"{CADDY_URL}/api/v1/ops/reports/{rep_id}/review",
                headers={"Authorization": f"Bearer {op_tok}"},
                json={"decision": "accepted"},
                timeout=10.0,
            )
            assert rv.status_code == 200, rv.text

        # Now S and C (=2 unique accepted citizens, NOT 3!) exist, still incomplete waiting for R
        det1 = httpx.get(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}",
            headers={"Authorization": f"Bearer {op_tok}"},
            timeout=10.0,
        ).json()["data"]
        pb1 = det1["priority_breakdown"]
        assert pb1["distinct_accepted_citizens"] == 2
        assert pb1["s_visual"] is not None and pb1["s_visual"] > 0
        assert pb1["incomplete"] is True
        assert pb1["missing_components"] == ["R"]

        # Operator records field risk R = "moderate" (60) WITHOUT manual score override -> computes full P!
        risk_res = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/priority-override",
            headers={"Authorization": f"Bearer {op_tok}"},
            json={"revision": rev, "score": None, "risk": "moderate", "critical_flag": False, "reason": "Dekat pasar"},
            timeout=10.0,
        )
        assert risk_res.status_code == 200, risk_res.text
        rk_data = risk_res.json()["data"]
        rev = rk_data["revision"]
        pb2 = rk_data["priority_breakdown"]
        assert pb2["incomplete"] is False
        assert pb2["r_risk"] == 60.0
        assert rk_data["manual_override_active"] is False
        assert rk_data["system_priority"] == pb2["priority"]
        assert rk_data["effective_priority"] == pb2["priority"]
        expected_p = round(0.50 * pb2["s_visual"] + 0.25 * pb2["c_confirmation"] + 0.15 * 60.0 + 0.10 * pb2["w_aging"], 2)
        assert abs(pb2["priority"] - expected_p) < 0.05

        # Explicit manual override locks effective_priority & survives aging recompute CLI
        ov_res = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/priority-override",
            headers={"Authorization": f"Bearer {op_tok}"},
            json={"revision": rev, "score": 95.0, "risk": "high", "critical_flag": True, "reason": "Prioritas pimpinan"},
            timeout=10.0,
        )
        assert ov_res.status_code == 200, ov_res.text
        rev = ov_res.json()["data"]["revision"]
        assert ov_res.json()["data"]["manual_override_active"] is True
        assert ov_res.json()["data"]["effective_priority"] == 95.0

        recomp_proc = subprocess.run([str(RECOMPUTE_PRIORITY_BIN)], cwd=str(CORE_DIR), text=True, capture_output=True, check=True)
        assert json.loads(recomp_proc.stdout.strip().splitlines()[-1])["manual_overrides_preserved"] >= 1

        det_after_recomp = httpx.get(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}",
            headers={"Authorization": f"Bearer {op_tok}"},
            timeout=10.0,
        ).json()["data"]
        assert det_after_recomp["effective_priority"] == 95.0

        # Revoke override restores system P
        revk = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/priority-override/revoke",
            headers={"Authorization": f"Bearer {op_tok}"},
            json={"revision": rev, "reason": "Selesai triase khusus"},
            timeout=10.0,
        )
        assert revk.status_code == 200, revk.text
        rev = revk.json()["data"]["revision"]
        assert revk.json()["data"]["manual_override_active"] is False
        assert revk.json()["data"]["effective_priority"] is not None

        # Start -> Upload proof -> Resolve -> Reopen approve => Cycle 2 resets prior S/C/priority!
        st = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/start",
            headers={"Authorization": f"Bearer {op_tok}"},
            json={"revision": rev, "agency_text": "DLH Regu Kebersihan"},
            timeout=10.0,
        )
        assert st.status_code == 200, st.text
        rev = st.json()["data"]["revision"]

        buf = io.BytesIO()
        Image.new("RGB", (320, 240), (60, 140, 80)).save(buf, format="PNG")
        up_proof = httpx.post(
            f"{CADDY_URL}/api/v1/media/staged",
            headers={"Authorization": f"Bearer {op_tok}"},
            files={"file": ("proof.png", buf.getvalue(), "image/png")},
            timeout=15.0,
        )
        proof_id = up_proof.json()["data"]["media_id"]
        mod = httpx.post(
            f"{CADDY_URL}/api/v1/ops/media/{proof_id}/moderate",
            headers={"Authorization": f"Bearer {op_tok}"},
            json={"decision": "approved", "incident_id": inc_id},
            timeout=10.0,
        )
        assert mod.status_code == 200, mod.text

        rs = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/resolve",
            headers={"Authorization": f"Bearer {op_tok}"},
            json={"revision": rev, "proof_media_ids": [proof_id], "public_summary": "Sampah sudah diangkut"},
            timeout=10.0,
        )
        assert rs.status_code == 200, rs.text
        rev = rs.json()["data"]["revision"]

        up_reop = httpx.post(
            f"{CADDY_URL}/api/v1/media/staged",
            headers={"Authorization": f"Bearer {cit1_tok}"},
            files={"file": ("reop.png", valid_bytes, "image/png")},
            timeout=15.0,
        )
        rr = httpx.post(
            f"{CADDY_URL}/api/v1/public/incidents/{pub_ref}/reopen-requests",
            headers={"Authorization": f"Bearer {cit1_tok}", "Idempotency-Key": f"reop-{uuid.uuid4().hex}"},
            json={"reason": "Sampah menumpuk lagi", "media_ids": [up_reop.json()["data"]["media_id"]]},
            timeout=10.0,
        )
        assert rr.status_code == 201, rr.text
        rr_id = rr.json()["data"]["reopen_request_id"]

        cl2 = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/claim",
            headers={"Authorization": f"Bearer {op_tok}"},
            json={"revision": rev},
            timeout=10.0,
        )
        assert cl2.status_code == 200, cl2.text
        rev = cl2.json()["data"]["revision"]

        dec = httpx.post(
            f"{CADDY_URL}/api/v1/ops/reopen-requests/{rr_id}/decision",
            headers={"Authorization": f"Bearer {op_tok}"},
            json={"revision": rev, "decision": "approved", "reason": "Terpantau menumpuk kembali"},
            timeout=10.0,
        )
        assert dec.status_code == 200, dec.text

        det_cycle2 = httpx.get(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}",
            headers={"Authorization": f"Bearer {op_tok}"},
            timeout=10.0,
        ).json()["data"]
        assert det_cycle2["cycle"] == 2
        assert det_cycle2["system_priority"] is None
        assert det_cycle2["effective_priority"] is None
        assert det_cycle2["priority_breakdown"]["s_visual"] is None
        assert det_cycle2["priority_breakdown"]["distinct_accepted_citizens"] == 0
        assert det_cycle2["priority_breakdown"]["incomplete"] is True

        cit1_client.close()
        cit2_client.close()
        op_client.close()
    finally:
        register_model(meta_path=WASTE_FIXTURE_META, deactivate=True)


def test_m5_real_dwsd_model_registration_and_e2e() -> None:
    """Register + activate Colab-trained waste-dwsd-v1 ONNX, run real CPU inference via worker, verify DB/ops/public boundary."""
    if not REAL_DWSD_META.exists():
        pytest.skip("Real Colab waste-dwsd-v1 artifact not present locally yet")

    uid = uuid.uuid4().hex[:8]
    reg_res = register_model(meta_path=REAL_DWSD_META, activate=True)
    assert reg_res["version"] == "waste-dwsd-v1"
    assert reg_res["license_status"] == "commercial_approved"
    assert reg_res["active"] is True

    token = _load_env_var("INTERNAL_AI_SERVICE_TOKEN", "dev_only_internal_ai_token_change_me")
    models_resp = httpx.get(
        f"{AI_DIRECT_URL}/internal/models",
        headers={"x-internal-service-token": token},
        timeout=10.0,
    )
    assert models_resp.status_code == 200, models_resp.text
    assert any(
        m["model_version"] == "waste-dwsd-v1"
        and m["license_status"] == "commercial_approved"
        and m["artifact_present"]
        for m in models_resp.json()["models"]
    )

    try:
        op_email = f"m5realop-{uid}@suarakota.local"
        provision_cli("--email", op_email, "--password", "StrongPass!23", "--name", "Op M5 Real", "--role", "operator")
        op_client, op_tok = enroll_and_login_staff_mfa(op_email, "StrongPass!23")

        cit_client, cit_tok = register_citizen(f"m5realcit-{uid}@suarakota.local", "CitizenPass!23")
        img_bytes, used_real_dwsd = _load_dwsd_test_image_bytes()
        created = submit_waste_report(
            cit_tok,
            img_bytes,
            lat=-6.5400 + (int(uid[:2], 16) % 20) * 0.001,
            lng=106.7400 + (int(uid[2:4], 16) % 20) * 0.001,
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
        assert asm["model_version"] == "waste-dwsd-v1"
        assert asm["model_version_id"] is not None
        assert asm["features"]["scoring_version"] == "vsi_waste_v1"
        assert asm["status"] == "succeeded"
        assert 0.0 < float(asm["visual_score"]) <= 100.0
        assert asm["features"]["vsi_components"]["D"] > 0
        if used_real_dwsd:
            assert asm["features"]["object_count"] >= 1

        hist_count = int(psql_exec(f"SELECT count(*) FROM app.score_history WHERE incident_id = '{inc_id}';").stdout.strip())
        assert hist_count >= 1

        detail = httpx.get(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}",
            headers={"Authorization": f"Bearer {op_tok}"},
            timeout=10.0,
        )
        assert detail.status_code == 200, detail.text
        det_data = detail.json()["data"]
        assert det_data["assessments"][0]["model_version"] == "waste-dwsd-v1"
        assert "priority_breakdown" in det_data

        # Claim + Verify/Publish incident, then assert T14 public DTO hides all AI/priority fields
        cl = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/claim",
            headers={"Authorization": f"Bearer {op_tok}"},
            json={"revision": det_data["revision"]},
            timeout=10.0,
        )
        assert cl.status_code == 200, cl.text
        rev = cl.json()["data"]["revision"]

        vf = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/verify",
            headers={"Authorization": f"Bearer {op_tok}"},
            json={
                "revision": rev,
                "public_title": "Tumpukan Sampah Uji DWSD Nyata",
                "public_summary": "Terverifikasi operator untuk uji publik M5",
                "approve_report_ids": [created["report_id"]],
                "approve_media_ids": [],
            },
            timeout=10.0,
        )
        assert vf.status_code == 200, vf.text

        pub = httpx.get(f"{CADDY_URL}/api/v1/public/incidents/{pub_ref}", timeout=10.0)
        assert pub.status_code == 200, pub.text
        pub_json = pub.json()["data"]
        for forbidden_key in (
            "visual_score",
            "assessments",
            "priority_breakdown",
            "system_priority",
            "effective_priority",
        ):
            assert forbidden_key not in pub_json
            assert forbidden_key not in pub.text

        cit_client.close()
        op_client.close()
    finally:
        register_model(meta_path=REAL_DWSD_META, deactivate=True)
