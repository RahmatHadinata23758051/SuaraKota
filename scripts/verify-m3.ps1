$ErrorActionPreference = 'Stop'

Write-Host "==> 1/5 Rust Core (fmt, clippy, test)"
Set-Location 'c:\Users\user\Nata\Project\SuaraKota\services\core'
cargo fmt --check
if ($LASTEXITCODE -ne 0) { throw "cargo fmt failed" }
cargo clippy --all-targets -- -D warnings
if ($LASTEXITCODE -ne 0) { throw "cargo clippy failed" }
cargo test
if ($LASTEXITCODE -ne 0) { throw "cargo test failed" }

Write-Host "==> 2/5 Better Auth Service (typecheck, test)"
Set-Location 'c:\Users\user\Nata\Project\SuaraKota\services\auth'
pnpm typecheck
if ($LASTEXITCODE -ne 0) { throw "auth typecheck failed" }
pnpm test
if ($LASTEXITCODE -ne 0) { throw "auth test failed" }

Write-Host "==> 3/5 Web App (typecheck, test, build)"
Set-Location 'c:\Users\user\Nata\Project\SuaraKota\apps\web'
pnpm typecheck
if ($LASTEXITCODE -ne 0) { throw "web typecheck failed" }
pnpm test
if ($LASTEXITCODE -ne 0) { throw "web test failed" }
pnpm build
if ($LASTEXITCODE -ne 0) { throw "web build failed" }

Write-Host "==> 4/5 AI Service (pytest)"
Set-Location 'c:\Users\user\Nata\Project\SuaraKota\services\ai'
& '.\.venv\Scripts\python.exe' -m pytest -v
if ($LASTEXITCODE -ne 0) { throw "ai pytest failed" }

Write-Host "==> 5/5 Integration Suites (M3, M2, M0)"
Set-Location 'c:\Users\user\Nata\Project\SuaraKota'
& '.\services\ai\.venv\Scripts\python.exe' -m pytest -v 'tests/m3/test_m3_operator_lifecycle.py' 'tests/m2/test_m2_citizen_gis.py' 'tests/poc/test_m0_e2e.py'
if ($LASTEXITCODE -ne 0) { throw "integration suites failed" }
