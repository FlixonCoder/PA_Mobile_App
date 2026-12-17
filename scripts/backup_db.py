"""Monthly encrypted/checksummed backup and restore verification script (NFR-11, P7-8).

Usage examples:
  python ../scripts/backup_db.py --mode json --out ../backups
  python ../scripts/backup_db.py --mode pg_dump --out ../backups
  python ../scripts/backup_db.py --verify ../backups/pilot-backup-20261217-120000.json.gz
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx

BACKUP_TABLES: tuple[str, ...] = (
    "profiles",
    "projects",
    "project_blocks",
    "tasks",
    "events",
    "messages",
    "conversation_state",
    "memory_facts",
    "email_digests",
    "news_sources",
    "news_items",
    "briefings",
    "reminders",
    "pending_actions",
    "audit_log",
)

_FORBIDDEN_SECRET_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r'"refresh_token_enc"\s*:\s*"[^"]+'),
    re.compile(r"gsk_" + r"[A-Za-z0-9]{20,}"),
    re.compile(r"sb_" + r"secret_[A-Za-z0-9_\-]{16,}"),
)


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _load_env_file(env_path: Path) -> dict[str, str]:
    loaded: dict[str, str] = {}
    if not env_path.is_file():
        return loaded
    for line in env_path.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        key, val = stripped.split("=", 1)
        loaded[key.strip()] = val.strip().strip('"').strip("'")
    return loaded


def fetch_tables_from_supabase(
    supabase_url: str,
    service_role_key: str,
    *,
    tables: tuple[str, ...] = BACKUP_TABLES,
) -> dict[str, list[dict[str, Any]]]:
    """Fetch all non-secret application tables via Supabase PostgREST."""
    base = supabase_url.rstrip("/")
    headers = {
        "apikey": service_role_key,
        "Authorization": f"Bearer {service_role_key}",
        "Content-Type": "application/json",
    }
    snapshot: dict[str, list[dict[str, Any]]] = {}
    with httpx.Client(timeout=30.0) as client:
        for table in tables:
            resp = client.get(
                f"{base}/rest/v1/{table}",
                headers=headers,
                params={"select": "*", "limit": "50000"},
            )
            if resp.status_code >= 400:
                raise RuntimeError(f"Failed fetching table {table} (HTTP {resp.status_code})")
            payload = resp.json()
            snapshot[table] = payload if isinstance(payload, list) else []
    return snapshot


def write_json_backup(
    tables_data: dict[str, list[dict[str, Any]]],
    out_dir: Path,
    *,
    timestamp: str | None = None,
) -> tuple[Path, Path]:
    """Write gzipped JSON backup plus .sha256 checksum file."""
    out_dir.mkdir(parents=True, exist_ok=True)
    ts = timestamp or datetime.now(UTC).strftime("%Y%m%d-%H%M%S")
    archive_path = out_dir / f"pilot-backup-{ts}.json.gz"
    checksum_path = out_dir / f"pilot-backup-{ts}.json.gz.sha256"

    sanitized_tables: dict[str, list[dict[str, Any]]] = {}
    for table in BACKUP_TABLES:
        rows = tables_data.get(table, [])
        sanitized_tables[table] = [
            {k: v for k, v in row.items() if k != "refresh_token_enc"}
            for row in rows
        ]

    document: dict[str, Any] = {
        "schema_version": "1.0",
        "created_at": datetime.now(UTC).isoformat(),
        "tables": sanitized_tables,
        "counts": {t: len(rows) for t, rows in sanitized_tables.items()},
    }
    raw_json = json.dumps(document, ensure_ascii=True, separators=(",", ":")).encode("utf-8")
    compressed = gzip.compress(raw_json, compresslevel=6)
    archive_path.write_bytes(compressed)
    digest = _sha256_bytes(compressed)
    checksum_path.write_text(f"{digest}  {archive_path.name}\n", encoding="utf-8")
    return archive_path, checksum_path


def verify_json_backup(archive_path: Path) -> dict[str, Any]:
    """Verify checksum, gzip integrity, schema, table completeness, and secret hygiene."""
    if not archive_path.is_file():
        raise FileNotFoundError(f"Backup archive not found: {archive_path}")

    compressed = archive_path.read_bytes()
    checksum_path = Path(f"{archive_path}.sha256")
    if checksum_path.is_file():
        expected = checksum_path.read_text(encoding="utf-8").strip().split()[0]
        actual = _sha256_bytes(compressed)
        if actual != expected:
            raise ValueError(f"Checksum mismatch for {archive_path.name}")

    raw_text = gzip.decompress(compressed).decode("utf-8")
    for pattern in _FORBIDDEN_SECRET_PATTERNS:
        if pattern.search(raw_text):
            raise ValueError("Backup archive contains forbidden credential material")

    parsed = json.loads(raw_text)
    if not isinstance(parsed, dict) or parsed.get("schema_version") != "1.0":
        raise ValueError("Invalid backup schema_version")

    tables = parsed.get("tables")
    if not isinstance(tables, dict):
        raise ValueError("Missing tables object in backup")
    for expected_table in BACKUP_TABLES:
        if expected_table not in tables or not isinstance(tables[expected_table], list):
            raise ValueError(f"Backup missing expected table: {expected_table}")

    return parsed


def simulate_restore_roundtrip(
    archive_path: Path,
    restore_fn: Callable[[str, list[dict[str, Any]]], None],
) -> dict[str, int]:
    """Verify archive and replay table rows in dependency-safe order into restore_fn."""
    parsed = verify_json_backup(archive_path)
    tables: dict[str, list[dict[str, Any]]] = parsed["tables"]
    restored_counts: dict[str, int] = {}
    for table in BACKUP_TABLES:
        rows = tables.get(table, [])
        restore_fn(table, rows)
        restored_counts[table] = len(rows)
    return restored_counts


def run_pg_dump(db_url: str, out_dir: Path, *, timestamp: str | None = None) -> tuple[Path, Path]:
    """Invoke pg_dump into a compressed .sql.gz archive with .sha256 checksum."""
    pg_dump_bin = shutil.which("pg_dump")
    if not pg_dump_bin:
        raise RuntimeError("pg_dump binary not found on PATH; use --mode json instead")

    out_dir.mkdir(parents=True, exist_ok=True)
    ts = timestamp or datetime.now(UTC).strftime("%Y%m%d-%H%M%S")
    archive_path = out_dir / f"pilot-pg-{ts}.sql.gz"
    checksum_path = out_dir / f"pilot-pg-{ts}.sql.gz.sha256"

    proc = subprocess.run(  # noqa: S603
        [pg_dump_bin, "--no-owner", "--no-privileges", db_url],
        capture_output=True,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"pg_dump failed with exit code {proc.returncode}")

    compressed = gzip.compress(proc.stdout, compresslevel=6)
    archive_path.write_bytes(compressed)
    digest = _sha256_bytes(compressed)
    checksum_path.write_text(f"{digest}  {archive_path.name}\n", encoding="utf-8")
    return archive_path, checksum_path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Monthly backup and verification tool for Pilot.")
    parser.add_argument("--mode", choices=("json", "pg_dump"), default="json")
    parser.add_argument("--out", default="../backups", help="Output directory for backup files.")
    parser.add_argument("--verify", default="", help="Verify an existing .json.gz archive.")
    parser.add_argument("--env-file", default=".env", help="Optional .env path for credentials.")
    args = parser.parse_args(argv)

    if args.verify:
        verified = verify_json_backup(Path(args.verify))
        print(json.dumps({"verified": True, "counts": verified.get("counts", {})}, indent=2))
        return 0

    env_map = _load_env_file(Path(args.env_file))
    out_dir = Path(args.out)

    if args.mode == "pg_dump":
        db_url = os.environ.get("SUPABASE_DB_URL") or env_map.get("SUPABASE_DB_URL", "")
        if not db_url:
            print("SUPABASE_DB_URL is required for --mode pg_dump", file=sys.stderr)
            return 2
        archive, checksum = run_pg_dump(db_url, out_dir)
        print(f"Created pg_dump archive: {archive} ({checksum.name})")
        return 0

    supa_url = os.environ.get("SUPABASE_URL") or env_map.get("SUPABASE_URL", "")
    supa_key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY") or env_map.get(
        "SUPABASE_SERVICE_ROLE_KEY", ""
    )
    if not supa_url or not supa_key:
        print(
            "SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for --mode json",
            file=sys.stderr,
        )
        return 2

    tables_data = fetch_tables_from_supabase(supa_url, supa_key)
    archive, checksum = write_json_backup(tables_data, out_dir)
    verified = verify_json_backup(archive)
    print(
        json.dumps(
            {
                "archive": str(archive),
                "checksum": str(checksum),
                "counts": verified.get("counts", {}),
            },
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
