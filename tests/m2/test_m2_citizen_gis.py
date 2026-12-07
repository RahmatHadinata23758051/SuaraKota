"""SuaraKota Milestone M2 Citizen + GIS end-to-end integration test suite."""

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


def make_png_bytes(color: tuple[int, int, int] = (40, 120, 180)) -> bytes:
    img = Image.new("RGB", (320, 240), color=color)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def register_and_login_citizen(email: str, password: str, verify: bool = True) -> tuple[httpx.Client, str]:
    client = httpx.Client(headers={"Origin": CADDY_URL}, timeout=15.0)
    r_su = client.post(
        f"{CADDY_URL}/api/auth/sign-up/email",
        json={
            "email": email,
            "password": password,
            "name": "Warga Uji M2",
            "phone": "08123456789",
        },
    )
    assert r_su.status_code in (200, 201), r_su.text

    if verify:
        verify_url = None
        for _ in range(15):
            msgs = httpx.get(f"{MAILPIT_URL}/api/v1/messages", timeout=5.0).json().get("messages", [])
            match = next(
                (m for m in msgs if any(t.get("Address") == email for t in m.get("To", []))),
                None,
            )
            if match:
                detail = httpx.get(f"{MAILPIT_URL}/api/v1/message/{match['ID']}", timeout=5.0).json()
                found = re.search(r"https?://[^\s]+", detail.get("Text", ""))
                if found:
                    verify_url = found.group(0)
                    break
            time.sleep(0.4)
        assert verify_url, f"Verification email missing for {email}"
        assert client.get(verify_url, follow_redirects=False).status_code in (200, 302)

    r_si = client.post(
        f"{CADDY_URL}/api/auth/sign-in/email",
        json={"email": email, "password": password},
    )
    assert r_si.status_code == 200, r_si.text
    jwt_tok = client.get(f"{CADDY_URL}/api/auth/token").json()["token"]
    return client, jwt_tok


def test_public_incident_detail_and_bbox_filter_t01_t14() -> None:
    """T01 + T14: Public incident detail, approved-only timeline/media, bbox filter & 400 invalid bbox."""
    uid = uuid.uuid4().hex[:8]
    inc_in = str(uuid.uuid4())
    inc_out = str(uuid.uuid4())
    inc_priv = str(uuid.uuid4())
    med_pub = str(uuid.uuid4())
    med_pending = str(uuid.uuid4())

    seed_sql = f"""
    INSERT INTO app.incidents (id, public_ref, category_id, location, status, visibility, public_title, published_at)
    SELECT '{inc_in}', 'SK-BBOX-IN-{uid}', id, ST_SetSRID(ST_MakePoint(105.2600, -5.4000), 4326)::geography, 'in_progress', 'published', 'Lubang Dalam Area', now()
    FROM app.categories WHERE code = 'road_damage';

    INSERT INTO app.incidents (id, public_ref, category_id, location, status, visibility, public_title, published_at)
    SELECT '{inc_out}', 'SK-BBOX-OUT-{uid}', id, ST_SetSRID(ST_MakePoint(105.4500, -5.5500), 4326)::geography, 'verified', 'published', 'Lubang Luar Area', now()
    FROM app.categories WHERE code = 'road_damage';

    INSERT INTO app.incidents (id, public_ref, category_id, location, status, visibility, public_title)
    SELECT '{inc_priv}', 'SK-PRIV-{uid}', id, ST_SetSRID(ST_MakePoint(105.2600, -5.4000), 4326)::geography, 'submitted', 'private', 'Tidak Untuk Publik'
    FROM app.categories WHERE code = 'road_damage';

    INSERT INTO app.public_updates (incident_id, cycle, summary, status_snapshot, approved_by)
    VALUES
        ('{inc_in}', 1, 'Laporan telah diverifikasi petugas', 'verified', 'op-seed'),
        ('{inc_in}', 1, 'Tim lapangan mulai perbaikan', 'in_progress', 'op-seed');

    INSERT INTO app.public_updates (incident_id, cycle, summary, status_snapshot, approved_by, revoked_at)
    VALUES ('{inc_in}', 1, 'Pembaruan dicabut', 'verified', 'op-seed', now());

    INSERT INTO app.media (id, owner_subject, incident_id, kind, raw_storage_key, derivative_storage_key, raw_sha256, derivative_sha256, mime, bytes, width, height, state, moderation_state)
    VALUES
        ('{med_pub}', 'cit-seed', '{inc_in}', 'handling_proof', 'raw/{med_pub}', 'derivatives/{med_pub}.jpg', 'a', 'b', 'image/jpeg', 1200, 320, 240, 'committed', 'approved'),
        ('{med_pending}', 'cit-seed', '{inc_in}', 'report_photo', 'raw/{med_pending}', 'derivatives/{med_pending}.jpg', 'c', 'd', 'image/jpeg', 1200, 320, 240, 'committed', 'pending');
    """
    res = psql_exec(seed_sql, user="suarakota_core")
    assert res.returncode == 0, res.stderr

    try:
        with httpx.Client(timeout=10.0) as client:
            r_bbox = client.get(
                f"{CADDY_URL}/api/v1/public/incidents",
                params={"bbox": "105.24,-5.42,105.28,-5.38", "limit": 100},
            )
            assert r_bbox.status_code == 200, r_bbox.text
            refs = {item["public_ref"] for item in r_bbox.json()["data"]}
            assert f"SK-BBOX-IN-{uid}" in refs
            assert f"SK-BBOX-OUT-{uid}" not in refs
            assert f"SK-PRIV-{uid}" not in refs

            r_bad_bbox = client.get(
                f"{CADDY_URL}/api/v1/public/incidents",
                params={"bbox": "105.30,-5.38,105.24,-5.42"},
            )
            assert r_bad_bbox.status_code == 400
            assert r_bad_bbox.json()["error"]["code"] == "INVALID_BBOX"

            r_detail = client.get(f"{CADDY_URL}/api/v1/public/incidents/SK-BBOX-IN-{uid}")
            assert r_detail.status_code == 200, r_detail.text
            detail = r_detail.json()["data"]
            assert set(detail.keys()) == {
                "public_ref",
                "category",
                "title",
                "location",
                "status",
                "published_at",
                "last_update_at",
                "community_count",
                "timeline",
                "media",
            }
            assert len(detail["timeline"]) == 2
            assert all("dicabut" not in t["summary"] for t in detail["timeline"])
            assert [m["id"] for m in detail["media"]] == [med_pub]

            # Private incident detail must return 404
            r_priv = client.get(f"{CADDY_URL}/api/v1/public/incidents/SK-PRIV-{uid}")
            assert r_priv.status_code == 404
    finally:
        psql_exec(
            f"""
            DELETE FROM app.media WHERE id IN ('{med_pub}', '{med_pending}');
            DELETE FROM app.public_updates WHERE incident_id = '{inc_in}';
            DELETE FROM app.incidents WHERE id IN ('{inc_in}', '{inc_out}', '{inc_priv}');
            """,
            user="suarakota_core",
        )


def test_staged_media_expiration_multi_photo_and_ownership_t20() -> None:
    """T20: Stage multiple photos, verify expires_at, reject expired/foreign/duplicate staged media."""
    uid = uuid.uuid4().hex[:8]
    c1_client, c1_jwt = register_and_login_citizen(f"m2.c1.{uid}@suarakota.local", "CitizenPass123!")
    c2_client, c2_jwt = register_and_login_citizen(f"m2.c2.{uid}@suarakota.local", "CitizenPass123!")

    try:
        # Stage 2 valid PNGs for Citizen 1
        r_m1 = httpx.post(
            f"{CADDY_URL}/api/v1/media/staged",
            headers={"Authorization": f"Bearer {c1_jwt}"},
            files={"file": ("p1.png", make_png_bytes((20, 80, 120)), "image/png")},
            timeout=15.0,
        )
        assert r_m1.status_code == 201, r_m1.text
        d1 = r_m1.json()["data"]
        assert "expires_at" in d1 and d1["expires_at"].endswith("Z")

        r_m2 = httpx.post(
            f"{CADDY_URL}/api/v1/media/staged",
            headers={"Authorization": f"Bearer {c1_jwt}"},
            files={"file": ("p2.png", make_png_bytes((90, 60, 40)), "image/png")},
            timeout=15.0,
        )
        assert r_m2.status_code == 201, r_m2.text
        m2_id = r_m2.json()["data"]["media_id"]

        # Citizen 2 tries using Citizen 1's staged media -> 409 INVALID_MEDIA_STATE
        r_steal = httpx.post(
            f"{CADDY_URL}/api/v1/reports",
            headers={
                "Authorization": f"Bearer {c2_jwt}",
                "Idempotency-Key": str(uuid.uuid4()),
            },
            json={
                "category": "road_damage",
                "location": {"lat": -5.4, "lng": 105.25, "accuracy_m": 10, "source": "gps"},
                "media_ids": [d1["media_id"]],
                "description": "Coba ambil media orang lain",
            },
            timeout=10.0,
        )
        assert r_steal.status_code == 409, r_steal.text
        assert r_steal.json()["error"]["code"] == "INVALID_MEDIA_STATE"

        # Duplicate media IDs in one report -> 422
        r_dup = httpx.post(
            f"{CADDY_URL}/api/v1/reports",
            headers={
                "Authorization": f"Bearer {c1_jwt}",
                "Idempotency-Key": str(uuid.uuid4()),
            },
            json={
                "category": "road_damage",
                "location": {"lat": -5.4, "lng": 105.25, "accuracy_m": 10, "source": "gps"},
                "media_ids": [d1["media_id"], d1["media_id"]],
            },
            timeout=10.0,
        )
        assert r_dup.status_code == 422
        assert r_dup.json()["error"]["code"] == "DUPLICATE_MEDIA_ID"

        # Expired staged media rejected with 409
        r_m_exp = httpx.post(
            f"{CADDY_URL}/api/v1/media/staged",
            headers={"Authorization": f"Bearer {c1_jwt}"},
            files={"file": ("exp.png", make_png_bytes((10, 10, 10)), "image/png")},
            timeout=15.0,
        )
        assert r_m_exp.status_code == 201
        exp_id = r_m_exp.json()["data"]["media_id"]
        psql_exec(
            f"UPDATE app.media SET expires_at = now() - interval '5 minutes' WHERE id = '{exp_id}';",
            user="suarakota_core",
        )
        r_use_exp = httpx.post(
            f"{CADDY_URL}/api/v1/reports",
            headers={
                "Authorization": f"Bearer {c1_jwt}",
                "Idempotency-Key": str(uuid.uuid4()),
            },
            json={
                "category": "road_damage",
                "location": {"lat": -5.4, "lng": 105.25, "source": "manual_pin"},
                "media_ids": [exp_id],
            },
            timeout=10.0,
        )
        assert r_use_exp.status_code == 409

        # Submit valid 2-photo report -> commits both media rows atomically
        r_ok = httpx.post(
            f"{CADDY_URL}/api/v1/reports",
            headers={
                "Authorization": f"Bearer {c1_jwt}",
                "Idempotency-Key": str(uuid.uuid4()),
            },
            json={
                "category": "road_damage",
                "location": {"lat": -5.401, "lng": 105.251, "accuracy_m": 14, "source": "gps_adjusted"},
                "media_ids": [d1["media_id"], m2_id],
                "description": "Dua foto bukti jalan berlubang",
            },
            timeout=15.0,
        )
        assert r_ok.status_code == 201, r_ok.text
        report_id = r_ok.json()["data"]["report_id"]
        cnt = psql_exec(
            f"SELECT count(*) FROM app.media WHERE report_id = '{report_id}' AND state = 'committed';",
            user="suarakota_core",
        )
        assert cnt.stdout.strip() == "2"
    finally:
        c1_client.close()
        c2_client.close()


def test_existing_incident_confirmation_and_ineligible_409_t04_t05() -> None:
    """FR-04 + FR-05 + T04/T05: Explicit citizen confirmation links pending report without auto-merge/inflation."""
    uid = uuid.uuid4().hex[:8]
    pub_id = str(uuid.uuid4())
    res_id = str(uuid.uuid4())
    waste_id = str(uuid.uuid4())
    pub_ref = f"SK-CONF-{uid}"
    res_ref = f"SK-DONE-{uid}"
    waste_ref = f"SK-WST-{uid}"

    seed = psql_exec(
        f"""
        INSERT INTO app.incidents (id, public_ref, category_id, location, status, visibility, public_title, published_at)
        SELECT '{pub_id}', '{pub_ref}', id, ST_SetSRID(ST_MakePoint(105.255, -5.405), 4326)::geography, 'verified', 'published', 'Jalan Rusak Konfirmasi', now()
        FROM app.categories WHERE code = 'road_damage';

        INSERT INTO app.incidents (id, public_ref, category_id, location, status, visibility, public_title, published_at)
        SELECT '{res_id}', '{res_ref}', id, ST_SetSRID(ST_MakePoint(105.255, -5.405), 4326)::geography, 'resolved', 'published', 'Sudah Selesai', now()
        FROM app.categories WHERE code = 'road_damage';

        INSERT INTO app.incidents (id, public_ref, category_id, location, status, visibility, public_title, published_at)
        SELECT '{waste_id}', '{waste_ref}', id, ST_SetSRID(ST_MakePoint(105.255, -5.405), 4326)::geography, 'verified', 'published', 'Sampah Terdekat', now()
        FROM app.categories WHERE code = 'waste';
        """,
        user="suarakota_core",
    )
    assert seed.returncode == 0, seed.stderr

    cit_client, cit_jwt = register_and_login_citizen(f"m2.conf.{uid}@suarakota.local", "CitizenPass123!")
    try:
        st1 = httpx.post(
            f"{CADDY_URL}/api/v1/media/staged",
            headers={"Authorization": f"Bearer {cit_jwt}"},
            files={"file": ("conf.png", make_png_bytes((15, 70, 90)), "image/png")},
            timeout=15.0,
        )
        assert st1.status_code == 201
        media_id = st1.json()["data"]["media_id"]

        # Linking to resolved incident -> 409 TARGET_INCIDENT_INELIGIBLE
        r_bad_res = httpx.post(
            f"{CADDY_URL}/api/v1/reports",
            headers={"Authorization": f"Bearer {cit_jwt}", "Idempotency-Key": str(uuid.uuid4())},
            json={
                "category": "road_damage",
                "location": {"lat": -5.405, "lng": 105.255, "source": "manual_pin"},
                "media_ids": [media_id],
                "existing_incident_ref": res_ref,
            },
            timeout=10.0,
        )
        assert r_bad_res.status_code == 409
        assert r_bad_res.json()["error"]["code"] == "TARGET_INCIDENT_INELIGIBLE"

        # Linking to different category incident -> 409 TARGET_INCIDENT_INELIGIBLE
        r_bad_cat = httpx.post(
            f"{CADDY_URL}/api/v1/reports",
            headers={"Authorization": f"Bearer {cit_jwt}", "Idempotency-Key": str(uuid.uuid4())},
            json={
                "category": "road_damage",
                "location": {"lat": -5.405, "lng": 105.255, "source": "manual_pin"},
                "media_ids": [media_id],
                "existing_incident_ref": waste_ref,
            },
            timeout=10.0,
        )
        assert r_bad_cat.status_code == 409
        assert r_bad_cat.json()["error"]["code"] == "TARGET_INCIDENT_INELIGIBLE"

        # Valid confirmation link to published verified road_damage incident
        r_link = httpx.post(
            f"{CADDY_URL}/api/v1/reports",
            headers={"Authorization": f"Bearer {cit_jwt}", "Idempotency-Key": str(uuid.uuid4())},
            json={
                "category": "road_damage",
                "location": {"lat": -5.40502, "lng": 105.25502, "accuracy_m": 9, "source": "gps"},
                "media_ids": [media_id],
                "description": "Konfirmasi lubang makin lebar",
                "existing_incident_ref": pub_ref,
            },
            timeout=15.0,
        )
        assert r_link.status_code == 201, r_link.text
        link_data = r_link.json()["data"]
        assert link_data["linked_existing"] is True
        assert link_data["public_ref"] == pub_ref
        assert link_data["report_state"] == "pending"

        # Community count on public detail must NOT inflate while linked report is pending
        r_det = httpx.get(f"{CADDY_URL}/api/v1/public/incidents/{pub_ref}", timeout=5.0)
        assert r_det.status_code == 200
        assert r_det.json()["data"]["community_count"] == 0
    finally:
        cit_client.close()


def test_citizen_own_history_anti_idor_and_non_ai_category_t02_t06_fr18() -> None:
    """FR-02 + FR-18 + T02/T06/T14: Own report history, rejection reason, anti-IDOR 404, non-AI submit."""
    uid = uuid.uuid4().hex[:8]
    unv_email = f"m2.unv.{uid}@suarakota.local"
    with httpx.Client(headers={"Origin": CADDY_URL}, timeout=15.0) as unv_http:
        assert unv_http.post(
            f"{CADDY_URL}/api/auth/sign-up/email",
            json={
                "email": unv_email,
                "password": "CitizenPass123!",
                "name": "Warga Belum Verif",
                "phone": "08123456789",
            },
        ).status_code in (200, 201)
        # Unverified citizen sign-in is rejected by Better Auth (T02)
        r_unv_login = unv_http.post(
            f"{CADDY_URL}/api/auth/sign-in/email",
            json={"email": unv_email, "password": "CitizenPass123!"},
        )
        assert r_unv_login.status_code == 403

    rev_email = f"m2.rev.{uid}@suarakota.local"
    rev_client, rev_jwt = register_and_login_citizen(rev_email, "CitizenPass123!")
    c1_client, c1_jwt = register_and_login_citizen(f"m2.own1.{uid}@suarakota.local", "CitizenPass123!")
    c2_client, c2_jwt = register_and_login_citizen(f"m2.own2.{uid}@suarakota.local", "CitizenPass123!")

    try:
        # Even if an active session exists, revoking emailVerified fails closed at Core /reports (403 EMAIL_UNVERIFIED)
        psql_exec(f"UPDATE auth.\"user\" SET \"emailVerified\" = false WHERE email = '{rev_email}';")
        r_unv = httpx.post(
            f"{CADDY_URL}/api/v1/reports",
            headers={"Authorization": f"Bearer {rev_jwt}", "Idempotency-Key": str(uuid.uuid4())},
            json={
                "category": "drainage",
                "location": {"lat": -5.4, "lng": 105.25, "source": "gps"},
                "media_ids": [str(uuid.uuid4())],
            },
            timeout=10.0,
        )
        assert r_unv.status_code == 403
        assert r_unv.json()["error"]["code"] == "EMAIL_UNVERIFIED"

        # Verified Citizen 1 stages photo and submits non-AI 'drainage' report (FR-03/FR-19)
        st = httpx.post(
            f"{CADDY_URL}/api/v1/media/staged",
            headers={"Authorization": f"Bearer {c1_jwt}"},
            files={"file": ("drain.png", make_png_bytes((50, 90, 50)), "image/png")},
            timeout=15.0,
        )
        assert st.status_code == 201
        mid = st.json()["data"]["media_id"]

        r_sub = httpx.post(
            f"{CADDY_URL}/api/v1/reports",
            headers={"Authorization": f"Bearer {c1_jwt}", "Idempotency-Key": str(uuid.uuid4())},
            json={
                "category": "drainage",
                "location": {"lat": -5.402, "lng": 105.252, "accuracy_m": 15, "source": "gps"},
                "media_ids": [mid],
                "description": "Saluran air tersumbat sedimen",
            },
            timeout=15.0,
        )
        assert r_sub.status_code == 201, r_sub.text
        sub_data = r_sub.json()["data"]
        assert sub_data["ai_job_status"] == "not_applicable"
        assert sub_data["job_id"] is None
        report_id = sub_data["report_id"]

        # Simulate operator marking report rejected with citizen-visible review_reason
        psql_exec(
            f"UPDATE app.reports SET review_state = 'rejected', review_reason = 'Lokasi kurang jelas di foto' WHERE id = '{report_id}';",
            user="suarakota_core",
        )

        r_list = httpx.get(
            f"{CADDY_URL}/api/v1/me/reports",
            headers={"Authorization": f"Bearer {c1_jwt}"},
            timeout=10.0,
        )
        assert r_list.status_code == 200
        found = next(it for it in r_list.json()["data"] if it["report_id"] == report_id)
        assert found["review_state"] == "rejected"
        assert found["review_reason"] == "Lokasi kurang jelas di foto"

        r_own_det = httpx.get(
            f"{CADDY_URL}/api/v1/me/reports/{report_id}",
            headers={"Authorization": f"Bearer {c1_jwt}"},
            timeout=10.0,
        )
        assert r_own_det.status_code == 200
        det_data = r_own_det.json()["data"]
        assert det_data["report_id"] == report_id
        assert len(det_data["media"]) == 1
        assert det_data["media"][0]["id"] == mid

        # Citizen 2 reading Citizen 1's report detail -> 404 NOT_FOUND (anti-IDOR)
        r_idor = httpx.get(
            f"{CADDY_URL}/api/v1/me/reports/{report_id}",
            headers={"Authorization": f"Bearer {c2_jwt}"},
            timeout=10.0,
        )
        assert r_idor.status_code == 404
    finally:
        rev_client.close()
        c1_client.close()
        c2_client.close()
