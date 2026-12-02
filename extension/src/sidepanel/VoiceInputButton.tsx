import React, { useEffect, useRef, useState } from 'react';
import { Loader2, Mic, Square } from 'lucide-react';
import type { LanguageCode } from '../shared/types';
import { LANGUAGE_META, requestElevenLabsStt } from '../shared/voiceClient';
import { ListeningOrbOverlay } from './ListeningOrbOverlay';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal?: boolean;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error?: string;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
}

interface VoiceInputButtonProps {
  language: LanguageCode;
  onTranscript: (text: string) => void;
  onStatusChange?: (status: string | null) => void;
  compact?: boolean;
  variant?: 'default' | 'primary';
  className?: string;
  title?: string;
}

// Skip re-trying ElevenLabs STT for 45s after a 503/network failure to avoid double-recording friction
let sttFallbackUntil = 0;

export function resetSttFallback(): void {
  sttFallbackUntil = 0;
}

function pickRecorderMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type));
}

export const VoiceInputButton: React.FC<VoiceInputButtonProps> = ({
  language,
  onTranscript,
  onStatusChange,
  compact = false,
  variant = 'default',
  className = '',
  title,
}) => {
  const [state, setState] = useState<'idle' | 'recording' | 'transcribing'>('idle');
  const [liveTranscript, setLiveTranscript] = useState('');
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const statusTimerRef = useRef<number | null>(null);

  const emitStatus = (msg: string | null, clearAfterMs = 0) => {
    if (statusTimerRef.current !== null) {
      window.clearTimeout(statusTimerRef.current);
      statusTimerRef.current = null;
    }
    onStatusChange?.(msg);
    if (msg && clearAfterMs > 0) {
      statusTimerRef.current = window.setTimeout(() => {
        onStatusChange?.(null);
        statusTimerRef.current = null;
      }, clearAfterMs);
    }
  };

  const cleanupMedia = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    recorderRef.current = null;
    chunksRef.current = [];
  };

  useEffect(
    () => () => {
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        try {
          recorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      cleanupMedia();
      recognitionRef.current?.stop();
      if (statusTimerRef.current !== null) window.clearTimeout(statusTimerRef.current);
    },
    []
  );

  const startWebSpeechFallback = (fallbackNotice?: string) => {
    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;

    if (!SpeechRec) {
      setState('idle');
      emitStatus(
        fallbackNotice ?? 'Voice input unavailable here. Check mic permissions or backend.',
        4500
      );
      return;
    }

    try {
      const rec = new SpeechRec();
      const meta = LANGUAGE_META[language] ?? LANGUAGE_META.EN;
      rec.lang = meta.browserLocale;
      rec.interimResults = true;
      rec.maxAlternatives = 1;
      setLiveTranscript('');

      rec.onresult = (event) => {
        const results = Array.from(event.results ?? []);
        const combined = results
          .map((item) => item?.[0]?.transcript ?? '')
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (combined) {
          setLiveTranscript(combined);
        }
        const hasFinal = results.some((item) => item?.isFinal);
        if (hasFinal && combined) {
          onTranscript(combined);
          emitStatus(`Heard (${meta.shortLabel}): "${combined}"`, 3500);
          setLiveTranscript('');
          try {
            rec.stop();
          } catch {
            // ignore
          }
        }
      };
      rec.onerror = (event) => {
        setState('idle');
        setLiveTranscript('');
        const code = event?.error;
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          emitStatus('Microphone permission denied in Chrome settings.', 4500);
        } else if (code === 'no-speech') {
          emitStatus('No speech detected — tap mic and try again.', 3500);
        } else {
          emitStatus('Voice capture failed. Check your mic and try again.', 4000);
        }
      };
      rec.onend = () => {
        setState('idle');
        setLiveTranscript('');
      };
      recognitionRef.current = rec;
      rec.start();
      setState('recording');
      emitStatus(
        fallbackNotice
          ? `${fallbackNotice} — Listening (${meta.name})…`
          : `Listening (${meta.name})… tap stop when done`
      );
    } catch {
      setState('idle');
      emitStatus('Unable to start microphone.', 4000);
    }
  };

  const handleClick = async () => {
    if (state === 'recording') {
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        recorderRef.current.stop();
        return;
      }
      recognitionRef.current?.stop();
      setState('idle');
      return;
    }

    if (state === 'transcribing') return;

    const meta = LANGUAGE_META[language] ?? LANGUAGE_META.EN;

    if (
      Date.now() < sttFallbackUntil ||
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      startWebSpeechFallback();
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];

      const mimeType = pickRecorderMimeType();
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recorderRef.current = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onstop = async () => {
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || mimeType || 'audio/webm' });
        cleanupMedia();

        if (blob.size < 200) {
          setState('idle');
          emitStatus('Clip too short — speak a bit longer.', 3000);
          return;
        }

        setState('transcribing');
        emitStatus(`Transcribing (${meta.name})…`);
        try {
          const result = await requestElevenLabsStt(blob, language);
          onTranscript(result.text);
          emitStatus(`Heard (${meta.shortLabel}): "${result.text}"`, 4000);
          setState('idle');
        } catch {
          sttFallbackUntil = Date.now() + 45_000;
          setState('idle');
          emitStatus('Switching to browser voice — tap mic again.', 4500);
        }
      };

      recorder.onerror = () => {
        cleanupMedia();
        sttFallbackUntil = Date.now() + 45_000;
        startWebSpeechFallback();
      };

      recorder.start();
      setLiveTranscript('');
      setState('recording');
      emitStatus(`Listening (${meta.name})… tap stop`);
    } catch (err) {
      cleanupMedia();
      const msg = err instanceof Error ? err.message.toLowerCase() : '';
      if (msg.includes('permission') || msg.includes('denied') || msg.includes('notallowed')) {
        setState('idle');
        emitStatus('Microphone permission denied. Allow mic access for Surfie.', 4500);
        return;
      }
      startWebSpeechFallback();
    }
  };

  const meta = LANGUAGE_META[language] ?? LANGUAGE_META.EN;
  const isPrimary = variant === 'primary';

  const variantClasses = isPrimary
    ? state === 'recording'
      ? 'pp-cta-gradient border-transparent text-white surfie-mic-glow animate-pulse'
      : state === 'transcribing'
        ? 'pp-cta-gradient border-transparent text-white opacity-85'
        : 'pp-cta-gradient border-transparent text-white hover:brightness-105'
    : state === 'recording'
      ? 'border-[#0EA5E9] bg-[#EFF6FF] text-[#0284C7] surfie-mic-glow animate-pulse'
      : state === 'transcribing'
        ? 'border-[#BFDBFE] bg-[#EFF6FF] text-[#2563EB]'
        : 'border-[#E2E8F0] bg-white text-[#2563EB] hover:border-[#0EA5E9]/60 hover:bg-[#EFF6FF]';

  const sizeClasses = isPrimary
    ? compact
      ? 'h-10 w-10 rounded-full'
      : 'h-10 px-3.5 rounded-full text-xs font-bold'
    : compact
      ? 'h-8 w-8 rounded-xl'
      : 'h-8 px-2.5 rounded-xl text-[11px] font-semibold';

  return (
    <>
      <button
        type="button"
        onClick={() => void handleClick()}
        disabled={state === 'transcribing'}
        title={
          title ??
          (state === 'recording'
            ? 'Stop recording'
            : state === 'transcribing'
              ? 'Transcribing…'
              : `Voice input (${meta.name})`)
        }
        aria-label={
          state === 'recording'
            ? 'Stop voice recording'
            : state === 'transcribing'
              ? 'Transcribing voice'
              : `Start voice input in ${meta.name}`
        }
        className={`inline-flex items-center justify-center gap-1 border transition-all cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0EA5E9]/40 disabled:opacity-60 ${variantClasses} ${sizeClasses} ${className}`}
      >
        {state === 'transcribing' ? (
          <Loader2 className={isPrimary ? 'h-4 w-4 animate-spin' : 'h-3.5 w-3.5 animate-spin'} />
        ) : state === 'recording' ? (
          <Square className={isPrimary ? 'h-3.5 w-3.5 fill-current' : 'h-3 w-3 fill-current'} />
        ) : (
          <Mic className={isPrimary ? 'h-4 w-4' : 'h-3.5 w-3.5'} />
        )}
        {!compact && (
          <span>
            {state === 'recording' ? 'Stop' : state === 'transcribing' ? 'Wait…' : 'Speak'}
          </span>
        )}
      </button>

      <ListeningOrbOverlay
        open={state === 'recording' || state === 'transcribing'}
        state={state === 'transcribing' ? 'transcribing' : 'recording'}
        language={language}
        liveText={liveTranscript}
        onStop={() => void handleClick()}
      />
    </>
  );
};
