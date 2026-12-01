"""ElevenLabs Multilingual TTS & Speech-to-Text service (English, Hindi, Tamil, Telugu)."""

from __future__ import annotations

import base64
import binascii
import os
from pathlib import Path

import httpx
from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parent / ".env")

DEFAULT_VOICE_ID = "JBFqnCBsd6RMkjVDRZzb"
DEFAULT_TTS_MODEL = "eleven_multilingual_v2"
TELUGU_TTS_MODEL = "eleven_v3"
DEFAULT_STT_MODEL = "scribe_v2"

ELEVENLABS_TTS_URL = "https://api.elevenlabs.io/v1/text-to-speech"
ELEVENLABS_STT_URL = "https://api.elevenlabs.io/v1/speech-to-text"
ELEVENLABS_VOICES_URL = "https://api.elevenlabs.io/v1/voices"
SUPPORTED_LANGUAGES = {"en", "hi", "ta", "te", "kn"}
MAX_TTS_CHARS = 800
MAX_STT_AUDIO_BYTES = 10 * 1024 * 1024  # 10 MB

_cached_premade_voice_id: str | None = None

_MIME_TO_EXT = {
    "audio/webm": "recording.webm",
    "audio/ogg": "recording.ogg",
    "audio/wav": "recording.wav",
    "audio/x-wav": "recording.wav",
    "audio/mpeg": "recording.mp3",
    "audio/mp4": "recording.m4a",
    "audio/x-m4a": "recording.m4a",
}


class ElevenLabsUnavailableError(RuntimeError):
    """Raised when ElevenLabs is unconfigured, rate-limited, or returns an upstream error."""


def _get_api_key() -> str:
    return (os.getenv("ELEVENLABS_API_KEY") or "").strip()


def is_elevenlabs_configured() -> bool:
    key = _get_api_key()
    return bool(key and key != "your_elevenlabs_api_key_here")


def _dedupe(items: list[str]) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []
    for item in items:
        if item and item not in seen:
            seen.add(item)
            out.append(item)
    return out


def _tts_model_chain(lang: str | None) -> list[str]:
    configured = (os.getenv("ELEVENLABS_TTS_MODEL") or "").strip()
    if lang in {"te", "kn"}:
        defaults = [TELUGU_TTS_MODEL, "eleven_flash_v2_5", DEFAULT_TTS_MODEL]
    else:
        defaults = [DEFAULT_TTS_MODEL, TELUGU_TTS_MODEL, "eleven_flash_v2_5"]
    return _dedupe([configured, *defaults] if configured else defaults)


def _stt_model_chain() -> list[str]:
    configured = (os.getenv("ELEVENLABS_STT_MODEL") or "").strip()
    defaults = [DEFAULT_STT_MODEL, "scribe_v1"]
    return _dedupe([configured, *defaults] if configured else defaults)


def _discover_premade_voice_id(
    api_key: str,
    exclude_voice_id: str | None = None,
) -> str | None:
    """Fetch voices for this API key and return a free-tier premade voice ID."""
    try:
        with httpx.Client(timeout=15.0) as client:
            resp = client.get(
                ELEVENLABS_VOICES_URL,
                headers={"xi-api-key": api_key, "Accept": "application/json"},
            )
    except httpx.HTTPError:
        return None

    if resp.status_code != 200:
        return None

    try:
        voices = resp.json().get("voices") or []
    except ValueError:
        return None

    premade = [
        v.get("voice_id")
        for v in voices
        if isinstance(v, dict)
        and v.get("voice_id")
        and v.get("voice_id") != exclude_voice_id
        and str(v.get("category") or "").lower() == "premade"
    ]
    if premade:
        return str(premade[0])

    fallback = [
        v.get("voice_id")
        for v in voices
        if isinstance(v, dict)
        and v.get("voice_id")
        and v.get("voice_id") != exclude_voice_id
    ]
    return str(fallback[0]) if fallback else None


def synthesize_speech_with_meta(text: str, language: str | None = None) -> tuple[bytes, str]:
    """Call ElevenLabs TTS API and return (audio/mpeg bytes, model_id used)."""
    global _cached_premade_voice_id

    api_key = _get_api_key()
    if not api_key or api_key == "your_elevenlabs_api_key_here":
        raise ElevenLabsUnavailableError(
            "ELEVENLABS_API_KEY not configured on backend; using browser speechSynthesis fallback."
        )

    configured_voice = (os.getenv("ELEVENLABS_VOICE_ID") or "").strip()
    voice_id = configured_voice or _cached_premade_voice_id or DEFAULT_VOICE_ID
    cleaned_text = text.strip()[:MAX_TTS_CHARS]
    if not cleaned_text:
        raise ElevenLabsUnavailableError("Text for speech synthesis cannot be empty.")

    lang = language.lower().strip() if language else None
    if lang not in SUPPORTED_LANGUAGES:
        lang = None

    headers = {
        "xi-api-key": api_key,
        "Content-Type": "application/json",
        "Accept": "audio/mpeg",
    }

    last_error = "ElevenLabs TTS request failed."
    switched_voice = False
    for model_id in _tts_model_chain(lang):
        attempts: list[bool] = [True, False] if lang else [False]
        for include_lang in attempts:
            payload: dict[str, object] = {
                "text": cleaned_text,
                "model_id": model_id,
                "voice_settings": {
                    "stability": 0.5,
                    "similarity_boost": 0.75,
                },
            }
            if include_lang and lang:
                payload["language_code"] = lang

            while True:
                try:
                    with httpx.Client(timeout=25.0) as client:
                        resp = client.post(
                            f"{ELEVENLABS_TTS_URL}/{voice_id}",
                            headers=headers,
                            json=payload,
                        )
                except httpx.HTTPError as exc:
                    raise ElevenLabsUnavailableError(f"ElevenLabs network error: {exc}") from exc

                if resp.status_code == 200 and resp.content:
                    return resp.content, model_id

                detail = resp.text[:200] if resp.text else f"HTTP {resp.status_code}"
                last_error = f"ElevenLabs TTS unavailable ({resp.status_code}, {model_id}): {detail}"

                if (
                    not switched_voice
                    and (resp.status_code == 402 or "paid_plan_required" in detail)
                ):
                    alt_voice = _discover_premade_voice_id(api_key, exclude_voice_id=voice_id)
                    switched_voice = True
                    if alt_voice:
                        voice_id = alt_voice
                        _cached_premade_voice_id = alt_voice
                        continue

                break

            # Auth / payment / quota / rate-limit errors won't succeed on another model
            if resp.status_code in {401, 402, 403, 429}:
                raise ElevenLabsUnavailableError(last_error)

            # Retry without language_code or fall back to next model on 400/404/422
            if resp.status_code in {400, 404, 422}:
                continue

            raise ElevenLabsUnavailableError(last_error)

    raise ElevenLabsUnavailableError(last_error)


def synthesize_speech(text: str, language: str | None = None) -> bytes:
    """Call ElevenLabs TTS API and return raw audio/mpeg bytes."""
    audio_bytes, _ = synthesize_speech_with_meta(text, language)
    return audio_bytes


def _decode_audio_base64(audio_base64: str) -> bytes:
    raw = audio_base64.strip()
    if raw.startswith("data:") and "," in raw:
        raw = raw.split(",", 1)[1]
    try:
        decoded = base64.b64decode(raw, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ElevenLabsUnavailableError("Invalid base64 audio payload.") from exc
    if len(decoded) < 16:
        raise ElevenLabsUnavailableError("Recorded audio clip is empty or too short.")
    if len(decoded) > MAX_STT_AUDIO_BYTES:
        raise ElevenLabsUnavailableError("Audio clip exceeds 10 MB limit.")
    return decoded


def transcribe_speech(
    audio_base64: str,
    mime_type: str = "audio/webm",
    language: str | None = None,
) -> dict[str, str | None]:
    """Call ElevenLabs Scribe Speech-to-Text API and return transcript + detected language."""
    api_key = _get_api_key()
    if not api_key or api_key == "your_elevenlabs_api_key_here":
        raise ElevenLabsUnavailableError(
            "ELEVENLABS_API_KEY not configured on backend; using browser speech recognition fallback."
        )

    audio_bytes = _decode_audio_base64(audio_base64)
    clean_mime = (mime_type or "audio/webm").split(";")[0].strip().lower() or "audio/webm"
    filename = _MIME_TO_EXT.get(clean_mime, "recording.webm")

    lang = language.lower().strip() if language else None
    if lang not in SUPPORTED_LANGUAGES:
        lang = None

    headers = {"xi-api-key": api_key}
    last_error = "ElevenLabs STT request failed."

    for model_id in _stt_model_chain():
        form_data: dict[str, str] = {"model_id": model_id}
        if lang:
            form_data["language_code"] = lang

        try:
            with httpx.Client(timeout=30.0) as client:
                resp = client.post(
                    ELEVENLABS_STT_URL,
                    headers=headers,
                    files={"file": (filename, audio_bytes, clean_mime)},
                    data=form_data,
                )
        except httpx.HTTPError as exc:
            raise ElevenLabsUnavailableError(f"ElevenLabs STT network error: {exc}") from exc

        if resp.status_code == 200:
            body = resp.json()
            text = (body.get("text") or "").strip()
            if not text:
                raise ElevenLabsUnavailableError("No speech detected in audio clip.")
            return {
                "text": text,
                "language_code": body.get("language_code") or lang,
                "provider": f"elevenlabs_{model_id}",
            }

        detail = resp.text[:200] if resp.text else f"HTTP {resp.status_code}"
        last_error = f"ElevenLabs STT unavailable ({resp.status_code}, {model_id}): {detail}"

        if resp.status_code in {401, 403, 429}:
            raise ElevenLabsUnavailableError(last_error)

        if resp.status_code in {400, 404, 422}:
            continue

        raise ElevenLabsUnavailableError(last_error)

    raise ElevenLabsUnavailableError(last_error)
