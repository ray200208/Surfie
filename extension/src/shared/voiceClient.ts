import type { LanguageCode } from './types';

export type ApiLanguageCode = 'en' | 'hi' | 'ta' | 'kn' | 'te';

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
  KN: {
    code: 'KN',
    shortLabel: 'ಕ',
    name: 'Kannada',
    apiCode: 'kn',
    browserLocale: 'kn-IN',
    placeholder: 'ಕನ್ನಡದಲ್ಲಿ ಮಾತನಾಡಿ ಅಥವಾ ಟೈಪ್ ಮಾಡಿ…',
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

export const LANGUAGE_ORDER: LanguageCode[] = ['EN', 'HI', 'TA', 'KN', 'TE'];

export const VOICE_SAMPLE_TEXT: Record<LanguageCode, string> = {
  EN: 'Hi! Surfie multilingual voice is ready to help.',
  HI: 'नमस्ते! सर्फी आपकी मदद करने के लिए तैयार है।',
  TA: 'வணக்கம்! சர்ஃபி உங்களுக்கு உதவத் தயாராக உள்ளது.',
  KN: 'ನಮಸ್ಕಾರ! ಸರ್ಫಿ ನಿಮಗೆ ಸಹಾಯ ಮಾಡಲು ಸಿದ್ಧವಾಗಿದೆ.',
  TE: 'నమస్కారం! సర్ఫీ మీకు సహాయం చేయడానికి సిద్ధంగా ఉంది.',
};

const DEFAULT_VOICE_BACKEND_URL = 'http://127.0.0.1:8000';
const COMPARE_CONFIG_KEY = 'pandapilot_compare_config_v1';
const MAX_TTS_CACHE_ENTRIES = 25;

interface CachedTtsEntry {
  blob: Blob;
  model?: string;
}

// In-memory LRU cache to avoid burning ElevenLabs Free Tier credits on repeat reads
const ttsCache = new Map<string, CachedTtsEntry>();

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

export interface VoiceBackendStatus {
  online: boolean;
  elevenlabsConfigured: boolean;
  backendUrl: string;
}

export async function checkVoiceBackendStatus(): Promise<VoiceBackendStatus> {
  const backendUrl = await resolveBackendBaseUrl();
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 3000);
  try {
    const res = await fetch(`${backendUrl}/health`, { signal: controller.signal });
    if (!res.ok) {
      return { online: false, elevenlabsConfigured: false, backendUrl };
    }
    const data = (await res.json()) as { elevenlabsConfigured?: boolean };
    return {
      online: true,
      elevenlabsConfigured: Boolean(data.elevenlabsConfigured),
      backendUrl,
    };
  } catch {
    return { online: false, elevenlabsConfigured: false, backendUrl };
  } finally {
    window.clearTimeout(timer);
  }
}

export interface TtsResponseResult {
  blob: Blob | null;
  provider: 'elevenlabs' | 'browser';
  model?: string;
  error?: string;
}

export async function requestElevenLabsTts(
  text: string,
  language: LanguageCode = 'EN',
  externalSignal?: AbortSignal
): Promise<TtsResponseResult> {
  const cleaned = text.trim().slice(0, 800);
  if (!cleaned) {
    return { blob: null, provider: 'browser', error: 'Empty text' };
  }

  const apiCode = LANGUAGE_META[language]?.apiCode ?? 'en';
  const cacheKey = `${apiCode}:${cleaned}`;
  const cached = ttsCache.get(cacheKey);
  if (cached) {
    ttsCache.delete(cacheKey);
    ttsCache.set(cacheKey, cached);
    return { blob: cached.blob, provider: 'elevenlabs', model: cached.model };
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
    if (!res.ok) {
      let detail = `Backend returned ${res.status}`;
      try {
        const err = (await res.json()) as { detail?: string };
        if (err.detail) detail = err.detail;
      } catch {
        // ignore JSON parse errors
      }
      return { blob: null, provider: 'browser', error: detail };
    }

    const blob = await res.blob();
    if (!blob.size) {
      return { blob: null, provider: 'browser', error: 'Empty audio returned by backend' };
    }

    const model = res.headers.get('X-Voice-Model') || undefined;
    if (ttsCache.size >= MAX_TTS_CACHE_ENTRIES) {
      const oldestKey = ttsCache.keys().next().value;
      if (oldestKey) ttsCache.delete(oldestKey);
    }
    ttsCache.set(cacheKey, { blob, model });
    return { blob, provider: 'elevenlabs', model };
  } catch (err) {
    const msg =
      err instanceof Error && err.name === 'AbortError'
        ? 'TTS request timed out'
        : `Backend offline (${baseUrl})`;
    return { blob: null, provider: 'browser', error: msg };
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
  } catch (err) {
    if (err instanceof TypeError) {
      throw new Error(`Backend offline (${baseUrl})`);
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

export interface FormVoicePolishResult {
  originalTranscript: string;
  englishLiteral: string;
  professional: string;
  concise: string;
  detectedLanguage?: string;
  poweredBy?: string;
}

export interface FormVoiceSuggestion {
  original: string;
  englishLiteral: string;
  professional: string;
  concise: string;
  activeChoice: 'professional' | 'concise';
}

function localPolishFallback(transcript: string, fieldType: string): FormVoicePolishResult {
  const cleaned = transcript
    .replace(/\b(?:um+|uh+|er+|ah+|actually|basically)\b[\s,]*/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/^[,\s]+|[,\s]+$/g, '') || transcript.trim();

  const capitalized =
    fieldType !== 'email' && cleaned.length > 0 && cleaned[0] === cleaned[0].toLowerCase()
      ? cleaned[0].toUpperCase() + cleaned.slice(1)
      : cleaned;

  const words = capitalized.split(/\s+/);
  const concise = words.length > 14 ? words.slice(0, 14).join(' ').replace(/[.,;:]+$/, '') : capitalized;
  const professional =
    fieldType === 'textarea' && capitalized && !/[.!?]$/.test(capitalized)
      ? `${capitalized}.`
      : capitalized;

  return {
    originalTranscript: transcript,
    englishLiteral: capitalized,
    professional,
    concise,
    poweredBy: 'Local Fallback',
  };
}

export async function requestFormVoicePolish(params: {
  transcript: string;
  sourceLanguage: LanguageCode;
  fieldLabel: string;
  fieldType: string;
}): Promise<FormVoicePolishResult> {
  const cleaned = params.transcript.trim();
  if (!cleaned) {
    return localPolishFallback('', params.fieldType);
  }

  const baseUrl = await resolveBackendBaseUrl();
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetch(`${baseUrl}/api/forms/voice-polish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        transcript: cleaned.slice(0, 1200),
        source_language: params.sourceLanguage,
        field_label: (params.fieldLabel || '').slice(0, 160),
        field_type: (params.fieldType || 'text').slice(0, 40),
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      return localPolishFallback(cleaned, params.fieldType);
    }

    const data = (await res.json()) as {
      english_literal?: string;
      professional?: string;
      concise?: string;
      detected_language?: string;
      powered_by?: string;
    };

    const englishLiteral = (data.english_literal || '').trim() || cleaned;
    const professional = (data.professional || '').trim() || englishLiteral;
    const concise = (data.concise || '').trim() || englishLiteral;

    return {
      originalTranscript: cleaned,
      englishLiteral,
      professional,
      concise,
      detectedLanguage: data.detected_language,
      poweredBy: data.powered_by,
    };
  } catch {
    return localPolishFallback(cleaned, params.fieldType);
  } finally {
    window.clearTimeout(timer);
  }
}
