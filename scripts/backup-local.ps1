param(
    [string]$BackupDir = ""
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
if (-not $BackupDir) {
    $stamp = (Get-Date).ToUniversalTime().ToString("yyyyMMdd-HHmmss")
    $BackupDir = Join-Path $root "backups\$stamp"
}
New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
$BackupDir = (Resolve-Path $BackupDir).Path

$dumpFile = Join-Path $BackupDir "suarakota.dump"
$shaFile = Join-Path $BackupDir "suarakota.dump.sha256"
$manifestFile = Join-Path $BackupDir "media_manifest.json"

docker exec suarakota-postgres pg_dump -U postgres -d suarakota --format=custom --no-owner -f /tmp/suarakota_m7.dump
if ($LASTEXITCODE -ne 0) { throw "pg_dump failed inside suarakota-postgres" }

docker cp suarakota-postgres:/tmp/suarakota_m7.dump $dumpFile
if ($LASTEXITCODE -ne 0) { throw "docker cp dump failed" }

docker exec suarakota-postgres rm -f /tmp/suarakota_m7.dump | Out-Null

$hash = (Get-FileHash -Path $dumpFile -Algorithm SHA256).Hash.ToLower()
Set-Content -Path $shaFile -Value "$hash  suarakota.dump" -Encoding Ascii -NoNewline

$py = Join-Path $root "services\ai\.venv\Scripts\python.exe"
$envPath = Join-Path $root "infra\.env"
$s3Count = & $py -c @"
import json, os
from pathlib import Path
import boto3
from botocore.client import Config

env_vars = {}
env_file = Path(r'$envPath')
if env_file.exists():
    for ln in env_file.read_text(encoding='utf-8').splitlines():
        if '=' in ln and not ln.strip().startswith('#'):
            k, v = ln.split('=', 1)
            env_vars[k.strip()] = v.strip()

s3 = boto3.client(
    's3',
    endpoint_url=env_vars.get('S3_ENDPOINT', 'http://127.0.0.1:9000'),
    aws_access_key_id=env_vars.get('S3_ACCESS_KEY', 'suarakota_s3_dev'),
    aws_secret_access_key=env_vars.get('S3_SECRET_KEY', 'sk_dev_s3_secret_change_me'),
    region_name=env_vars.get('S3_REGION', 'us-east-1'),
    config=Config(signature_version='s3v4', s3={'addressing_style': 'path'}),
)
bucket = env_vars.get('S3_BUCKET', 'suarakota-private')
objs = []
paginator = s3.get_paginator('list_objects_v2')
for page in paginator.paginate(Bucket=bucket):
    for item in page.get('Contents', []):
        objs.append({'key': item['Key'], 'size': item['Size'], 'etag': item['ETag'].strip('\"')})

Path(r'$manifestFile').write_text(json.dumps({'bucket': bucket, 'objects': objs}, indent=2), encoding='utf-8')
print(len(objs))
"@
if ($LASTEXITCODE -ne 0) { throw "Failed to build S3 media manifest" }

$dumpBytes = (Get-Item $dumpFile).Length
@{
    backup_dir = $BackupDir
    dump_file = $dumpFile
    dump_bytes = $dumpBytes
    dump_sha256 = $hash
    manifest_file = $manifestFile
    s3_object_count = [int]$s3Count
} | ConvertTo-Json -Compress
