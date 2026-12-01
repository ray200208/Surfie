import { useState } from 'react';
import type { LanguageCode } from '../../../shared/types';
import { VoiceInputButton } from '../../../sidepanel/VoiceInputButton';
import { FOCUS_LANGUAGES } from './constants';

export interface VoiceButtonProps {
  language: LanguageCode;
  onLanguageChange: (language: LanguageCode) => void;
  onTranscript?: (text: string) => void;
}

export default function VoiceButton({
  language,
  onLanguageChange,
  onTranscript,
}: VoiceButtonProps) {
  const [notice, setNotice] = useState<string | null>(null);

  return (
    <div className="flex flex-wrap items-center justify-end gap-1.5">
      <VoiceInputButton
        language={language}
        compact
        onTranscript={(text) => onTranscript?.(text)}
        onStatusChange={setNotice}
      />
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
