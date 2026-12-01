# Surfie — Zero-Trust Chrome Extension & Visual Web Co-Pilot

> Built by **Team PandaPilot** (SSN College of Engineering • Team ID: `e17b46ca`) for **wHACKiest 2026 — Track 2: Beyond the Browser**.

**Detected Project Profile:** Chrome Extension (Manifest V3), AI / LLM Agent Backend, Interactive Visual Web App, Developer Workflow Automation

## Why Surfie?

Surfie runs directly inside Google Chrome (Manifest V3 Side Panel + Shadow DOM) instead of forcing users into a standalone AI browser. It unifies four daily web workflows inside a **4-Layer Cheapest-First Engine** (`Layer A: Structured` → `Layer B: Cached Replay` → `Layer C: Viewport DOM` → `Layer D: Vision Fallback`) with **Zero-Trust Reader/Actor isolation**.

## Core Capabilities

| Mode | Capability | Privacy & Cost Guarantee |
| :--- | :--- | :--- |
| **Mode 1 — Spotlight & Discovery** | Shadow DOM Guided Spotlight + Paywall Alert | Layer A structured scan (`0 Tokens`) + Read-Aloud |
| **Mode 2 — Compare Whiteboard** | `@xyflow/react` Mind Map across live tabs + deterministic true-cost & dark-pattern checks | Untrusted Reader prompt-injection quarantine + zero-LLM arithmetic |
| **Mode 3 — Forms & Focus Mode** | Local College/Personal Persona Vault, Focus Mode cards, EN/HI/TA Web Speech voice fill | `0 Bytes PII` sent to cloud; passwords/OTPs hard-locked |
| **Mode 4 — Cached Replay** | Cross-tab workflow recording, local replay, scheduling & Pre-Submit Safety Gate | `₹0 Tokens` replay + Just-in-Time button-mutation abort |

## Repository Architecture

```text
.
├── src/                  # Round 1 interactive zero-backend web demo (Vercel)
├── extension/            # Chrome Extension (Manifest V3: Side Panel, Service Worker, Content IIFE)
├── backend/              # Stateless FastAPI + Pydantic firewall (Gemini Flash + ElevenLabs TTS)
├── .githooks/            # Reusable wHACKiest intelligent commit classifier hook
└── scripts/brownie/      # Commit classifier & personalized README generator
```

## Backend API Endpoints (`backend/`)

- `GET /health` — Service health, Gemini & ElevenLabs configuration status
- `POST /api/compare/clarify` — Prompt-specific clarifying questions & allowlisted site suggestions
- `POST /api/compare/analyze` — Untrusted-reader extraction + deterministic `true_cost.py` ranking
- `POST /api/tts` — Multilingual ElevenLabs Read-Aloud (`en`, `hi`, `ta`) with automatic browser fallback

## Quick Start

### 1. Round 1 Interactive Web Demo
```bash
npm install && npm run dev
```

### 2. Chrome Extension (Manifest V3)
```bash
cd extension && npm install && npm run build
```
Load `extension/dist` via `chrome://extensions` → **Developer mode** → **Load unpacked**.

### 3. FastAPI Backend (Optional — Offline Fallbacks Built In)
```bash
cd backend && pip install -r requirements.txt
uvicorn main:app --reload --port 8000
```

### 4. Developer Automation (Brownie Challenge 1)
```bash
python scripts/brownie/install_hooks.py
```
