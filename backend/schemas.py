"""Pydantic v2 schema firewall between untrusted webpage data and trusted UI."""

from __future__ import annotations

from typing import Literal
from pydantic import BaseModel, ConfigDict, Field, field_validator

CompareCategory = Literal["product", "service", "travel", "general"]
BillingCycle = Literal["one_time", "monthly", "quarterly", "annual"]
ComparePriority = Literal["balanced", "best_specs", "lowest_cost", "best_rated"]


class ScoreBreakdown(BaseModel):
    overall: int = 50
    value: int = 50
    specs: int = 50
    fit: int = 50
    trust: int = 80


class ClarifyingQuestion(BaseModel):
    id: str
    question: str
    chips: list[str] = Field(default_factory=list)
    placeholder: str = ""


class SiteCandidate(BaseModel):
    id: str
    name: str
    domain: str
    url: str
    reason: str
    default_selected: bool = False


class ClarifyRequest(BaseModel):
    prompt: str = Field(..., min_length=2, max_length=600)
    open_tab_titles: list[str] = Field(default_factory=list)


class ClarifyResponse(BaseModel):
    category: CompareCategory
    normalized_goal: str
    questions: list[ClarifyingQuestion]
    suggested_sites: list[SiteCandidate]
    powered_by: str = "FastAPI + Gemini Flash"


class DarkPatternInput(BaseModel):
    id: str
    kind: str
    label: str
    severity: Literal["amber", "crimson"] = "amber"
    selector: str = ""
    detail: str = ""


class TabSnapshotInput(BaseModel):
    tab_id: int | None = None
    url: str
    domain: str
    title: str
    json_ld_summary: str = ""
    visible_text: str = ""
    detected_prices: list[str] = Field(default_factory=list)
    dark_patterns: list[DarkPatternInput] = Field(default_factory=list)
    quarantined_injections: int = 0
    price_selector: str = ""


class DynamicWeights(BaseModel):
    value: float = 0.30
    specs: float = 0.30
    fit: float = 0.25
    trust: float = 0.15
    reason: str = ""


class ProductCandidate(BaseModel):
    id: str
    name: str
    brand: str = ""
    reason: str
    estimated_price: float | None = None
    currency: str = "INR"
    domain: str
    url: str
    fallback_urls: list[str] = Field(default_factory=list)
    default_selected: bool = False


class DiscoverRequest(BaseModel):
    prompt: str = Field(..., min_length=2, max_length=600)
    category: CompareCategory = "general"
    answers: dict[str, str] = Field(default_factory=dict)


class DiscoverResponse(BaseModel):
    normalized_goal: str
    products: list[ProductCandidate]
    weights: DynamicWeights
    min_budget: float | None = None
    max_budget: float | None = None
    search_provider: str = "Gemini Search Grounding"
    powered_by: str = "FastAPI + Gemini Flash"


class AnalyzeRequest(BaseModel):
    prompt: str = Field(..., min_length=2, max_length=600)
    category: CompareCategory = "general"
    answers: dict[str, str] = Field(default_factory=dict)
    tabs: list[TabSnapshotInput] = Field(..., min_length=1)
    dynamic_weights: DynamicWeights | None = None


class NormalizedOption(BaseModel):
    id: str
    tab_id: int | None = None
    name: str
    domain: str
    url: str
    category: CompareCategory
    currency: str = "INR"
    base_price: float | None = None
    billing_cycle: BillingCycle = "one_time"
    setup_fee: float = 0.0
    addon_label: str | None = None
    addon_cost: float = 0.0
    addon_recurring: bool = False
    addon_pre_ticked: bool = False
    late_or_shipping_fee: float = 0.0
    tax_percent: float = 0.0
    effective_monthly: int | None = None
    total_cost: int | None = None
    total_without_addons: int | None = None
    savings_if_addons_removed: int = 0
    specs: dict[str, str | None] = Field(default_factory=dict)
    rating: str | None = None
    contract_or_policy: str | None = None
    pros: list[str] = Field(default_factory=list)
    cons: list[str] = Field(default_factory=list)
    dark_patterns: list[DarkPatternInput] = Field(default_factory=list)
    source_selector: str = ""
    badge: str = "Candidate"
    scores: ScoreBreakdown = Field(default_factory=ScoreBreakdown)
    verdict_note: str = ""
    dealbreaker_flags: list[str] = Field(default_factory=list)


class RecommendedDecision(BaseModel):
    winner_id: str
    runner_up_id: str | None = None
    winner_name: str
    headline: str
    rationale: list[str]
    savings_summary: str


class AnalyzeResponse(BaseModel):
    category: CompareCategory
    normalized_goal: str
    options: list[NormalizedOption]
    recommendation: RecommendedDecision
    priority_used: ComparePriority = "balanced"
    criteria_keys: list[str] = Field(default_factory=list)
    dynamic_weights: DynamicWeights | None = None
    powered_by: str = "FastAPI + Gemini Flash"
    execution_layer: str = "LAYER_C_DOM"


class TtsRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=1200)
    language: Literal["en", "hi", "ta", "te", "kn"] | None = None


class SttRequest(BaseModel):
    audio_base64: str = Field(..., min_length=16)
    mime_type: str = Field(default="audio/webm", max_length=80)
    language: Literal["en", "hi", "ta", "te", "kn"] | None = None


class SttResponse(BaseModel):
    text: str
    language_code: str | None = None
    provider: str = "elevenlabs_scribe"


FormVaultKey = Literal["fullName", "email", "phone", "institution", "usn", "none"]
FormLanguageCode = Literal["EN", "HI", "TA", "TE", "KN"]


class FormFieldMetadataInput(BaseModel):
    id: str = Field(..., min_length=1, max_length=80)
    label: str = Field(default="", max_length=160)
    nearby_text: str = Field(default="", max_length=300)
    group_hint: str = Field(default="", max_length=120)
    kind: str = Field(default="text", max_length=40)
    input_type: str = Field(default="text", max_length=40)
    autocomplete: str = Field(default="", max_length=80)
    placeholder: str = Field(default="", max_length=160)
    options: list[str] = Field(default_factory=list, max_length=20)


class FormClassifyRequest(BaseModel):
    language: FormLanguageCode = "EN"
    page_title: str = Field(default="", max_length=160)
    fields: list[FormFieldMetadataInput] = Field(..., min_length=1, max_length=80)


class FormFieldClassification(BaseModel):
    id: str
    vault_key: FormVaultKey = "none"
    clean_label: str = Field(default="", max_length=120)
    group_title: str = Field(default="", max_length=60)
    question: str = Field(default="", max_length=180)
    confidence: float = Field(default=0.0, ge=0.0, le=1.0)


class FormClassifyResponse(BaseModel):
    results: list[FormFieldClassification]
    powered_by: str = "FastAPI + Gemini Flash"


class FormVoicePolishRequest(BaseModel):
    transcript: str = Field(..., min_length=1, max_length=1200)
    source_language: FormLanguageCode = "EN"
    field_label: str = Field(default="", max_length=160)
    field_type: str = Field(default="text", max_length=40)

    @field_validator("source_language", mode="before")
    @classmethod
    def _normalize_source_language(cls, v: object) -> str:
        if isinstance(v, str):
            upper = v.strip().upper()
            if upper in {"EN", "HI", "TA", "KN", "TE"}:
                return upper
        return "EN"


class FormVoicePolishResponse(BaseModel):
    english_literal: str
    professional: str
    concise: str
    detected_language: str = "en"
    powered_by: str = "FastAPI + Gemini Flash"


class PageSectionInput(BaseModel):
    selector: str = Field(..., min_length=1, max_length=500)
    tag: str = Field(default="p", max_length=24)
    text: str = Field(..., min_length=1, max_length=400)
    href: str = Field(default="", max_length=2000)
    interactive: bool = False


class PageLinkInput(BaseModel):
    selector: str = Field(default="", max_length=500)
    text: str = Field(default="", max_length=240)
    href: str = Field(..., min_length=1, max_length=2000)
    area: str = Field(default="main", max_length=24)
    visible: bool = True


class NavigateRequest(BaseModel):
    query: str = Field(..., min_length=1, max_length=400)
    language: FormLanguageCode = "EN"
    url: str = Field(default="", max_length=2000)
    title: str = Field(default="", max_length=300)
    sections: list[PageSectionInput] = Field(default_factory=list, max_length=200)
    links: list[PageLinkInput] = Field(default_factory=list, max_length=150)
    allow_crawl: bool = True
    visited_urls: list[str] = Field(default_factory=list, max_length=20)

    @field_validator("language", mode="before")
    @classmethod
    def _normalize_language(cls, v: object) -> str:
        if isinstance(v, str):
            upper = v.strip().upper()
            if upper in {"EN", "HI", "TA", "KN", "TE"}:
                return upper
        return "EN"


class NavigateMatch(BaseModel):
    selector: str
    snippet: str
    reason: str
    kind: Literal["content", "link", "action"] = "content"
    href: str | None = None


class LinkedPageResult(BaseModel):
    url: str
    title: str
    snippet: str
    reason: str
    target_quote: str = ""
    source_selector: str = ""
    needs_browser_visit: bool = False
    hop_path: list[str] = Field(default_factory=list)


class NavigateResponse(BaseModel):
    summary: str
    matches: list[NavigateMatch] = Field(default_factory=list)
    linked_results: list[LinkedPageResult] = Field(default_factory=list)
    pages_checked: int = 1
    execution_layer: str = "LAYER_C_DOM"
    powered_by: str = "FastAPI + Gemini Flash"


ParkingCategory = Literal[
    "Shopping & Gifts",
    "Watch & Listen",
    "Read & Research",
    "Code & Tools",
    "Ideas & Inspiration",
    "Tasks & Deadlines",
    "Misc",
]


class ParkingReminder(BaseModel):
    detected: bool = False
    dueIso: str | None = None
    label: str | None = None


class ParkingCategorizeRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    pageTitle: str = Field(default="", max_length=240)
    url: str = Field(default="", max_length=1200)
    mediaType: Literal["selection", "link", "image", "video", "audio", "page"] = "page"
    capturedContent: str = Field(default="", max_length=1200)
    contextTranscript: str = Field(default="", max_length=800)
    currentIsoDate: str = Field(default="", max_length=40)


class ParkingCategorizeResponse(BaseModel):
    category: ParkingCategory = "Misc"
    cleanTitle: str = Field(default="", max_length=140)
    tags: list[str] = Field(default_factory=list, max_length=3)
    reminder: ParkingReminder = Field(default_factory=ParkingReminder)
    powered_by: str = "FastAPI + Gemini Flash"
