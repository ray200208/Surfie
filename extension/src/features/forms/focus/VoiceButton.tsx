import { useEffect, useRef, useState } from 'react';
import type { LanguageCode } from '../../../shared/types';
import { FOCUS_LANGUAGES } from './constants';

export interface VoiceButtonProps {
  language: LanguageCode;
  onLanguageChange: (language: LanguageCode) => void;
  onTranscript?: (text: string) => void;
}

interface SpeechRecognitionEventLike {
  results: {
    [index: number]: {
      [index: number]: {
        transcript: string;
      };
    };
  };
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

function toSpeechLocale(lang: LanguageCode): string {
  if (lang === 'HI') return 'hi-IN';
  if (lang === 'TA') return 'ta-IN';
  return 'en-IN';
}

export default function VoiceButton({
  language,
  onLanguageChange,
  onTranscript,
}: VoiceButtonProps) {
  const [isListening, setIsListening] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const timeoutRef = useRef<number | null>(null);

  const showTempNotice = (msg: string, ms = 4500) => {
    setNotice(msg);
    if (timeoutRef.current !== null) window.clearTimeout(timeoutRef.current);
    timeoutRef.current = window.setTimeout(() => {
      setNotice(null);
      timeoutRef.current = null;
    }, ms);
  };

  useEffect(
    () => () => {
      recognitionRef.current?.stop();
      if (timeoutRef.current !== null) window.clearTimeout(timeoutRef.current);
    },
    []
  );

  const handleVoiceClick = () => {
    if (isListening) {
      recognitionRef.current?.stop();
      setIsListening(false);
      return;
    }

    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;

    if (!SpeechRec) {
      showTempNotice('Voice input is not supported in this browser. Type your answer below.');
      return;
    }

    try {
      const rec = new SpeechRec();
      const locale = toSpeechLocale(language);
      rec.lang = locale;
      rec.interimResults = false;
      rec.maxAlternatives = 1;

      rec.onresult = (event) => {
        const transcript = (event.results?.[0]?.[0]?.transcript ?? '').trim();
        if (transcript) {
          onTranscript?.(transcript);
          showTempNotice(`Inserted (${locale}): "${transcript}"`, 3500);
        }
      };

      rec.onerror = (event) => {
        setIsListening(false);
        const code = event?.error;
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          showTempNotice('Microphone permission denied. Allow mic access in Chrome site settings.');
        } else if (code === 'no-speech') {
          showTempNotice('No speech detected. Tap the mic and try speaking again.');
        } else {
          showTempNotice('Could not capture audio. Please check your microphone and try again.');
        }
      };

      rec.onend = () => setIsListening(false);
      recognitionRef.current = rec;
      rec.start();
      setIsListening(true);
      setNotice(`Listening (${locale})… speak now`);
    } catch {
      setIsListening(false);
      showTempNotice('Unable to start microphone. Please type your answer instead.');
    }
  };

  return (
    <div className="flex flex-wrap items-center justify-end gap-1.5">
      <button
        type="button"
        onClick={handleVoiceClick}
        aria-label={isListening ? 'Stop voice input' : 'Start voice input'}
        title={isListening ? 'Stop listening' : `Voice input (${toSpeechLocale(language)})`}
        className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#331E6D]/40 ${
          isListening
            ? 'border-[#DC2626] bg-[#FEF2F2] text-[#DC2626] animate-pulse'
            : 'border-[#E2E8F0] bg-white text-[#331E6D] hover:bg-[#F8F9FC]'
        }`}
      >
        <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none">
          <rect x="9" y="3" width="6" height="12" rx="3" stroke="currentColor" strokeWidth="2" />
          <path
            d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3m-4 0h8"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      </button>
      <label htmlFor="focus-language" className="sr-only">
        Voice language
      </label>
      <select
        id="focus-language"
        value={language}
        onChange={(event) => onLanguageChange(event.target.value as LanguageCode)}
        className="h-8 rounded-lg border border-[#E2E8F0] bg-white px-2 text-[10px] font-semibold text-[#475569] outline-none focus:border-[#331E6D] focus:ring-2 focus:ring-[#331E6D]/20"
      >
        {FOCUS_LANGUAGES.map((item) => (
          <option key={item.code} value={item.code}>
            {item.label}
          </option>
        ))}
      </select>
      {notice && (
        <p
          role="status"
          aria-live="polite"
          className="basis-full rounded-lg bg-[#F1F5F9] px-2.5 py-1.5 text-[10px] leading-relaxed text-[#475569]"
        >
          {notice}
        </p>
      )}
    </div>
  );
}
