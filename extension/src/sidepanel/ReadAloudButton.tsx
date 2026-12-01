import React, { useEffect, useRef, useState } from 'react';
import { Loader2, Square, Volume2 } from 'lucide-react';
import type { LanguageCode } from '../shared/types';

interface ReadAloudButtonProps {
  text: string;
  language?: LanguageCode;
  label?: string;
  compact?: boolean;
  className?: string;
}

const DEFAULT_TTS_BASE_URL = 'http://127.0.0.1:8000';
const COMPARE_CONFIG_KEY = 'pandapilot_compare_config_v1';

async function resolveBackendBaseUrl(): Promise<string> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    return new Promise((resolve) => {
      chrome.storage.local.get([COMPARE_CONFIG_KEY], (res) => {
        const cfg = res[COMPARE_CONFIG_KEY] as { backendUrl?: string } | undefined;
        resolve((cfg?.backendUrl || DEFAULT_TTS_BASE_URL).replace(/\/+$/, ''));
      });
    });
  }
  return DEFAULT_TTS_BASE_URL;
}

function toApiLanguage(lang?: LanguageCode): 'en' | 'hi' | 'ta' {
  if (lang === 'HI') return 'hi';
  if (lang === 'TA') return 'ta';
  return 'en';
}

function toBrowserLocale(lang?: LanguageCode): string {
  if (lang === 'HI') return 'hi-IN';
  if (lang === 'TA') return 'ta-IN';
  return 'en-IN';
}

export const ReadAloudButton: React.FC<ReadAloudButtonProps> = ({
  text,
  language = 'EN',
  label = 'Read aloud',
  compact = false,
  className = '',
}) => {
  const [state, setState] = useState<'idle' | 'loading' | 'playing'>('idle');
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);

  const stopPlayback = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      audioRef.current = null;
    }
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setState('idle');
  };

  useEffect(() => () => stopPlayback(), []);

  const speakWithBrowserFallback = (content: string) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      setState('idle');
      return;
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(content);
    utterance.lang = toBrowserLocale(language);
    utterance.rate = 0.98;
    utterance.onend = () => setState('idle');
    utterance.onerror = () => setState('idle');
    setState('playing');
    window.speechSynthesis.speak(utterance);
  };

  const handleClick = async () => {
    const cleaned = text.trim();
    if (!cleaned) return;

    if (state === 'playing' || state === 'loading') {
      stopPlayback();
      return;
    }

    setState('loading');
    try {
      const baseUrl = await resolveBackendBaseUrl();
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 6000);

      const res = await fetch(`${baseUrl}/api/tts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: cleaned, language: toApiLanguage(language) }),
        signal: controller.signal,
      });
      window.clearTimeout(timer);

      if (!res.ok) {
        speakWithBrowserFallback(cleaned);
        return;
      }

      const blob = await res.blob();
      if (!blob.size) {
        speakWithBrowserFallback(cleaned);
        return;
      }

      const url = URL.createObjectURL(blob);
      objectUrlRef.current = url;
      const audio = new Audio(url);
      audioRef.current = audio;
      audio.onended = () => stopPlayback();
      audio.onerror = () => {
        stopPlayback();
        speakWithBrowserFallback(cleaned);
      };
      setState('playing');
      await audio.play();
    } catch {
      speakWithBrowserFallback(cleaned);
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleClick()}
      title={state === 'playing' ? 'Stop reading' : label}
      aria-label={state === 'playing' ? 'Stop reading' : label}
      className={`inline-flex items-center justify-center gap-1 rounded-lg border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#331E6D]/40 ${
        state === 'playing'
          ? 'border-[#331E6D] bg-[#F3F0FF] text-[#331E6D]'
          : 'border-[#E2E8F0] bg-white text-[#475569] hover:border-[#331E6D]/40 hover:text-[#331E6D]'
      } ${compact ? 'h-8 px-2 text-[10px] font-semibold' : 'px-2.5 py-1.5 text-[11px] font-semibold'} ${className}`}
    >
      {state === 'loading' ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin text-[#331E6D]" />
      ) : state === 'playing' ? (
        <Square className="h-3 w-3 fill-current text-[#331E6D]" />
      ) : (
        <Volume2 className="h-3.5 w-3.5" />
      )}
      {!compact && <span>{state === 'playing' ? 'Stop' : label}</span>}
    </button>
  );
};
