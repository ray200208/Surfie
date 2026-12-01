"""Tests for Smart Navigate multi-page endpoint (/api/explore/navigate) and site_crawler."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


SAMPLE_SECTIONS = [
    {"selector": "#hero-title", "tag": "h1", "text": "Cloud Hosting Plans & Billing"},
    {
        "selector": "#refund-heading",
        "tag": "h2",
        "text": "Refund Policy and 30-Day Money Back Guarantee",
    },
    {
        "selector": "body > main > p:nth-of-type(1)",
        "tag": "p",
        "text": "You may request a full refund within 30 calendar days of purchase via billing settings.",
    },
    {
        "selector": "#cancel-btn",
        "tag": "button",
        "text": "Cancel Subscription",
        "interactive": True,
    },
    {
        "selector": "#student-discount",
        "tag": "p",
        "text": "Verified university students receive 50% off annual developer plans.",
    },
    {
        "selector": "#support-link",
        "tag": "a",
        "text": "Contact 24/7 Customer Support",
        "href": "https://example.com/support",
        "interactive": True,
    },
]

HOMEPAGE_LINKS_ONLY_SECTIONS = [
    {"selector": "#hero", "tag": "h1", "text": "Welcome to Acme Cloud"},
    {
        "selector": "#nav-refund",
        "tag": "a",
        "text": "Refund Policy",
        "href": "https://example.com/legal/refunds",
        "interactive": True,
    },
    {
        "selector": "#nav-pricing",
        "tag": "a",
        "text": "Pricing",
        "href": "https://example.com/pricing",
        "interactive": True,
    },
]

HOMEPAGE_LINKS = [
    {
        "selector": "#nav-refund",
        "text": "Refund Policy",
        "href": "https://example.com/legal/refunds",
        "area": "nav",
        "visible": True,
    },
    {
        "selector": "#nav-pricing",
        "text": "Pricing",
        "href": "https://example.com/pricing",
        "area": "nav",
        "visible": True,
    },
]


def test_navigate_layer_a_substantive_content_skips_gemini(monkeypatch):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    import gemini_service
    import main

    def fail_if_called(*args, **kwargs):
        raise AssertionError("Gemini should not be called for substantive Layer A matches")

    monkeypatch.setattr(gemini_service, "_generate_json", fail_if_called)

    client = TestClient(main.app)
    resp = client.post(
        "/api/explore/navigate",
        json={
            "query": "refund policy",
            "language": "EN",
            "url": "https://example.com/pricing",
            "title": "Pricing",
            "sections": SAMPLE_SECTIONS,
            "links": HOMEPAGE_LINKS,
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["execution_layer"] == "LAYER_A_STRUCTURED"
    assert data["pages_checked"] == 1
    assert 1 <= len(data["matches"]) <= 5
    assert data["matches"][0]["selector"] == "#refund-heading"


def test_navigate_link_only_homepage_crawls_linked_page_and_synthesizes(monkeypatch):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    import gemini_service
    import main
    import site_crawler

    monkeypatch.setenv("GEMINI_API_KEY", "test-gemini-key")

    call_count = 0

    def fake_generate_json(contents, config_builder, models=None):
        nonlocal call_count
        call_count += 1
        if call_count == 1:
            return (
                json.dumps(
                    {
                        "answer_found_here": False,
                        "summary": "Refund policy is linked from the top navigation.",
                        "matches": [
                            {
                                "section_index": 1,
                                "snippet": "Refund Policy",
                                "reason": "Navigation link to refund policy",
                                "kind": "link",
                            }
                        ],
                        "links_to_inspect": [0],
                    }
                ),
                "gemini-3.5-flash-lite",
            )
        return (
            json.dumps(
                {
                    "summary": "Acme Cloud offers a full refund within 14 days of billing.",
                    "linked_results": [
                        {
                            "page_index": 0,
                            "snippet": "Full refunds are issued within 14 days of initial payment.",
                            "reason": "Official 14-day refund rules on linked page",
                            "target_quote": "Full refunds are issued within 14 days",
                        }
                    ],
                }
            ),
            "gemini-3.5-flash-lite",
        )

    def fake_crawl_urls(urls, query, max_pages=3, timeout_s=4.5):
        return [
            site_crawler.CrawledPage(
                url=urls[0],
                final_url="https://example.com/legal/refunds",
                title="Acme Refund Policy",
                sections=[
                    {"tag": "h1", "text": "Refund Policy"},
                    {
                        "tag": "p",
                        "text": "Full refunds are issued within 14 days of initial payment.",
                    },
                ],
                links=[],
                blocked_or_spa=False,
                status_code=200,
            )
        ]

    monkeypatch.setattr(gemini_service, "_generate_json", fake_generate_json)
    monkeypatch.setattr(site_crawler, "crawl_urls", fake_crawl_urls)

    client = TestClient(main.app)
    resp = client.post(
        "/api/explore/navigate",
        json={
            "query": "refund policy",
            "language": "EN",
            "url": "https://example.com/",
            "title": "Acme Cloud Home",
            "sections": HOMEPAGE_LINKS_ONLY_SECTIONS,
            "links": HOMEPAGE_LINKS,
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    assert call_count == 2
    assert data["execution_layer"] == "LAYER_C_DOM"
    assert data["pages_checked"] >= 2
    assert len(data["linked_results"]) == 1
    linked = data["linked_results"][0]
    assert linked["url"] == "https://example.com/legal/refunds"
    assert linked["target_quote"] == "Full refunds are issued within 14 days"
    assert linked["source_selector"] == "#nav-refund"
    assert linked["needs_browser_visit"] is False


def test_navigate_blocked_or_spa_linked_page_sets_needs_browser_visit(monkeypatch):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    import gemini_service
    import main
    import site_crawler

    monkeypatch.setenv("GEMINI_API_KEY", "test-gemini-key")

    def fake_generate_json(contents, config_builder, models=None):
        return (
            json.dumps(
                {
                    "answer_found_here": False,
                    "summary": "Check the linked portal page.",
                    "matches": [],
                    "links_to_inspect": [0],
                }
            ),
            "gemini-3.5-flash-lite",
        )

    def fake_crawl_urls(urls, query, max_pages=3, timeout_s=4.5):
        return [
            site_crawler.CrawledPage(
                url=urls[0],
                final_url=urls[0],
                title="Protected Portal",
                sections=[],
                links=[],
                blocked_or_spa=True,
                status_code=403,
            )
        ]

    monkeypatch.setattr(gemini_service, "_generate_json", fake_generate_json)
    monkeypatch.setattr(site_crawler, "crawl_urls", fake_crawl_urls)
    monkeypatch.setattr(site_crawler, "search_same_site_via_serper", lambda *a, **kw: [])

    client = TestClient(main.app)
    resp = client.post(
        "/api/explore/navigate",
        json={
            "query": "where are my refund invoices?",
            "language": "EN",
            "url": "https://example.com/",
            "title": "Home",
            "sections": HOMEPAGE_LINKS_ONLY_SECTIONS,
            "links": HOMEPAGE_LINKS,
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["pages_checked"] == 2
    assert len(data["linked_results"]) == 1
    assert data["linked_results"][0]["needs_browser_visit"] is True
    assert data["linked_results"][0]["url"] == "https://example.com/legal/refunds"


def test_site_crawler_ssrf_and_binary_url_guards():
    import site_crawler

    assert site_crawler.is_safe_crawl_url("https://example.com/pricing") is True
    assert site_crawler.is_safe_crawl_url("http://docs.example.org/help") is True

    for unsafe in [
        "http://127.0.0.1:8000/admin",
        "http://localhost:3000/secret",
        "http://169.254.169.254/latest/meta-data/",
        "http://10.0.0.1/internal",
        "http://service.internal/api",
        "file:///etc/passwd",
        "javascript:alert(1)",
        "https://example.com/brochure.pdf",
        "https://example.com/logo.png",
    ]:
        assert site_crawler.is_safe_crawl_url(unsafe) is False


def test_navigate_non_english_normalizes_and_routes_to_layer_c(monkeypatch):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    import gemini_service
    import main

    monkeypatch.setenv("GEMINI_API_KEY", "test-gemini-key")

    captured_contents: list[str] = []

    def fake_generate_json(contents, config_builder, models=None):
        captured_contents.append(contents)
        return (
            json.dumps(
                {
                    "answer_found_here": True,
                    "summary": "பணத்தைத் திரும்பப் பெறும் கொள்கை இங்கே உள்ளது.",
                    "matches": [
                        {
                            "section_index": 1,
                            "snippet": "Refund Policy and 30-Day Money Back Guarantee",
                            "reason": "30-நாள் பணம் திரும்பப் பெறும் பிரிவு",
                            "kind": "content",
                        }
                    ],
                    "links_to_inspect": [],
                }
            ),
            "gemini-3.5-flash-lite",
        )

    monkeypatch.setattr(gemini_service, "_generate_json", fake_generate_json)

    client = TestClient(main.app)
    resp = client.post(
        "/api/explore/navigate",
        json={
            "query": "refund policy",
            "language": "ta",
            "url": "https://example.com/pricing",
            "title": "Pricing",
            "sections": SAMPLE_SECTIONS,
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["execution_layer"] == "LAYER_C_DOM"
    assert data["matches"][0]["selector"] == "#refund-heading"
    assert "Tamil (Tamil script)" in captured_contents[0]


def test_navigate_empty_sections_and_links_returns_clean_empty_response():
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    import main

    client = TestClient(main.app)
    resp = client.post(
        "/api/explore/navigate",
        json={
            "query": "where is pricing?",
            "language": "EN",
            "url": "https://example.com/empty",
            "title": "Empty Page",
            "sections": [],
            "links": [],
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["execution_layer"] == "LAYER_A_STRUCTURED"
    assert data["matches"] == []
    assert data["linked_results"] == []
    assert "no readable sections" in data["summary"].lower()


def test_navigate_gemini_failure_falls_back_to_local_sections_and_links(monkeypatch):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    import gemini_service
    import main

    monkeypatch.setenv("GEMINI_API_KEY", "test-gemini-key")

    def boom(*args, **kwargs):
        raise RuntimeError("Simulated Gemini timeout")

    monkeypatch.setattr(gemini_service, "_generate_json", boom)

    client = TestClient(main.app)
    resp = client.post(
        "/api/explore/navigate",
        json={
            "query": "explain refund policy and customer support",
            "language": "EN",
            "url": "https://example.com/",
            "title": "Home",
            "sections": SAMPLE_SECTIONS,
            "links": HOMEPAGE_LINKS,
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["execution_layer"] == "LAYER_A_STRUCTURED"
    assert len(data["matches"]) >= 1
    assert len(data["linked_results"]) >= 1
    assert data["linked_results"][0]["url"] == "https://example.com/legal/refunds"
    assert data["linked_results"][0]["needs_browser_visit"] is True
