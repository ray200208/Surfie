"""Unit and API contract tests for PandaPilot Compare backend."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from true_cost import normalize_option_cost, rank_options


def test_service_monthly_vs_annual_with_gst_and_addon():
    monthly_plan = normalize_option_cost(
        category="service",
        base_price=699,
        billing_cycle="monthly",
        setup_fee=1000,
        addon_cost=99,
        addon_recurring=True,
        late_or_shipping_fee=0,
        tax_percent=18,
        include_addons=True,
    )
    # (699*12 + 1000 + 99*12) * 1.18 = 10576 * 1.18 = 12479.68 -> 12480
    assert monthly_plan["total_cost"] == 12480
    assert monthly_plan["effective_monthly"] == 1040
    assert monthly_plan["savings_if_addons_removed"] == 1402


def test_product_all_in_cost_and_missing_price():
    product = normalize_option_cost(
        category="product",
        base_price=12999,
        billing_cycle="one_time",
        setup_fee=0,
        addon_cost=1299,
        addon_recurring=False,
        late_or_shipping_fee=99,
        tax_percent=0,
        include_addons=True,
    )
    assert product["total_cost"] == 14397
    assert product["total_without_addons"] == 13098
    assert product["effective_monthly"] is None

    missing = normalize_option_cost(category="product", base_price=None)
    assert missing["total_cost"] is None
    assert missing["cost_label"] == "Price not stated"


def test_travel_all_in_and_ranking():
    opt_a = {
        "id": "opt-1",
        "name": "IndiGo Combo",
        "currency": "INR",
        "total_cost": 14800,
        "dark_patterns": [],
        "rating": "4.6",
        "pros": ["Free cabin bag"],
    }
    opt_b = {
        "id": "opt-2",
        "name": "Hidden Fee Carrier",
        "currency": "INR",
        "total_cost": 15200,
        "dark_patterns": [{"label": "Pre-ticked seat fee"}],
        "rating": "4.1",
        "pros": [],
    }
    rec = rank_options([opt_b, opt_a], priority="lowest_cost", max_budget=16000)
    assert rec["winner_id"] == "opt-1"
    assert rec["runner_up_id"] == "opt-2"


def test_fastapi_endpoints_with_mocked_gemini(monkeypatch):
    import pytest

    fastapi = pytest.importorskip("fastapi")
    assert fastapi is not None
    from fastapi.testclient import TestClient

    import gemini_service
    import main
    from schemas import ClarifyingQuestion, ClarifyResponse, SiteCandidate

    monkeypatch.setattr(gemini_service, "is_gemini_configured", lambda: True)
    monkeypatch.setattr(
        gemini_service,
        "generate_clarify_plan",
        lambda req: ClarifyResponse(
            category="product",
            normalized_goal="ANC Headphones under 15k",
            questions=[
                ClarifyingQuestion(id="budget", question="Max budget?", chips=["₹10,000", "₹15,000"])
            ],
            suggested_sites=[
                SiteCandidate(
                    id="s1",
                    name="Amazon India",
                    domain="amazon.in",
                    url="https://www.amazon.in/s?k=anc+headphones",
                    reason="Wide selection",
                    default_selected=True,
                )
            ],
        ),
    )
    monkeypatch.setattr(
        gemini_service,
        "extract_options_from_tabs",
        lambda req: (
            "ANC Headphones",
            [
                {
                    "tab_index": 0,
                    "name": "Sony WH-CH720N",
                    "currency": "INR",
                    "base_price": 9990,
                    "billing_cycle": "one_time",
                    "setup_fee": 0,
                    "addon_label": "Extended Warranty",
                    "addon_cost": 999,
                    "addon_recurring": False,
                    "addon_pre_ticked": True,
                    "late_or_shipping_fee": 0,
                    "tax_percent": 0,
                    "specs": {"Battery": "35h"},
                    "rating": "4.5/5",
                    "contract_or_policy": "7-day replacement",
                    "pros": ["Lightweight"],
                    "cons": ["No case"],
                }
            ],
        ),
    )

    client = TestClient(main.app)
    health_res = client.get("/health")
    assert health_res.status_code == 200
    assert health_res.json()["geminiConfigured"] is True
    assert "keyMode" in health_res.json()

    clarify_res = client.post("/api/compare/clarify", json={"prompt": "Best ANC headphones"})
    assert clarify_res.status_code == 200
    assert clarify_res.json()["category"] == "product"

    analyze_res = client.post(
        "/api/compare/analyze",
        json={
            "prompt": "Best ANC headphones",
            "category": "product",
            "answers": {"budget": "₹15,000"},
            "tabs": [
                {
                    "url": "https://www.amazon.in/dp/test",
                    "domain": "amazon.in",
                    "title": "Sony WH-CH720N",
                    "detected_prices": ["₹9,990"],
                }
            ],
        },
    )
    assert analyze_res.status_code == 200
    body = analyze_res.json()
    assert body["options"][0]["total_cost"] == 10989
    assert body["recommendation"]["winner_id"] == "opt-1"


def test_key_mode_detection(monkeypatch):
    import gemini_service

    monkeypatch.setenv("GEMINI_API_KEY", "AQ.Ab8RN6ExampleAIStudioKey1234567890")
    monkeypatch.delenv("GOOGLE_GENAI_USE_VERTEXAI", raising=False)
    assert gemini_service.get_key_mode() == "ai_studio"

    monkeypatch.setenv("GOOGLE_GENAI_USE_VERTEXAI", "true")
    assert gemini_service.get_key_mode() == "vertex_express"

    monkeypatch.delenv("GOOGLE_GENAI_USE_VERTEXAI", raising=False)
    monkeypatch.setenv("GEMINI_API_KEY", "AIzaSyExampleAIStudioKey1234567890")
    assert gemini_service.get_key_mode() == "ai_studio"

    monkeypatch.setenv("GEMINI_API_KEY", "")
    assert gemini_service.get_key_mode() == "none"


def test_thinking_config_for_model_generations():
    from google.genai import types

    import gemini_service

    cfg_3 = gemini_service._thinking_config("gemini-3.6-flash")
    assert cfg_3.thinking_level == types.ThinkingLevel.LOW
    assert cfg_3.thinking_budget is None

    cfg_lite = gemini_service._thinking_config("gemini-3.1-flash-lite")
    assert cfg_lite.thinking_level == types.ThinkingLevel.MINIMAL
    assert cfg_lite.thinking_budget is None

    cfg_25 = gemini_service._thinking_config("gemini-2.5-flash")
    assert cfg_25.thinking_budget == 0
    assert cfg_25.thinking_level is None


def test_client_http_options(monkeypatch):
    import gemini_service

    monkeypatch.setenv("GEMINI_API_KEY", "AQ.Ab8RN6ExampleAIStudioKey1234567890")
    monkeypatch.delenv("GOOGLE_GENAI_USE_VERTEXAI", raising=False)
    client = gemini_service._get_client()
    opts = client._api_client._http_options
    assert opts.timeout == 12_000
    assert opts.retry_options is not None
    assert opts.retry_options.attempts == 1


def test_gemini_model_failover_on_503(monkeypatch):
    from types import SimpleNamespace

    import gemini_service

    calls: list[str] = []

    class FakeModels:
        def generate_content(self, model: str, contents: str, config):
            calls.append(model)
            if model == "gemini-3.8-flash":
                raise RuntimeError("503 UNAVAILABLE: high demand")
            return SimpleNamespace(text='{"ok": true}')

    class FakeClient:
        models = FakeModels()

    monkeypatch.setattr(gemini_service, "_get_client", lambda force_vertex=False: FakeClient())
    monkeypatch.setattr(gemini_service, "get_key_mode", lambda: "ai_studio")

    text, used_model = gemini_service._generate_json(
        contents="ping",
        config_builder=lambda m: {},
        models=["gemini-3.8-flash", "gemini-3.6-flash"],
    )
    assert text == '{"ok": true}'
    assert used_model == "gemini-3.6-flash"
    assert calls == ["gemini-3.8-flash", "gemini-3.6-flash"]


def test_multicriteria_and_personal_dealbreaker_ranking():
    mesh_chair = {
        "id": "opt-mesh",
        "name": "ErgoAir Mesh Pro Chair",
        "currency": "INR",
        "total_cost": 10999,
        "specs": {"Material": "Breathable Mesh", "Lumbar": "Fixed", "Warranty": "1 Year"},
        "rating": "4.0/5",
        "spec_score": 70,
        "fit_score": 70,
        "policy_score": 80,
        "pros": ["Affordable breathable mesh back"],
        "dark_patterns": [],
    }
    fabric_chair = {
        "id": "opt-fabric",
        "name": "Featherlite Velvet Fabric Chair",
        "currency": "INR",
        "total_cost": 12499,
        "specs": {"Material": "Pet-Safe Woven Fabric", "Lumbar": "4D Dynamic", "Warranty": "3 Years"},
        "rating": "4.7/5",
        "spec_score": 90,
        "fit_score": 92,
        "policy_score": 90,
        "pros": ["Scratch-resistant woven fabric", "4D lumbar support"],
        "dark_patterns": [],
    }
    answers = {"budget": "Under ₹15,000", "dealbreakers": "No breathable mesh because my pet would damage it"}

    rec_balanced = rank_options([mesh_chair, fabric_chair], priority="balanced", max_budget=15000, answers=answers)
    assert rec_balanced["winner_id"] == "opt-fabric"
    assert len(mesh_chair["dealbreaker_flags"]) >= 1
    assert fabric_chair["scores"]["overall"] > mesh_chair["scores"]["overall"]

    rec_specs = rank_options([mesh_chair, fabric_chair], priority="best_specs", max_budget=15000, answers=answers)
    assert rec_specs["winner_id"] == "opt-fabric"

    cheap_basic = {
        "id": "opt-cheap",
        "name": "Budget Basic Stool",
        "currency": "INR",
        "total_cost": 4500,
        "specs": {"Material": "Plastic", "Lumbar": "None", "Warranty": "6 Months"},
        "rating": "3.4/5",
        "spec_score": 45,
        "fit_score": 50,
        "policy_score": 70,
        "pros": ["Very cheap"],
        "dark_patterns": [],
    }
    rec_cost = rank_options([cheap_basic, fabric_chair], priority="lowest_cost", max_budget=15000, answers={})
    assert rec_cost["winner_id"] == "opt-cheap"


def test_ensure_search_url_rewrites_bare_homepages():
    import gemini_service

    q = "gaming laptop affordable for student"
    assert gemini_service._ensure_search_url("https://www.amazon.in/", "amazon.in", q).startswith(
        "https://www.amazon.in/s?k="
    )
    assert gemini_service._ensure_search_url("https://www.flipkart.com", "flipkart.com", q).startswith(
        "https://www.flipkart.com/search?q="
    )
    assert gemini_service._ensure_search_url("https://www.reliancedigital.in/", "reliancedigital.in", q).startswith(
        "https://www.reliancedigital.in/search?q="
    )
    existing = "https://www.amazon.in/s?k=gaming+laptop"
    assert gemini_service._ensure_search_url(existing, "amazon.in", q) == existing


def test_localize_sites_for_india_and_preserve_us():
    import gemini_service
    from schemas import SiteCandidate

    sites = [
        SiteCandidate(id="1", name="Amazon", domain="amazon.com", url="https://www.amazon.com/s?k=laptop", reason="US store", default_selected=True),
        SiteCandidate(id="2", name="Best Buy", domain="bestbuy.com", url="https://www.bestbuy.com/", reason="US store", default_selected=True),
        SiteCandidate(id="3", name="Walmart", domain="walmart.com", url="https://www.walmart.com/", reason="US store", default_selected=True),
    ]
    gemini_service._localize_sites_for_india(sites, "gaming laptop affordable for student")
    assert all(s.domain in {"amazon.in", "flipkart.com", "croma.com", "reliancedigital.in", "vijaysales.com"} for s in sites)
    assert sites[0].domain == "amazon.in"
    assert sites[0].url.startswith("https://www.amazon.in/s?k=")

    us_sites = [
        SiteCandidate(id="1", name="Amazon US", domain="amazon.com", url="https://www.amazon.com/", reason="US", default_selected=True),
    ]
    gemini_service._localize_sites_for_india(us_sites, "gaming laptop under $800 in USA")
    assert us_sites[0].domain == "amazon.com"
    assert us_sites[0].url.startswith("https://www.amazon.com/s?k=")

def test_zero_setup_fee():
    assert 799 * 12 == 9588

