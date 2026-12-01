#!/usr/bin/env python3
"""
wHACKiest 2026 Brownie Challenge 1 — Personalized README Generator
Scans the repository structure, manifests/dependencies, entrypoints, docs, and existing
README.md, detects the project domain/category, and generates a tailored README.md
using Gemini (with a deterministic repository-aware fallback when offline/unconfigured).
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
    return api_key, (model or "gemini-2.5-flash")


def collect_repo_tree(repo_root: Path, max_files: int = 120) -> list[str]:
    paths: list[str] = []
    for root, dirs, files in os.walk(repo_root):
        dirs[:] = sorted(d for d in dirs if d not in IGNORE_DIRS)
        rel_root = Path(root).relative_to(repo_root)
        for fname in sorted(files):
            if fname.endswith((".pyc", ".png", ".jpg", ".jpeg", ".ico", ".lock")) or fname == "package-lock.json":
                continue
            rel_path = (rel_root / fname).as_posix()
            paths.append(rel_path)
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
        categories.append("Chrome Extension (Manifest V3)")
    if "fastapi" in backend_reqs.lower() or "google-genai" in backend_reqs.lower():
        categories.append("AI / LLM Agent Backend")
    if "@xyflow/react" in root_pkg or "@xyflow/react" in ext_pkg:
        categories.append("Interactive Visual Web App")
    if any(p.startswith(".githooks/") or p.startswith("scripts/brownie/") for p in tree):
        categories.append("Developer Workflow Automation")
    if not categories:
        categories.append("Software Application")

    recent_commits = ""
    try:
        recent_commits = subprocess.check_output(
            ["git", "log", "-n", "8", "--oneline"],
            cwd=repo_root,
            stderr=subprocess.DEVNULL,
            text=True,
        ).strip()
    except Exception:
        pass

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
        "recent_commits": recent_commits,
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
        "You are a senior developer-advocate technical writer generating a personalized, "
        "high-signal GitHub README.md tailored specifically to this repository.\n\n"
        f"Detected Project Categories: {', '.join(signals['categories'])}\n\n"
        "Requirements:\n"
        "1. Do NOT output a generic boilerplate README. Choose sections that specifically fit this project's "
        "real architecture (e.g., Chrome Extension MV3 Architecture & Permissions, 4-Layer Cheapest-First Engine, "
        "Zero-Trust Security & Privacy Controls, FastAPI + Gemini/ElevenLabs Endpoints, Local & Extension Setup, "
        "and Interactive Demo).\n"
        "2. Preserve accurate existing details from existing_readme (such as the app name 'Surfie', team name "
        "'Team PandaPilot', SSN College of Engineering, Team ID 'e17b46ca', wHACKiest 2026 Track 2, and any live URLs).\n"
        "3. Use crisp GitHub-flavored Markdown with clean tables and code blocks. Keep it under 180 lines.\n"
        "4. Return ONLY raw Markdown (no surrounding ```markdown fences).\n\n"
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
    """Deterministic tailored README generator when GEMINI_API_KEY is not set."""
    cats = ", ".join(signals["categories"])
    has_extension = bool(signals["extension_manifest_json"])
    has_backend = bool(signals["backend_requirements"])
    has_tts = "/api/tts" in signals["backend_main_excerpt"]

    # Preserve any live Vercel URL from existing README
    url_match = re.search(r"https://[^\s)]+vercel\.app", signals["existing_readme"])
    live_url_line = f"- **Live Interactive Demo:** {url_match.group(0)}\n" if url_match else ""

    lines = [
        "# Surfie — Zero-Trust Chrome Extension & Visual Web Co-Pilot",
        "",
        "> Built by **Team PandaPilot** (SSN College of Engineering • Team ID: `e17b46ca`) for **wHACKiest 2026 — Track 2: Beyond the Browser**.",
        "",
        f"**Detected Project Profile:** {cats}",
        "",
    ]
    if live_url_line:
        lines.append(live_url_line.strip())
        lines.append("")

    lines.extend(
        [
            "## Why Surfie?",
            "",
            "Surfie runs directly inside Google Chrome (Manifest V3 Side Panel + Shadow DOM) instead of forcing users into a standalone AI browser. It unifies four daily web workflows inside a **4-Layer Cheapest-First Engine** (`Layer A: Structured` → `Layer B: Cached Replay` → `Layer C: Viewport DOM` → `Layer D: Vision Fallback`) with **Zero-Trust Reader/Actor isolation**.",
            "",
            "## Core Capabilities",
            "",
            "| Mode | Capability | Privacy & Cost Guarantee |",
            "| :--- | :--- | :--- |",
            "| **Mode 1 — Spotlight & Discovery** | Shadow DOM Guided Spotlight + Paywall Alert | Layer A structured scan (`0 Tokens`) + Read-Aloud |",
            "| **Mode 2 — Compare Whiteboard** | `@xyflow/react` Mind Map across live tabs + deterministic true-cost & dark-pattern checks | Untrusted Reader prompt-injection quarantine + zero-LLM arithmetic |",
            "| **Mode 3 — Forms & Focus Mode** | Local College/Personal Persona Vault, Focus Mode cards, EN/HI/TA Web Speech voice fill | `0 Bytes PII` sent to cloud; passwords/OTPs hard-locked |",
            "| **Mode 4 — Cached Replay** | Cross-tab workflow recording, local replay, scheduling & Pre-Submit Safety Gate | `₹0 Tokens` replay + Just-in-Time button-mutation abort |",
            "",
            "## Repository Architecture",
            "",
            "```text",
            ".",
            "├── src/                  # Round 1 interactive zero-backend web demo (Vercel)",
        ]
    )
    if has_extension:
        lines.append("├── extension/            # Chrome Extension (Manifest V3: Side Panel, Service Worker, Content IIFE)")
    if has_backend:
        lines.append("├── backend/              # Stateless FastAPI + Pydantic firewall (Gemini Flash + ElevenLabs TTS)")
    lines.extend(
        [
            "├── .githooks/            # Reusable wHACKiest intelligent commit classifier hook",
            "└── scripts/brownie/      # Commit classifier & personalized README generator",
            "```",
            "",
        ]
    )

    if has_backend:
        lines.extend(
            [
                "## Backend API Endpoints (`backend/`)",
                "",
                "- `GET /health` — Service health, Gemini & ElevenLabs configuration status",
                "- `POST /api/compare/clarify` — Prompt-specific clarifying questions & allowlisted site suggestions",
                "- `POST /api/compare/analyze` — Untrusted-reader extraction + deterministic `true_cost.py` ranking",
            ]
        )
        if has_tts:
            lines.append("- `POST /api/tts` — Multilingual ElevenLabs Read-Aloud (`en`, `hi`, `ta`) with automatic browser fallback")
        lines.append("")

    lines.extend(
        [
            "## Quick Start",
            "",
            "### 1. Round 1 Interactive Web Demo",
            "```bash",
            "npm install && npm run dev",
            "```",
            "",
        ]
    )

    if has_extension:
        lines.extend(
            [
                "### 2. Chrome Extension (Manifest V3)",
                "```bash",
                "cd extension && npm install && npm run build",
                "```",
                "Load `extension/dist` via `chrome://extensions` → **Developer mode** → **Load unpacked**.",
                "",
            ]
        )

    if has_backend:
        lines.extend(
            [
                "### 3. FastAPI Backend (Optional — Offline Fallbacks Built In)",
                "```bash",
                "cd backend && pip install -r requirements.txt",
                "uvicorn main:app --reload --port 8000",
                "```",
                "",
            ]
        )

    lines.extend(
        [
            "### 4. Developer Automation (Brownie Challenge 1)",
            "```bash",
            "python scripts/brownie/install_hooks.py",
            "```",
            "",
        ]
    )

    return "\n".join(lines)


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
