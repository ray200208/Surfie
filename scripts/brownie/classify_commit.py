#!/usr/bin/env python3
"""
wHACKiest 2026 Brownie Challenge 1 — Intelligent Commit Classifier
Inspects staged git changes and classifies them into the 9 wHACKiest prefixes:
  whack, unbreak, polish, brainwave, experiment, blueprint, scribble, tune, checkpoint

Works with Gemini (GEMINI_API_KEY from env or backend/.env) and falls back cleanly
to a deterministic path/diff heuristic when offline or unconfigured.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

PREFIXES: dict[str, str] = {
    "whack": "New features",
    "unbreak": "Bug fixes",
    "polish": "UI/UX improvements",
    "brainwave": "AI/ML implementations",
    "experiment": "Experiments and prototypes",
    "blueprint": "Architecture and refactoring",
    "scribble": "Documentation",
    "tune": "Performance",
    "checkpoint": "Testing and validation",
}

VALID_PREFIX_RE = re.compile(
    r"^(" + "|".join(PREFIXES.keys()) + r"):\s+.+", re.IGNORECASE
)

MAX_DIFF_CHARS = 12000


def _load_dotenv_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    try:
        for raw_line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, val = line.split("=", 1)
            key = key.strip()
            val = val.strip().strip('"').strip("'")
            if key:
                values[key] = val
    except OSError:
        pass
    return values


def get_repo_root() -> Path:
    try:
        out = subprocess.check_output(
            ["git", "rev-parse", "--show-toplevel"],
            stderr=subprocess.DEVNULL,
            text=True,
        ).strip()
        return Path(out)
    except Exception:
        return Path.cwd()


def resolve_gemini_config(repo_root: Path) -> tuple[str, str]:
    env_candidates = [
        _load_dotenv_file(repo_root / ".env"),
        _load_dotenv_file(repo_root / "backend" / ".env"),
    ]
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    model = os.getenv("GEMINI_FAST_MODEL", "").strip()

    for env_map in env_candidates:
        if not api_key and env_map.get("GEMINI_API_KEY"):
            api_key = env_map["GEMINI_API_KEY"]
        if not model and env_map.get("GEMINI_FAST_MODEL"):
            model = env_map["GEMINI_FAST_MODEL"]

    if api_key in {"", "your_gemini_api_key_here"}:
        api_key = ""
    if not model:
        model = "gemini-2.5-flash"
    return api_key, model


def run_git(args: list[str]) -> str:
    try:
        return subprocess.check_output(
            ["git", *args],
            stderr=subprocess.DEVNULL,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
    except Exception:
        return ""


def get_staged_context() -> tuple[list[str], str, str]:
    files_raw = run_git(["diff", "--cached", "--name-only"])
    files = [f.strip() for f in files_raw.splitlines() if f.strip()]
    stat = run_git(["diff", "--cached", "--stat"]).strip()
    diff = run_git(["diff", "--cached", "--unified=2"])
    if len(diff) > MAX_DIFF_CHARS:
        diff = diff[:MAX_DIFF_CHARS] + "\n... [diff truncated safely]"
    return files, stat, diff


def classify_with_gemini(
    files: list[str], stat: str, diff: str, api_key: str, model: str
) -> dict[str, Any] | None:
    prefix_guide = "\n".join(f"- {k}: {v}" for k, v in PREFIXES.items())
    prompt = (
        "You are an expert Git commit classifier for the wHACKiest 2026 hackathon.\n"
        "Analyze the staged git diff below and classify it strictly using ONLY one of these 9 prefixes:\n"
        f"{prefix_guide}\n\n"
        "Return strict JSON matching this exact schema:\n"
        "{\n"
        '  "primary": {"prefix": "<one of 9 prefixes>", "description": "<concise imperative summary <= 68 chars>", "reason": "<short reason>"},\n'
        '  "ambiguous": true or false,\n'
        '  "alternatives": [\n'
        '    {"prefix": "<different prefix>", "description": "<concise summary>", "reason": "<why this could also apply>"}\n'
        "  ]\n"
        "}\n"
        "Rules:\n"
        "- Never include the prefix inside description.\n"
        "- Keep description lowercase, concise, specific to the actual code change.\n"
        "- If changes span multiple categories (e.g. UI + AI or refactor + tests), set ambiguous=true and provide 1-2 distinct alternatives.\n\n"
        f"STAGED FILES:\n{json.dumps(files[:40])}\n\n"
        f"DIFF STAT:\n{stat}\n\n"
        f"STAGED DIFF:\n{diff}\n"
    )

    endpoint = (
        f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        f"?key={api_key}"
    )
    body = json.dumps(
        {
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {
                "responseMimeType": "application/json",
                "temperature": 0.15,
            },
        }
    ).encode("utf-8")

    req = urllib.request.Request(
        endpoint,
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )

    try:
        with urllib.request.urlopen(req, timeout=18) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        text = data["candidates"][0]["content"]["parts"][0]["text"]
        parsed = json.loads(text)
        primary = parsed.get("primary") or {}
        if primary.get("prefix") not in PREFIXES or not primary.get("description"):
            return None
        alts = [
            a
            for a in (parsed.get("alternatives") or [])
            if isinstance(a, dict)
            and a.get("prefix") in PREFIXES
            and a.get("prefix") != primary["prefix"]
            and a.get("description")
        ][:2]
        return {
            "primary": {
                "prefix": primary["prefix"],
                "description": str(primary["description"]).strip().rstrip("."),
                "reason": str(primary.get("reason") or "Primary match via Gemini").strip(),
            },
            "ambiguous": bool(parsed.get("ambiguous") or len(alts) > 0),
            "alternatives": [
                {
                    "prefix": a["prefix"],
                    "description": str(a["description"]).strip().rstrip("."),
                    "reason": str(a.get("reason") or "Secondary category match").strip(),
                }
                for a in alts
            ],
            "source": f"Gemini ({model})",
        }
    except (urllib.error.URLError, KeyError, IndexError, ValueError, TimeoutError):
        return None


def classify_heuristic(files: list[str], diff: str) -> dict[str, Any]:
    """Deterministic multi-signal classifier when offline or GEMINI_API_KEY is absent."""
    scores: dict[str, int] = {k: 0 for k in PREFIXES}
    reasons: dict[str, list[str]] = {k: [] for k in PREFIXES}

    lower_files = [f.lower() for f in files]
    added_lines = "\n".join(
        line[1:] for line in diff.splitlines() if line.startswith("+") and not line.startswith("+++")
    ).lower()

    for path in lower_files:
        if path.endswith(".md") or "docs/" in path or path.startswith("readme"):
            scores["scribble"] += 5
            reasons["scribble"].append("markdown/docs updated")
        if "test" in path or "spec" in path or "__tests__" in path:
            scores["checkpoint"] += 5
            reasons["checkpoint"].append("test files modified")
        if any(k in path for k in ("gemini", "elevenlabs", "llm", "ai", "ml", "model", "prompt", "classify")):
            scores["brainwave"] += 5
            reasons["brainwave"].append("AI/ML service logic")
        if path.endswith((".css", ".scss")) or any(
            k in path for k in ("button", "modal", "panel", "overlay", "ui", "logo", "emblem", "icon")
        ):
            scores["polish"] += 3
            reasons["polish"].append("UI component/styling updated")
        if any(k in path for k in ("experiment", "proto", "sandbox", "poc", "dev/")):
            scores["experiment"] += 4
            reasons["experiment"].append("prototype/experiment files")
        if any(
            k in path
            for k in ("config", "vite.config", "tsconfig", "manifest", "schemas", "types.ts", "messages.ts", "workflow", ".githooks")
        ):
            scores["blueprint"] += 4
            reasons["blueprint"].append("architecture/config/contracts")

    if re.search(r"\b(fix|bug|error|crash|guard|abort|mismatch|null|undefined|fallback)\b", added_lines):
        scores["unbreak"] += 4
        reasons["unbreak"].append("error-handling/fix keywords in diff")
    if re.search(r"\b(cache|memo|usememo|debounce|throttle|optimiz|latency|token|fast)\b", added_lines):
        scores["tune"] += 3
        reasons["tune"].append("caching/performance keywords in diff")
    if re.search(r"\b(className|hover:|transition|rounded|shadow|aria-|focus-visible)\b", added_lines):
        scores["polish"] += 3
        reasons["polish"].append("styling/accessibility changes")
    if re.search(r"\b(export\s+(async\s+)?function|def\s+\w+|@app\.(get|post))\b", added_lines):
        scores["whack"] += 4
        reasons["whack"].append("new functions/endpoints added")

    # Default fallback if everything scored 0
    if max(scores.values()) == 0:
        scores["whack"] = 1
        reasons["whack"].append("general code additions")

    ranked = sorted(scores.items(), key=lambda kv: kv[1], reverse=True)
    top_prefix, top_score = ranked[0]

    target_scope = _summarize_scope(files)

    def build_desc(prefix: str) -> str:
        verb = {
            "whack": "add",
            "unbreak": "fix",
            "polish": "refine UI for",
            "brainwave": "implement AI logic in",
            "experiment": "prototype",
            "blueprint": "restructure",
            "scribble": "update docs for",
            "tune": "optimize",
            "checkpoint": "add validation tests for",
        }[prefix]
        return f"{verb} {target_scope}"[:68]

    alts: list[dict[str, str]] = []
    for p, sc in ranked[1:]:
        if sc > 0 and sc >= max(2, top_score - 3):
            alts.append(
                {
                    "prefix": p,
                    "description": build_desc(p),
                    "reason": ", ".join(dict.fromkeys(reasons[p])) or PREFIXES[p],
                }
            )
        if len(alts) >= 2:
            break

    return {
        "primary": {
            "prefix": top_prefix,
            "description": build_desc(top_prefix),
            "reason": ", ".join(dict.fromkeys(reasons[top_prefix])) or PREFIXES[top_prefix],
        },
        "ambiguous": len(alts) > 0,
        "alternatives": alts,
        "source": "Local Heuristic Fallback",
    }


def _summarize_scope(files: list[str]) -> str:
    if not files:
        return "staged changes"
    if len(files) == 1:
        return Path(files[0]).name
    top_dirs = list(dict.fromkeys(Path(f).parts[0] for f in files if Path(f).parts))
    if len(top_dirs) == 1:
        return f"{top_dirs[0]} ({len(files)} files)"
    return f"{', '.join(top_dirs[:2])} ({len(files)} files)"


def _open_tty() -> tuple[Any, Any] | None:
    """Open interactive terminal stream even when git hooks redirect stdin."""
    for tty_path in ("/dev/tty", "CONIN$"):
        try:
            inp = open(tty_path, "r", encoding="utf-8", errors="ignore")
            out_path = "/dev/tty" if tty_path == "/dev/tty" else "CONOUT$"
            out = open(out_path, "w", encoding="utf-8", errors="ignore")
            return inp, out
        except OSError:
            continue
    return None


def interactive_review(result: dict[str, Any], commit_msg_file: Path) -> None:
    options = [result["primary"], *result.get("alternatives", [])]
    formatted = [f"{opt['prefix']}: {opt['description']}" for opt in options]

    tty = _open_tty()
    if tty is None:
        # Non-interactive commit (e.g., IDE/CI): write primary suggestion directly
        commit_msg_file.write_text(formatted[0] + "\n", encoding="utf-8")
        return

    inp, out = tty
    try:
        out.write("\n" + "=" * 64 + "\n")
        out.write(f"  wHACKiest Commit Classifier ({result['source']})\n")
        out.write("=" * 64 + "\n")
        if result.get("ambiguous"):
            out.write("  Multi-category diff detected — pick the best fit:\n")
        for idx, (opt, msg) in enumerate(zip(options, formatted), start=1):
            tag = " [PRIMARY]" if idx == 1 else ""
            out.write(f"  {idx}) {msg}{tag}\n")
            out.write(f"     Reason: {opt['reason']}\n")
        out.write("-" * 64 + "\n")
        out.write("  Press [Enter] to accept #1, enter 1-" + str(len(options)) + " to select,\n")
        out.write("  or type your own custom '<prefix>: <message>': ")
        out.flush()

        choice = inp.readline().strip()
        if choice == "" or choice == "1":
            final_msg = formatted[0]
        elif choice.isdigit() and 1 <= int(choice) <= len(formatted):
            final_msg = formatted[int(choice) - 1]
        else:
            final_msg = choice

        commit_msg_file.write_text(final_msg + "\n", encoding="utf-8")
        out.write(f"  -> Using commit message: {final_msg}\n\n")
        out.flush()
    finally:
        inp.close()
        out.close()


def main() -> int:
    parser = argparse.ArgumentParser(description="wHACKiest Intelligent Commit Classifier")
    parser.add_argument("commit_msg_file", nargs="?", help="Path to .git/COMMIT_EDITMSG")
    parser.add_argument("commit_source", nargs="?", default="", help="Git commit source")
    parser.add_argument("--dry-run", action="store_true", help="Print classification without writing")
    args = parser.parse_args()

    # Do not overwrite merge, squash, or amend commit messages
    if args.commit_source in {"merge", "squash", "commit"}:
        return 0

    # If user explicitly passed a valid wHACKiest-prefixed message via -m, keep it
    if args.commit_msg_file and args.commit_source == "message":
        existing = Path(args.commit_msg_file).read_text(encoding="utf-8", errors="ignore").strip()
        if VALID_PREFIX_RE.match(existing):
            return 0

    files, stat, diff = get_staged_context()
    if not files:
        if args.dry_run:
            print("No staged files found. Stage changes with `git add` first.")
        return 0

    repo_root = get_repo_root()
    api_key, model = resolve_gemini_config(repo_root)

    result = classify_with_gemini(files, stat, diff, api_key, model) if api_key else None
    if result is None:
        result = classify_heuristic(files, diff)

    if args.dry_run or not args.commit_msg_file:
        print(f"Classifier: {result['source']}")
        print(f"Primary:    {result['primary']['prefix']}: {result['primary']['description']}")
        print(f"Reason:     {result['primary']['reason']}")
        if result["alternatives"]:
            print("Alternatives (ambiguous diff):")
            for idx, alt in enumerate(result["alternatives"], start=2):
                print(f"  {idx}) {alt['prefix']}: {alt['description']} ({alt['reason']})")
        return 0

    interactive_review(result, Path(args.commit_msg_file))
    return 0


if __name__ == "__main__":
    sys.exit(main())
