#!/usr/bin/env python3
"""1-command installer to activate .githooks and Zero-Vim smart-editor on any repository."""

from __future__ import annotations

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

    hooks_dir = repo_root / ".githooks"
    required = [
        hooks_dir / "prepare-commit-msg",
        hooks_dir / "pre-commit",
        hooks_dir / "smart-editor.sh",
    ]
    for path in required:
        if not path.is_file():
            print(f"Error: {path} not found.", file=sys.stderr)
            return 1
        try:
            mode = path.stat().st_mode
            path.chmod(mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
        except OSError:
            pass

    subprocess.check_call(["git", "config", "core.hooksPath", ".githooks"], cwd=repo_root)
    subprocess.check_call(
        ["git", "config", "core.editor", "sh .githooks/smart-editor.sh"],
        cwd=repo_root,
    )

    print("Installed wHACKiest Intelligent Commit Hooks + Zero-Vim Smart Editor!")
    print("  core.hooksPath -> .githooks")
    print("  core.editor    -> sh .githooks/smart-editor.sh")
    print("  Active hooks   -> pre-commit (secret/junk guard) + prepare-commit-msg (classifier)")
    print("\nTry it: stage files (`git add ...`) and run `git commit` (no Vim will open!).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
