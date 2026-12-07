$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

Write-Host "=== 1. Python AI + ML Road/Waste Unit Tests ==="
Push-Location "$root\services\ai"
try {
    & .\.venv\Scripts\python.exe fixtures\generate_waste_seg_fixture.py
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    & .\.venv\Scripts\python.exe -m pytest -v tests/test_ai.py tests/test_m4_vsi_and_router.py tests/test_m5_waste_vsi_and_router.py ../../ml/road_damage/tests/test_road_pipeline.py ../../ml/waste/tests/test_waste_pipeline.py
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
    Pop-Location
}

Write-Host "=== 2. Rust Core fmt, clippy, unit tests & build ==="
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

Write-Host "=== 3. Web Frontend typecheck, Vitest & build ==="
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

Write-Host "=== 4. M5 AI Waste + Priority E2E Tests ==="
& "$root\services\ai\.venv\Scripts\python.exe" -m pytest -v "$root\tests\m5\test_m5_waste_and_priority.py"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
