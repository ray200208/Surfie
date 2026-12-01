#!/usr/bin/env python3
"""1-command installer to activate .githooks on any repository."""

from __future__ import annotations

import os
import stat
import subprocess
import sys
from pathlib import Path


def main() -> int:
    repo_root = Path(
        subprocess.check_output(
            ["git", "rev-parse", "--show-toplevel"],
            text=True,
        ).strip()
    )
    hook_file = repo_root / ".githooks" / "prepare-commit-msg"
    if not hook_file.is_file():
        print(f"Error: {hook_file} not found.", file=sys.stderr)
        return 1

    subprocess.check_call(["git", "config", "core.hooksPath", ".githooks"], cwd=repo_root)

    # Ensure POSIX executable bit is set for Git Bash / Linux / macOS
    try:
        mode = hook_file.stat().st_mode
        hook_file.chmod(mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    except OSError:
        pass

    print("Installed wHACKiest Intelligent Commit Hook!")
    print("  core.hooksPath -> .githooks")
    print("  Active hook    -> .githooks/prepare-commit-msg")
    print("\nTry it: stage any file (`git add ...`) and run `git commit` (or dry-run with `python scripts/brownie/classify_commit.py --dry-run`).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
