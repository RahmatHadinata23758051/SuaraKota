# SuaraKota — Local Setup, Operations & Verification Guide

This guide covers local development, migrations, staff CLI provisioning, synthetic demo seeding, backup/restore drills, `k6` load benchmarking, and running the M7 verification suite on Windows (PowerShell 5.1+).

---

## 1. Prerequisites

- **Docker Desktop** (for PostgreSQL 16 + PostGIS 3.4, RustFS S3 storage, Mailpit, Caddy, and `k6` bench profile)
- **Rust toolchain** (`cargo`, `rustfmt`, `clippy`)
- **Node.js 22+** and **pnpm**
- **Python 3.12+** and **uv** (`services/ai/.venv`)

---

## 2. Environment & Infrastructure Boot

1. Configure local environment variables in `infra/.env` (never commit `.env` files or real credentials).
2. Start PostgreSQL/PostGIS, RustFS S3, Mailpit, and Caddy:
   ```powershell
   docker compose -f infra/docker-compose.yml up -d
   ```
3. Run database migrations (Auth first, then Core):
   ```powershell
   cd services/auth; npx tsx src/migrate.ts
   cd ../core; cargo run --bin suarakota-migrate
   ```

---

## 3. Running Services Locally

Start each service in its own terminal (Caddy exposes the combined portal on `http://127.0.0.1:8088`):

```powershell
# Terminal 1: Better Auth (127.0.0.1:3001)
cd services/auth
npx tsx src/server.ts

# Terminal 2: Rust Core API (127.0.0.1:3000) — use --release for benchmarks
cd services/core
cargo run --release --bin suarakota-core

# Terminal 3: Rust Outbox Worker (async AI + priority updates)
cd services/core
cargo run --bin suarakota-worker

# Terminal 4: Python Advisory AI Service (127.0.0.1:8000)
cd services/ai
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000

# Terminal 5: Web UI Dev Server (127.0.0.1:5173)
cd apps/web
pnpm dev
```

Verify ingress through Caddy: `http://127.0.0.1:8088/` and Mailpit UI at `http://127.0.0.1:8025/`.

---

## 4. Staff CLI Provisioning & MFA

Staff roles (`operator`, `observer`) cannot self-register with elevated privileges via public sign-up. Provision them exclusively via CLI:

```powershell
cd services/auth
npx tsx src/cli/provision.ts --action create `
  --email operator@suarakota.local `
  --name "Operator Kota" `
  --phone 081200000001 `
  --role operator `
  --password "StrongPassword!23"
```

Every `operator` and `observer` session must enroll and verify TOTP MFA via Better Auth before `/api/v1/ops/*`, `/api/v1/analytics/*`, or `/internal` endpoints grant access.

---

## 5. Idempotent Synthetic Demo Seeding

Populate 3 synthetic showcase incidents across `road_damage` (`verified`), `waste` (`in_progress`), and `drainage` (`resolved`), using ONLY synthetic fixture images (`[DEMO SINTETIS]`):

```powershell
.\services\ai\.venv\Scripts\python.exe scripts/seed-synthetic-demo.py
```

Re-running the command detects existing `[DEMO SINTETIS]` titles and returns `status: "already_seeded"` (`seeded_count: 0`) without creating duplicate rows.

---

## 6. Local Backup & Isolated PostGIS Restore Drill (`T21` / `T24`)

Backups are written under gitignored `backups/`:

```powershell
# Create pg_dump custom backup + SHA-256 + RustFS S3 media manifest
powershell -ExecutionPolicy Bypass -File scripts/backup-local.ps1

# Restore into an isolated ephemeral postgis/postgis:16-3.4-alpine container,
# verify table counts, audit trigger immutability, S3 manifest consistency,
# and run fresh-install + idempotent migrations on an empty suarakota_fresh DB
powershell -ExecutionPolicy Bypass -File scripts/restore-drill.ps1
```

---

## 7. Performance Benchmark (`k6`) & Unified M7 Verification

Ensure `suarakota-core` (release build) and dependencies are running, then execute:

```powershell
# k6 load benchmark (20 VUs, 15s) via Docker Compose bench profile
docker compose -f infra/docker-compose.yml --profile bench run --rm k6 run /scripts/m7_full_bench.js

# Full M7 verification suite (Rust + Auth + Web + AI/ML + T20 Security + T21/T24 Restore/Migrations)
powershell -ExecutionPolicy Bypass -File scripts/verify-m7.ps1
```
