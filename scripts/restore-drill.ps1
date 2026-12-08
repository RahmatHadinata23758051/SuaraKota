param(
    [string]$BackupDir = ""
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

if (-not $BackupDir) {
    $backupJson = & (Join-Path $PSScriptRoot "backup-local.ps1") | Select-Object -Last 1
    if ($LASTEXITCODE -ne 0) { throw "backup-local.ps1 failed" }
    $backupInfo = $backupJson | ConvertFrom-Json
    $BackupDir = $backupInfo.backup_dir
}

$dumpFile = Join-Path $BackupDir "suarakota.dump"
$shaFile = Join-Path $BackupDir "suarakota.dump.sha256"
$manifestFile = Join-Path $BackupDir "media_manifest.json"

$expectedSha = ((Get-Content $shaFile -Raw).Trim() -split "\s+")[0].ToLower()
$actualSha = (Get-FileHash -Path $dumpFile -Algorithm SHA256).Hash.ToLower()
if ($expectedSha -ne $actualSha) {
    throw "Backup dump SHA-256 mismatch: expected $expectedSha got $actualSha"
}

$containerName = "suarakota-restore-drill"
$drillPort = 15439

$existingCid = (docker ps -aq -f "name=^/${containerName}$" | Out-String).Trim()
if ($existingCid) {
    docker rm -f $containerName | Out-Null
}

docker run -d --rm --name $containerName `
    -e POSTGRES_DB=suarakota `
    -e POSTGRES_USER=postgres `
    -e POSTGRES_PASSWORD=drill_pass `
    -p "127.0.0.1:${drillPort}:5432" `
    postgis/postgis:16-3.4-alpine | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Failed to start isolated restore drill PostGIS container" }

try {
    $ready = $false
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    for ($i = 1; $i -le 30; $i++) {
        docker exec -e PGPASSWORD=drill_pass $containerName psql -h 127.0.0.1 -U postgres -d suarakota -t -A -c "SELECT 1" *> $null
        if ($LASTEXITCODE -eq 0) {
            $ready = $true
            break
        }
        Start-Sleep -Seconds 1
    }
    $ErrorActionPreference = $prevEap
    if (-not $ready) { throw "Restore drill PostGIS container did not become ready" }

    $prepSql = @"
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE ROLE suarakota_auth LOGIN PASSWORD 'sk_dev_auth_pass_change_me';
CREATE ROLE suarakota_core LOGIN PASSWORD 'sk_dev_core_pass_change_me';
CREATE ROLE suarakota_worker LOGIN PASSWORD 'sk_dev_worker_pass_change_me';
CREATE SCHEMA IF NOT EXISTS auth AUTHORIZATION suarakota_auth;
CREATE SCHEMA IF NOT EXISTS app AUTHORIZATION suarakota_core;
"@
    $prepSql | docker exec -i -e PGPASSWORD=drill_pass $containerName psql -h 127.0.0.1 -U postgres -d suarakota -v ON_ERROR_STOP=1 | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Failed to initialize roles/extensions in restore drill DB" }

    docker cp $dumpFile "${containerName}:/tmp/restore.dump"
    if ($LASTEXITCODE -ne 0) { throw "docker cp restore dump failed" }

    docker exec -e PGPASSWORD=drill_pass $containerName pg_restore -h 127.0.0.1 -U postgres -d suarakota --no-owner --no-privileges --exit-on-error --schema=auth --schema=app /tmp/restore.dump
    if ($LASTEXITCODE -ne 0) { throw "pg_restore failed in isolated drill container" }

    $tables = @(
        "app.incidents",
        "app.reports",
        "app.assignments",
        "app.media",
        "app.assessments",
        "app.audit_events",
        "app.notifications",
        "app.outbox_jobs",
        "app.model_versions",
        "app.schema_migrations"
    )
    $mismatches = @()
    foreach ($tbl in $tables) {
        $liveCnt = (docker exec suarakota-postgres psql -U postgres -d suarakota -t -A -c "SELECT count(*) FROM $tbl;").Trim()
        $restCnt = (docker exec -e PGPASSWORD=drill_pass $containerName psql -h 127.0.0.1 -U postgres -d suarakota -t -A -c "SELECT count(*) FROM $tbl;").Trim()
        if ($liveCnt -ne $restCnt) {
            $mismatches += "${tbl}: live=${liveCnt} restored=${restCnt}"
        }
    }
    if ($mismatches.Count -gt 0) {
        throw "Restored table count mismatches: $($mismatches -join '; ')"
    }

    # Verify append-only audit trigger survived pg_restore
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    $auditDeleteOut = (docker exec -e PGPASSWORD=drill_pass $containerName psql -h 127.0.0.1 -U postgres -d suarakota -v ON_ERROR_STOP=1 -c "DELETE FROM app.audit_events WHERE id = (SELECT id FROM app.audit_events LIMIT 1);" 2>&1 | Out-String)
    $auditExit = $LASTEXITCODE
    $ErrorActionPreference = $prevEap
    if ($auditExit -eq 0 -or ($auditDeleteOut -notmatch "strictly append-only")) {
        throw "Audit append-only trigger check failed on restored DB: $auditDeleteOut"
    }

    # Verify every committed media key in restored DB exists in S3 media_manifest.json
    $py = Join-Path $root "services\ai\.venv\Scripts\python.exe"
    $restoredKeysRaw = docker exec -e PGPASSWORD=drill_pass $containerName psql -h 127.0.0.1 -U postgres -d suarakota -t -A -c "SELECT raw_storage_key || '|' || derivative_storage_key FROM app.media WHERE state = 'committed';"
    $restoredKeysText = ($restoredKeysRaw -join "`n")
    $checkedCount = $restoredKeysText | & $py -c @"
import json, sys
from pathlib import Path

manifest = json.loads(Path(r'$manifestFile').read_text(encoding='utf-8'))
keys = {obj['key'] for obj in manifest.get('objects', [])}
rows = [ln.strip() for ln in sys.stdin.read().splitlines() if ln.strip() and '|' in ln]
missing = []
for row in rows:
    raw_k, deriv_k = row.split('|', 1)
    if raw_k not in keys:
        missing.append(raw_k)
    if deriv_k not in keys:
        missing.append(deriv_k)
if missing:
    print('MISSING:', missing[:5], file=sys.stderr)
    sys.exit(1)
print(len(rows))
"@
    if ($LASTEXITCODE -ne 0) { throw "Media manifest consistency check failed: $checkedCount" }

    # T24: Clean fresh-install + idempotent migration test in isolated DB suarakota_fresh
    docker exec -e PGPASSWORD=drill_pass $containerName psql -h 127.0.0.1 -U postgres -d suarakota -v ON_ERROR_STOP=1 -c "CREATE DATABASE suarakota_fresh;" | Out-Null
    Get-Content (Join-Path $root "infra\postgres\init\01-schemas.sql") -Raw | docker exec -i -e PGPASSWORD=drill_pass $containerName psql -h 127.0.0.1 -U postgres -d suarakota_fresh -v ON_ERROR_STOP=1 | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "01-schemas.sql failed on suarakota_fresh" }

    $prevAuthDb = $env:DATABASE_AUTH_URL
    $prevCoreDb = $env:DATABASE_CORE_URL
    $prevSecret = $env:BETTER_AUTH_SECRET
    $prevBaseUrl = $env:BETTER_AUTH_URL
    $prevAuthTok = $env:INTERNAL_AUTH_SERVICE_TOKEN
    $prevAiTok = $env:INTERNAL_AI_SERVICE_TOKEN
    try {
        $env:DATABASE_AUTH_URL = "postgres://suarakota_auth:sk_dev_auth_pass_change_me@127.0.0.1:${drillPort}/suarakota_fresh"
        $env:DATABASE_CORE_URL = "postgres://suarakota_core:sk_dev_core_pass_change_me@127.0.0.1:${drillPort}/suarakota_fresh"
        $env:BETTER_AUTH_SECRET = "drill_only_better_auth_secret_32_bytes_minimum"
        $env:BETTER_AUTH_URL = "http://127.0.0.1:8088"
        $env:INTERNAL_AUTH_SERVICE_TOKEN = "drill_internal_auth_token"
        $env:INTERNAL_AI_SERVICE_TOKEN = "drill_internal_ai_token"

        Push-Location (Join-Path $root "services\auth")
        try {
            npx tsx src/migrate.ts | Out-Null
            if ($LASTEXITCODE -ne 0) { throw "Auth migrate failed on fresh DB" }
        } finally {
            Pop-Location
        }

        $migrateBin = Join-Path $root "services\core\target\debug\suarakota-migrate.exe"
        & $migrateBin | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "Core migrate run #1 failed on fresh DB" }
        & $migrateBin | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "Core migrate idempotent run #2 failed on fresh DB" }

        $freshMigs = (docker exec -e PGPASSWORD=drill_pass $containerName psql -h 127.0.0.1 -U postgres -d suarakota_fresh -t -A -c "SELECT string_agg(version, ',' ORDER BY version) FROM app.schema_migrations;").Trim()
        if ($freshMigs -ne "0001_m1_foundations,0002_m6_observer_notifications") {
            throw "Unexpected fresh schema_migrations: $freshMigs"
        }
    } finally {
        $env:DATABASE_AUTH_URL = $prevAuthDb
        $env:DATABASE_CORE_URL = $prevCoreDb
        $env:BETTER_AUTH_SECRET = $prevSecret
        $env:BETTER_AUTH_URL = $prevBaseUrl
        $env:INTERNAL_AUTH_SERVICE_TOKEN = $prevAuthTok
        $env:INTERNAL_AI_SERVICE_TOKEN = $prevAiTok
    }

    @{
        backup_dir = $BackupDir
        dump_sha256_verified = $true
        restored_tables_matched = $true
        audit_append_only_enforced = $true
        media_manifest_verified = $true
        committed_media_rows_checked = [int]$checkedCount
        fresh_install_migrations_passed = $true
    } | ConvertTo-Json -Compress
} finally {
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    docker stop $containerName *> $null
    $ErrorActionPreference = $prevEap
}
