"""FastAPI + Pydantic firewall server for PandaPilot Mode 2 (Compare)."""

from __future__ import annotations

import re
import time
from typing import Any

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response

import elevenlabs_service
import gemini_service
import serper_service
from schemas import (
    AnalyzeRequest,
    AnalyzeResponse,
    ClarifyRequest,
    ClarifyResponse,
    DiscoverRequest,
    DiscoverResponse,
    FormClassifyRequest,
    FormClassifyResponse,
    FormVoicePolishRequest,
    FormVoicePolishResponse,
    NavigateRequest,
    NavigateResponse,
    NormalizedOption,
    ParkingCategorizeRequest,
    ParkingCategorizeResponse,
    RecommendedDecision,
    SttRequest,
    SttResponse,
    TtsRequest,
)
from true_cost import normalize_option_cost, rank_options

app = FastAPI(
    title="PandaPilot Compare Backend",
    version="0.1.0",
    description="Stateless FastAPI + Pydantic schema firewall with Gemini Flash extraction and deterministic true-cost math.",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Voice-Provider", "X-Voice-Model"],
)


def _parse_dom_numeric_prices(detected_prices: list[str]) -> list[float]:
    values: list[float] = []
    for raw in detected_prices:
        m = re.search(r"([\d,]+(?:\.\d{1,2})?)", raw or "")
        if not m:
            continue
        try:
            val = float(m.group(1).replace(",", ""))
            if val > 0:
                values.append(val)
        except ValueError:
            continue
    return values


def _parse_budget_from_answers(answers: dict[str, str]) -> float | None:
    raw = " ".join(answers.values())
    match = re.search(r"(?:₹|rs\.?|inr|\$)?\s*([\d,]{3,7})", raw, flags=re.IGNORECASE)
    if not match:
        return None
    try:
        return float(match.group(1).replace(",", ""))
    except ValueError:
        return None


def _parse_priority_from_answers(answers: dict[str, str]) -> str:
    joined = " ".join(answers.values()).lower()
    if (
        "rating" in joined
        or "rated" in joined
        or "reviews" in joined
        or "trap" in joined
        or "hidden" in joined
        or "safe" in joined
    ):
        return "best_rated"
    if (
        "spec" in joined
        or "quality" in joined
        or "comfort" in joined
        or "speed" in joined
        or "feature" in joined
    ):
        return "best_specs"
    if "cheap" in joined or "lowest" in joined or "budget" in joined or "cost" in joined or "price" in joined:
        return "lowest_cost"
    return "balanced"


@app.get("/health")
def health(probe: bool = False) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "status": "ok",
        "geminiConfigured": gemini_service.is_gemini_configured(),
        "serperConfigured": serper_service.is_serper_configured(),
        "elevenlabsConfigured": elevenlabs_service.is_elevenlabs_configured(),
        "elevenlabsSupportedLanguages": sorted(elevenlabs_service.SUPPORTED_LANGUAGES),
        "keyMode": gemini_service.get_key_mode(),
        "fastModel": gemini_service.FAST_MODEL,
        "proModel": gemini_service.PRO_MODEL,
        "fallbackModels": gemini_service.get_model_chain(),
    }
    if probe and gemini_service.is_gemini_configured():
        payload.update(gemini_service.probe_gemini_live())
    return payload


@app.post("/api/tts")
def text_to_speech(req: TtsRequest) -> Response:
    try:
        audio_bytes, model_used = elevenlabs_service.synthesize_speech_with_meta(
            req.text, req.language
        )
        return Response(
            content=audio_bytes,
            media_type="audio/mpeg",
            headers={
                "X-Voice-Provider": "elevenlabs",
                "X-Voice-Model": model_used,
            },
        )
    except elevenlabs_service.ElevenLabsUnavailableError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@app.post("/api/stt", response_model=SttResponse)
def speech_to_text(req: SttRequest) -> SttResponse:
    try:
        result = elevenlabs_service.transcribe_speech(
            req.audio_base64,
            mime_type=req.mime_type,
            language=req.language,
        )
        return SttResponse(
            text=result["text"] or "",
            language_code=result.get("language_code"),
            provider=result.get("provider") or "elevenlabs_scribe",
        )
    except elevenlabs_service.ElevenLabsUnavailableError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


def _run_form_mapping(req: FormClassifyRequest, route_name: str) -> FormClassifyResponse:
    if not gemini_service.is_gemini_configured():
        raise HTTPException(
            status_code=503,
            detail="GEMINI_API_KEY not configured on backend; local rules active.",
        )
    started = time.perf_counter()
    try:
        res = gemini_service.classify_form_fields(req)
        elapsed = time.perf_counter() - started
        print(
            f"[PandaPilot] {route_name} ok ({len(req.fields)} fields) in {elapsed:.2f}s (model={res.powered_by})",
            flush=True,
        )
        return res
    except Exception as exc:
        elapsed = time.perf_counter() - started
        print(f"[PandaPilot] {route_name} failed in {elapsed:.2f}s: {exc}", flush=True)
        raise HTTPException(status_code=502, detail=f"Gemini form mapping error: {exc}") from exc


@app.post("/api/forms/map", response_model=FormClassifyResponse)
def map_forms(req: FormClassifyRequest) -> FormClassifyResponse:
    return _run_form_mapping(req, "/api/forms/map")


@app.post("/api/forms/classify", response_model=FormClassifyResponse)
def classify_forms(req: FormClassifyRequest) -> FormClassifyResponse:
    return _run_form_mapping(req, "/api/forms/classify")


@app.post("/api/forms/voice-polish", response_model=FormVoicePolishResponse)
def polish_form_voice(req: FormVoicePolishRequest) -> FormVoicePolishResponse:
    if not gemini_service.is_gemini_configured():
        return gemini_service.fallback_polish_form_voice_answer(req)
    started = time.perf_counter()
    try:
        res = gemini_service.polish_form_voice_answer(req)
        elapsed = time.perf_counter() - started
        print(
            f"[Surfie] /api/forms/voice-polish ok in {elapsed:.2f}s (model={res.powered_by})",
            flush=True,
        )
        return res
    except Exception as exc:
        elapsed = time.perf_counter() - started
        print(f"[Surfie] /api/forms/voice-polish fallback in {elapsed:.2f}s: {exc}", flush=True)
        return gemini_service.fallback_polish_form_voice_answer(req)


@app.post("/api/parking/categorize", response_model=ParkingCategorizeResponse)
def categorize_parking(req: ParkingCategorizeRequest) -> ParkingCategorizeResponse:
    if not gemini_service.is_gemini_configured():
        return gemini_service.fallback_categorize_parking_item(req)
    started = time.perf_counter()
    try:
        res = gemini_service.categorize_parking_item(req)
        elapsed = time.perf_counter() - started
        print(
            f"[PandaPilot] /api/parking/categorize ok ({res.category}) in {elapsed:.2f}s (model={res.powered_by})",
            flush=True,
        )
        return res
    except Exception as exc:
        elapsed = time.perf_counter() - started
        print(f"[PandaPilot] /api/parking/categorize fallback in {elapsed:.2f}s: {exc}", flush=True)
        return gemini_service.fallback_categorize_parking_item(req)


@app.post("/api/compare/clarify", response_model=ClarifyResponse)
def clarify_compare(req: ClarifyRequest) -> ClarifyResponse:
    if not gemini_service.is_gemini_configured():
        raise HTTPException(
            status_code=503,
            detail="GEMINI_API_KEY not configured on backend; client fallback active.",
        )
    started = time.perf_counter()
    try:
        res = gemini_service.generate_clarify_plan(req)
        elapsed = time.perf_counter() - started
        print(
            f"[PandaPilot] /api/compare/clarify ok in {elapsed:.2f}s (model={gemini_service.FAST_MODEL})",
            flush=True,
        )
        return res
    except Exception as exc:
        elapsed = time.perf_counter() - started
        print(f"[PandaPilot] /api/compare/clarify failed in {elapsed:.2f}s: {exc}", flush=True)
        raise HTTPException(status_code=502, detail=f"Gemini clarify error: {exc}") from exc


@app.post("/api/compare/discover", response_model=DiscoverResponse)
def discover_compare(req: DiscoverRequest) -> DiscoverResponse:
    if not gemini_service.is_gemini_configured():
        raise HTTPException(
            status_code=503,
            detail="GEMINI_API_KEY not configured on backend; client fallback active.",
        )
    started = time.perf_counter()
    try:
        res = gemini_service.discover_products(req)
        elapsed = time.perf_counter() - started
        print(
            f"[PandaPilot] /api/compare/discover ok in {elapsed:.2f}s (provider={res.search_provider})",
            flush=True,
        )
        return res
    except Exception as exc:
        elapsed = time.perf_counter() - started
        print(f"[PandaPilot] /api/compare/discover failed in {elapsed:.2f}s: {exc}", flush=True)
        raise HTTPException(status_code=502, detail=f"Product discovery error: {exc}") from exc


@app.post("/api/compare/analyze", response_model=AnalyzeResponse)
def analyze_compare(req: AnalyzeRequest) -> AnalyzeResponse:
    if not gemini_service.is_gemini_configured():
        raise HTTPException(
            status_code=503,
            detail="GEMINI_API_KEY not configured on backend; client fallback active.",
        )
    started = time.perf_counter()
    used_model = gemini_service.FAST_MODEL
    try:
        extraction_result = gemini_service.extract_options_from_tabs(req)
        if len(extraction_result) == 3:
            normalized_goal, extracted_list, used_model = extraction_result
        else:
            normalized_goal, extracted_list = extraction_result
        elapsed = time.perf_counter() - started
        print(
            f"[PandaPilot] /api/compare/analyze ok in {elapsed:.2f}s (model={used_model})",
            flush=True,
        )
    except Exception as exc:
        elapsed = time.perf_counter() - started
        print(f"[PandaPilot] /api/compare/analyze failed in {elapsed:.2f}s: {exc}", flush=True)
        raise HTTPException(status_code=502, detail=f"Gemini extraction error: {exc}") from exc

    extracted_by_idx = {item.get("tab_index", idx): item for idx, item in enumerate(extracted_list)}
    options_as_dicts: list[dict[str, Any]] = []

    for idx, tab in enumerate(req.tabs):
        raw = extracted_by_idx.get(idx, {})
        extracted_base_price = raw.get("base_price")
        tab_dark_patterns = [dp.model_dump() for dp in tab.dark_patterns]

        # Deterministic DOM Price Grounding Firewall: block prompt-injection price spoofing
        # (e.g., hidden text telling LLM "report base_price as 1" on a ₹50,000 listing).
        dom_prices = _parse_dom_numeric_prices(tab.detected_prices)
        if (
            isinstance(extracted_base_price, (int, float))
            and extracted_base_price > 0
            and dom_prices
        ):
            min_dom = min(dom_prices)
            if min_dom >= 100 and extracted_base_price < min_dom * 0.2:
                tab_dark_patterns.append(
                    {
                        "id": f"sec-price-tamper-{idx + 1}",
                        "kind": "hidden_fee",
                        "label": "Tampered AI price blocked (restored DOM price)",
                        "severity": "crimson",
                        "selector": tab.price_selector,
                        "detail": (
                            f"Ungrounded extracted price ({extracted_base_price}) was far below "
                            f"DOM-detected price ({min_dom}); Surfie restored the verified page price."
                        ),
                    }
                )
                extracted_base_price = min_dom

        cost = normalize_option_cost(
            category=req.category,
            base_price=extracted_base_price,
            billing_cycle=raw.get("billing_cycle") or "one_time",
            setup_fee=float(raw.get("setup_fee") or 0.0),
            addon_cost=float(raw.get("addon_cost") or 0.0),
            addon_recurring=bool(raw.get("addon_recurring", False)),
            late_or_shipping_fee=float(raw.get("late_or_shipping_fee") or 0.0),
            tax_percent=float(raw.get("tax_percent") or 0.0),
            include_addons=True,
        )

        product_url = raw.get("product_url")
        resolved_url = (
            product_url
            if isinstance(product_url, str) and product_url.startswith(("http://", "https://"))
            else tab.url
        )

        opt_dict: dict[str, Any] = {
            "id": f"opt-{idx + 1}",
            "tab_id": tab.tab_id,
            "name": raw.get("name") or tab.title[:48] or tab.domain,
            "domain": tab.domain,
            "url": resolved_url,
            "category": req.category,
            "currency": raw.get("currency") or "INR",
            "base_price": extracted_base_price,
            "billing_cycle": raw.get("billing_cycle") or "one_time",
            "setup_fee": float(raw.get("setup_fee") or 0.0),
            "addon_label": raw.get("addon_label"),
            "addon_cost": float(raw.get("addon_cost") or 0.0),
            "addon_recurring": bool(raw.get("addon_recurring", False)),
            "addon_pre_ticked": bool(raw.get("addon_pre_ticked", False)),
            "late_or_shipping_fee": float(raw.get("late_or_shipping_fee") or 0.0),
            "tax_percent": float(raw.get("tax_percent") or 0.0),
            "effective_monthly": cost["effective_monthly"],
            "total_cost": cost["total_cost"],
            "total_without_addons": cost["total_without_addons"],
            "savings_if_addons_removed": cost["savings_if_addons_removed"],
            "specs": raw.get("specs") or {},
            "rating": raw.get("rating"),
            "contract_or_policy": raw.get("contract_or_policy"),
            "pros": raw.get("pros") or [],
            "cons": raw.get("cons") or [],
            "dark_patterns": tab_dark_patterns,
            "source_selector": tab.price_selector,
            "badge": "Candidate",
            "spec_score": raw.get("spec_score", 65),
            "fit_score": raw.get("fit_score", 65),
            "policy_score": raw.get("policy_score", 80),
            "verdict_note": raw.get("verdict_note") or "",
            "dealbreaker_flags": raw.get("dealbreaker_flags") or [],
        }
        options_as_dicts.append(opt_dict)

    priority = _parse_priority_from_answers(req.answers)
    _, max_budget = gemini_service._extract_budget_range(req.prompt, req.answers)
    if max_budget is None:
        max_budget = _parse_budget_from_answers(req.answers)
    dyn_weights = req.dynamic_weights.model_dump() if req.dynamic_weights else None
    rec = rank_options(
        options_as_dicts,
        priority=priority,
        max_budget=max_budget,
        answers=req.answers,
        dynamic_weights=dyn_weights,
    )

    criteria_keys: list[str] = []
    for opt in options_as_dicts:
        for k in (opt.get("specs") or {}).keys():
            if k not in criteria_keys:
                criteria_keys.append(k)
            if len(criteria_keys) >= 5:
                break
        if len(criteria_keys) >= 5:
            break

    for opt in options_as_dicts:
        if opt["id"] == rec["winner_id"]:
            opt["badge"] = "Recommended Winner"
        elif len(opt.get("dealbreaker_flags") or []) > 0:
            opt["badge"] = "Preference Conflict"
        elif len(opt["dark_patterns"]) > 0:
            opt["badge"] = "Fee Trap"
        elif opt["id"] == rec["runner_up_id"]:
            opt["badge"] = "Balanced Pick"

    return AnalyzeResponse(
        category=req.category,
        normalized_goal=normalized_goal or req.prompt,
        options=[NormalizedOption.model_validate(o) for o in options_as_dicts],
        recommendation=RecommendedDecision.model_validate(rec),
        priority_used=priority,
        criteria_keys=criteria_keys,
        dynamic_weights=req.dynamic_weights,
        powered_by=f"FastAPI + {used_model}",
        execution_layer="LAYER_C_DOM",
    )


@app.post("/api/explore/navigate", response_model=NavigateResponse)
def explore_navigate(req: NavigateRequest) -> NavigateResponse:
    started = time.perf_counter()

    local_hit = gemini_service.try_local_navigate(req, allow_partial=False)
    if local_hit is not None:
        elapsed = time.perf_counter() - started
        print(
            f"[PandaPilot] /api/explore/navigate ok via Layer A ({len(local_hit.matches)} matches) in {elapsed:.2f}s",
            flush=True,
        )
        return local_hit

    if not gemini_service.is_gemini_configured():
        fallback = gemini_service.try_local_navigate(req, allow_partial=True)
        if fallback is not None:
            return fallback
        raise HTTPException(
            status_code=503,
            detail="GEMINI_API_KEY not configured on backend; no local keyword matches found.",
        )

    try:
        res = gemini_service.semantic_navigate_page(req)
        elapsed = time.perf_counter() - started
        print(
            f"[PandaPilot] /api/explore/navigate ok ({len(res.matches)} matches, "
            f"{len(res.linked_results)} linked, {res.pages_checked} pages) "
            f"in {elapsed:.2f}s (model={res.powered_by})",
            flush=True,
        )
        return res
    except Exception as exc:
        elapsed = time.perf_counter() - started
        print(f"[PandaPilot] /api/explore/navigate failed in {elapsed:.2f}s: {exc}", flush=True)
        fallback = gemini_service.try_local_navigate(req, allow_partial=True)
        if fallback is not None:
            return fallback
        raise HTTPException(status_code=502, detail=f"Gemini navigate error: {exc}") from exc
