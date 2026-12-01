"""Tests for ElevenLabs multilingual TTS and STT endpoints (EN, HI, TA, TE)."""

from __future__ import annotations

import base64
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


def test_tts_all_supported_languages_and_telugu_model(monkeypatch):
    fastapi = pytest.importorskip("fastapi")
    assert fastapi is not None
    from fastapi.testclient import TestClient

    import elevenlabs_service
    import main

    seen_calls: list[dict] = []

    class FakeResponse:
        status_code = 200
        content = b"ID3-fake-mp3-bytes"
        text = ""

    class FakeClient:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def post(self, url, headers=None, json=None, **kwargs):
            seen_calls.append({"url": url, "json": json})
            return FakeResponse()

    monkeypatch.setenv("ELEVENLABS_API_KEY", "test-elevenlabs-key")
    monkeypatch.delenv("ELEVENLABS_TTS_MODEL", raising=False)
    monkeypatch.setattr(elevenlabs_service.httpx, "Client", FakeClient)

    client = TestClient(main.app)

    expected_models = {
        "en": "eleven_multilingual_v2",
        "hi": "eleven_multilingual_v2",
        "ta": "eleven_multilingual_v2",
        "te": "eleven_v3",
    }
    for lang in ("en", "hi", "ta", "te"):
        resp = client.post("/api/tts", json={"text": "Hello Surfie", "language": lang})
        assert resp.status_code == 200
        assert resp.headers["content-type"].startswith("audio/mpeg")
        assert resp.headers["x-voice-provider"] == "elevenlabs"
        assert resp.headers["x-voice-model"] == expected_models[lang]
        assert resp.content == b"ID3-fake-mp3-bytes"

    assert len(seen_calls) == 4
    # English/Hindi/Tamil default to eleven_multilingual_v2; Telugu routes to eleven_v3
    assert seen_calls[0]["json"]["model_id"] == "eleven_multilingual_v2"
    assert seen_calls[3]["json"]["model_id"] == "eleven_v3"


def test_tts_unconfigured_returns_503(monkeypatch):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient
    import main

    monkeypatch.delenv("ELEVENLABS_API_KEY", raising=False)
    client = TestClient(main.app)

    resp = client.post("/api/tts", json={"text": "Test audio", "language": "te"})
    assert resp.status_code == 503


def test_stt_all_supported_languages_and_fallbacks(monkeypatch):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    import elevenlabs_service
    import main

    seen_stt_calls: list[dict] = []

    class FakeResponse:
        status_code = 200
        text = '{"text": "Compare laptops", "language_code": "te"}'

        def json(self):
            return {"text": "Compare laptops", "language_code": self._lang}

        def __init__(self, lang: str = "en"):
            self._lang = lang

    class FakeClient:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def post(self, url, headers=None, files=None, data=None, **kwargs):
            seen_stt_calls.append({"url": url, "data": data, "files": files})
            return FakeResponse(lang=data.get("language_code") or "en")

    monkeypatch.setenv("ELEVENLABS_API_KEY", "test-elevenlabs-key")
    monkeypatch.delenv("ELEVENLABS_STT_MODEL", raising=False)
    monkeypatch.setattr(elevenlabs_service.httpx, "Client", FakeClient)

    client = TestClient(main.app)
    sample_b64 = base64.b64encode(b"RIFF0000WAVEfmt-sample-audio-payload").decode("ascii")

    for lang in ("en", "hi", "ta", "te"):
        resp = client.post(
            "/api/stt",
            json={
                "audio_base64": f"data:audio/webm;base64,{sample_b64}",
                "mime_type": "audio/webm;codecs=opus",
                "language": lang,
            },
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["text"] == "Compare laptops"
        assert body["language_code"] == lang
        assert body["provider"] == "elevenlabs_scribe_v2"

    assert len(seen_stt_calls) == 4
    assert seen_stt_calls[3]["data"] == {"model_id": "scribe_v2", "language_code": "te"}


def test_stt_invalid_base64_and_unconfigured(monkeypatch):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient
    import main

    client = TestClient(main.app)

    monkeypatch.setenv("ELEVENLABS_API_KEY", "test-elevenlabs-key")
    bad_resp = client.post(
        "/api/stt",
        json={"audio_base64": "not-valid-base64!!!", "mime_type": "audio/webm", "language": "hi"},
    )
    assert bad_resp.status_code == 503

    monkeypatch.delenv("ELEVENLABS_API_KEY", raising=False)
    valid_b64 = base64.b64encode(b"0123456789abcdef012345").decode("ascii")
    unconf_resp = client.post(
        "/api/stt",
        json={"audio_base64": valid_b64, "mime_type": "audio/webm", "language": "ta"},
    )
    assert unconf_resp.status_code == 503
