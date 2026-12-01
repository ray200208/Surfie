"""Tests for Smart Navigate (/api/explore/navigate) and Idea Parking Lot (/api/parking/categorize)."""

from __future__ import annotations

import os
import sys
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import gemini_service  # noqa: E402
import main  # noqa: E402
from schemas import (  # noqa: E402
    ExploreNavigateMatch,
    ExploreNavigateResponse,
    ParkingCategorizeResponse,
    ParkingReminder,
)

client = TestClient(main.app)


def test_explore_navigate_offline_fallback_ranks_matching_sections() -> None:
    with patch.dict(os.environ, {"GEMINI_API_KEY": ""}, clear=False):
        resp = client.post(
            "/api/explore/navigate",
            json={
                "query": "pricing plans",
                "url": "https://example.com",
                "pageTitle": "Example Product",
                "sections": [
                    {
                        "id": "sec-1",
                        "tag": "nav",
                        "label": "Main Menu",
                        "snippet": "Home Features Blog",
                        "selector": "nav.main-nav",
                        "isInViewport": True,
                    },
                    {
                        "id": "sec-2",
                        "tag": "section",
                        "label": "Pricing & Plans",
                        "snippet": "Compare monthly and annual pricing tiers",
                        "selector": "section#pricing",
                        "isInViewport": False,
                    },
                ],
            },
        )
    assert resp.status_code == 200
    body = resp.json()
    assert len(body["matches"]) >= 1
    assert body["matches"][0]["selector"] == "section#pricing"


def test_explore_navigate_filters_invented_selectors_from_gemini() -> None:
    raw_gemini_json = ExploreNavigateResponse(
        matches=[
            ExploreNavigateMatch(
                selector="section#invented",
                label="Fake",
                reason="Hallucinated",
                confidence=0.99,
            ),
            ExploreNavigateMatch(
                selector="a#login-btn",
                label="Sign in",
                reason="Primary login action",
                confidence=0.91,
            ),
        ]
    ).model_dump_json()

    with patch.object(gemini_service, "is_gemini_configured", return_value=True):
        with patch.object(gemini_service, "_generate_json", return_value=(raw_gemini_json, "gemini-3.5-flash-lite")):
            resp = client.post(
                "/api/explore/navigate",
                json={
                    "query": "sign in",
                    "url": "https://portal.edu",
                    "pageTitle": "Portal",
                    "sections": [
                        {
                            "id": "sec-1",
                            "tag": "a",
                            "label": "Sign in",
                            "snippet": "Student sign in",
                            "selector": "a#login-btn",
                            "isInViewport": True,
                        }
                    ],
                },
            )
    assert resp.status_code == 200
    matches = resp.json()["matches"]
    assert len(matches) == 1
    assert matches[0]["selector"] == "a#login-btn"


def test_parking_categorize_offline_fallback_detects_category_and_reminder() -> None:
    with patch.dict(os.environ, {"GEMINI_API_KEY": ""}, clear=False):
        resp = client.post(
            "/api/parking/categorize",
            json={
                "pageTitle": "Yamaha F280 Acoustic Guitar",
                "url": "https://www.amazon.in/dp/B012345",
                "mediaType": "link",
                "capturedContent": "Yamaha F280 Acoustic Guitar",
                "contextTranscript": "Get guitar for Jason before Jan 15",
                "currentIsoDate": "2026-12-02",
            },
        )
    assert resp.status_code == 200
    body = resp.json()
    assert body["category"] == "Shopping & Gifts"
    assert body["reminder"]["detected"] is True
    assert body["reminder"]["dueIso"] == "2027-01-15"
    assert len(body["tags"]) <= 3


def test_parking_categorize_pydantic_limits_tags_and_preserves_video_category() -> None:
    mocked_json = ParkingCategorizeResponse(
        category="Watch & Listen",
        cleanTitle="React Hooks Deep Dive",
        tags=["react", "hooks", "frontend"],
        reminder=ParkingReminder(detected=False, dueIso=None, label=None),
    ).model_dump_json()

    with patch.object(gemini_service, "is_gemini_configured", return_value=True):
        with patch.object(gemini_service, "_generate_json", return_value=(mocked_json, "gemini-3.5-flash-lite")):
            resp = client.post(
                "/api/parking/categorize",
                json={
                    "pageTitle": "React Hooks - YouTube",
                    "url": "https://www.youtube.com/watch?v=abc123",
                    "mediaType": "video",
                    "capturedContent": "React Hooks",
                    "contextTranscript": "Watch this later",
                    "currentIsoDate": "2026-12-02",
                },
            )
    assert resp.status_code == 200
    body = resp.json()
    assert body["category"] == "Watch & Listen"
    assert len(body["tags"]) <= 3
