#!/usr/bin/env python3
"""
wHACKiest 2026 Brownie Challenge 1 — Intelligent Commit Classifier + Secret Guard
- Blocks leaked secrets (.env files, AIza..., sk_..., ghp_..., PRIVATE KEY)
- Gently warns on leftover console.log( / debugger statements
- Prints a clean minimal summary + natural <prefix>: <description> suggestions via Gemini
- Supports optional 1-line "Why?" note, Zero-Vim approval marker, [E] external editor, and [S] Auto-Split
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

SECRET_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("Google / Gemini API Key (AIza...)", re.compile(r"AIza[0-9A-Za-z\-_]{30,}")),
    ("Secret API Key (sk_...)", re.compile(r"\bsk_[A-Za-z0-9]{16,}")),
    ("GitHub Personal Access Token (ghp_...)", re.compile(r"\bghp_[A-Za-z0-9]{20,}")),
    ("Private Key Block", re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----")),
]

JUNK_PATTERN = re.compile(r"\b(console\.log\s*\(|debugger\b)")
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
        if out:
            return Path(out)
    except Exception:
        pass
    return Path(__file__).resolve().parents[2]


def get_git_dir() -> Path:
    try:
        out = subprocess.check_output(
            ["git", "rev-parse", "--git-dir"],
            stderr=subprocess.DEVNULL,
            text=True,
        ).strip()
        p = Path(out)
        return p if p.is_absolute() else (Path.cwd() / p)
    except Exception:
        return get_repo_root() / ".git"


def resolve_gemini_config(repo_root: Path) -> tuple[str, str]:
    """Load GEMINI_API_KEY and GEMINI_FAST_MODEL from env or repo-relative backend/.env and .env."""
    env_candidates = [
        _load_dotenv_file(repo_root / "backend" / ".env"),
        _load_dotenv_file(repo_root / ".env"),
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


def _resolve_use_vertexai(repo_root: Path) -> bool:
    val = os.getenv("GOOGLE_GENAI_USE_VERTEXAI", "").strip().lower()
    if not val:
        for env_path in (repo_root / "backend" / ".env", repo_root / ".env"):
            env_map = _load_dotenv_file(env_path)
            if env_map.get("GOOGLE_GENAI_USE_VERTEXAI"):
                val = env_map["GOOGLE_GENAI_USE_VERTEXAI"].strip().lower()
                break
    return val == "true"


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


def get_diff_counts() -> tuple[int, int]:
    numstat = run_git(["diff", "--cached", "--numstat"])
    insertions = 0
    deletions = 0
    for line in numstat.splitlines():
        parts = line.split("\t")
        if len(parts) >= 2:
            if parts[0].isdigit():
                insertions += int(parts[0])
            if parts[1].isdigit():
                deletions += int(parts[1])
    return insertions, deletions


def format_files_line(files: list[str], insertions: int, deletions: int) -> str:
    names = [Path(f).name for f in files[:4]]
    file_list = ", ".join(names)
    if len(files) > 4:
        file_list += f", +{len(files) - 4} more"
    return f"Files changed: {file_list} (+{insertions} / -{deletions} lines)"


def scan_secrets_and_junk(files: list[str], diff: str) -> tuple[list[str], list[str]]:
    """Return (blocking_secrets, non_blocking_junk_warnings)."""
    secrets: list[str] = []
    junk: list[str] = []

    for f in files:
        fname = Path(f).name.lower()
        if (fname == ".env" or fname.startswith(".env.")) and not any(
            fname.endswith(suffix) for suffix in (".example", ".sample", ".template")
        ):
            secrets.append(f"Blocked secret file staged: {f} (remove with `git reset HEAD {f}`)")

    current_file = ""
    current_line = 0
    hunk_re = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@")

    for line in diff.splitlines():
        if line.startswith("+++ b/"):
            current_file = line[6:].strip()
            continue
        hm = hunk_re.match(line)
        if hm:
            current_line = int(hm.group(1)) - 1
            continue
        if line.startswith("+") and not line.startswith("+++"):
            current_line += 1
            added = line[1:]
            if current_file.endswith("classify_commit.py"):
                continue
            for label, pat in SECRET_PATTERNS:
                m = pat.search(added)
                if m:
                    token = m.group(0)
                    masked = token[:6] + "..." + token[-4:] if len(token) > 12 else "***"
                    secrets.append(f"{current_file}:{current_line} — {label} ({masked})")
            if JUNK_PATTERN.search(added):
                junk.append(f"{current_file}:{current_line} — leftover debug statement ({added.strip()[:48]})")
        elif not line.startswith("-"):
            current_line += 1

    if secrets:
        print("\n" + "!" * 64, file=sys.stderr)
        print("  COMMIT BLOCKED — POTENTIAL SECRET LEAK DETECTED", file=sys.stderr)
        print("!" * 64, file=sys.stderr)
        for item in secrets:
            print(f"  [SECRET] {item}", file=sys.stderr)
        print("  Unstage the secret before committing (`git reset HEAD <file>`).", file=sys.stderr)
        print("!" * 64 + "\n", file=sys.stderr)

    if junk:
        print("\n  [Note] Non-blocking debug statement warning:", file=sys.stderr)
        for item in junk[:5]:
            print(f"    - {item}", file=sys.stderr)
        if len(junk) > 5:
            print(f"    ... and {len(junk) - 5} more", file=sys.stderr)

    return secrets, junk


def classify_single_file(path: str, file_diff: str = "") -> tuple[str, str]:
    """Classify an individual file path into one of the 9 wHACKiest prefixes."""
    low = path.lower()
    low_diff = file_diff.lower()

    if low.endswith(".md") or "docs/" in low or Path(low).name.startswith("readme"):
        return "scribble", "documentation update"
    if "test" in low or "spec" in low or "__tests__" in low:
        return "checkpoint", "tests and validation"
    if any(k in low for k in ("gemini", "elevenlabs", "llm", "classify_commit", "generate_readme")):
        return "brainwave", "AI workflow logic"
    if any(
        k in low
        for k in (
            ".githooks/",
            ".github/workflows/",
            "vite.config",
            "tsconfig",
            "manifest.json",
            "schemas.py",
            "types.ts",
            "messages.ts",
            "install_hooks",
            "split_commit",
        )
    ):
        return "blueprint", "architecture and tooling setup"
    if low.endswith((".css", ".scss")) or any(
        k in low for k in ("button", "modal", "panel", "overlay", "logo", "emblem", "icon", "card")
    ):
        if re.search(r"\b(fix|bug|abort|mismatch|guard|error)\b", low_diff):
            return "unbreak", "bug fix in UI component"
        return "polish", "UI and interaction improvements"
    if any(k in low for k in ("experiment", "proto", "dev/", "demo")):
        return "experiment", "prototype and demo exploration"
    if re.search(r"\b(cache|memo|debounce|throttle|optimiz|latency)\b", low_diff):
        return "tune", "performance tuning"
    if re.search(r"\b(fix|bug|error|crash|guard|abort|fallback)\b", low_diff):
        return "unbreak", "bug fix and error handling"
    return "whack", "new feature work"


def _humanize_name(path: str) -> str:
    """Turn a file path into a clean, human-readable subject without raw code symbols."""
    p = Path(path)
    low = path.lower()
    if low.startswith(".githooks/"):
        return "git commit hooks"
    if low.startswith(".github/workflows/"):
        return "GitHub Actions workflow"
    if low.startswith("scripts/brownie/"):
        stem = p.stem.replace("_", " ").replace("-", " ")
        return f"{stem} script"
    if p.name.lower() == "readme.md":
        return "project README"
    if p.name.lower() == "manifest.json":
        return "extension manifest"
    words = re.sub(r"([a-z])([A-Z])", r"\1 \2", p.stem).replace("_", " ").replace("-", " ")
    return words.strip().lower() or p.name


def _natural_scope(files: list[str]) -> str:
    labels: list[str] = []
    for f in files:
        label = _humanize_name(f)
        if label not in labels:
            labels.append(label)
    if not labels:
        return "project files"
    if len(labels) == 1:
        return labels[0]
    if len(labels) == 2:
        return f"{labels[0]} and {labels[1]}"
    return f"{labels[0]}, {labels[1]}, and related files"


def _build_natural_description(prefix: str, files: list[str]) -> str:
    scope = _natural_scope(files)
    templates = {
        "whack": f"add {scope}",
        "unbreak": f"fix issues in {scope}",
        "polish": f"refine {scope} UI and usability",
        "brainwave": f"improve AI handling in {scope}",
        "experiment": f"prototype {scope}",
        "blueprint": f"organize {scope}",
        "scribble": f"update {scope} documentation",
        "tune": f"optimize performance in {scope}",
        "checkpoint": f"add checks for {scope}",
    }
    return templates[prefix][:68]


def build_split_groups(
    files: list[str], diff: str, api_key: str = "", model: str = "gemini-2.5-flash"
) -> list[dict[str, Any]]:
    """Group staged files by wHACKiest category for [S] Auto-Split."""
    grouped: dict[str, list[str]] = {}
    reasons: dict[str, str] = {}
    for f in files:
        prefix, reason = classify_single_file(f, diff)
        grouped.setdefault(prefix, []).append(f)
        reasons[prefix] = reason

    groups: list[dict[str, Any]] = []
    for prefix, grp_files in sorted(grouped.items(), key=lambda kv: -len(kv[1])):
        groups.append(
            {
                "prefix": prefix,
                "files": grp_files,
                "description": _build_natural_description(prefix, grp_files),
                "reason": reasons[prefix],
            }
        )
    _ = (api_key, model)
    return groups


def _call_gemini_endpoint(endpoint: str, body: bytes) -> dict[str, Any]:
    req = urllib.request.Request(
        endpoint,
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=18) as resp:
        return json.loads(resp.read().decode("utf-8"))


def classify_with_gemini(
    files: list[str],
    stat: str,
    diff: str,
    api_key: str,
    model: str,
    use_vertexai: bool = False,
) -> tuple[dict[str, Any] | None, str]:
    """Return (result, fallback_reason). On success fallback_reason is empty."""
    prefix_guide = "\n".join(f"- {k}: {v}" for k, v in PREFIXES.items())
    prompt = (
        "You are a senior developer writing crisp, natural, human-sounding Git commit messages for wHACKiest 2026.\n"
        "Classify the staged diff strictly into ONE of these 9 prefixes:\n"
        f"{prefix_guide}\n\n"
        "Return strict JSON matching this exact schema:\n"
        "{\n"
        '  "primary": {"prefix": "<one of 9 prefixes>", "description": "<natural human imperative summary <= 66 chars>", "reason": "<short reason>"},\n'
        '  "ambiguous": true or false,\n'
        '  "alternatives": [\n'
        '    {"prefix": "<different prefix>", "description": "<natural summary>", "reason": "<why this could also apply>"}\n'
        "  ]\n"
        "}\n"
        "Style rules:\n"
        "- Write natural English (e.g. 'add ElevenLabs TTS fallback for offline read-aloud', 'simplify commit classifier terminal prompt').\n"
        "- NEVER write robotic boilerplate like 'implement AI logic in 5 files' or list raw internal helper names.\n"
        "- Do not repeat the prefix inside description. Keep description lowercase without trailing period.\n"
        "- If changes span multiple categories, set ambiguous=true and return 1-2 distinct alternatives.\n\n"
        f"STAGED FILES:\n{json.dumps(files[:40])}\n\n"
        f"DIFF STAT:\n{stat}\n\n"
        f"STAGED DIFF:\n{diff}\n"
    )

    ai_studio_url = (
        f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        f"?key={api_key}"
    )
    vertex_url = (
        f"https://aiplatform.googleapis.com/v1/publishers/google/models/{model}:generateContent"
        f"?key={api_key}"
    )
    body = json.dumps(
        {
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {
                "responseMimeType": "application/json",
                "temperature": 0.2,
            },
        }
    ).encode("utf-8")

    try:
        primary_url = vertex_url if use_vertexai else ai_studio_url
        try:
            data = _call_gemini_endpoint(primary_url, body)
        except urllib.error.HTTPError as exc:
            err_body = exc.read().decode("utf-8", errors="ignore")
            if not use_vertexai and ("API_KEY_INVALID" in err_body or "API key not valid" in err_body):
                data = _call_gemini_endpoint(vertex_url, body)
            else:
                detail = ""
                try:
                    detail = json.loads(err_body).get("error", {}).get("message", "")
                except Exception:
                    pass
                short = f"HTTP {exc.code}" + (f" ({detail[:60]})" if detail else "")
                return None, short

        text = data["candidates"][0]["content"]["parts"][0]["text"]
        parsed = json.loads(text)
        primary = parsed.get("primary") or {}
        if primary.get("prefix") not in PREFIXES or not primary.get("description"):
            return None, "invalid JSON prefix from Gemini"
        alts = [
            a
            for a in (parsed.get("alternatives") or [])
            if isinstance(a, dict)
            and a.get("prefix") in PREFIXES
            and a.get("prefix") != primary["prefix"]
            and a.get("description")
        ][:2]
        return (
            {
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
            },
            "",
        )
    except urllib.error.HTTPError as exc:
        detail = ""
        try:
            err_json = json.loads(exc.read().decode("utf-8", errors="ignore"))
            detail = err_json.get("error", {}).get("message", "")
        except Exception:
            pass
        short = f"HTTP {exc.code}" + (f" ({detail[:60]})" if detail else "")
        return None, short
    except urllib.error.URLError as exc:
        return None, f"network error ({exc.reason})"
    except TimeoutError:
        return None, "request timed out"
    except (KeyError, IndexError, ValueError) as exc:
        return None, f"unexpected response ({exc})"


def classify_heuristic(files: list[str], diff: str, fallback_reason: str) -> dict[str, Any]:
    groups = build_split_groups(files, diff)
    primary_grp = groups[0]
    alts = [
        {
            "prefix": g["prefix"],
            "description": _build_natural_description(g["prefix"], g["files"]),
            "reason": g["reason"],
        }
        for g in groups[1:3]
    ]
    return {
        "primary": {
            "prefix": primary_grp["prefix"],
            "description": _build_natural_description(primary_grp["prefix"], files),
            "reason": primary_grp["reason"],
        },
        "ambiguous": len(alts) > 0,
        "alternatives": alts,
        "source": f"Offline fallback: {fallback_reason}" if fallback_reason else "Offline fallback",
    }


def _open_tty() -> tuple[Any, Any] | None:
    for tty_path in ("/dev/tty", "CONIN$"):
        try:
            inp = open(tty_path, "r", encoding="utf-8", errors="ignore")
            out_path = "/dev/tty" if tty_path == "/dev/tty" else "CONOUT$"
            out = open(out_path, "w", encoding="utf-8", errors="ignore")
            return inp, out
        except OSError:
            continue
    return None


def _weave_why_note(message: str, why: str) -> str:
    note = why.strip().rstrip(".")
    if not note:
        return message
    if len(message) + len(note) + 4 <= 88:
        return f"{message} — {note}"
    return f"{message}\n\nWhy: {note}"


def interactive_review(
    result: dict[str, Any],
    files_line: str,
    split_groups: list[dict[str, Any]],
    commit_msg_file: Path,
) -> int:
    git_dir = get_git_dir()
    marker_file = git_dir / ".WHACKIEST_APPROVED"
    split_plan_file = git_dir / ".whackiest_split_plan.json"

    options = [result["primary"], *result.get("alternatives", [])]
    formatted = [f"{opt['prefix']}: {opt['description']}" for opt in options]

    tty = _open_tty()
    if tty is None:
        commit_msg_file.write_text(formatted[0] + "\n", encoding="utf-8")
        marker_file.write_text("approved\n", encoding="utf-8")
        return 0

    inp, out = tty
    try:
        out.write(f"\nSurfie Commit Classifier ({result['source']})\n")
        out.write(f"{files_line}\n\n")

        for idx, (opt, msg) in enumerate(zip(options, formatted), start=1):
            tag = " [Recommended]" if idx == 1 else ""
            out.write(f"  {idx}) {msg}{tag}\n")
            out.write(f"     {opt['reason']}\n")

        out.write("\n")
        out.write("  [Enter] Commit with #1\n")
        if len(options) > 1:
            out.write(f"  [1-{len(options)}]   Pick another option\n")
        if len(split_groups) >= 2:
            out.write("  [S]     Split into separate commits\n")
        out.write("  [E]     Edit in VS Code / type custom message\n\n")
        out.write("  Choice: ")
        out.flush()

        choice = inp.readline().strip()

        if choice.lower() == "s" and len(split_groups) >= 2:
            split_plan_file.write_text(json.dumps(split_groups, indent=2), encoding="utf-8")
            marker_file.unlink(missing_ok=True)
            out.write(f"\n  Saved split plan ({len(split_groups)} commits). Run:\n")
            out.write("    python scripts/brownie/split_commit.py\n\n")
            out.flush()
            return 1

        if choice.lower() == "e":
            commit_msg_file.write_text(formatted[0] + "\n", encoding="utf-8")
            marker_file.unlink(missing_ok=True)
            out.write("  Opening editor...\n\n")
            out.flush()
            return 0

        if choice == "" or choice == "1":
            selected_msg = formatted[0]
        elif choice.isdigit() and 1 <= int(choice) <= len(formatted):
            selected_msg = formatted[int(choice) - 1]
        else:
            selected_msg = choice

        out.write("  Quick note on why? (Enter to skip): ")
        out.flush()
        why_note = inp.readline().strip()
        final_msg = _weave_why_note(selected_msg, why_note)

        commit_msg_file.write_text(final_msg + "\n", encoding="utf-8")
        marker_file.write_text("approved\n", encoding="utf-8")
        out.write(f"  -> {final_msg.splitlines()[0]}\n\n")
        out.flush()
        return 0
    finally:
        inp.close()
        out.close()


def main() -> int:
    parser = argparse.ArgumentParser(description="wHACKiest Intelligent Commit Classifier")
    parser.add_argument("commit_msg_file", nargs="?", help="Path to .git/COMMIT_EDITMSG")
    parser.add_argument("commit_source", nargs="?", default="", help="Git commit source")
    parser.add_argument("--dry-run", action="store_true", help="Print classification without writing")
    parser.add_argument("--check-secrets", action="store_true", help="Run pre-commit secret & junk guard only")
    args = parser.parse_args()

    files, stat, diff = get_staged_context()

    if args.check_secrets:
        if not files:
            return 0
        secrets, _ = scan_secrets_and_junk(files, diff)
        return 1 if secrets else 0

    if args.commit_source in {"merge", "squash", "commit"}:
        return 0

    if args.commit_msg_file and args.commit_source == "message":
        existing = Path(args.commit_msg_file).read_text(encoding="utf-8", errors="ignore").strip()
        if VALID_PREFIX_RE.match(existing):
            return 0

    if not files:
        if args.dry_run:
            print("No staged files found. Stage changes with `git add` first.")
        return 0

    secrets, _ = scan_secrets_and_junk(files, diff)
    if secrets:
        return 1

    repo_root = get_repo_root()
    api_key, model = resolve_gemini_config(repo_root)
    use_vertexai = _resolve_use_vertexai(repo_root)
    insertions, deletions = get_diff_counts()
    files_line = format_files_line(files, insertions, deletions)
    split_groups = build_split_groups(files, diff, api_key, model)

    if api_key:
        result, fallback_reason = classify_with_gemini(
            files, stat, diff, api_key, model, use_vertexai=use_vertexai
        )
    else:
        result, fallback_reason = None, "GEMINI_API_KEY not found in env or backend/.env"

    if result is None:
        result = classify_heuristic(files, diff, fallback_reason)

    if args.dry_run or not args.commit_msg_file:
        print(f"Surfie Commit Classifier ({result['source']})")
        print(files_line)
        print()
        options = [result["primary"], *result.get("alternatives", [])]
        for idx, opt in enumerate(options, start=1):
            tag = " [Recommended]" if idx == 1 else ""
            print(f"  {idx}) {opt['prefix']}: {opt['description']}{tag}")
            print(f"     {opt['reason']}")
        return 0

    return interactive_review(result, files_line, split_groups, Path(args.commit_msg_file))


if __name__ == "__main__":
    sys.exit(main())
