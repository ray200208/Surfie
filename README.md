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
- `be4a859` add main, guard, and related files
- `b3697c1` add forms map, parking categorize, and Kannada voice backend routes
- `dc6466c` iframe navigation, trusted debugger clicks, file upload, and parameterized assignment replay
- `e615e8b` Google Classroom iframe upload, trustedClickViaDebugger, and quick-upload splice

### AI & ML (`brainwave`)
- `55e6e42` improve AI handling in gemini service
- `13333b6` improve AI handling in gemini service

### UI & UX Polish (`polish`)
- `dbdabce` refine icon128, icon16, and related files UI and usability
- `4a83416` refine compare panel, discovery panel, and related files UI and usab
- `22f8840` refine forms panel and focus panel UI and usability

### Bug Fixes (`unbreak`)
- `1771efd` fix issues in main, package lock, and related files
- `6410a6c` finalize merged schemas, navigate tests, and briefing handler

### Architecture & Tooling (`blueprint`)
- `9ead290` organize schemas, extension manifest, and related files
- `cdd89e5` organize compare types, messages, and related files
- `05868a6` organize types
- `8b43e75` organize types

### Testing & Validation (`checkpoint`)
- `e369d26` add checks for test security firewall, surf guard.test, and related
- `d4cf5ee` add checks for forms arena.test
