# SuaraKota — Release Notes (M0–M7)

## Milestone M7 — Hardening & Portfolio (`2026-12-08`)

### Security, Ingress & Negative Threat Testing (`T20`, `NFR-04`, `NFR-05`)
- Hardened `infra/caddy/Caddyfile`: stripped `Server` header; enforced `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=(self)`, and strict `Content-Security-Policy` (`worker-src 'self' blob:` for MapLibre GL); kept `/internal/*` blocked (`403`).
- Added `tests/m7/test_m7_security_and_hardening.py` (**4/4 passed**): verifies hardened headers, blocks SVG/HTML polyglots and >10 MB spoofed uploads, enforces filename key sanitization, validates SSRF/unauthenticated AI service rejection (`401`/`422`), blocks cross-origin sign-up (`403`), ignores client-supplied `role` overrides, rejects forged `alg: none` JWTs (`401`), and checks SQLi/XSS parameterized persistence.

### Backup, Isolated Restore & Fresh-Install Migrations (`T21`, `T24`, `NFR-09`)
- Added `scripts/backup-local.ps1` (PostgreSQL custom dump + SHA-256 + RustFS S3 media manifest under gitignored `backups/`), `scripts/restore-drill.ps1`, and `tests/m7/test_m7_backup_restore_and_migrations.py` (**1/1 passed** in `43.87s`).
- Verified 100% live-vs-restored row parity across `app.*`/`auth.*`, intact append-only `app.audit_events` trigger enforcement after restore, 100% committed media key parity in S3 manifest, and clean idempotent `0001_m1_foundations` + `0002_m6_observer_notifications` migrations on empty `suarakota_fresh`.

### Accessibility & Resilience (`T22`, `NFR-06`)
- Added `apps/web/src/__tests__/a11y-hardening.test.tsx` (included in Vitest **5 files / 17 passed**) verifying skip-to-content landmark, explicit `<label for="...">` associations on report inputs, non-WebGL map fallback, and unauthenticated alert fallbacks.
- Added inline SVG data-URI favicon to `apps/web/index.html` and validated live routes (`/`, `/lapor`, `/masuk`, `/notifikasi`, `/internal`, `/analitik`) across desktop and `375x812` mobile viewports with zero React/JS runtime errors.

### Release Performance & Memory Benchmark (`T23`, `NFR-01`, `NFR-07`)
- Added `benchmarks/k6/m7_full_bench.js` and benchmarked `services/core/target/release/suarakota-core.exe`:
  - `9,888` requests (`654.53 req/s`), `100.00%` checks passed, `0.00%` failed requests
  - `avg = 30.09 ms`, `p50 = 27.23 ms`, `p95 = 53.72 ms`, `max = 211.2 ms`
  - Process RSS (`WorkingSet64`): `20.47 MB` idle -> `27.39 MB` post-load

### Portfolio Readiness, Demo Seeding & Verification Automation
- Added idempotent `scripts/seed-synthetic-demo.py` using strictly synthetic fixtures (`[DEMO SINTETIS]` titles; verified idempotent with `seeded_count=3` on Run 1 and `already_seeded` / `0` duplicates on Run 2).
- Added `scripts/verify-m7.ps1` orchestrating Rust Core (`18/18` + `fmt`/`clippy`), Better Auth (`3/3` + `tsc`), Web UI (`5 files / 17 tests` + `tsc`/`vite build`), Python AI+ML (`16/16`), M7 Security (`4/4`), and M7 Restore/Migrations (`1/1`) — all passing (`exit 0`).
- Updated `.github/workflows/ci.yml` to generate and run M4 and M5 segmentation fixtures and tests cleanly.

---

## Previous Milestones Summary (M0–M6)

- **M0 — Rust Stack PoC**: Validated Rust Axum/SQLx vs Caddy/PostGIS/Better Auth (`556.90 req/s`, `p95=29.65ms`, `6/6` E2E passed) and Python ONNX Runtime CPU bridge (`54.08ms` p50).
- **M1 — Foundations (`T01`–`T03`, `T24`)**: Checksummed SQL migrations (`0001_m1_foundations`), DB-level append-only audit triggers, fail-closed internal MFA guards, CLI staff provisioning, and PII-stripped DTO serialization.
- **M2 — Citizen & GIS (`T04`, `T05`, `T08`)**: Staged RustFS uploads, magic-byte validation, EXIF-stripped derivatives, `5–100m` PostGIS `ST_DWithin` candidate matching without auto-merge, citizen confirmation links, and accessible keyboard coordinate form.
- **M3 — Operator Lifecycle & Audit (`T09`–`T12`, `T14`, `T15`)**: Atomic claim with optimistic revision locking, full incident FSM (`submitted -> verified/rejected -> in_progress -> resolved`, plus `reopened` workflow), per-report moderation, and full audit event stream.
- **M4 — AI Road Damage (`T06`, `T07`, `T16`)**: `road-pdd2026-v1` (`FPN + MobileNetV2` on `PDD2026 v2`, `CC BY-NC 3.0`, `non_commercial_only`), `vsi_road_v1`, heuristic road ROI & quality fail-closed gates (`0.4080` fg mIoU, `0.7140` pothole Dice, `100%` ONNX parity, `703.55ms` p50 / `981.87ms` p95 CPU).
- **M5 — AI Waste & Priority Engine (`T05`–`T07`, `T14`, `T16`)**: `waste-dwsd-v1` (`FPN + MobileNetV2` on leak-free `DWSD v1`, `CC BY 4.0`, `commercial_approved`), `vsi_waste_v1` grid dispersion (`0.6284` IoU, `0.8047` Recall, `464.45ms` p50 / `824.21ms` p95 CPU), and `priority_v1` (`0.50S + 0.25C + 0.15R + 0.10W`) with incomplete-never-zero semantics, cycle resets, and backlog recompute CLI.
- **M6 — Observer Analytics & Citizen Notifications (`T13`, `T18`, `T19`)**: Migration `0002_m6_observer_notifications`, idempotent transactional citizen notifications, Observer-isolated non-PII analytics across 7 endpoints with null-safe denominators, pseudonymous operator workload stats, and OWASP RFC-4180 formula-sanitized CSV export.

---

## Known Limitations & M8 Governance Boundary
1. `road-pdd2026-v1` remains strictly `non_commercial_only` (`CC BY-NC 3.0`) and requires replacement with a commercially cleared dataset/model before commercial/B2G deployment.
2. Live production hosting, TLS/domain cutover, municipal SOP sign-off, and external legal/compliance sign-off belong to Milestone M8 and remain out of scope for M7.
