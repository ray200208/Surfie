#!/usr/bin/env python3
"""
wHACKiest 2026 Brownie Challenge 1 — Safe Multi-Category Auto-Split Helper
Executes the split plan saved by classify_commit.py (or derives one fresh from staged files)
outside of prepare-commit-msg so Git's index.lock is never contested.
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

from classify_commit import (
    build_split_groups,
    get_git_dir,
    get_repo_root,
    get_staged_context,
    resolve_gemini_config,
    scan_secrets_and_junk,
)


def main() -> int:
    repo_root = get_repo_root()
    git_dir = get_git_dir()
    plan_file = git_dir / ".whackiest_split_plan.json"
    marker_file = git_dir / ".WHACKIEST_APPROVED"

    # Run secret guard first so auto-split never bypasses secret protection
    files, _, diff = get_staged_context()
    if not files:
        print("No staged files to split. Stage files with `git add` first.")
        return 1

    secrets_found, _ = scan_secrets_and_junk(files, diff)
    if secrets_found:
        print("Auto-split aborted: resolve the secret findings above first.", file=sys.stderr)
        return 1

    groups: list[dict] = []
    if plan_file.is_file():
        try:
            saved = json.loads(plan_file.read_text(encoding="utf-8"))
            if isinstance(saved, list) and saved:
                groups = saved
        except (OSError, ValueError):
            groups = []

    if not groups:
        api_key, model = resolve_gemini_config(repo_root)
        groups = build_split_groups(files, diff, api_key, model)

    if len(groups) < 2:
        print("Staged changes belong to a single category — no split needed.")
        if plan_file.is_file():
            plan_file.unlink(missing_ok=True)
        return 0

    print(f"\nSplitting {len(files)} staged file(s) into {len(groups)} clean commits...\n")

    # Unstage all files cleanly before committing each category slice
    subprocess.check_call(["git", "reset", "HEAD", "--quiet"], cwd=repo_root)

    created: list[str] = []
    for idx, grp in enumerate(groups, start=1):
        grp_files = [f for f in grp.get("files", []) if (repo_root / f).exists() or f in files]
        if not grp_files:
            continue
        msg = f"{grp['prefix']}: {grp['description']}"
        subprocess.check_call(["git", "add", "--", *grp_files], cwd=repo_root)
        marker_file.write_text("approved\n", encoding="utf-8")
        try:
            subprocess.check_call(
                ["git", "commit", "--no-verify", "-m", msg],
                cwd=repo_root,
            )
            created.append(f"  {idx}. {msg} ({len(grp_files)} file(s))")
        finally:
            marker_file.unlink(missing_ok=True)

    plan_file.unlink(missing_ok=True)
    print("\nClean split complete:")
    for line in created:
        print(line)
    return 0


if __name__ == "__main__":
    sys.exit(main())
