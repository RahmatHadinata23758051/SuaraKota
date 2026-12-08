$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

Write-Host "=== 1. Rust Core fmt, clippy, unit tests & build ==="
Push-Location "$root\services\core"
try {
    cargo fmt --check
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    cargo clippy --all-targets -- -D warnings
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    cargo test
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    cargo build --bins
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
    Pop-Location
}

Write-Host "=== 2. Web Frontend typecheck, Vitest & build ==="
Push-Location "$root\apps\web"
try {
    pnpm typecheck
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    pnpm test
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    pnpm build
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
    Pop-Location
}

Write-Host "=== 3. M6 Observer + Notifications E2E Tests ==="
& "$root\services\ai\.venv\Scripts\python.exe" -m pytest -v "$root\tests\m6\test_m6_observer_and_notifications.py"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
