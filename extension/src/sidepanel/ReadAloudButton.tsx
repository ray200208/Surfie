import React, { useEffect, useRef, useState } from 'react';
import { Loader2, Square, Volume2 } from 'lucide-react';
import type { LanguageCode } from '../shared/types';
import { LANGUAGE_META, requestElevenLabsTts } from '../shared/voiceClient';

export interface PlaybackResultInfo {
  provider: 'elevenlabs' | 'browser';
  model?: string;
  error?: string;
}

interface ReadAloudButtonProps {
  text: string;
  language?: LanguageCode;
  label?: string;
  compact?: boolean;
  className?: string;
  onPlaybackResult?: (info: PlaybackResultInfo) => void;
}

export const ReadAloudButton: React.FC<ReadAloudButtonProps> = ({
  text,
  language = 'EN',
  label = 'Read aloud',
  compact = false,
  className = '',
  onPlaybackResult,
}) => {
  const [state, setState] = useState<'idle' | 'loading' | 'playing'>('idle');
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const stopPlayback = () => {
    abortRef.current?.abort();
    abortRef.current = null;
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

  const speakWithBrowserFallback = (content: string, error?: string) => {
    onPlaybackResult?.({ provider: 'browser', error });
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      setState('idle');
      return;
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(content);
    utterance.lang = LANGUAGE_META[language]?.browserLocale ?? 'en-IN';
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
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const result = await requestElevenLabsTts(cleaned, language, controller.signal);
      if (controller.signal.aborted) {
        setState('idle');
        return;
      }

      if (!result.blob) {
        speakWithBrowserFallback(cleaned, result.error);
        return;
      }

      const url = URL.createObjectURL(result.blob);
      objectUrlRef.current = url;
      const audio = new Audio(url);
      audioRef.current = audio;
      audio.onended = () => stopPlayback();
      audio.onerror = () => {
        stopPlayback();
        speakWithBrowserFallback(cleaned, 'Browser audio playback failed');
      };
      setState('playing');
      onPlaybackResult?.({ provider: 'elevenlabs', model: result.model });
      await audio.play();
    } catch (err) {
      if (!controller.signal.aborted) {
        speakWithBrowserFallback(
          cleaned,
          err instanceof Error ? err.message : 'ElevenLabs playback error'
        );
      } else {
        setState('idle');
      }
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleClick()}
      title={state === 'playing' ? 'Stop reading' : `${label} (${LANGUAGE_META[language]?.name ?? 'English'})`}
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
