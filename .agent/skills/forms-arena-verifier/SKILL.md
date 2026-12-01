---
name: forms-arena-verifier
description: 3-Agent Verification Arena for Surfie's Forms & Focus Mode (Agent A: Forms Architect, Agent B: Adversarial Form Tester, Agent C: Zero-PII Privacy Auditor). Run after upgrading Forms & Focus Mode or modifying form scanning, auto-fill, AI mapping, or voice code.
---

# Surfie Forms & Focus Mode — 3-Agent Verification Arena

Execute all 3 arena roles sequentially or in parallel (Agent B + Agent C via verification subagents + automated tests) whenever Forms & Focus Mode changes.

---

## Agent A — Forms Architect (Design & Capability Checklist)
Verify the architecture cleanly implements:
1. **Multi-Layered Semantic Signal Extraction (`extension/src/content/focusScan.ts`):**
   - Extracts `<label for>`, wrapping `<label>`, `aria-label`, `aria-labelledby`, `placeholder`, `autocomplete`, `name`, `id`, `type`, nearby heading/sibling text, and geometric wrapper fallback.
   - Ignores hashed/opaque IDs (e.g., `id="x8a92b"`, `:r0:`, `entry.12345678`, `[a-f0-9]{8,}`) when deriving human labels.
   - Detects dynamic DOM fields via `MutationObserver` (`focusObserver.ts`) and scans accessible Shadow DOMs and same-origin iframes.
2. **Full Widget & Grouping Support (`focusFill.ts`, `plan.ts`, `liveForm.ts`):**
   - Native `<input>` (text/email/tel/number/date), `<textarea>`, `<select>`, `<input type="checkbox">`, `<input type="radio">`, and custom ARIA `role="combobox"` / `role="listbox"` popups.
   - Framework-compatible filling via native prototype value setters (`HTMLInputElement`/`HTMLTextAreaElement`/`HTMLSelectElement`) + `focus`, `input`, `change`, `blur` events.
   - Grouped cards: Name parts (`First` / `Middle` / `Last`) and Address parts (`Street` / `City` / `District` / `State` / `PIN Code`) resolve cleanly without overwriting sibling parts.
3. **Confidence, Local Learning & Zero-Leak AI Fallback (`siteMemory.ts`, `aiClassifier.ts`, `backend/`):**
   - High confidence (`>= 0.80`): auto-fills from Persona Vault or locally learned custom fields (`chrome.storage.local`) with a 1-click **"Accept All"** quick-review bar.
   - Medium/Low confidence (`0.45 <= confidence < 0.80`): flags `needsUserAttention` in Side Panel so the user confirms with 1 click and saves the mapping locally (`surfie_forms_site_memory_v1`).
   - Brand-new non-sensitive user answers (e.g., GitHub URL, T-Shirt Size): offers local storage (`surfie_forms_custom_fields_v1`) so future forms auto-fill automatically.
   - Unknown blank field schemas can call `POST /api/forms/map` (Gemini `gemini-3.5-flash-lite` + fallback chain) with graceful offline fallback.
4. **Elderly-Friendly Focus Mode + Multilingual Voice:**
   - Clean consumer UI (zero `"demo"`, `"stub"`, `"dev"`, or debug strings).
   - Shadow DOM spotlighting (`focusSpotlight.ts`), `<ReadAloudButton />` (ElevenLabs `/api/tts` + Web Speech fallback), and `<VoiceButton />` (`EN` / `HI` / `TA` / `KN` / `TE`).

---

## Agent B — Adversarial Form Tester (Pass/Fail Matrix)
Verify via automated test fixtures (`extension/tests/formsArena.test.ts` + `backend/tests/test_forms_map.py`) and code audit that ALL of the following pass:
1. **Hashed IDs:** Fields with `id="x8a92b"`, `name="entry.987654321"`, or `:r3:` resolve human labels from `<label>` / `aria-label` / placeholder / nearby text, NEVER outputting the raw hash as a label.
2. **React/Framework Controlled Inputs:** Native prototype setter + `input` + `change` + `blur` events are dispatched and read back for `<input>`, `<textarea>`, and `<select>`.
3. **Custom ARIA Dropdowns:** `role="combobox"` / `role="listbox"` opens popup options when clicked, matches `[role="option"]` via `matchOptionByValueOrLabel`, clicks the match, and fires events.
4. **Checkboxes & Radio Groups:** Single/grouped checkboxes and radio buttons resolve synonymous values (including multilingual options) and preserve state cleanly.
5. **Dynamic Fields (`MutationObserver`):** `focusObserver.ts` emits incremental DOM delta snapshots merged without wiping existing user edits.
6. **Grouped Name & Address Cards:** `"Mithin Krishna PS"` splits accurately into `first: "Mithin"`, `middle: "Krishna"`, `last: "PS"` cleanly; `Pincode` / `PIN Code` is NOT mistakenly blocked as a security `PIN`.
7. **APAAR ID & Sensitive Fields:** Password, OTP, Security PIN, CVV/Card, Aadhaar, PAN, and APAAR/ABC/DigiLocker ID are all excluded from auto-fill and trigger the **"Need help finding your APAAR ID?"** helper card when APAAR/ABC/DigiLocker is detected.

---

## Agent C — Zero-PII Privacy Auditor (Non-Negotiable Gate)
FAIL the audit immediately if ANY violation exists in `extension/src/` or `backend/`:
1. **Zero Bytes PII Over Network:** Inspect `buildZeroPiiClassifyPayload()` and all `fetch(...)` calls in `extension/src/features/forms/` and `backend/main.py` (`POST /api/forms/map`, `POST /api/forms/classify`):
   - Only blank field schema metadata (`id`, `label`, `nearby_text`, `group_hint`, `kind`, `input_type`, `autocomplete`, `placeholder`, `options`) may leave the browser.
   - NO `value`, `fullName`, `email`, `phone`, `usn`, custom saved values, or sensitive field metadata may ever appear in outbound AI requests.
   - Placeholder/nearby-text values matching email, phone, 12-digit Aadhaar/APAAR, or 10-char PAN patterns are scrubbed before transmission.
2. **7 Hard-Locked Sensitive Categories:** Verify `fieldSafety.ts`, `plan.ts`, `focusScan.ts`, `focusFill.ts`, and `content/index.ts` NEVER auto-fill, record, replay, send to AI, or store in custom fields any of:
   - **Password / Passcode**
   - **OTP / Verification Code**
   - **Security PIN** (preserving postal `PIN Code` / `Pincode`)
   - **CVV / CVC / Credit or Debit Card / Expiry**
   - **Aadhaar / UIDAI**
   - **PAN Card / Permanent Account Number**
   - **APAAR ID / ABC ID / Academic Bank of Credits / DigiLocker ID**
3. **Custom Field Storage Safety (`siteMemory.ts`):** `saveCustomField()` rejects any sensitive label OR any value matching sensitive patterns (12-digit Aadhaar/APAAR, PAN `ABCDE1234F`, card numbers).

---

## Mandatory Verification Commands
Run all of these after edits and confirm **0 errors / all assertions passed**:
1. Forms Arena test suite (esbuild bundle + `node --test`)
2. `npm --prefix extension run build`
3. `python -m py_compile backend\main.py backend\schemas.py backend\gemini_service.py backend\elevenlabs_service.py`
4. `python -m pytest backend\tests\test_forms_map.py` (or `python -m unittest` if pytest unavailable)
