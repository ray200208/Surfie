import type { LanguageCode } from './types';

export type ApiLanguageCode = 'en' | 'hi' | 'ta' | 'te';

export interface LanguageMeta {
  code: LanguageCode;
  shortLabel: string;
  name: string;
  apiCode: ApiLanguageCode;
  browserLocale: string;
  placeholder: string;
}

export const LANGUAGE_META: Record<LanguageCode, LanguageMeta> = {
  EN: {
    code: 'EN',
    shortLabel: 'EN',
    name: 'English',
    apiCode: 'en',
    browserLocale: 'en-IN',
    placeholder: 'Ask or speak in English…',
  },
  HI: {
    code: 'HI',
    shortLabel: 'हिं',
    name: 'Hindi',
    apiCode: 'hi',
    browserLocale: 'hi-IN',
    placeholder: 'हिंदी में बोलें या लिखें…',
  },
  TA: {
    code: 'TA',
    shortLabel: 'த',
    name: 'Tamil',
    apiCode: 'ta',
    browserLocale: 'ta-IN',
    placeholder: 'தமிழில் பேசவும் அல்லது தட்டச்சு செய்யவும்…',
  },
  TE: {
    code: 'TE',
    shortLabel: 'తె',
    name: 'Telugu',
    apiCode: 'te',
    browserLocale: 'te-IN',
    placeholder: 'తెలుగులో మాట్లాడండి లేదా టైప్ చేయండి…',
  },
};

export const LANGUAGE_ORDER: LanguageCode[] = ['EN', 'HI', 'TA', 'TE'];

const DEFAULT_VOICE_BACKEND_URL = 'http://127.0.0.1:8000';
const COMPARE_CONFIG_KEY = 'pandapilot_compare_config_v1';
const MAX_TTS_CACHE_ENTRIES = 25;

// In-memory LRU cache to avoid burning ElevenLabs Free Tier credits on repeat reads
const ttsCache = new Map<string, Blob>();

export async function resolveBackendBaseUrl(): Promise<string> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    return new Promise((resolve) => {
      chrome.storage.local.get([COMPARE_CONFIG_KEY], (res) => {
        const cfg = res[COMPARE_CONFIG_KEY] as { backendUrl?: string } | undefined;
        resolve((cfg?.backendUrl || DEFAULT_VOICE_BACKEND_URL).replace(/\/+$/, ''));
      });
    });
  }
  return DEFAULT_VOICE_BACKEND_URL;
}

export async function requestElevenLabsTts(
  text: string,
  language: LanguageCode = 'EN',
  externalSignal?: AbortSignal
): Promise<Blob | null> {
  const cleaned = text.trim().slice(0, 800);
  if (!cleaned) return null;

  const apiCode = LANGUAGE_META[language]?.apiCode ?? 'en';
  const cacheKey = `${apiCode}:${cleaned}`;
  const cached = ttsCache.get(cacheKey);
  if (cached) {
    // Refresh LRU order
    ttsCache.delete(cacheKey);
    ttsCache.set(cacheKey, cached);
    return cached;
  }

  const baseUrl = await resolveBackendBaseUrl();
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 7000);
  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

  try {
    const res = await fetch(`${baseUrl}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: cleaned, language: apiCode }),
      signal: controller.signal,
    });
    if (!res.ok) return null;

    const blob = await res.blob();
    if (!blob.size) return null;

    if (ttsCache.size >= MAX_TTS_CACHE_ENTRIES) {
      const oldestKey = ttsCache.keys().next().value;
      if (oldestKey) ttsCache.delete(oldestKey);
    }
    ttsCache.set(cacheKey, blob);
    return blob;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      if (!result) {
        reject(new Error('Empty audio data'));
        return;
      }
      resolve(result);
    };
    reader.onerror = () => reject(reader.error ?? new Error('Unable to read audio clip'));
    reader.readAsDataURL(blob);
  });
}

export interface SttResult {
  text: string;
  languageCode?: string | null;
  provider: string;
}

export async function requestElevenLabsStt(
  audioBlob: Blob,
  language: LanguageCode = 'EN'
): Promise<SttResult> {
  const baseUrl = await resolveBackendBaseUrl();
  const audioBase64 = await blobToBase64(audioBlob);
  const apiCode = LANGUAGE_META[language]?.apiCode ?? 'en';

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 15000);

  try {
    const res = await fetch(`${baseUrl}/api/stt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        audio_base64: audioBase64,
        mime_type: audioBlob.type || 'audio/webm',
        language: apiCode,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      let detail = `STT unavailable (${res.status})`;
      try {
        const err = (await res.json()) as { detail?: string };
        if (err.detail) detail = err.detail;
      } catch {
        // ignore JSON parse error
      }
      throw new Error(detail);
    }

    const data = (await res.json()) as {
      text?: string;
      language_code?: string | null;
      provider?: string;
    };
    const text = (data.text || '').trim();
    if (!text) {
      throw new Error('No speech recognized in audio clip.');
    }

    return {
      text,
      languageCode: data.language_code,
      provider: data.provider || 'elevenlabs_scribe',
    };
  } finally {
    window.clearTimeout(timer);
  }
}
