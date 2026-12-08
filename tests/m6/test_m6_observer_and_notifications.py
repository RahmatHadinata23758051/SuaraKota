"""SuaraKota Milestone M6 Observer Analytics, Isolation & Citizen Notifications E2E Suite."""

from __future__ import annotations

import base64
import csv
import hashlib
import hmac
import io
import json
from pathlib import Path
import re
import struct
import subprocess
import time
import urllib.parse
import uuid

import httpx
from PIL import Image

ROOT_DIR = Path(__file__).resolve().parents[2]
CORE_DIR = ROOT_DIR / "services" / "core"
AUTH_DIR = ROOT_DIR / "services" / "auth"
CADDY_URL = "http://127.0.0.1:8088"
AUTH_DIRECT_URL = "http://127.0.0.1:3001"
MAILPIT_URL = "http://127.0.0.1:8025"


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
        json={"email": email, "password": password, "name": "Warga M6", "phone": "081234500066"},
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


def make_png_bytes(color: tuple[int, int, int] = (90, 120, 150)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (320, 240), color).save(buf, format="PNG")
    return buf.getvalue()


def submit_report(
    token: str,
    lat: float,
    lng: float,
    category: str = "drainage",
    description: str = "Saluran mampet uji M6",
    existing_incident_ref: str | None = None,
) -> tuple[dict, str]:
    up = httpx.post(
        f"{CADDY_URL}/api/v1/media/staged",
        headers={"Authorization": f"Bearer {token}"},
        files={"file": ("evidence.png", make_png_bytes(), "image/png")},
        timeout=15.0,
    )
    assert up.status_code == 201, up.text
    media_id = up.json()["data"]["media_id"]

    payload: dict = {
        "category": category,
        "location": {"lat": lat, "lng": lng, "accuracy_m": 8.0, "source": "gps"},
        "description": description,
        "media_ids": [media_id],
    }
    if existing_incident_ref:
        payload["existing_incident_ref"] = existing_incident_ref

    sub = httpx.post(
        f"{CADDY_URL}/api/v1/reports",
        headers={"Authorization": f"Bearer {token}", "Idempotency-Key": f"m6-{uuid.uuid4().hex}"},
        json=payload,
        timeout=15.0,
    )
    assert sub.status_code == 201, sub.text
    return sub.json()["data"], media_id


def test_m6_observer_isolation_no_mutations_redacted_detail_and_raw_media_denied_t13() -> None:
    """T13/FR-15: Observer MFA is strictly read-only, sees redacted detail without pending media, and Operator cannot CSV export."""
    uid = uuid.uuid4().hex[:8]
    obs_email = f"m6obs-{uid}@suarakota.local"
    op_email = f"m6op1-{uid}@suarakota.local"
    cit_email = f"m6cit1-{uid}@suarakota.local"

    provision_cli("--email", obs_email, "--password", "StrongPass!23", "--name", "Obs M6", "--role", "observer")
    provision_cli("--email", op_email, "--password", "StrongPass!23", "--name", "Op M6", "--role", "operator")

    # Observer without live MFA must fail closed
    obs_no_mfa = httpx.Client(base_url=AUTH_DIRECT_URL, headers={"Origin": AUTH_DIRECT_URL}, timeout=10.0)
    obs_no_mfa.post("/api/auth/sign-in/email", json={"email": obs_email, "password": "StrongPass!23"})
    no_mfa_tok = obs_no_mfa.get("/api/auth/token").json()["token"]
    r_unmfa = httpx.get(
        f"{CADDY_URL}/api/v1/analytics/overview",
        headers={"Authorization": f"Bearer {no_mfa_tok}"},
        timeout=10.0,
    )
    assert r_unmfa.status_code == 403, r_unmfa.text
    obs_no_mfa.close()

    obs_client, obs_tok = enroll_and_login_staff_mfa(obs_email, "StrongPass!23")
    op_client, op_tok = enroll_and_login_staff_mfa(op_email, "StrongPass!23")
    cit_client, cit_tok = register_citizen(cit_email, "CitizenPass!23")

    # Citizen cannot read analytics overview or export
    assert (
        httpx.get(
            f"{CADDY_URL}/api/v1/analytics/overview",
            headers={"Authorization": f"Bearer {cit_tok}"},
            timeout=10.0,
        ).status_code
        == 403
    )

    rep, pending_media_id = submit_report(
        cit_tok,
        lat=-6.6100 + (int(uid[:2], 16) % 20) * 0.001,
        lng=106.8100 + (int(uid[2:4], 16) % 20) * 0.001,
        description="Deskripsi privat sensitif warga M6",
    )
    inc_id = rep["incident_id"]

    # Observer can read redacted ops detail, but description is NULL & pending media hidden & raw /media/{id} denied (404)
    ops_det = httpx.get(
        f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}",
        headers={"Authorization": f"Bearer {obs_tok}"},
        timeout=10.0,
    )
    assert ops_det.status_code == 200, ops_det.text
    det_data = ops_det.json()["data"]
    assert det_data["reports"][0]["description"] is None
    assert det_data["media"] == []

    med_res = httpx.get(
        f"{CADDY_URL}/api/v1/media/{pending_media_id}",
        headers={"Authorization": f"Bearer {obs_tok}"},
        timeout=10.0,
    )
    assert med_res.status_code == 404, med_res.text

    # Observer denied on EVERY mutation route (T13)
    rev = det_data["revision"]
    for url, body in (
        (f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/claim", {"revision": rev}),
        (f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/verify", {"revision": rev, "public_title": "X", "public_summary": "Y"}),
        (f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/priority-override", {"revision": rev, "score": 90.0, "reason": "Test"}),
        (f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/release", {"revision": rev, "reason": "Test"}),
        (f"{CADDY_URL}/api/v1/ops/reports/{rep['report_id']}/review", {"decision": "accepted"}),
        (f"{CADDY_URL}/api/v1/ops/media/{pending_media_id}/moderate", {"decision": "approved"}),
    ):
        mut = httpx.post(url, headers={"Authorization": f"Bearer {obs_tok}"}, json=body, timeout=10.0)
        assert mut.status_code == 403, f"Expected 403 on {url}, got {mut.status_code}: {mut.text}"

    # Verify incident status untouched
    st_after = psql_exec(f"SELECT status FROM app.incidents WHERE id = '{inc_id}';").stdout.strip()
    assert st_after == "submitted"

    # Operator denied CSV export (allowlisted for Observer only per docs/06 §4)
    op_exp = httpx.get(
        f"{CADDY_URL}/api/v1/analytics/export",
        headers={"Authorization": f"Bearer {op_tok}"},
        timeout=10.0,
    )
    assert op_exp.status_code == 403, op_exp.text

    obs_client.close()
    op_client.close()
    cit_client.close()


def test_m6_citizen_notifications_lifecycle_dedupe_and_privacy_t18_fr22() -> None:
    """T18/FR-22: Lifecycle notifications, rejected reporter isolation, dedupe, and private mark-read."""
    uid = uuid.uuid4().hex[:8]
    op_email = f"m6op2-{uid}@suarakota.local"
    provision_cli("--email", op_email, "--password", "StrongPass!23", "--name", "Op M6 Note", "--role", "operator")
    op_client, op_tok = enroll_and_login_staff_mfa(op_email, "StrongPass!23")

    c1_client, c1_tok = register_citizen(f"m6c1-{uid}@suarakota.local", "CitizenPass!23")
    c2_client, c2_tok = register_citizen(f"m6c2-{uid}@suarakota.local", "CitizenPass!23")
    c3_client, c3_tok = register_citizen(f"m6c3-{uid}@suarakota.local", "CitizenPass!23")

    lat = -6.6400 + (int(uid[:2], 16) % 20) * 0.001
    lng = 106.8400 + (int(uid[2:4], 16) % 20) * 0.001
    r1, m1 = submit_report(c1_tok, lat, lng, description="Gorong-gorong tersumbat A")
    inc_id = r1["incident_id"]
    pub_ref = r1["public_ref"]

    # Operator claims & verifies/publishes R1 -> C1 gets incident_verified
    det0 = httpx.get(
        f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}",
        headers={"Authorization": f"Bearer {op_tok}"},
        timeout=10.0,
    ).json()["data"]
    rev = httpx.post(
        f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/claim",
        headers={"Authorization": f"Bearer {op_tok}"},
        json={"revision": det0["revision"]},
        timeout=10.0,
    ).json()["data"]["revision"]

    vf = httpx.post(
        f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/verify",
        headers={"Authorization": f"Bearer {op_tok}"},
        json={
            "revision": rev,
            "public_title": "Drainase Tersumbat Jl. M6",
            "public_summary": "Terverifikasi untuk pembersihan",
            "approve_report_ids": [r1["report_id"]],
            "approve_media_ids": [m1],
        },
        timeout=10.0,
    )
    assert vf.status_code == 200, vf.text
    rev = vf.json()["data"]["revision"]

    # Citizen 2 confirms (accepted), Citizen 3 submits spam/unclear report (rejected with private reason)
    r2, _ = submit_report(c2_tok, lat, lng, existing_incident_ref=pub_ref)
    r3, _ = submit_report(c3_tok, lat, lng, existing_incident_ref=pub_ref)

    assert (
        httpx.post(
            f"{CADDY_URL}/api/v1/ops/reports/{r2['report_id']}/review",
            headers={"Authorization": f"Bearer {op_tok}"},
            json={"decision": "accepted"},
            timeout=10.0,
        ).status_code
        == 200
    )
    assert (
        httpx.post(
            f"{CADDY_URL}/api/v1/ops/reports/{r3['report_id']}/review",
            headers={"Authorization": f"Bearer {op_tok}"},
            json={"decision": "rejected", "reason": "Foto buram rahasia C3"},
            timeout=10.0,
        ).status_code
        == 200
    )

    # Operator starts & resolves with proof -> notifies C1 & C2, NOT rejected C3
    st = httpx.post(
        f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/start",
        headers={"Authorization": f"Bearer {op_tok}"},
        json={"revision": rev, "agency_text": "PUPR Regu Saluran"},
        timeout=10.0,
    )
    assert st.status_code == 200, st.text
    rev = st.json()["data"]["revision"]

    up_proof = httpx.post(
        f"{CADDY_URL}/api/v1/media/staged",
        headers={"Authorization": f"Bearer {op_tok}"},
        files={"file": ("proof.png", make_png_bytes((40, 150, 70)), "image/png")},
        timeout=15.0,
    )
    proof_id = up_proof.json()["data"]["media_id"]
    assert (
        httpx.post(
            f"{CADDY_URL}/api/v1/ops/media/{proof_id}/moderate",
            headers={"Authorization": f"Bearer {op_tok}"},
            json={"decision": "approved", "incident_id": inc_id},
            timeout=10.0,
        ).status_code
        == 200
    )
    rs = httpx.post(
        f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/resolve",
        headers={"Authorization": f"Bearer {op_tok}"},
        json={"revision": rev, "proof_media_ids": [proof_id], "public_summary": "Saluran dibersihkan"},
        timeout=10.0,
    )
    assert rs.status_code == 200, rs.text

    # Check C1 notifications
    n1 = httpx.get(
        f"{CADDY_URL}/api/v1/me/notifications",
        headers={"Authorization": f"Bearer {c1_tok}"},
        timeout=10.0,
    )
    assert n1.status_code == 200, n1.text
    n1_body = n1.json()
    n1_kinds = {item["kind"] for item in n1_body["data"]}
    assert {"incident_verified", "incident_in_progress", "incident_resolved"}.issubset(n1_kinds)
    assert "Foto buram rahasia C3" not in n1.text
    assert n1_body["meta"]["unread_count"] == len(n1_body["data"])

    # Check C2 notifications (did NOT get C3's private rejection)
    n2 = httpx.get(
        f"{CADDY_URL}/api/v1/me/notifications",
        headers={"Authorization": f"Bearer {c2_tok}"},
        timeout=10.0,
    ).json()
    assert {item["kind"] for item in n2["data"]} == {"report_accepted", "incident_in_progress", "incident_resolved"}

    # Check C3 notifications (ONLY own report_rejected, NOT incident progress/resolve updates)
    n3 = httpx.get(
        f"{CADDY_URL}/api/v1/me/notifications",
        headers={"Authorization": f"Bearer {c3_tok}"},
        timeout=10.0,
    )
    n3_data = n3.json()["data"]
    assert [item["kind"] for item in n3_data] == ["report_rejected"]
    assert n3_data[0]["safe_payload"]["reason"] == "Foto buram rahasia C3"

    # Citizen 2 CANNOT mark Citizen 1's notification read (404), while Citizen 1 mark-read is idempotent & updates unread_count
    first_c1_note_id = n1_body["data"][0]["id"]
    assert (
        httpx.post(
            f"{CADDY_URL}/api/v1/me/notifications/{first_c1_note_id}/read",
            headers={"Authorization": f"Bearer {c2_tok}"},
            timeout=10.0,
        ).status_code
        == 404
    )
    mr1 = httpx.post(
        f"{CADDY_URL}/api/v1/me/notifications/{first_c1_note_id}/read",
        headers={"Authorization": f"Bearer {c1_tok}"},
        timeout=10.0,
    )
    assert mr1.status_code == 200 and mr1.json()["data"]["read_at"] is not None
    mr2 = httpx.post(
        f"{CADDY_URL}/api/v1/me/notifications/{first_c1_note_id}/read",
        headers={"Authorization": f"Bearer {c1_tok}"},
        timeout=10.0,
    )
    assert mr2.status_code == 200

    n1_unread = httpx.get(
        f"{CADDY_URL}/api/v1/me/notifications?unread_only=true",
        headers={"Authorization": f"Bearer {c1_tok}"},
        timeout=10.0,
    ).json()
    assert n1_unread["meta"]["unread_count"] == len(n1_body["data"]) - 1
    assert all(item["id"] != first_c1_note_id for item in n1_unread["data"])

    # Staff calling citizen notification route -> 403
    assert (
        httpx.get(
            f"{CADDY_URL}/api/v1/me/notifications",
            headers={"Authorization": f"Bearer {op_tok}"},
            timeout=10.0,
        ).status_code
        == 403
    )

    op_client.close()
    c1_client.close()
    c2_client.close()
    c3_client.close()


def test_m6_analytics_cohort_reopen_non_pii_and_csv_formula_sanitization_t19_fr24() -> None:
    """T19/FR-24: Empty cohort NULL denominators, >366d bound, reopen tracking, non-PII APIs, and safe audited CSV export."""
    uid = uuid.uuid4().hex[:8]
    obs_email = f"m6obs2-{uid}@suarakota.local"
    op_email = f"m6op3-{uid}@suarakota.local"
    cit1_email = f"m6a1-{uid}@suarakota.local"
    cit2_email = f"m6a2-{uid}@suarakota.local"

    provision_cli("--email", obs_email, "--password", "StrongPass!23", "--name", "Obs Analytics", "--role", "observer")
    provision_cli("--email", op_email, "--password", "StrongPass!23", "--name", "Op Analytics", "--role", "operator")

    obs_client, obs_tok = enroll_and_login_staff_mfa(obs_email, "StrongPass!23")
    op_client, op_tok = enroll_and_login_staff_mfa(op_email, "StrongPass!23")
    cit1_client, cit1_tok = register_citizen(cit1_email, "CitizenPass!23")
    cit2_client, cit2_tok = register_citizen(cit2_email, "CitizenPass!23")

    # 1. Empty cohort returns NULL resolution_rate and NULL durations (never 0 or NaN)
    empty_ov = httpx.get(
        f"{CADDY_URL}/api/v1/analytics/overview?from=2025-02-01&to=2025-02-05",
        headers={"Authorization": f"Bearer {obs_tok}"},
        timeout=10.0,
    )
    assert empty_ov.status_code == 200, empty_ov.text
    em_data = empty_ov.json()["data"]
    assert em_data["incidents_created"] == 0
    assert em_data["resolution"]["denominator"] == 0
    assert em_data["resolution"]["resolution_rate"] is None
    assert em_data["time_to_verify"]["median_hours"] is None
    assert em_data["time_to_resolve"]["median_hours"] is None

    # 2. Range exceeding 366 days rejected with 422
    too_long = httpx.get(
        f"{CADDY_URL}/api/v1/analytics/overview?from=2025-01-01&to=2026-12-08",
        headers={"Authorization": f"Bearer {obs_tok}"},
        timeout=10.0,
    )
    assert too_long.status_code == 422

    # 3. Create incident with malicious CSV formula public_title + 2 citizen reports + Cycle 2 reopen
    lat = -6.6700 + (int(uid[:2], 16) % 20) * 0.001
    lng = 106.8700 + (int(uid[2:4], 16) % 20) * 0.001
    r1, _ = submit_report(cit1_tok, lat, lng, category="drainage", description="Privat 1")
    inc_id = r1["incident_id"]
    pub_ref = r1["public_ref"]

    det = httpx.get(
        f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}",
        headers={"Authorization": f"Bearer {op_tok}"},
        timeout=10.0,
    ).json()["data"]
    rev = httpx.post(
        f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/claim",
        headers={"Authorization": f"Bearer {op_tok}"},
        json={"revision": det["revision"]},
        timeout=10.0,
    ).json()["data"]["revision"]

    malicious_title = f"=CMD|' /C calc'!A0, \"Uji {uid}\""
    vf = httpx.post(
        f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/verify",
        headers={"Authorization": f"Bearer {op_tok}"},
        json={
            "revision": rev,
            "public_title": malicious_title,
            "public_summary": "Terverifikasi uji analitik",
            "approve_report_ids": [r1["report_id"]],
            "approve_media_ids": [],
        },
        timeout=10.0,
    )
    assert vf.status_code == 200, vf.text
    rev = vf.json()["data"]["revision"]

    r2, _ = submit_report(cit2_tok, lat, lng, category="drainage", existing_incident_ref=pub_ref)
    assert (
        httpx.post(
            f"{CADDY_URL}/api/v1/ops/reports/{r2['report_id']}/review",
            headers={"Authorization": f"Bearer {op_tok}"},
            json={"decision": "accepted"},
            timeout=10.0,
        ).status_code
        == 200
    )

    rev = httpx.post(
        f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/start",
        headers={"Authorization": f"Bearer {op_tok}"},
        json={"revision": rev, "agency_text": "Regu Uji M6"},
        timeout=10.0,
    ).json()["data"]["revision"]

    up_p = httpx.post(
        f"{CADDY_URL}/api/v1/media/staged",
        headers={"Authorization": f"Bearer {op_tok}"},
        files={"file": ("p.png", make_png_bytes((20, 120, 80)), "image/png")},
        timeout=15.0,
    )
    pid = up_p.json()["data"]["media_id"]
    httpx.post(
        f"{CADDY_URL}/api/v1/ops/media/{pid}/moderate",
        headers={"Authorization": f"Bearer {op_tok}"},
        json={"decision": "approved", "incident_id": inc_id},
        timeout=10.0,
    )
    rev = httpx.post(
        f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/resolve",
        headers={"Authorization": f"Bearer {op_tok}"},
        json={"revision": rev, "proof_media_ids": [pid], "public_summary": "Selesai siklus 1"},
        timeout=10.0,
    ).json()["data"]["revision"]

    # Reopen to cycle 2
    up_re = httpx.post(
        f"{CADDY_URL}/api/v1/media/staged",
        headers={"Authorization": f"Bearer {cit1_tok}"},
        files={"file": ("re.png", make_png_bytes((150, 90, 40)), "image/png")},
        timeout=15.0,
    )
    rr_id = httpx.post(
        f"{CADDY_URL}/api/v1/public/incidents/{pub_ref}/reopen-requests",
        headers={"Authorization": f"Bearer {cit1_tok}", "Idempotency-Key": f"reop-{uuid.uuid4().hex}"},
        json={"reason": "Mampet lagi siklus 2", "media_ids": [up_re.json()["data"]["media_id"]]},
        timeout=10.0,
    ).json()["data"]["reopen_request_id"]
    rev = httpx.post(
        f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/claim",
        headers={"Authorization": f"Bearer {op_tok}"},
        json={"revision": rev},
        timeout=10.0,
    ).json()["data"]["revision"]
    assert (
        httpx.post(
            f"{CADDY_URL}/api/v1/ops/reopen-requests/{rr_id}/decision",
            headers={"Authorization": f"Bearer {op_tok}"},
            json={"revision": rev, "decision": "approved", "reason": "Masih tergenang"},
            timeout=10.0,
        ).status_code
        == 200
    )

    bbox_qs = f"category=drainage&bbox={lng - 0.01},{lat - 0.01},{lng + 0.01},{lat + 0.01}"
    ov = httpx.get(
        f"{CADDY_URL}/api/v1/analytics/overview?{bbox_qs}",
        headers={"Authorization": f"Bearer {obs_tok}"},
        timeout=10.0,
    )
    assert ov.status_code == 200, ov.text
    ov_d = ov.json()["data"]
    assert ov_d["incidents_created"] >= 1
    assert ov_d["reports_received"]["total"] >= 2
    assert ov_d["reopen_summary"]["approved"] >= 1

    for ep in ("timeseries", "categories", "geospatial", "operators"):
        resp = httpx.get(
            f"{CADDY_URL}/api/v1/analytics/{ep}?{bbox_qs}",
            headers={"Authorization": f"Bearer {obs_tok}"},
            timeout=10.0,
        )
        assert resp.status_code == 200, f"{ep}: {resp.text}"
        assert cit1_email not in resp.text
        assert op_email not in resp.text

    ops_json = httpx.get(
        f"{CADDY_URL}/api/v1/analytics/operators?{bbox_qs}",
        headers={"Authorization": f"Bearer {obs_tok}"},
        timeout=10.0,
    ).json()["data"]
    assert all(item["operator_ref"].startswith("OP-") for item in ops_json["operators"])

    # Drill-down is strictly non-PII
    drill = httpx.get(
        f"{CADDY_URL}/api/v1/analytics/incidents/{inc_id}",
        headers={"Authorization": f"Bearer {obs_tok}"},
        timeout=10.0,
    )
    assert drill.status_code == 200, drill.text
    drill_d = drill.json()["data"]
    assert drill_d["cycle"] == 2
    assert drill_d["report_counts"]["accepted"] == 2
    for secret_str in (cit1_email, cit2_email, op_email, "Privat 1", "081234500066"):
        assert secret_str not in drill.text

    # CSV export neutralizes formula injection and writes analytics.exported audit event
    before_audits = int(
        psql_exec("SELECT count(*) FROM app.audit_events WHERE action = 'analytics.exported';").stdout.strip()
    )
    csv_res = httpx.get(
        f"{CADDY_URL}/api/v1/analytics/export?{bbox_qs}",
        headers={"Authorization": f"Bearer {obs_tok}"},
        timeout=10.0,
    )
    assert csv_res.status_code == 200, csv_res.text
    assert "text/csv" in csv_res.headers.get("content-type", "")
    parsed_rows = list(csv.DictReader(io.StringIO(csv_res.text)))
    matching = [row for row in parsed_rows if row["public_ref"] == pub_ref]
    assert len(matching) == 1
    assert matching[0]["public_title"].startswith("'=CMD"), matching[0]["public_title"]
    assert "email" not in parsed_rows[0]
    assert "phone" not in parsed_rows[0]

    after_audits = int(
        psql_exec("SELECT count(*) FROM app.audit_events WHERE action = 'analytics.exported';").stdout.strip()
    )
    assert after_audits == before_audits + 1

    obs_client.close()
    op_client.close()
    cit1_client.close()
    cit2_client.close()
