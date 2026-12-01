# Surfie — Zero-Trust Chrome MV3 Co-Pilot

> Built by **Team PandaPilot** (SSN College of Engineering • Team ID: `e17b46ca`) for **wHACKiest 2026 — Track 2: Beyond the Browser**.

**Detected Profile:** Chrome MV3 Extension • FastAPI AI Backend • Visual Comparison Whiteboard • Developer Workflow Automation

## What It Solves

Everyday web tasks—comparing confusing pricing tabs, filling repetitive college/scholarship portals, and repeating weekly LMS uploads—either drown users in clutter or force them to trust cloud AI browsers with their logged-in sessions and personal data. **Surfie** runs directly inside Chrome's Side Panel so users keep their browser, logins, and privacy.

## Architecture

Surfie combines a **Chrome Extension (Manifest V3)** with a stateless **FastAPI + Pydantic firewall** and a **4-Layer Cheapest-First Engine**:

1. **Layer A — Structured (0 Tokens):** JSON-LD, DOM metadata, deterministic true-cost math (`backend/true_cost.py`), and dark-pattern/prompt-injection scanning.
2. **Layer B — Cached Replay (0 Tokens):** Local cross-tab workflow recipes (`extension/src/features/replay/`) replayed without LLM calls.
3. **Layer C — Viewport DOM:** Compact visible interactive DOM extraction for Focus Mode form guidance and Gemini Flash comparison synthesis.
4. **Layer D — Vision Fallback:** Reserved strictly for canvas/unlabeled controls.

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Chrome Extension (MV3)** | React 19, TypeScript, Vite 6 (multi-entry + IIFE content script), Tailwind CSS v4, Shadow DOM |
| **Visual Whiteboard** | `@xyflow/react`, `lucide-react`, deterministic true-cost engine |
| **Voice & Read-Aloud** | Web Speech API (`en-IN`, `hi-IN`, `ta-IN`) + ElevenLabs Multilingual v2 (`/api/tts` with browser fallback) |
| **Stateless AI Backend** | Python, FastAPI, Pydantic v2, Google Gemini (`google-genai`), `httpx` |
| **Developer Automation** | Zero-Vim `.githooks/` commit classifier + secret guard + GitHub Actions README sync |

## Security & Privacy

- **Reader / Actor Isolation:** Untrusted page text is stripped of hidden prompt injections (`display:none` quarantine) before reaching trusted UI or ranking logic.
- **Zero-Leak Local Persona Vault:** College and Personal personas live strictly in `chrome.storage.local`; passwords, OTPs, and card fields are hard-locked for human hand-off.
- **Just-in-Time Pre-Submit Safety Gate:** High-stakes clicks pause for confirmation and re-verify the live button label milliseconds before clicking, aborting immediately if the page mutated.
- **Pre-Commit Secret Guard:** `.githooks/pre-commit` blocks accidental `.env` or API key commits locally.

## Tailored Local Setup

### 1. Load the Chrome Extension (`extension/`)
```bash
cd extension && npm install && npm run build
```
Open `chrome://extensions` → enable **Developer mode** → **Load unpacked** → select `extension/dist`.

### 2. Run the Stateless FastAPI Backend (`backend/`, optional)
```bash
cd backend && pip install -r requirements.txt
uvicorn main:app --reload --port 8000
```
Exposes `/health`, `/api/compare/clarify`, `/api/compare/analyze`. Offline deterministic fallbacks stay active automatically.

### 3. Activate Zero-Vim Intelligent Commit Hooks
```bash
python scripts/brownie/install_hooks.py
```

## Recent Progress (Live Commit Changelog)

### New Features (`whack`)
- `2cb378d` add conventional commit prefix mapping to readme generator
- `973d9ab` add stored user name, multilingual routing, and ElevenLabs status/TTS tester
- `4f07920` revamp home screen and add ElevenLabs EN/HI/TA/TE STT and TTS

### AI & ML (`brainwave`)
- `0c5e9f3` bump default gemini model version to 3.8 flash
- `854984b` improve AI handling in classify commit script and generate readme sc
- `6d204b1` implement AI logic in .githooks, .github (5 files)

### Bug Fixes (`unbreak`)
- `049404a` use free-tier premade ElevenLabs voice and auto-resolve on 402
- `debfca8` prioritize fast Gemini lite failover, Indian search URLs, and concrete product extraction

### Testing & Validation (`checkpoint`)
- `70b3c6e` add test case for zero setup fee calculations
- `a944b0c` add checks for demo test works well browney challenge
