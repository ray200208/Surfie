import React, { useEffect, useState } from 'react';
import {
  ChevronRight,
  Compass,
  FileText,
  Lightbulb,
  Scale,
  Send,
  Zap,
} from 'lucide-react';
import { getVaultState } from '../shared/storage';
import type { LanguageCode, PandaMode } from '../shared/types';
import { LANGUAGE_META } from '../shared/voiceClient';
import { ReadAloudButton } from './ReadAloudButton';
import { VoiceInputButton } from './VoiceInputButton';

interface HomePanelProps {
  language: LanguageCode;
  isCompareBusy: boolean;
  onSelectMode: (mode: PandaMode, initialText?: string) => void;
}

interface ActionItem {
  id: PandaMode;
  title: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  inProgress?: boolean;
}

const ACTION_ITEMS: ActionItem[] = [
  {
    id: 'discovery',
    title: 'Smart Navigate',
    description: 'Guided page spotlight & navigation',
    icon: Compass,
    inProgress: true,
  },
  {
    id: 'replay',
    title: 'Automated Tasks',
    description: 'Record, replay & schedule workflows',
    icon: Zap,
  },
  {
    id: 'compare',
    title: 'Compare',
    description: 'Compare products, prices & specs',
    icon: Scale,
  },
  {
    id: 'forms',
    title: 'Form Filling',
    description: 'Private autofill & guided focus mode',
    icon: FileText,
  },
  {
    id: 'parking_lot',
    title: 'Idea Parking Lot',
    description: 'Capture quick voice & text ideas',
    icon: Lightbulb,
    inProgress: true,
  },
];

function welcomeSpeech(firstName: string, language: LanguageCode): string {
  const who = firstName || 'there';
  if (language === 'HI') {
    return `नमस्ते ${who}, आज आप क्या करना चाहते हैं?`;
  }
  if (language === 'TA') {
    return `வணக்கம் ${who}, இன்று நீங்கள் என்ன செய்ய விரும்புகிறீர்கள்?`;
  }
  if (language === 'TE') {
    return `నమస్కారం ${who}, ఈరోజు మీరు ఏమి చేయాలనుకుంటున్నారు?`;
  }
  return `Hi ${who}, what do you want to do today?`;
}

function routeIntent(text: string): PandaMode {
  const lower = text.toLowerCase();
  if (
    /\b(compare|price|cost|buy|laptop|phone|headphone|flight|plan|vs|budget|cheap|best)\b/.test(
      lower
    )
  ) {
    return 'compare';
  }
  if (/\b(form|fill|apply|register|persona|signup|profile)\b/.test(lower)) {
    return 'forms';
  }
  if (
    /\b(automate|automation|task|replay|schedule|workflow|lms|send|briefing|record)\b/.test(
      lower
    )
  ) {
    return 'replay';
  }
  if (/\b(idea|park|parking|note|remember|save|thought|todo)\b/.test(lower)) {
    return 'parking_lot';
  }
  return 'discovery';
}

export const HomePanel: React.FC<HomePanelProps> = ({
  language,
  isCompareBusy,
  onSelectMode,
}) => {
  const [firstName, setFirstName] = useState<string>('');
  const [quickInput, setQuickInput] = useState('');
  const [voiceStatus, setVoiceStatus] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    getVaultState()
      .then((vault) => {
        if (!mounted) return;
        const active =
          vault.personas.find((p) => p.id === vault.activePersonaId) ?? vault.personas[0];
        const first = active?.fullName?.trim().split(/\s+/)[0] ?? '';
        setFirstName(first);
      })
      .catch(() => {
        // fallback to generic greeting
      });
    return () => {
      mounted = false;
    };
  }, []);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = quickInput.trim();
    if (!cleaned) return;
    const target = routeIntent(cleaned);
    setQuickInput('');
    onSelectMode(target, cleaned);
  };

  const langMeta = LANGUAGE_META[language] ?? LANGUAGE_META.EN;
  const greetingName = firstName || 'there';

  return (
    <div className="space-y-4">
      {/* Greeting */}
      <section className="rounded-2xl border border-[#E2E8F0] bg-white p-4 shadow-xs space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h1 className="text-lg font-extrabold tracking-tight text-[#1E1B4B] leading-snug">
              Hi {greetingName},
            </h1>
            <p className="text-xs font-medium text-[#64748B] mt-0.5">
              What do you want to do today?
            </p>
          </div>
          <ReadAloudButton
            text={welcomeSpeech(firstName, language)}
            language={language}
            compact
            label="Read greeting"
          />
        </div>

        {/* Multilingual Voice + Text Quick Bar */}
        <form onSubmit={handleSubmit} className="space-y-1.5">
          <div className="flex items-center gap-1.5">
            <div className="relative flex-1">
              <input
                type="text"
                value={quickInput}
                onChange={(e) => setQuickInput(e.target.value)}
                placeholder={langMeta.placeholder}
                className="w-full rounded-xl border border-[#E2E8F0] bg-[#F8F9FC] pl-3 pr-8 py-2 text-xs text-[#1E1B4B] placeholder:text-[#94A3B8] focus:border-[#331E6D] focus:bg-white focus:outline-none"
              />
              <button
                type="submit"
                disabled={!quickInput.trim()}
                title="Go"
                className="absolute right-1 top-1/2 -translate-y-1/2 rounded-lg p-1 text-[#331E6D] hover:bg-[#331E6D]/10 disabled:opacity-35 cursor-pointer"
              >
                <Send className="h-3.5 w-3.5" />
              </button>
            </div>
            <VoiceInputButton
              language={language}
              compact
              onTranscript={(transcript) => setQuickInput(transcript)}
              onStatusChange={setVoiceStatus}
            />
          </div>
          {voiceStatus && (
            <p className="text-[10px] font-medium text-[#331E6D] px-1 truncate">{voiceStatus}</p>
          )}
        </form>
      </section>

      {/* 5 Clean Action Cards */}
      <nav aria-label="Surfie tools" className="space-y-2">
        {ACTION_ITEMS.map((item, idx) => {
          const Icon = item.icon;
          const showBusyDot = item.id === 'compare' && isCompareBusy;

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectMode(item.id)}
              className="group w-full flex items-center gap-3 rounded-2xl border border-[#E2E8F0] bg-white px-3.5 py-3 text-left shadow-xs transition-all hover:border-[#331E6D]/40 hover:bg-[#FAF9FF] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#331E6D]/40"
            >
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#F3F0FF] text-[#331E6D] transition-colors group-hover:bg-[#331E6D] group-hover:text-white">
                <Icon className="h-4 w-4" />
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-bold text-[#94A3B8]">{idx + 1}.</span>
                  <span className="text-[13px] font-bold text-[#1E1B4B] truncate">
                    {item.title}
                  </span>
                  {item.inProgress && (
                    <span className="rounded-full bg-[#FFFBEB] border border-[#FDE68A] px-1.5 py-0.5 text-[9px] font-bold text-[#B45309] shrink-0">
                      In Progress
                    </span>
                  )}
                  {showBusyDot && (
                    <span
                      title="Comparison running"
                      className="h-2 w-2 rounded-full bg-[#D9433B] animate-pulse shrink-0"
                    />
                  )}
                </div>
                <p className="text-[11px] text-[#64748B] truncate mt-0.5">{item.description}</p>
              </div>

              <ChevronRight className="h-4 w-4 text-[#94A3B8] shrink-0 transition-transform group-hover:translate-x-0.5 group-hover:text-[#331E6D]" />
            </button>
          );
        })}
      </nav>
    </div>
  );
};
