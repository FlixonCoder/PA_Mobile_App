"""Pre-commit and repository secret scanner for Pilot (P0-1, HARD-07)."""

from __future__ import annotations

import argparse
import fnmatch
import re
import subprocess
import sys
from pathlib import Path

FORBIDDEN_FILENAMES = (
    ".env",
    ".env.*",
    "credentials.json",
    "*.keystore",
    "*.jks",
    "*.p8",
    "*.p12",
    "google-services.json",
)

ALLOWED_FILENAMES = (
    ".env.example",
)

SECRET_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("Groq API key", re.compile(r"gsk_[A-Za-z0-9]{20,}")),
    ("Google API key", re.compile(r"AIza[0-9A-Za-z\-_]{35}")),
    ("Private key block", re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")),
    ("Supabase secret key", re.compile(r"sb_secret_[A-Za-z0-9_\-]{16,}")),
    (
        "Supabase service_role JWT",
        re.compile(r"eyJ[A-Za-z0-9_\-]+\.eyJ[^.\s]*InJvbGUiOiJzZXJ2aWNlX3JvbGUi[^.\s]*\.[A-Za-z0-9_\-]+"),
    ),
    (
        "Sensitive env assignment",
        re.compile(
            r"^\s*(?:GROQ_KEY_\d+|SUPABASE_SERVICE_ROLE_KEY|TOKEN_ENC_KEY|TICK_SECRET|GOOGLE_CLIENT_SECRET)\s*=\s*['\"]?([^\s'\"#]+)"
        ),
    ),
)

SKIP_EXTENSIONS = {
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".webp",
    ".ico",
    ".woff",
    ".woff2",
    ".ttf",
    ".otf",
    ".apk",
    ".aab",
    ".zip",
    ".gz",
    ".db",
    ".sqlite",
}


def is_forbidden_filename(rel_path: str) -> bool:
    name = Path(rel_path).name
    if any(fnmatch.fnmatch(name, pat) for pat in ALLOWED_FILENAMES):
        return False
    return any(fnmatch.fnmatch(name, pat) for pat in FORBIDDEN_FILENAMES)


def scan_text(rel_path: str, text: str) -> list[tuple[int, str]]:
    findings: list[tuple[int, str]] = []
    for lineno, line in enumerate(text.splitlines(), start=1):
        if "# nosecret" in line or "// nosecret" in line:
            continue
        for rule_name, pattern in SECRET_PATTERNS:
            if pattern.search(line):
                findings.append((lineno, rule_name))
    return findings


def scan_file(path: Path, rel_path: str) -> list[str]:
    errors: list[str] = []
    if is_forbidden_filename(rel_path):
        errors.append(f"{rel_path}: forbidden secret/config file")
        return errors
    if path.suffix.lower() in SKIP_EXTENSIONS or not path.is_file():
        return errors
    try:
        raw = path.read_bytes()
    except OSError as exc:
        errors.append(f"{rel_path}: unable to read ({exc})")
        return errors
    if b"\x00" in raw:
        return errors
    text = raw.decode("utf-8", errors="replace")
    for lineno, rule_name in scan_text(rel_path, text):
        errors.append(f"{rel_path}:{lineno}: potential {rule_name}")
    return errors


def get_staged_files() -> list[str]:
    result = subprocess.run(
        ["git", "diff", "--cached", "--name-only", "--diff-filter=ACMR"],
        capture_output=True,
        text=True,
        check=True,
    )
    return [line.strip() for line in result.stdout.splitlines() if line.strip()]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Scan files for secrets and forbidden filenames.")
    parser.add_argument("--staged", action="store_true", help="Scan git staged files.")
    parser.add_argument("paths", nargs="*", help="Explicit file paths to scan.")
    args = parser.parse_args(argv)

    if args.staged:
        rel_paths = get_staged_files()
    elif args.paths:
        rel_paths = args.paths
    else:
        print("Usage: check_secrets.py [--staged | PATH ...]", file=sys.stderr)
        return 2

    all_errors: list[str] = []
    cwd = Path.cwd()
    for rel in rel_paths:
        p = Path(rel)
        abs_path = p if p.is_absolute() else (cwd / p)
        all_errors.extend(scan_file(abs_path, rel))

    if all_errors:
        print("Secret scan failed:", file=sys.stderr)
        for err in all_errors:
            print(f"  - {err}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
