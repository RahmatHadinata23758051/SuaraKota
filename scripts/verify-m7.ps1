$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$aiPython = Join-Path $root "services\ai\.venv\Scripts\python.exe"
if (-not (Test-Path $aiPython)) {
    throw "AI virtualenv python not found at $aiPython"
}

function Invoke-Checked {
    param(
        [Parameter(Mandatory = $true)][string]$Label,
        [Parameter(Mandatory = $true)][scriptblock]$Action
    )
    Write-Output "=== [$Label] ==="
    $global:LASTEXITCODE = 0
    & $Action
    if ($LASTEXITCODE -ne 0) {
        throw "Verification stage failed ($Label) with exit code $LASTEXITCODE"
    }
}

Push-Location $root
try {
    Invoke-Checked -Label "1/6 Rust Core (fmt, clippy, unit tests)" -Action {
        Push-Location (Join-Path $root "services\core")
        try {
            cargo fmt --check
            if ($LASTEXITCODE -ne 0) { return }
            cargo clippy --all-targets -- -D warnings
            if ($LASTEXITCODE -ne 0) { return }
            cargo test
        } finally {
            Pop-Location
        }
    }

    Invoke-Checked -Label "2/6 Better Auth (typecheck, security unit tests)" -Action {
        Push-Location (Join-Path $root "services\auth")
        try {
            pnpm typecheck
            if ($LASTEXITCODE -ne 0) { return }
            pnpm test
        } finally {
            Pop-Location
        }
    }

    Invoke-Checked -Label "3/6 Web UI (typecheck, Vitest a11y/unit, Vite build)" -Action {
        Push-Location (Join-Path $root "apps\web")
        try {
            pnpm typecheck
            if ($LASTEXITCODE -ne 0) { return }
            pnpm test
            if ($LASTEXITCODE -ne 0) { return }
            pnpm build
        } finally {
            Pop-Location
        }
    }

    Invoke-Checked -Label "4/6 Python AI & ML Unit Tests (services/ai + ml/road_damage + ml/waste)" -Action {
        Push-Location (Join-Path $root "services\ai")
        try {
            & $aiPython -m pytest -v tests/ ../../ml/road_damage/tests/ ../../ml/waste/tests/
        } finally {
            Pop-Location
        }
    }

    Invoke-Checked -Label "5/6 M7 Security Hardening & Threat Suite (T20)" -Action {
        & $aiPython -m pytest -v (Join-Path $root "tests\m7\test_m7_security_and_hardening.py")
    }

    Invoke-Checked -Label "6/6 M7 Isolated Backup, Restore & Fresh-Install Migrations (T21/T24)" -Action {
        & $aiPython -m pytest -v (Join-Path $root "tests\m7\test_m7_backup_restore_and_migrations.py")
    }

    Write-Output "=== ALL M7 VERIFICATION STAGES PASSED ==="
} finally {
    Pop-Location
}
