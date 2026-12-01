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
import json
from schemas import (  # noqa: E402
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
                "language": "EN",
                "url": "https://example.com",
                "title": "Example Product",
                "sections": [
                    {
                        "selector": "nav.main-nav",
                        "tag": "nav",
                        "text": "Home Features Blog",
                    },
                    {
                        "selector": "section#pricing",
                        "tag": "section",
                        "text": "Pricing Plans — Compare monthly and annual pricing tiers",
                    },
                ],
                "links": [],
                "allow_crawl": False,
            },
        )
    assert resp.status_code == 200
    body = resp.json()
    assert len(body["matches"]) >= 1
    assert body["matches"][0]["selector"] == "section#pricing"


def test_explore_navigate_semantic_response_with_mocked_gemini() -> None:
    raw_gemini_json = json.dumps(
        {
            "summary": "Click Sign in to log into your account.",
            "answer_found_here": True,
            "matches": [
                {
                    "section_index": 0,
                    "reason": "Primary login action",
                    "snippet": "Sign in",
                    "kind": "action",
                }
            ],
            "links_to_inspect": [],
        }
    )

    with patch.object(gemini_service, "is_gemini_configured", return_value=True):
        with patch.object(gemini_service, "try_local_navigate", return_value=None):
            with patch.object(gemini_service, "_generate_json", return_value=(raw_gemini_json, "gemini-3.5-flash-lite")):
                resp = client.post(
                    "/api/explore/navigate",
                    json={
                        "query": "where can I authenticate",
                        "language": "EN",
                        "url": "https://portal.edu",
                        "title": "Portal",
                        "sections": [
                            {
                                "selector": "a#login-btn",
                                "tag": "a",
                                "text": "Sign in",
                                "interactive": True,
                            }
                        ],
                        "links": [],
                        "allow_crawl": False,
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
