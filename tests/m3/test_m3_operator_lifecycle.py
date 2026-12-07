"""SuaraKota Milestone M3 Operator Lifecycle end-to-end integration test suite."""

from __future__ import annotations

import base64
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
        json={"email": email, "password": password, "name": "Warga M3", "phone": "08123456789"},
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


def make_png_bytes(color: tuple[int, int, int] = (40, 100, 160)) -> bytes:
    img = Image.new("RGB", (320, 240), color=color)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def test_happy_path_submit_claim_verify_start_resolve_t11() -> None:
    """T11: Full lifecycle submit -> claim -> verify -> start -> internal/public update -> resolve with approved proof."""
    uid = uuid.uuid4().hex[:8]
    pw = "StaffPass123!"
    cit_client, cit_jwt = register_citizen(f"m3.cit.{uid}@suarakota.local", pw)
    op_email = f"m3.op.{uid}@suarakota.local"
    provision_cli("--action", "create", "--email", op_email, "--name", "Op M3", "--phone", "081111", "--role", "operator", "--password", pw)
    op_client, op_jwt = enroll_and_login_staff_mfa(op_email, pw)

    try:
        # 1. Citizen stages photo and submits drainage report
        st_cit = httpx.post(
            f"{CADDY_URL}/api/v1/media/staged",
            headers={"Authorization": f"Bearer {cit_jwt}"},
            files={"file": ("cit.png", make_png_bytes(), "image/png")},
            timeout=15.0,
        )
        assert st_cit.status_code == 201
        cit_media = st_cit.json()["data"]["media_id"]

        sub = httpx.post(
            f"{CADDY_URL}/api/v1/reports",
            headers={"Authorization": f"Bearer {cit_jwt}", "Idempotency-Key": str(uuid.uuid4())},
            json={
                "category": "drainage",
                "location": {"lat": -5.401, "lng": 105.261, "accuracy_m": 10, "source": "gps"},
                "media_ids": [cit_media],
                "description": "Gorong-gorong tersumbat di jalan utama",
            },
            timeout=15.0,
        )
        assert sub.status_code == 201, sub.text
        sub_d = sub.json()["data"]
        inc_id = sub_d["incident_id"]
        pub_ref = sub_d["public_ref"]
        rep_id = sub_d["report_id"]

        # 2. Operator sees incident in queue (filtered by category/status to avoid 500 seeded road_damage rows) & claims atomically
        q = httpx.get(
            f"{CADDY_URL}/api/v1/ops/queue",
            params={"category": "drainage", "status": "submitted", "limit": 100},
            headers={"Authorization": f"Bearer {op_jwt}"},
            timeout=10.0,
        )
        assert q.status_code == 200
        assert any(it["id"] == inc_id for it in q.json()["data"])

        cl = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/claim",
            headers={"Authorization": f"Bearer {op_jwt}"},
            json={"revision": 1},
            timeout=10.0,
        )
        assert cl.status_code == 200, cl.text
        rev = cl.json()["data"]["revision"]
        assert cl.json()["data"]["status"] == "under_review"

        # 3. Verify & publish incident
        ver = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/verify",
            headers={"Authorization": f"Bearer {op_jwt}"},
            json={
                "revision": rev,
                "public_title": "Drainase Jalan Utama Tersumbat",
                "public_summary": "Laporan telah diverifikasi petugas.",
                "approve_report_ids": [rep_id],
                "approve_media_ids": [cit_media],
            },
            timeout=10.0,
        )
        assert ver.status_code == 200, ver.text
        rev = ver.json()["data"]["revision"]
        assert ver.json()["data"]["status"] == "verified"

        # 4. Start handling (verified -> in_progress)
        st = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/start",
            headers={"Authorization": f"Bearer {op_jwt}"},
            json={
                "revision": rev,
                "agency_text": "Dinas PU Kota",
                "public_summary": "Tim lapangan dikerahkan.",
            },
            timeout=10.0,
        )
        assert st.status_code == 200, st.text
        rev = st.json()["data"]["revision"]

        # 5. Internal note vs Public update (internal note MUST NOT appear in public timeline)
        upd_int = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/updates",
            headers={"Authorization": f"Bearer {op_jwt}"},
            json={"revision": rev, "visibility": "internal", "summary": "RAHASIA_KOORDINASI_INTERNAL"},
            timeout=10.0,
        )
        assert upd_int.status_code == 200
        rev = upd_int.json()["data"]["revision"]

        # 6. Upload & approve completion proof, then resolve (in_progress -> resolved)
        st_proof = httpx.post(
            f"{CADDY_URL}/api/v1/media/staged",
            headers={"Authorization": f"Bearer {op_jwt}"},
            files={"file": ("proof.png", make_png_bytes((20, 160, 60)), "image/png")},
            timeout=15.0,
        )
        assert st_proof.status_code == 201
        proof_id = st_proof.json()["data"]["media_id"]

        mod = httpx.post(
            f"{CADDY_URL}/api/v1/ops/media/{proof_id}/moderate",
            headers={"Authorization": f"Bearer {op_jwt}"},
            json={"decision": "approved", "incident_id": inc_id},
            timeout=10.0,
        )
        assert mod.status_code == 200, mod.text

        res = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/resolve",
            headers={"Authorization": f"Bearer {op_jwt}"},
            json={
                "revision": rev,
                "proof_media_ids": [proof_id],
                "public_summary": "Saluran drainase selesai dibersihkan.",
            },
            timeout=10.0,
        )
        assert res.status_code == 200, res.text
        assert res.json()["data"]["status"] == "resolved"

        # 7. Public incident detail shows approved timeline & proof, and NEVER leaks internal note
        pub_det = httpx.get(f"{CADDY_URL}/api/v1/public/incidents/{pub_ref}", timeout=10.0)
        assert pub_det.status_code == 200
        pub_data = pub_det.json()["data"]
        assert pub_data["status"] == "resolved"
        assert pub_data["community_count"] == 1
        assert all("RAHASIA_KOORDINASI_INTERNAL" not in t["summary"] for t in pub_data["timeline"])
        assert len(pub_data["timeline"]) == 3
    finally:
        cit_client.close()
        op_client.close()


def test_nonowner_observer_and_illegal_transitions_t09_t10_t13() -> None:
    """T09 + T10 + T13: Non-owner 403, Observer read 200 / write 403, illegal resolve 409/422."""
    uid = uuid.uuid4().hex[:8]
    pw = "StaffPass123!"
    cit_client, cit_jwt = register_citizen(f"m3.guard.cit.{uid}@suarakota.local", pw)
    op1_em = f"m3.op1.{uid}@suarakota.local"
    op2_em = f"m3.op2.{uid}@suarakota.local"
    obs_em = f"m3.obs.{uid}@suarakota.local"
    provision_cli("--action", "create", "--email", op1_em, "--name", "Op 1", "--phone", "0811", "--role", "operator", "--password", pw)
    provision_cli("--action", "create", "--email", op2_em, "--name", "Op 2", "--phone", "0812", "--role", "operator", "--password", pw)
    provision_cli("--action", "create", "--email", obs_em, "--name", "Obs", "--phone", "0813", "--role", "observer", "--password", pw)

    c1, j1 = enroll_and_login_staff_mfa(op1_em, pw)
    c2, j2 = enroll_and_login_staff_mfa(op2_em, pw)
    c_obs, j_obs = enroll_and_login_staff_mfa(obs_em, pw)

    try:
        st_m = httpx.post(
            f"{CADDY_URL}/api/v1/media/staged",
            headers={"Authorization": f"Bearer {cit_jwt}"},
            files={"file": ("g.png", make_png_bytes(), "image/png")},
            timeout=15.0,
        )
        mid = st_m.json()["data"]["media_id"]
        sub = httpx.post(
            f"{CADDY_URL}/api/v1/reports",
            headers={"Authorization": f"Bearer {cit_jwt}", "Idempotency-Key": str(uuid.uuid4())},
            json={
                "category": "drainage",
                "location": {"lat": -5.4, "lng": 105.25, "source": "gps"},
                "media_ids": [mid],
            },
            timeout=15.0,
        )
        inc_id = sub.json()["data"]["incident_id"]
        rep_id = sub.json()["data"]["report_id"]

        # Op1 claims incident -> under_review, revision=2
        cl = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/claim",
            headers={"Authorization": f"Bearer {j1}"},
            json={"revision": 1},
            timeout=10.0,
        )
        assert cl.status_code == 200
        rev = cl.json()["data"]["revision"]

        # Observer can read ops queue & detail (200) but CANNOT mutate (403)
        assert httpx.get(f"{CADDY_URL}/api/v1/ops/queue", headers={"Authorization": f"Bearer {j_obs}"}, timeout=10.0).status_code == 200
        assert httpx.get(f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}", headers={"Authorization": f"Bearer {j_obs}"}, timeout=10.0).status_code == 200
        obs_mut = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/release",
            headers={"Authorization": f"Bearer {j_obs}"},
            json={"revision": rev, "reason": "observer try"},
            timeout=10.0,
        )
        assert obs_mut.status_code == 403

        # Non-owner Op2 cannot review report, verify, or release (403 NOT_INCIDENT_OWNER)
        r_nonowner = httpx.post(
            f"{CADDY_URL}/api/v1/ops/reports/{rep_id}/review",
            headers={"Authorization": f"Bearer {j2}"},
            json={"decision": "accepted"},
            timeout=10.0,
        )
        assert r_nonowner.status_code == 403
        assert r_nonowner.json()["error"]["code"] == "NOT_INCIDENT_OWNER"

        # Op1 cannot resolve before in_progress (409 INVALID_TRANSITION)
        r_early_resolve = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/resolve",
            headers={"Authorization": f"Bearer {j1}"},
            json={"revision": rev, "proof_media_ids": [mid], "public_summary": "Prematur"},
            timeout=10.0,
        )
        assert r_early_resolve.status_code == 409
        assert r_early_resolve.json()["error"]["code"] == "INVALID_TRANSITION"

        # Verify & start -> in_progress, then try resolve using unapproved citizen media -> 422 PROOF_NOT_APPROVED
        ver = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/verify",
            headers={"Authorization": f"Bearer {j1}"},
            json={
                "revision": rev,
                "public_title": "Drainase Uji",
                "public_summary": "Terverifikasi",
                "approve_report_ids": [rep_id],
            },
            timeout=10.0,
        )
        assert ver.status_code == 200
        rev = ver.json()["data"]["revision"]

        st = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/start",
            headers={"Authorization": f"Bearer {j1}"},
            json={"revision": rev, "agency_text": "PU"},
            timeout=10.0,
        )
        assert st.status_code == 200
        rev = st.json()["data"]["revision"]

        r_unapproved = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/resolve",
            headers={"Authorization": f"Bearer {j1}"},
            json={"revision": rev, "proof_media_ids": [mid], "public_summary": "Tanpa proof"},
            timeout=10.0,
        )
        assert r_unapproved.status_code == 422
        assert r_unapproved.json()["error"]["code"] == "PROOF_NOT_APPROVED"
    finally:
        cit_client.close()
        c1.close()
        c2.close()
        c_obs.close()


def test_release_and_reclaim_preserves_state_t17() -> None:
    """T17: Release closes assignment, preserves status 'verified', returns incident to queue for Op2."""
    uid = uuid.uuid4().hex[:8]
    pw = "StaffPass123!"
    op1_em = f"m3.rel1.{uid}@suarakota.local"
    op2_em = f"m3.rel2.{uid}@suarakota.local"
    provision_cli("--action", "create", "--email", op1_em, "--name", "Rel Op1", "--phone", "0811", "--role", "operator", "--password", pw)
    provision_cli("--action", "create", "--email", op2_em, "--name", "Rel Op2", "--phone", "0812", "--role", "operator", "--password", pw)
    c1, j1 = enroll_and_login_staff_mfa(op1_em, pw)
    c2, j2 = enroll_and_login_staff_mfa(op2_em, pw)

    inc_id = str(uuid.uuid4())
    rep_id = str(uuid.uuid4())
    psql_exec(
        f"""
        INSERT INTO app.incidents (id, public_ref, category_id, location, status, visibility)
        SELECT '{inc_id}', 'SK-REL-{uid}', id, ST_SetSRID(ST_MakePoint(105.25, -5.40), 4326)::geography, 'submitted', 'private'
        FROM app.categories WHERE code = 'drainage';
        INSERT INTO app.reports (id, reference, incident_id, citizen_id, category_id, location)
        SELECT '{rep_id}', 'RPT-REL-{uid}', '{inc_id}', 'cit-rel', id, ST_SetSRID(ST_MakePoint(105.25, -5.40), 4326)::geography
        FROM app.categories WHERE code = 'drainage';
        """,
        user="suarakota_core",
    )

    try:
        cl1 = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/claim",
            headers={"Authorization": f"Bearer {j1}"},
            json={"revision": 1},
            timeout=10.0,
        )
        assert cl1.status_code == 200
        rev = cl1.json()["data"]["revision"]

        ver = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/verify",
            headers={"Authorization": f"Bearer {j1}"},
            json={
                "revision": rev,
                "public_title": "Uji Release",
                "public_summary": "Terverifikasi sebelum release",
                "approve_report_ids": [rep_id],
            },
            timeout=10.0,
        )
        assert ver.status_code == 200
        rev = ver.json()["data"]["revision"]

        rel = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/release",
            headers={"Authorization": f"Bearer {j1}"},
            json={"revision": rev, "reason": "Pergantian shift"},
            timeout=10.0,
        )
        assert rel.status_code == 200
        assert rel.json()["data"]["status"] == "verified"
        rev = rel.json()["data"]["revision"]

        # Op2 claims again seamlessly and status remains 'verified'
        cl2 = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/claim",
            headers={"Authorization": f"Bearer {j2}"},
            json={"revision": rev},
            timeout=10.0,
        )
        assert cl2.status_code == 200, cl2.text
        assert cl2.json()["data"]["status"] == "verified"
    finally:
        c1.close()
        c2.close()


def test_reopen_pending_reject_and_approve_new_cycle_t12() -> None:
    """T12: Pending reopen keeps incident resolved; reject closes assignment; approve increments cycle -> under_review."""
    uid = uuid.uuid4().hex[:8]
    pw = "StaffPass123!"
    cit_client, cit_jwt = register_citizen(f"m3.reop.cit.{uid}@suarakota.local", pw)
    op_em = f"m3.reop.op.{uid}@suarakota.local"
    provision_cli("--action", "create", "--email", op_em, "--name", "Reop Op", "--phone", "0811", "--role", "operator", "--password", pw)
    op_client, op_jwt = enroll_and_login_staff_mfa(op_em, pw)

    inc_id = str(uuid.uuid4())
    pub_ref = f"SK-REOP-{uid}"
    psql_exec(
        f"""
        INSERT INTO app.incidents (id, public_ref, category_id, location, status, visibility, cycle, revision, public_title, published_at, resolved_at)
        SELECT '{inc_id}', '{pub_ref}', id, ST_SetSRID(ST_MakePoint(105.25, -5.40), 4326)::geography, 'resolved', 'published', 1, 5, 'Jalan Sudah Selesai', now(), now()
        FROM app.categories WHERE code = 'road_damage';
        """,
        user="suarakota_core",
    )

    try:
        # 1. Citizen uploads fresh photo & requests reopen -> pending, incident stays 'resolved'
        st1 = httpx.post(
            f"{CADDY_URL}/api/v1/media/staged",
            headers={"Authorization": f"Bearer {cit_jwt}"},
            files={"file": ("reop1.png", make_png_bytes((200, 50, 50)), "image/png")},
            timeout=15.0,
        )
        m1 = st1.json()["data"]["media_id"]

        r1 = httpx.post(
            f"{CADDY_URL}/api/v1/public/incidents/{pub_ref}/reopen-requests",
            headers={"Authorization": f"Bearer {cit_jwt}", "Idempotency-Key": str(uuid.uuid4())},
            json={"reason": "Aspal kembali berlubang setelah hujan", "media_ids": [m1]},
            timeout=10.0,
        )
        assert r1.status_code == 201, r1.text
        rr1_id = r1.json()["data"]["reopen_request_id"]
        assert r1.json()["data"]["incident_status"] == "resolved"

        # Duplicate pending reopen by same citizen/cycle -> 409 REOPEN_ALREADY_PENDING
        st_dup = httpx.post(
            f"{CADDY_URL}/api/v1/media/staged",
            headers={"Authorization": f"Bearer {cit_jwt}"},
            files={"file": ("reop_dup.png", make_png_bytes((190, 50, 50)), "image/png")},
            timeout=15.0,
        )
        r_dup = httpx.post(
            f"{CADDY_URL}/api/v1/public/incidents/{pub_ref}/reopen-requests",
            headers={"Authorization": f"Bearer {cit_jwt}", "Idempotency-Key": str(uuid.uuid4())},
            json={"reason": "Coba dobel", "media_ids": [st_dup.json()["data"]["media_id"]]},
            timeout=10.0,
        )
        assert r_dup.status_code == 409
        assert r_dup.json()["error"]["code"] == "REOPEN_ALREADY_PENDING"

        # 2. Operator claims resolved incident for reopen_review & REJECTS rr1 -> stays resolved & closes assignment
        cl_rej = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/claim",
            headers={"Authorization": f"Bearer {op_jwt}"},
            json={"revision": 5},
            timeout=10.0,
        )
        assert cl_rej.status_code == 200, cl_rej.text
        assert cl_rej.json()["data"]["purpose"] == "reopen_review"
        rev = cl_rej.json()["data"]["revision"]

        dec_rej = httpx.post(
            f"{CADDY_URL}/api/v1/ops/reopen-requests/{rr1_id}/decision",
            headers={"Authorization": f"Bearer {op_jwt}"},
            json={"revision": rev, "decision": "rejected", "reason": "Foto kurang jelas"},
            timeout=10.0,
        )
        assert dec_rej.status_code == 200, dec_rej.text
        assert dec_rej.json()["data"]["incident_status"] == "resolved"
        rev = dec_rej.json()["data"]["revision"]

        # 3. Citizen submits second reopen request after rejection; Operator claims & APPROVES -> cycle=2, under_review
        st2 = httpx.post(
            f"{CADDY_URL}/api/v1/media/staged",
            headers={"Authorization": f"Bearer {cit_jwt}"},
            files={"file": ("reop2.png", make_png_bytes((220, 60, 60)), "image/png")},
            timeout=15.0,
        )
        r2 = httpx.post(
            f"{CADDY_URL}/api/v1/public/incidents/{pub_ref}/reopen-requests",
            headers={"Authorization": f"Bearer {cit_jwt}", "Idempotency-Key": str(uuid.uuid4())},
            json={"reason": "Foto terbaru lebih jelas", "media_ids": [st2.json()["data"]["media_id"]]},
            timeout=10.0,
        )
        assert r2.status_code == 201
        rr2_id = r2.json()["data"]["reopen_request_id"]

        cl_app = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/claim",
            headers={"Authorization": f"Bearer {op_jwt}"},
            json={"revision": rev},
            timeout=10.0,
        )
        assert cl_app.status_code == 200
        rev = cl_app.json()["data"]["revision"]

        dec_app = httpx.post(
            f"{CADDY_URL}/api/v1/ops/reopen-requests/{rr2_id}/decision",
            headers={"Authorization": f"Bearer {op_jwt}"},
            json={"revision": rev, "decision": "approved", "reason": "Terbukti rusak kembali"},
            timeout=10.0,
        )
        assert dec_app.status_code == 200, dec_app.text
        d_app = dec_app.json()["data"]
        assert d_app["incident_status"] == "under_review"
        assert d_app["cycle"] == 2
    finally:
        cit_client.close()
        op_client.close()


def test_priority_override_and_revoke_preserves_system_score_t16() -> None:
    """T16: Manual override preserves raw system_priority, sets critical_flag, and revoke restores system_priority."""
    uid = uuid.uuid4().hex[:8]
    pw = "StaffPass123!"
    op_em = f"m3.ov.{uid}@suarakota.local"
    provision_cli("--action", "create", "--email", op_em, "--name", "Ov Op", "--phone", "0811", "--role", "operator", "--password", pw)
    op_client, op_jwt = enroll_and_login_staff_mfa(op_em, pw)

    inc_id = str(uuid.uuid4())
    psql_exec(
        f"""
        INSERT INTO app.incidents (id, public_ref, category_id, location, status, visibility, system_priority, effective_priority)
        SELECT '{inc_id}', 'SK-OV-{uid}', id, ST_SetSRID(ST_MakePoint(105.25, -5.40), 4326)::geography, 'submitted', 'private', 42.5, 42.5
        FROM app.categories WHERE code = 'road_damage';
        """,
        user="suarakota_core",
    )

    try:
        cl = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/claim",
            headers={"Authorization": f"Bearer {op_jwt}"},
            json={"revision": 1},
            timeout=10.0,
        )
        assert cl.status_code == 200
        rev = cl.json()["data"]["revision"]

        ov = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/priority-override",
            headers={"Authorization": f"Bearer {op_jwt}"},
            json={"revision": rev, "score": 96.0, "critical_flag": True, "reason": "Dekat sekolah"},
            timeout=10.0,
        )
        assert ov.status_code == 200, ov.text
        ov_d = ov.json()["data"]
        assert ov_d["system_priority"] == 42.5
        assert ov_d["effective_priority"] == 96.0
        assert ov_d["critical_flag"] is True
        rev = ov_d["revision"]

        rv = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/priority-override/revoke",
            headers={"Authorization": f"Bearer {op_jwt}"},
            json={"revision": rev, "reason": "Evaluasi ulang selesai"},
            timeout=10.0,
        )
        assert rv.status_code == 200, rv.text
        rv_d = rv.json()["data"]
        assert rv_d["system_priority"] == 42.5
        assert rv_d["effective_priority"] == 42.5
        assert rv_d["manual_override_active"] is False
    finally:
        op_client.close()
