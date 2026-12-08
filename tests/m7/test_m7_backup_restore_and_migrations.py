"""SuaraKota Milestone M7 Backup, Isolated PostGIS Restore & Fresh Migration Tests (T21, T24)."""

from __future__ import annotations

import json
from pathlib import Path
import subprocess

ROOT_DIR = Path(__file__).resolve().parents[2]
RESTORE_DRILL_SCRIPT = ROOT_DIR / "scripts" / "restore-drill.ps1"


def test_m7_isolated_backup_restore_and_fresh_install_migrations_t21_t24() -> None:
    """T21/T24: Backup live DB/S3 manifest, restore into isolated PostGIS, check row parity/append-only/media, and run fresh migrations twice."""
    proc = subprocess.run(
        ["powershell", "-ExecutionPolicy", "Bypass", "-File", str(RESTORE_DRILL_SCRIPT)],
        cwd=str(ROOT_DIR),
        text=True,
        capture_output=True,
        check=False,
    )
    assert proc.returncode == 0, f"STDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"
    json_lines = [ln.strip() for ln in proc.stdout.splitlines() if ln.strip().startswith("{")]
    assert json_lines, f"No JSON summary in restore-drill output:\n{proc.stdout}"
    summary = json.loads(json_lines[-1])
    assert summary["dump_sha256_verified"] is True
    assert summary["restored_tables_matched"] is True
    assert summary["audit_append_only_enforced"] is True
    assert summary["media_manifest_verified"] is True
    assert summary["fresh_install_migrations_passed"] is True
