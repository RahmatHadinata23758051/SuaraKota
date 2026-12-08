# SuaraKota — Civic Issue Reporting & Operations Platform

SuaraKota is a single-municipal civic issue reporting platform built with a strict separation between **citizen submissions (reports)**, **unique physical issues (incidents)**, **server-side operational workflows**, **advisory computer vision severity scoring**, and **read-only observer analytics**.

> **Portfolio & Governance Status (Milestone M7)**
> - **Implemented through M7 (Hardening & Portfolio)**: core platform, PostGIS spatial deduplication candidates, operator triage lifecycle, advisory AI pipelines (`road_damage` & `waste`), transactional citizen notifications, observer non-PII analytics + OWASP CSV export, Caddy security headers, isolated backup/restore + fresh-install migration drills, WCAG 2.1 Level A accessibility checks, `k6` load benchmark, and idempotent synthetic demo seeding.
> - **No Commercial / Production Claim Yet (M8 Remaining)**: Milestone M8 governance, municipal hosting readiness, legal/procurement sign-off, and non-commercial weight replacement remain outside M7 scope.
> - **Separate Licensing (`Code != Datasets != Model Weights`)**:
>   - `road-pdd2026-v1` (`road_damage`, `PDD2026 v2`): `CC BY-NC 3.0`, registered with `license_status = non_commercial_only` in `app.model_versions`. **Not cleared for commercial or B2G production deployment.**
>   - `waste-dwsd-v1` (`waste`, `DWSD v1`): `CC BY 4.0`, registered with `license_status = commercial_approved`.
>   - Raw datasets, `.env` secrets, ONNX weights, PyTorch checkpoints, and local backups stay strictly outside Git history. Demo records seeded by `scripts/seed-synthetic-demo.py` use synthetic fixtures only (`[DEMO SINTETIS]`), never real citizen photos or PII.

---

## Architecture Overview

| Component | Stack | Port / Endpoint | Role & Security Boundary |
|---|---|---|---|
| **Edge Proxy** | Caddy | `http://127.0.0.1:8088` | Single ingress; emits `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `Content-Security-Policy`; strips `Server`; blocks `/internal/*` (`403`) |
| **Core API & Worker** | Rust (`Axum` + `SQLx` + `tokio`) | `127.0.0.1:3000` | Public DTOs (no PII/raw media), citizen reports, atomic operator claim/FSM transitions, outbox AI & priority workers, citizen notifications, observer analytics & CSV export |
| **Identity Service** | Node.js + Hono + Better Auth | `127.0.0.1:3001` | Email/password verification (Mailpit in dev), TOTP MFA enrollment & runtime enforcement for staff (`operator` / `observer`), CLI-only staff provisioning |
| **Database & GIS** | PostgreSQL 16 + PostGIS 3.4 | `127.0.0.1:15432` | Isolated `auth` & `app` schemas, least-privilege DB roles (`suarakota_auth`, `suarakota_core`, `suarakota_worker`), append-only audit triggers (`app.audit_events`, `auth.auth_audit_events`), GiST spatial indexes |
| **Object Storage** | RustFS (S3-compatible) | `127.0.0.1:9000` (Console `9001`) | Staged private uploads, magic-byte & size checks, EXIF-stripped derivatives for approved public media |
| **Advisory AI Service** | Python FastAPI + ONNX Runtime CPU | `127.0.0.1:8000` | Category-routed advisory segmentation (`vsi_road_v1`, `vsi_waste_v1`), image quality/ROI gates (`unable_to_assess` / `visual_score = null` never substituted with zero) |
| **Web Portal** | React + Vite + TanStack Router/Query + MapLibre GL | `127.0.0.1:5173` | Mobile-first Indonesian citizen portal, non-WebGL accessible fallback, keyboard-accessible coordinates, operator console & observer analytics UI |

---

## Non-Negotiable System Boundaries

1. **Reports != Incidents**: GIS proximity queries return candidate nearby incidents (`5–100m`), but proximity never auto-merges or replaces operator verification.
2. **Atomic Ownership**: Operators atomically claim incidents (`claim` / optimistic `revision`); only the active assigned operator can mutate lifecycle state.
3. **Observer Isolation**: `observer` with verified session TOTP MFA is strictly read-only across analytics and ops views (`description`, pending media, and reopen requester reasons redacted). CSV formula injection is neutralized (`'=`, `'+`, `'-`, `'@`, `'\t` prefixed) and every export is logged to `app.audit_events`.
4. **Advisory-Only AI**: AI cannot verify, reject, resolve, merge, or override operator priority. Missing inference or missing field risk keeps system priority `incomplete = true` (`null`) rather than substituting `0`.
5. **Internal MFA Enforced at Access**: All internal staff routes and `/me/context` verify live Better Auth MFA claims server-side (`role != guest`; staff accounts require `cli` provisioning).

---

## Verified Benchmarks & Model Metrics

### 1. Release Core API Load & Memory (`T23`, `NFR-01`, `NFR-07`)
Measured on release binary `services/core/target/release/suarakota-core.exe` (`benchmarks/k6/m7_full_bench.js`, `20` VUs for `15s` via Docker `k6` across `/api/v1/categories`, `/api/v1/public/summary`, `/api/v1/public/incidents?limit=20`, `/api/v1/public/incidents/nearby`):
- **Throughput**: `9,888` total requests (`654.53 req/s`)
- **Checks & Errors**: `100.00%` (`9,888 / 9,888` passed), `0.00%` failed requests
- **Latency**: `avg = 30.09 ms`, `p50 (med) = 27.23 ms`, `p95 = 53.72 ms` (target `< 500 ms`), `max = 211.2 ms`
- **RSS Memory (`WorkingSet64`)**: `20.47 MB` idle -> `27.39 MB` post-load (target `< 256 MB`)

### 2. Advisory AI Segmentation Models (`FPN + MobileNetV2` -> ONNX Runtime CPU)
| Metric | `road-pdd2026-v1` (`road_damage`) | `waste-dwsd-v1` (`waste`) |
|---|---|---|
| Dataset & License | `PDD2026 v2` (`CC BY-NC 3.0`) | `DWSD v1` (`CC BY 4.0`) |
| DB `license_status` | `non_commercial_only` | `commercial_approved` |
| Held-out Accuracy | `test_foreground_miou = 0.4080`, `pothole Dice = 0.7140` | `waste_pile IoU = 0.6284`, `Dice = 0.7718`, `Precision = 0.7415`, `Recall = 0.8047` |
| PyTorch vs ONNX Parity | `100.0%` argmax (`max_abs_diff = 9.918e-5`) | `100.0%` argmax (`max_abs_diff = 9.823e-5`) |
| Local Ryzen 5 PRO 5650U CPU Latency | `p50 = 703.55 ms`, `p95 = 981.87 ms` | `p50 = 464.45 ms`, `p95 = 824.21 ms` |
| Peak Process RSS | `309.0 MB` | `292.38 MB` |

### 3. Unified M7 Verification Suite (`scripts/verify-m7.ps1`)
Executed after all M7 hardening changes (`exit 0`):
- **Rust Core** (`cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`): **18/18 passed**
- **Better Auth** (`tsc --noEmit`, `tsx --test src/__tests__/security.test.ts`): **3/3 passed**
- **Web UI** (`tsc --noEmit`, `vitest run`, `vite build`): **5 files / 17 tests passed** (includes `a11y-hardening.test.tsx`), production bundle built cleanly (`11.75s`)
- **Python AI & ML** (`services/ai/tests/`, `ml/road_damage/tests/`, `ml/waste/tests/`): **16/16 passed**
- **M7 Security & Negative Threats (`T20`)** (`tests/m7/test_m7_security_and_hardening.py`): **4/4 passed**
- **M7 Isolated Backup/Restore & Fresh-Install Migrations (`T21`/`T24`)** (`tests/m7/test_m7_backup_restore_and_migrations.py`): **1/1 passed**

---

## Quick Start

See [INSTALL.md](INSTALL.md) for full prerequisites, environment configuration, backup/restore drills, synthetic demo seeding, and verification commands, and [RELEASE_NOTES.md](RELEASE_NOTES.md) for the milestone history from M0 to M7.
