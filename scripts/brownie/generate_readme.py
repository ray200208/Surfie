#!/usr/bin/env python3
"""
wHACKiest 2026 Brownie Challenge 1 — Personalized README Generator
Auto-detects project category & stack, builds a live commit-driven changelog grouped by
wHACKiest prefixes, generates tailored non-generic sections via Gemini (or deterministic
fallback), and preserves <!-- MANUAL:START --> ... <!-- MANUAL:END --> blocks.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

IGNORE_DIRS = {
    ".git",
    "node_modules",
    "dist",
    "build",
    ".venv",
    "venv",
    "__pycache__",
    ".vercel",
    ".pytest_cache",
    ".mypy_cache",
}

MANUAL_START = "<!-- MANUAL:START -->"
MANUAL_END = "<!-- MANUAL:END -->"

PREFIX_TITLES: list[tuple[str, str]] = [
    ("whack", "New Features (`whack`)"),
    ("brainwave", "AI & ML (`brainwave`)"),
    ("polish", "UI & UX Polish (`polish`)"),
    ("unbreak", "Bug Fixes (`unbreak`)"),
    ("blueprint", "Architecture & Tooling (`blueprint`)"),
    ("checkpoint", "Testing & Validation (`checkpoint`)"),
    ("tune", "Performance (`tune`)"),
    ("experiment", "Experiments (`experiment`)"),
    ("scribble", "Documentation (`scribble`)"),
]

CONVENTIONAL_PREFIX_MAP: dict[str, str] = {
    "feat": "whack",
    "fix": "unbreak",
    "docs": "scribble",
    "refactor": "blueprint",
    "test": "checkpoint",
    "perf": "tune",
    "style": "polish",
}


def _load_dotenv_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    for raw in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        values[k.strip()] = v.strip().strip('"').strip("'")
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
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    model = os.getenv("GEMINI_FAST_MODEL", "").strip()
    for env_file in (repo_root / ".env", repo_root / "backend" / ".env"):
        vals = _load_dotenv_file(env_file)
        if not api_key and vals.get("GEMINI_API_KEY"):
            api_key = vals["GEMINI_API_KEY"]
        if not model and vals.get("GEMINI_FAST_MODEL"):
            model = vals["GEMINI_FAST_MODEL"]
    if api_key in {"", "your_gemini_api_key_here"}:
        api_key = ""
    return api_key, (model or "gemini-3.8-flash")


def collect_repo_tree(repo_root: Path, max_files: int = 120) -> list[str]:
    paths: list[str] = []
    for root, dirs, files in os.walk(repo_root):
        dirs[:] = sorted(d for d in dirs if d not in IGNORE_DIRS)
        rel_root = Path(root).relative_to(repo_root)
        for fname in sorted(files):
            if fname.endswith((".pyc", ".png", ".jpg", ".jpeg", ".ico", ".lock")) or fname == "package-lock.json":
                continue
            paths.append((rel_root / fname).as_posix())
            if len(paths) >= max_files:
                return paths
    return paths


def read_safe(path: Path, max_chars: int = 3500) -> str:
    if not path.is_file():
        return ""
    try:
        return path.read_text(encoding="utf-8", errors="ignore")[:max_chars]
    except OSError:
        return ""


def collect_commit_changelog(repo_root: Path, limit: int = 25) -> dict[str, list[str]]:
    """Group the last `limit` non-merge, non-[skip ci] commits by wHACKiest prefixes."""
    grouped: dict[str, list[str]] = {p: [] for p, _ in PREFIX_TITLES}
    try:
        raw = subprocess.check_output(
            ["git", "log", "--no-merges", f"-n{max(limit * 2, 60)}", "--pretty=format:%h|%s"],
            cwd=repo_root,
            stderr=subprocess.DEVNULL,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
    except Exception:
        return grouped

    prefix_re = re.compile(r"^([a-z]+)(?:\([^)]+\))?:\s+(.+)$", re.IGNORECASE)
    inspected = 0
    for line in raw.splitlines():
        if "|" not in line:
            continue
        sha, subject = line.split("|", 1)
        subj = subject.strip()
        if "[skip ci]" in subj.lower() or subj.lower().startswith("merge "):
            continue
        inspected += 1
        m = prefix_re.match(subj)
        if m:
            raw_pref = m.group(1).lower()
            mapped_pref = CONVENTIONAL_PREFIX_MAP.get(raw_pref, raw_pref)
            desc = m.group(2).strip()
            if mapped_pref in grouped and len(grouped[mapped_pref]) < 5:
                grouped[mapped_pref].append(f"`{sha}` {desc}")
        if inspected >= limit:
            break
    return grouped


def format_changelog_markdown(changelog: dict[str, list[str]]) -> str:
    lines: list[str] = ["## Recent Progress (Live Commit Changelog)", ""]
    any_entries = False
    for prefix, title in PREFIX_TITLES:
        items = changelog.get(prefix) or []
        if not items:
            continue
        any_entries = True
        lines.append(f"### {title}")
        for entry in items:
            lines.append(f"- {entry}")
        lines.append("")
    if not any_entries:
        lines.append("- Initial repository setup and core architecture milestones committed on `main`.")
        lines.append("")
    return "\n".join(lines).strip()


def detect_project_signals(repo_root: Path, tree: list[str]) -> dict[str, Any]:
    root_pkg = read_safe(repo_root / "package.json", 2000)
    ext_pkg = read_safe(repo_root / "extension" / "package.json", 2000)
    ext_manifest = read_safe(repo_root / "extension" / "public" / "manifest.json", 2000)
    backend_reqs = read_safe(repo_root / "backend" / "requirements.txt", 1500)
    backend_main = read_safe(repo_root / "backend" / "main.py", 2500)
    tech_guide = read_safe(repo_root / "Docs" / "PandaPilot_Technical_Guide.md", 3000)
    existing_readme = read_safe(repo_root / "README.md", 4000)

    categories: list[str] = []
    if ext_manifest:
        categories.append("Chrome MV3 Extension")
    if "fastapi" in backend_reqs.lower() or "google-genai" in backend_reqs.lower():
        categories.append("FastAPI AI Backend")
    if "@xyflow/react" in root_pkg or "@xyflow/react" in ext_pkg:
        categories.append("Visual Comparison Whiteboard")
    if any(p.startswith(".githooks/") or p.startswith("scripts/brownie/") for p in tree):
        categories.append("Developer Workflow Automation")
    if not categories:
        categories.append("Web Application")

    changelog = collect_commit_changelog(repo_root)

    return {
        "categories": categories,
        "tree": tree,
        "root_package_json": root_pkg,
        "extension_package_json": ext_pkg,
        "extension_manifest_json": ext_manifest,
        "backend_requirements": backend_reqs,
        "backend_main_excerpt": backend_main,
        "tech_guide_excerpt": tech_guide,
        "existing_readme": existing_readme,
        "commit_changelog_md": format_changelog_markdown(changelog),
    }


def extract_manual_block(readme_text: str) -> str:
    pattern = re.compile(
        re.escape(MANUAL_START) + r".*?" + re.escape(MANUAL_END),
        re.DOTALL,
    )
    match = pattern.search(readme_text)
    return match.group(0) if match else ""


def generate_with_gemini(signals: dict[str, Any], api_key: str, model: str) -> str | None:
    prompt = (
        "You are a senior developer advocate generating a personalized, non-generic GitHub README.md "
        "tailored specifically to this repository.\n\n"
        f"Detected Stack & Category: {', '.join(signals['categories'])}\n\n"
        "Required tailored sections:\n"
        "1. **What It Solves** (specific user pain points, zero fluff)\n"
        "2. **Architecture** (Chrome MV3 Side Panel + Shadow DOM + 4-Layer Cheapest-First Engine + FastAPI firewall)\n"
        "3. **Tech Stack** (concise table grounded in real dependencies)\n"
        "4. **Security & Privacy** (Reader/Actor isolation, Zero-Leak PII vault, Pre-Submit JIT Safety Gate, secret pre-commit guard)\n"
        "5. **Tailored Local Setup** (Web demo, Chrome Load Unpacked, optional FastAPI backend, Brownie hooks)\n"
        "6. **Recent Progress (Live Commit Changelog)** — include the exact commit_changelog_md provided below.\n\n"
        "Rules:\n"
        "- Preserve accurate existing details: App Name = 'Surfie', Team = 'Team PandaPilot' (SSN College of Engineering, Team ID `e17b46ca`), wHACKiest 2026 Track 2, and any live Vercel URL.\n"
        "- Return ONLY raw GitHub-flavored Markdown (no ```markdown wrapper).\n\n"
        f"REPO SIGNALS:\n{json.dumps(signals, indent=2)[:22000]}\n"
    )

    endpoint = (
        f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        f"?key={api_key}"
    )
    body = json.dumps(
        {
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {"temperature": 0.25},
        }
    ).encode("utf-8")

    req = urllib.request.Request(
        endpoint,
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )

    try:
        with urllib.request.urlopen(req, timeout=35) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        md = data["candidates"][0]["content"]["parts"][0]["text"].strip()
        if md.startswith("```"):
            md = re.sub(r"^```(?:markdown|md)?\s*", "", md)
            md = re.sub(r"\s*```$", "", md)
        return md.strip() + "\n" if len(md) > 200 else None
    except (urllib.error.URLError, KeyError, IndexError, ValueError, TimeoutError):
        return None


def generate_fallback_readme(signals: dict[str, Any]) -> str:
    cats = " • ".join(signals["categories"])
    url_match = re.search(r"https://[^\s)]+vercel\.app", signals["existing_readme"])
    live_url_line = f"- **Live Interactive Web Demo:** {url_match.group(0)}\n" if url_match else ""
    has_tts = "/api/tts" in signals["backend_main_excerpt"]

    sections = [
        "# Surfie — Zero-Trust Chrome MV3 Co-Pilot",
        "",
        "> Built by **Team PandaPilot** (SSN College of Engineering • Team ID: `e17b46ca`) for **wHACKiest 2026 — Track 2: Beyond the Browser**.",
        "",
        f"**Detected Profile:** {cats}",
        "",
    ]
    if live_url_line:
        sections.append(live_url_line.strip())
        sections.append("")

    sections.extend(
        [
            "## What It Solves",
            "",
            "Everyday web tasks—comparing confusing pricing tabs, filling repetitive college/scholarship portals, and repeating weekly LMS uploads—either drown users in clutter or force them to trust cloud AI browsers with their logged-in sessions and personal data. **Surfie** runs directly inside Chrome's Side Panel so users keep their browser, logins, and privacy.",
            "",
            "## Architecture",
            "",
            "Surfie combines a **Chrome Extension (Manifest V3)** with a stateless **FastAPI + Pydantic firewall** and a **4-Layer Cheapest-First Engine**:",
            "",
            "1. **Layer A — Structured (0 Tokens):** JSON-LD, DOM metadata, deterministic true-cost math (`backend/true_cost.py`), and dark-pattern/prompt-injection scanning.",
            "2. **Layer B — Cached Replay (0 Tokens):** Local cross-tab workflow recipes (`extension/src/features/replay/`) replayed without LLM calls.",
            "3. **Layer C — Viewport DOM:** Compact visible interactive DOM extraction for Focus Mode form guidance and Gemini Flash comparison synthesis.",
            "4. **Layer D — Vision Fallback:** Reserved strictly for canvas/unlabeled controls.",
            "",
            "## Tech Stack",
            "",
            "| Layer | Technologies |",
            "| :--- | :--- |",
            "| **Chrome Extension (MV3)** | React 19, TypeScript, Vite 6 (multi-entry + IIFE content script), Tailwind CSS v4, Shadow DOM |",
            "| **Visual Whiteboard** | `@xyflow/react`, `lucide-react`, deterministic true-cost engine |",
            "| **Voice & Read-Aloud** | Web Speech API (`en-IN`, `hi-IN`, `ta-IN`) + ElevenLabs Multilingual v2 (`/api/tts` with browser fallback) |",
            "| **Stateless AI Backend** | Python, FastAPI, Pydantic v2, Google Gemini (`google-genai`), `httpx` |",
            "| **Developer Automation** | Zero-Vim `.githooks/` commit classifier + secret guard + GitHub Actions README sync |",
            "",
            "## Security & Privacy",
            "",
            "- **Reader / Actor Isolation:** Untrusted page text is stripped of hidden prompt injections (`display:none` quarantine) before reaching trusted UI or ranking logic.",
            "- **Zero-Leak Local Persona Vault:** College and Personal personas live strictly in `chrome.storage.local`; passwords, OTPs, and card fields are hard-locked for human hand-off.",
            "- **Just-in-Time Pre-Submit Safety Gate:** High-stakes clicks pause for confirmation and re-verify the live button label milliseconds before clicking, aborting immediately if the page mutated.",
            "- **Pre-Commit Secret Guard:** `.githooks/pre-commit` blocks accidental `.env` or API key commits locally.",
            "",
            "## Tailored Local Setup",
            "",
            "### 1. Load the Chrome Extension (`extension/`)",
            "```bash",
            "cd extension && npm install && npm run build",
            "```",
            "Open `chrome://extensions` → enable **Developer mode** → **Load unpacked** → select `extension/dist`.",
            "",
            "### 2. Run the Stateless FastAPI Backend (`backend/`, optional)",
            "```bash",
            "cd backend && pip install -r requirements.txt",
            "uvicorn main:app --reload --port 8000",
            "```",
            f"Exposes `/health`, `/api/compare/clarify`, `/api/compare/analyze`{', and `/api/tts`' if has_tts else ''}. Offline deterministic fallbacks stay active automatically.",
            "",
            "### 3. Activate Zero-Vim Intelligent Commit Hooks",
            "```bash",
            "python scripts/brownie/install_hooks.py",
            "```",
            "",
            signals["commit_changelog_md"],
            "",
        ]
    )
    return "\n".join(sections)


def main() -> int:
    repo_root = get_repo_root()
    readme_path = repo_root / "README.md"
    existing = read_safe(readme_path, 20000)
    manual_block = extract_manual_block(existing)

    tree = collect_repo_tree(repo_root)
    signals = detect_project_signals(repo_root, tree)
    api_key, model = resolve_gemini_config(repo_root)

    generated = generate_with_gemini(signals, api_key, model) if api_key else None
    source = f"Gemini ({model})" if generated else "Deterministic Repository Analyzer"
    if generated is None:
        generated = generate_fallback_readme(signals)

    if manual_block and MANUAL_START not in generated:
        generated = generated.rstrip() + "\n\n" + manual_block + "\n"

    if generated == existing:
        print(f"[README Generator] README.md is already up to date ({source}).")
        return 0

    readme_path.write_text(generated, encoding="utf-8")
    print(f"[README Generator] Updated README.md using {source}.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
