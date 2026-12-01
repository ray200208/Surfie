"""ElevenLabs Multilingual v2 Text-to-Speech service for Surfie Read-Aloud."""

from __future__ import annotations

import os
from pathlib import Path

import httpx
from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parent / ".env")

DEFAULT_VOICE_ID = "21m00Tcm4TlvDq8ikWAM"
ELEVENLABS_MODEL_ID = "eleven_multilingual_v2"
ELEVENLABS_BASE_URL = "https://api.elevenlabs.io/v1/text-to-speech"


class ElevenLabsUnavailableError(RuntimeError):
    """Raised when ElevenLabs is unconfigured, rate-limited, or returns an upstream error."""


def is_elevenlabs_configured() -> bool:
    key = (os.getenv("ELEVENLABS_API_KEY") or "").strip()
    return bool(key and key != "your_elevenlabs_api_key_here")


def synthesize_speech(text: str, language: str | None = None) -> bytes:
    """Call ElevenLabs Multilingual v2 TTS API and return raw audio/mpeg bytes."""
    api_key = (os.getenv("ELEVENLABS_API_KEY") or "").strip()
    if not api_key or api_key == "your_elevenlabs_api_key_here":
        raise ElevenLabsUnavailableError(
            "ELEVENLABS_API_KEY not configured on backend; using browser speechSynthesis fallback."
        )

    voice_id = (os.getenv("ELEVENLABS_VOICE_ID") or "").strip() or DEFAULT_VOICE_ID
    cleaned_text = text.strip()[:1200]
    if not cleaned_text:
        raise ElevenLabsUnavailableError("Text for speech synthesis cannot be empty.")

    payload: dict[str, object] = {
        "text": cleaned_text,
        "model_id": ELEVENLABS_MODEL_ID,
        "voice_settings": {
            "stability": 0.5,
            "similarity_boost": 0.75,
        },
    }
    if language and language.lower() in {"en", "hi", "ta"}:
        payload["language_code"] = language.lower()

    headers = {
        "xi-api-key": api_key,
        "Content-Type": "application/json",
        "Accept": "audio/mpeg",
    }

    try:
        with httpx.Client(timeout=25.0) as client:
            resp = client.post(
                f"{ELEVENLABS_BASE_URL}/{voice_id}",
                headers=headers,
                json=payload,
            )
    except httpx.HTTPError as exc:
        raise ElevenLabsUnavailableError(f"ElevenLabs network error: {exc}") from exc

    if resp.status_code != 200:
        detail = resp.text[:200] if resp.text else f"HTTP {resp.status_code}"
        raise ElevenLabsUnavailableError(
            f"ElevenLabs TTS unavailable ({resp.status_code}): {detail}"
        )

    return resp.content
