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


def test_serper_service_price_parsing_and_url_filtering(monkeypatch):
    import serper_service

    assert serper_service._parse_price("₹5,499.00") == 5499.0
    assert serper_service._parse_price("Rs. 4,999") == 4999.0
    assert serper_service._parse_price("$129.99") == 129.99
    assert serper_service._parse_price(None) is None

    monkeypatch.setenv("SERPER_API_KEY", "test-serper-key")

    class FakeResp:
        def raise_for_status(self):
            return None

        def json(self):
            return {
                "organic": [
                    {
                        "title": "Reddit thread on Wakefit Albus",
                        "link": "https://www.reddit.com/r/india/comments/abc/wakefit/",
                        "snippet": "Discussion",
                    },
                    {
                        "title": "Wakefit Albus on Flipkart",
                        "link": "https://www.flipkart.com/wakefit-albus/p/itm123",
                        "snippet": "Flipkart listing",
                    },
                    {
                        "title": "Wakefit Albus Office Chair on Amazon",
                        "link": "https://www.amazon.in/dp/B09XS7JWHH",
                        "snippet": "Buy Wakefit Albus for ₹5,499",
                    },
                ]
            }

    monkeypatch.setattr(serper_service.httpx, "post", lambda *a, **kw: FakeResp())
    resolved = serper_service.resolve_product_urls("Wakefit Albus Office Chair", max_budget=6000, gl="in")
    assert resolved["primary_url"] == "https://www.amazon.in/dp/B09XS7JWHH"
    assert resolved["domain"] == "amazon.in"
    assert "https://www.flipkart.com/wakefit-albus/p/itm123" in resolved["fallback_urls"]
    assert not any("reddit.com" in u for u in resolved["fallback_urls"])


def test_discover_endpoint_with_mocked_serper_and_gemini(monkeypatch):
    import json
    from fastapi.testclient import TestClient
    import gemini_service
    import main
    import serper_service

    monkeypatch.setenv("GEMINI_API_KEY", "AIzaTestKey123456")
    monkeypatch.setenv("SERPER_API_KEY", "test-serper-key")

    monkeypatch.setattr(
        serper_service,
        "discover_shopping_candidates",
        lambda query, max_budget=None, gl="in", **kwargs: [
            {"title": "Wakefit Albus Chair", "price": 5499.0, "price_text": "₹5,499", "merchant": "Amazon", "link": "https://www.amazon.in/dp/B01", "rating": 4.4, "rating_count": 320},
            {"title": "Green Soul Vienna Chair", "price": 5799.0, "price_text": "₹5,799", "merchant": "Wakefit", "link": "https://www.greensoul.online/p/vienna", "rating": 4.5, "rating_count": 210},
            {"title": "Cellbell Desire C104", "price": 4699.0, "price_text": "₹4,699", "merchant": "Amazon", "link": "https://www.amazon.in/dp/B03", "rating": 4.2, "rating_count": 500},
        ],
    )
    monkeypatch.setattr(
        serper_service,
        "resolve_product_urls",
        lambda name, max_budget=None, gl="in", category="product", **kwargs: {
            "primary_url": f"https://www.amazon.in/dp/{name[:4].upper()}123456",
            "fallback_urls": [f"https://www.croma.com/p/{name[:4].lower()}"],
            "domain": "amazon.in",
            "snippet": name,
        },
    )

    fake_json = json.dumps(
        {
            "normalized_goal": "Non-mesh office chair under ₹6,000",
            "weights": {"value": 0.45, "specs": 0.2, "fit": 0.25, "trust": 0.1, "reason": "Prioritizing strict ₹6,000 budget & non-mesh material."},
            "products": [
                {"id": "p1", "name": "Wakefit Albus Chair", "brand": "Wakefit", "reason": "Leatherette under ₹6k", "estimated_price": 5499, "currency": "INR", "default_selected": True},
                {"id": "p2", "name": "Green Soul Vienna Chair", "brand": "Green Soul", "reason": "Padded seat", "estimated_price": 5799, "currency": "INR", "default_selected": True},
                {"id": "p3", "name": "Cellbell Desire C104", "brand": "Cellbell", "reason": "Budget fabric option", "estimated_price": 4699, "currency": "INR", "default_selected": True},
                {"id": "p4", "name": "Da URBAN Merlion", "brand": "Da URBAN", "reason": "Cushioned back", "estimated_price": 5299, "currency": "INR", "default_selected": False},
                {"id": "p5", "name": "INNOWIN Jazz", "brand": "INNOWIN", "reason": "Solid cushion", "estimated_price": 5899, "currency": "INR", "default_selected": False},
            ],
        }
    )
    monkeypatch.setattr(gemini_service, "_generate_json", lambda *a, **kw: (fake_json, "gemini-test"))

    client = TestClient(main.app)
    resp = client.post(
        "/api/compare/discover",
        json={
            "prompt": "office chair under 6000 no mesh",
            "category": "product",
            "answers": {"budget": "Under ₹6,000", "dealbreakers": "no mesh"},
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    assert len(data["products"]) == 5
    assert data["max_budget"] == 6000.0
    assert data["search_provider"] == "Serper + Gemini"
    assert abs(sum(data["weights"][k] for k in ("value", "specs", "fit", "trust")) - 1.0) < 0.02
    assert data["products"][0]["url"].startswith("https://www.amazon.in/dp/")
    assert len(data["products"][0]["fallback_urls"]) == 1


def test_rank_options_honors_custom_dynamic_weights():
    cheap_low_spec = {
        "id": "opt-cheap",
        "name": "Budget Basic Chair",
        "currency": "INR",
        "total_cost": 4000,
        "specs": {"Material": "Fabric"},
        "rating": "3.8/5",
        "spec_score": 45,
        "fit_score": 55,
        "policy_score": 70,
        "dark_patterns": [],
    }
    pricey_high_spec = {
        "id": "opt-pro",
        "name": "Pro Ergo Chair",
        "currency": "INR",
        "total_cost": 12000,
        "specs": {"Material": "Fabric", "Lumbar": "4D", "Warranty": "3 Years"},
        "rating": "4.8/5",
        "spec_score": 95,
        "fit_score": 90,
        "policy_score": 90,
        "dark_patterns": [],
    }

    budget_weights = {"value": 0.85, "specs": 0.05, "fit": 0.05, "trust": 0.05, "reason": "Strict budget priority"}
    rec_budget = rank_options([cheap_low_spec, pricey_high_spec], priority="balanced", dynamic_weights=budget_weights)
    assert rec_budget["winner_id"] == "opt-cheap"
    assert rec_budget["rationale"][0] == "Strict budget priority"

    spec_weights = {"value": 0.05, "specs": 0.70, "fit": 0.15, "trust": 0.10, "reason": "Heavy spec priority"}
    rec_spec = rank_options([cheap_low_spec, pricey_high_spec], priority="balanced", dynamic_weights=spec_weights)
    assert rec_spec["winner_id"] == "opt-pro"


def test_budget_range_parsing_k_and_lakh():
    import gemini_service

    assert gemini_service._extract_budget_range("grey gaming laptop in 60-80k range", {}) == (60000.0, 80000.0)
    assert gemini_service._extract_budget_range("gaming laptop under 1.2 lakh", {}) == (None, 120000.0)
    assert gemini_service._extract_budget_range("gaming laptop 1-1.5 lakh", {}) == (100000.0, 150000.0)


def test_serper_strict_range_filtering_and_price_penalized_urls(monkeypatch):
    import serper_service

    monkeypatch.setattr(
        serper_service,
        "search_shopping",
        lambda q, gl="in", num=20: [
            {"title": "Budget Office Laptop", "price": 42000.0, "price_text": "₹42,000", "merchant": "Amazon", "link": "https://www.amazon.in/dp/B1", "rating": 4.0, "rating_count": 10},
            {"title": "ASUS TUF A15 Grey RTX 3050", "price": 68990.0, "price_text": "₹68,990", "merchant": "Amazon", "link": "https://www.amazon.in/dp/B2", "rating": 4.5, "rating_count": 200},
            {"title": "Lenovo LOQ Grey RTX 4050", "price": 76990.0, "price_text": "₹76,990", "merchant": "Croma", "link": "https://www.croma.com/p/loq", "rating": 4.6, "rating_count": 90},
            {"title": "ROG Strix Flagship", "price": 129990.0, "price_text": "₹1,29,990", "merchant": "Amazon", "link": "https://www.amazon.in/dp/B4", "rating": 4.8, "rating_count": 50},
        ],
    )
    cands = serper_service.discover_shopping_candidates(
        "grey gaming laptop in 60-80k range",
        min_budget=60000.0,
        max_budget=80000.0,
        gl="in",
    )
    titles = [c["title"] for c in cands]
    assert "ASUS TUF A15 Grey RTX 3050" in titles
    assert "Lenovo LOQ Grey RTX 4050" in titles
    assert "Budget Office Laptop" not in titles
    assert "ROG Strix Flagship" not in titles

    monkeypatch.setenv("SERPER_API_KEY", "test-serper-key")

    class FakeResp:
        def raise_for_status(self):
            return None

        def json(self):
            return {
                "organic": [
                    {
                        "title": "HP Victus i7 RTX 4060",
                        "link": "https://www.amazon.in/dp/B0FLAGSHIP",
                        "snippet": "Buy HP Victus for ₹1,19,990 with 16GB RAM",
                    },
                    {
                        "title": "HP Victus Ryzen 5 RTX 3050",
                        "link": "https://www.croma.com/p/victus-68k",
                        "snippet": "HP Victus Gaming Laptop ₹68,990",
                    },
                ]
            }

    monkeypatch.setattr(serper_service.httpx, "post", lambda *a, **kw: FakeResp())
    resolved = serper_service.resolve_product_urls(
        "HP Victus",
        min_budget=60000.0,
        max_budget=80000.0,
        estimated_price=68990.0,
        gl="in",
    )
    assert resolved["primary_url"] == "https://www.croma.com/p/victus-68k"

    pref = serper_service.resolve_product_urls(
        "HP Victus",
        min_budget=60000.0,
        max_budget=80000.0,
        preferred_url="https://www.amazon.in/dp/B0EXACTSKU",
        gl="in",
    )
    assert pref["primary_url"] == "https://www.amazon.in/dp/B0EXACTSKU"
    assert "https://www.croma.com/p/victus-68k" in pref["fallback_urls"]
