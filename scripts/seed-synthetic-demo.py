"""Idempotent synthetic demo seeder for SuaraKota portfolio & showcase verification.

Uses ONLY deterministic synthetic fixtures (never real citizen photos or PII).
Accounts created (if absent):
- demo-citizen@suarakota.local (role: citizen)
- demo-operator@suarakota.local (role: operator)
- demo-observer@suarakota.local (role: observer)
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import io
import json
import os
from pathlib import Path
import struct
import subprocess
import time
import urllib.parse
import uuid

import httpx
from PIL import Image, ImageDraw

ROOT_DIR = Path(__file__).resolve().parents[1]
CORE_DIR = ROOT_DIR / "services" / "core"
AUTH_DIR = ROOT_DIR / "services" / "auth"
FIXTURES_DIR = ROOT_DIR / "services" / "ai" / "fixtures"

CADDY_URL = os.environ.get("SUARAKOTA_PUBLIC_URL", "http://127.0.0.1:8088")
AUTH_DIRECT_URL = os.environ.get("SUARAKOTA_AUTH_URL", "http://127.0.0.1:3001")

DEMO_INCIDENTS = [
    {
        "category": "road_damage",
        "title": "[DEMO SINTETIS] Lubang Jalan Protokol Bandar Lampung",
        "summary": "Data demo sintetis: kerusakan permukaan jalan di koridor uji Bandar Lampung terverifikasi menunggu jadwal penambalan.",
        "description": "Laporan demo sintetis kerusakan permukaan jalan (fixture sintetis road_pothole).",
        "lat": -5.41250,
        "lng": 105.28150,
        "target_status": "verified",
        "fixture": FIXTURES_DIR / "synthetic_road_pothole_valid.png",
    },
    {
        "category": "waste",
        "title": "[DEMO SINTETIS] Tumpukan Sampah Pasar Sintetis",
        "summary": "Data demo sintetis: akumulasi sampah tepi jalan terverifikasi dan sedang ditangani petugas.",
        "description": "Laporan demo sintetis tumpukan sampah (fixture sintetis waste_pile).",
        "lat": -5.41850,
        "lng": 105.28750,
        "target_status": "in_progress",
        "fixture": FIXTURES_DIR / "synthetic_waste_pile_valid.png",
    },
    {
        "category": "drainage",
        "title": "[DEMO SINTETIS] Saluran Drainase Tersumbat Sintetis",
        "summary": "Data demo sintetis: saluran air tersumbat telah dibersihkan dan ditutup dengan bukti sintetis.",
        "description": "Laporan demo sintetis saluran drainase tersumbat (gambar ilustratif sintetis).",
        "lat": -5.42450,
        "lng": 105.29350,
        "target_status": "resolved",
        "fixture": None,
    },
]


def load_infra_env() -> dict[str, str]:
    env = dict(os.environ)
    env_file = ROOT_DIR / "infra" / ".env"
    if env_file.exists():
        for raw in env_file.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            env.setdefault(k.strip(), v.strip())
    return env


def psql_query(sql: str) -> str:
    proc = subprocess.run(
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
        check=True,
    )
    return proc.stdout.strip()


def make_synthetic_png(label: str, bg: tuple[int, int, int]) -> bytes:
    img = Image.new("RGB", (640, 480), bg)
    draw = ImageDraw.Draw(img)
    draw.rectangle((40, 40, 600, 440), outline=(245, 248, 250), width=4)
    draw.text((70, 210), f"SUARAKOTA DEMO SINTETIS - {label}", fill=(255, 255, 255))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def load_fixture_bytes(spec: dict) -> bytes:
    fixture: Path | None = spec["fixture"]
    if fixture is not None:
        if not fixture.exists():
            raise FileNotFoundError(f"Synthetic fixture not found: {fixture}")
        return fixture.read_bytes()
    return make_synthetic_png("DRAINASE BEFORE", (45, 85, 115))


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


def ensure_account(email: str, name: str, role: str, password: str) -> bool:
    existing = psql_query(
        f"SELECT COALESCE((SELECT \"twoFactorEnabled\"::text FROM auth.\"user\" WHERE email = '{email}'), 'MISSING');"
    )
    if existing != "MISSING":
        return existing.lower() == "true"

    subprocess.run(
        [
            "npx",
            "tsx",
            "src/cli/provision.ts",
            "--action",
            "create",
            "--email",
            email,
            "--name",
            name,
            "--phone",
            "081200009999",
            "--role",
            role,
            "--password",
            password,
            "--reason",
            "M7 synthetic demo portfolio seed",
        ],
        cwd=str(AUTH_DIR),
        env=load_infra_env(),
        shell=True,
        check=True,
        capture_output=True,
        text=True,
    )
    return False


def login_citizen(email: str, password: str) -> str:
    with httpx.Client(base_url=AUTH_DIRECT_URL, headers={"Origin": AUTH_DIRECT_URL}, timeout=15.0) as client:
        r = client.post("/api/auth/sign-in/email", json={"email": email, "password": password})
        if r.status_code != 200:
            raise RuntimeError(f"Citizen login failed: {r.status_code} {r.text}")
        return client.get("/api/auth/token").json()["token"]


def enroll_and_login_operator_mfa(password: str) -> str:
    op_email = "demo-operator@suarakota.local"
    has_mfa = ensure_account(op_email, "Operator Demo Sintetis", "operator", password)
    if has_mfa:
        # Existing demo-operator has an unknown TOTP secret from an incomplete prior run; use isolated run operator
        op_email = f"demo-operator-{uuid.uuid4().hex[:6]}@suarakota.local"
        ensure_account(op_email, "Operator Demo Sintetis", "operator", password)

    with httpx.Client(base_url=AUTH_DIRECT_URL, headers={"Origin": AUTH_DIRECT_URL}, timeout=15.0) as client:
        r = client.post("/api/auth/sign-in/email", json={"email": op_email, "password": password})
        if r.status_code != 200:
            raise RuntimeError(f"Operator login failed: {r.status_code} {r.text}")
        en = client.post("/api/auth/two-factor/enable", json={"password": password})
        if en.status_code != 200:
            raise RuntimeError(f"Operator TOTP enable failed: {en.status_code} {en.text}")
        secret = extract_totp_secret(en.json()["totpURI"])
        vr = client.post("/api/auth/two-factor/verify-totp", json={"code": generate_totp(secret)})
        if vr.status_code != 200:
            raise RuntimeError(f"Operator TOTP confirm failed: {vr.status_code} {vr.text}")

    with httpx.Client(base_url=AUTH_DIRECT_URL, headers={"Origin": AUTH_DIRECT_URL}, timeout=15.0) as client2:
        r2 = client2.post("/api/auth/sign-in/email", json={"email": op_email, "password": password})
        if r2.status_code != 200:
            raise RuntimeError(f"Operator MFA login failed: {r2.status_code} {r2.text}")
        if r2.json().get("twoFactorRedirect"):
            vr2 = client2.post("/api/auth/two-factor/verify-totp", json={"code": generate_totp(secret)})
            if vr2.status_code != 200:
                raise RuntimeError(f"Operator TOTP second verify failed: {vr2.status_code} {vr2.text}")
        return client2.get("/api/auth/token").json()["token"]


def upload_staged(token: str, filename: str, png_bytes: bytes) -> str:
    res = httpx.post(
        f"{CADDY_URL}/api/v1/media/staged",
        headers={"Authorization": f"Bearer {token}"},
        files={"file": (filename, png_bytes, "image/png")},
        timeout=20.0,
    )
    if res.status_code != 201:
        raise RuntimeError(f"Staged upload failed: {res.status_code} {res.text}")
    return res.json()["data"]["media_id"]


def drain_worker_once_loop(max_jobs: int = 25) -> int:
    worker_bin = CORE_DIR / "target" / "debug" / "suarakota-worker.exe"
    if not worker_bin.exists():
        worker_bin = CORE_DIR / "target" / "release" / "suarakota-worker.exe"
    if not worker_bin.exists():
        raise FileNotFoundError("suarakota-worker binary not found in target/debug or target/release")

    env = load_infra_env()
    processed = 0
    for _ in range(max_jobs):
        proc = subprocess.run(
            [str(worker_bin), "--once"],
            cwd=str(CORE_DIR),
            env=env,
            text=True,
            capture_output=True,
            check=True,
        )
        if "processed=true" in proc.stdout:
            processed += 1
        else:
            break
    return processed


def existing_demo_map() -> dict[str, dict]:
    titles_sql = ", ".join("'" + item["title"].replace("'", "''") + "'" for item in DEMO_INCIDENTS)
    raw = psql_query(
        f"SELECT public_ref || '|' || status || '|' || public_title FROM app.incidents WHERE public_title IN ({titles_sql});"
    )
    result: dict[str, dict] = {}
    for line in raw.splitlines():
        if not line.strip():
            continue
        public_ref, status, title = line.split("|", 2)
        result[title] = {"public_ref": public_ref, "status": status, "public_title": title}
    return result


def main() -> None:
    existing = existing_demo_map()
    if len(existing) == len(DEMO_INCIDENTS):
        print(
            json.dumps(
                {
                    "status": "already_seeded",
                    "seeded_count": 0,
                    "demo_incidents": list(existing.values()),
                },
                indent=2,
            )
        )
        return

    demo_pw = "DemoSintetis!2026"
    ensure_account("demo-citizen@suarakota.local", "Warga Demo Sintetis", "citizen", demo_pw)
    ensure_account("demo-observer@suarakota.local", "Observer Demo Sintetis", "observer", demo_pw)

    cit_tok = login_citizen("demo-citizen@suarakota.local", demo_pw)
    op_tok = enroll_and_login_operator_mfa(demo_pw)

    created: list[dict] = []
    for item in DEMO_INCIDENTS:
        if item["title"] in existing:
            continue

        png_bytes = load_fixture_bytes(item)
        media_id = upload_staged(cit_tok, f"{item['category']}_synthetic.png", png_bytes)

        sub = httpx.post(
            f"{CADDY_URL}/api/v1/reports",
            headers={
                "Authorization": f"Bearer {cit_tok}",
                "Idempotency-Key": f"demo-{item['category']}-{uuid.uuid4().hex[:10]}",
            },
            json={
                "category": item["category"],
                "location": {"lat": item["lat"], "lng": item["lng"], "accuracy_m": 6.0, "source": "manual_pin"},
                "description": item["description"],
                "media_ids": [media_id],
            },
            timeout=20.0,
        )
        if sub.status_code != 201:
            raise RuntimeError(f"Report submit failed for {item['category']}: {sub.status_code} {sub.text}")
        rep_data = sub.json()["data"]
        inc_id = rep_data["incident_id"]
        pub_ref = rep_data["public_ref"]

        det = httpx.get(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}",
            headers={"Authorization": f"Bearer {op_tok}"},
            timeout=15.0,
        )
        if det.status_code != 200:
            raise RuntimeError(f"Ops detail failed: {det.status_code} {det.text}")
        rev = det.json()["data"]["revision"]

        claim = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/claim",
            headers={"Authorization": f"Bearer {op_tok}"},
            json={"revision": rev},
            timeout=15.0,
        )
        if claim.status_code != 200:
            raise RuntimeError(f"Claim failed: {claim.status_code} {claim.text}")
        rev = claim.json()["data"]["revision"]

        verify = httpx.post(
            f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/verify",
            headers={"Authorization": f"Bearer {op_tok}"},
            json={
                "revision": rev,
                "public_title": item["title"],
                "public_summary": item["summary"],
                "approve_report_ids": [rep_data["report_id"]],
                "approve_media_ids": [media_id],
            },
            timeout=15.0,
        )
        if verify.status_code != 200:
            raise RuntimeError(f"Verify failed: {verify.status_code} {verify.text}")
        rev = verify.json()["data"]["revision"]

        if item["target_status"] in ("in_progress", "resolved"):
            start = httpx.post(
                f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/start",
                headers={"Authorization": f"Bearer {op_tok}"},
                json={"revision": rev, "agency_text": "Tim Lapangan Demo Sintetis"},
                timeout=15.0,
            )
            if start.status_code != 200:
                raise RuntimeError(f"Start failed: {start.status_code} {start.text}")
            rev = start.json()["data"]["revision"]

        if item["target_status"] == "resolved":
            proof_id = upload_staged(
                op_tok,
                "drainage_proof_synthetic.png",
                make_synthetic_png("DRAINASE SELESAI", (34, 110, 78)),
            )
            mod = httpx.post(
                f"{CADDY_URL}/api/v1/ops/media/{proof_id}/moderate",
                headers={"Authorization": f"Bearer {op_tok}"},
                json={"decision": "approved", "incident_id": inc_id},
                timeout=15.0,
            )
            if mod.status_code != 200:
                raise RuntimeError(f"Proof moderate failed: {mod.status_code} {mod.text}")
            resolve = httpx.post(
                f"{CADDY_URL}/api/v1/ops/incidents/{inc_id}/resolve",
                headers={"Authorization": f"Bearer {op_tok}"},
                json={
                    "revision": rev,
                    "proof_media_ids": [proof_id],
                    "public_summary": item["summary"],
                },
                timeout=15.0,
            )
            if resolve.status_code != 200:
                raise RuntimeError(f"Resolve failed: {resolve.status_code} {resolve.text}")

        created.append(
            {
                "category": item["category"],
                "incident_id": inc_id,
                "public_ref": pub_ref,
                "status": item["target_status"],
                "title": item["title"],
            }
        )

    jobs_drained = drain_worker_once_loop()
    print(
        json.dumps(
            {
                "status": "seeded",
                "seeded_count": len(created),
                "worker_jobs_drained": jobs_drained,
                "demo_incidents": created,
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
