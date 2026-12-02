import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  ChevronRight,
  Compass,
  FileText,
  Lightbulb,
  Pencil,
  RefreshCw,
  Scale,
  Send,
  X,
  Zap,
} from 'lucide-react';
import { getVaultState } from '../shared/storage';
import type { LanguageCode, PandaMode } from '../shared/types';
import {
  checkVoiceBackendStatus,
  LANGUAGE_META,
  VOICE_SAMPLE_TEXT,
  type VoiceBackendStatus,
} from '../shared/voiceClient';
import { useDemoMode } from './DemoModeContext';
import { ReadAloudButton, type PlaybackResultInfo } from './ReadAloudButton';
import { resetSttFallback, VoiceInputButton } from './VoiceInputButton';

interface HomePanelProps {
  language: LanguageCode;
  isCompareBusy: boolean;
  onSelectMode: (mode: PandaMode, initialText?: string) => void;
}

interface ActionItem {
  id: PandaMode;
  title: string;
  shortLabel: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
}

const USER_NAME_STORAGE_KEY = 'surfie_user_name_v1';

const ACTION_ITEMS: ActionItem[] = [
  {
    id: 'discovery',
    title: 'Smart Navigate',
    shortLabel: 'Navigate',
    description: 'Find sections & spotlight on page',
    icon: Compass,
  },
  {
    id: 'replay',
    title: 'Automated Tasks (Replay)',
    shortLabel: 'Automate',
    description: 'Cached replay, schedules & Safety Gate',
    icon: Zap,
  },
  {
    id: 'compare',
    title: 'Compare',
    shortLabel: 'Compare',
    description: 'Visual whiteboard for specs, prices & fees',
    icon: Scale,
  },
  {
    id: 'forms',
    title: 'Form Filling',
    shortLabel: 'Forms',
    description: 'Private personas, Focus Mode & voice',
    icon: FileText,
  },
  {
    id: 'parking_lot',
    title: 'Idea Parking Lot',
    shortLabel: 'Parking Lot',
    description: '1-click capture, notes & reminders',
    icon: Lightbulb,
  },
];

async function loadStoredUserName(): Promise<string> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    const custom = await new Promise<string>((resolve) => {
      chrome.storage.local.get([USER_NAME_STORAGE_KEY], (res) => {
        const val = res[USER_NAME_STORAGE_KEY];
        resolve(typeof val === 'string' ? val.trim() : '');
      });
    });
    if (custom) return custom;
  } else {
    try {
      const local = localStorage.getItem(USER_NAME_STORAGE_KEY)?.trim() ?? '';
      if (local) return local;
    } catch {
      // ignore
    }
  }

  try {
    const vault = await getVaultState();
    const active =
      vault.personas.find((p) => p.id === vault.activePersonaId) ?? vault.personas[0];
    return active?.fullName?.trim().split(/\s+/)[0] ?? '';
  } catch {
    return '';
  }
}

async function saveStoredUserName(name: string): Promise<void> {
  const cleaned = name.trim();
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    if (cleaned) {
      await chrome.storage.local.set({ [USER_NAME_STORAGE_KEY]: cleaned });
    } else {
      await chrome.storage.local.remove([USER_NAME_STORAGE_KEY]);
    }
  }
  try {
    if (cleaned) localStorage.setItem(USER_NAME_STORAGE_KEY, cleaned);
    else localStorage.removeItem(USER_NAME_STORAGE_KEY);
  } catch {
    // ignore
  }
}

function welcomeSpeech(userName: string, language: LanguageCode): string {
  const who = userName || 'there';
  if (language === 'HI') {
    return `नमस्ते ${who}, आज आप क्या करना चाहते हैं?`;
  }
  if (language === 'TA') {
    return `வணக்கம் ${who}, இன்று நீங்கள் என்ன செய்ய விரும்புகிறீர்கள்?`;
  }
  if (language === 'KN') {
    return `ನಮಸ್ಕಾರ ${who}, ಇಂದು ನೀವು ಏನು ಮಾಡಲು ಬಯಸುತ್ತೀರಿ?`;
  }
  if (language === 'TE') {
    return `నమస్కారం ${who}, ఈరోజు మీరు ఏమి చేయాలనుకుంటున్నారు?`;
  }
  return `Hi ${who}, what do you want to do today?`;
}

const COMPARE_ASCII =
  /\b(compare|price|cost|buy|laptop|phone|mobile|headphone|flight|plan|vs|versus|budget|cheap|cheaper|best|rate|tulna|keemat|daam|kharid|sasta|oppidu|vilai|vaangu|polchu|polika|dhara|konu)\b/;
const COMPARE_INDIC = [
  'तुलना',
  'कीमत',
  'दाम',
  'खरीद',
  'सस्ता',
  'लैपटॉप',
  'फोन',
  'बजट',
  'ஒப்பிடு',
  'விலை',
  'வாங்கு',
  'மலிவு',
  'லேப்டாப்',
  'போன்',
  'పోల్చు',
  'పోలిక',
  'ధర',
  'కొను',
  'లాప్టాప్',
  'ఫోన్',
  'బడ్జెట్',
];

const FORMS_ASCII =
  /\b(form|fill|apply|register|persona|signup|profile|bharo|bhar|avedan|padivam|nirappu|pharam|nimpu)\b/;
const FORMS_INDIC = [
  'फॉर्म',
  'भर',
  'आवेदन',
  'प्रोफाइल',
  'படிவம்',
  'நிரப்பு',
  'விண்ணப்பி',
  'ఫారం',
  'నింపు',
  'దరఖాస్తు',
];

const REPLAY_ASCII =
  /\b(automate|automation|task|replay|schedule|workflow|lms|send|briefing|record|email|gmail|message|bhejo|kaam|anuppu|pampu)\b/;
const REPLAY_INDIC = [
  'ऑटोमेट',
  'कार्य',
  'भेज',
  'शेड्यूल',
  'ईमेल',
  'मैसेज',
  'தானியங்கி',
  'அனுப்பு',
  'அட்டவணை',
  'பணி',
  'ఆటోమేట్',
  'పంపు',
  'షెడ్యూల్',
  'పని',
  'సందేశం',
];

const PARKING_ASCII =
  /\b(idea|park|parking|note|remember|save|thought|todo|vichar|soch|yosanai|kurippu|alochana|alochanalu)\b/;
const PARKING_INDIC = [
  'आइडिया',
  'विचार',
  'नोट',
  'सेव',
  'याद',
  'யோசனை',
  'குறிப்பு',
  'சேமி',
  'ஆலோசனை',
  'ఆలోచన',
  'నోట్',
  'సేవ్',
  'గుర్తు',
];

const NAVIGATE_ASCII =
  /\b(navigate|navigation|highlight|spotlight|guide|find|kahan|dhundo|vazhi|thedi|thedu|chupinchu)\b/;
const NAVIGATE_INDIC = [
  'नेविगेट',
  'हाइलाइट',
  'गाइड',
  'खोज',
  'ढूंढ',
  'வழிநடத்து',
  'தேடு',
  'வழிகாட்டி',
  'నావిగేట్',
  'గైడ్',
  'వెతుకు',
];

function hasAny(text: string, terms: string[]): boolean {
  return terms.some((t) => text.includes(t));
}

function routeIntent(text: string): PandaMode | null {
  const lower = text.toLowerCase();
  if (COMPARE_ASCII.test(lower) || hasAny(text, COMPARE_INDIC)) return 'compare';
  if (FORMS_ASCII.test(lower) || hasAny(text, FORMS_INDIC)) return 'forms';
  if (REPLAY_ASCII.test(lower) || hasAny(text, REPLAY_INDIC)) return 'replay';
  if (PARKING_ASCII.test(lower) || hasAny(text, PARKING_INDIC)) return 'parking_lot';
  if (NAVIGATE_ASCII.test(lower) || hasAny(text, NAVIGATE_INDIC)) return 'discovery';
  return null;
}

export const HomePanel: React.FC<HomePanelProps> = ({
  language,
  isCompareBusy,
  onSelectMode,
}) => {
  const { demoMode } = useDemoMode();
  const [userName, setUserName] = useState<string>('');
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [quickInput, setQuickInput] = useState('');
  const [pendingRouteText, setPendingRouteText] = useState<string | null>(null);
  const [voiceStatus, setVoiceStatus] = useState<string | null>(null);
  const [voiceBackend, setVoiceBackend] = useState<VoiceBackendStatus | null>(null);
  const [checkingVoice, setCheckingVoice] = useState(false);
  const [ttsFeedback, setTtsFeedback] = useState<string | null>(null);

  const refreshVoiceStatus = useCallback(async () => {
    setCheckingVoice(true);
    const status = await checkVoiceBackendStatus();
    if (status.online && status.elevenlabsConfigured) {
      resetSttFallback();
    }
    setVoiceBackend(status);
    setCheckingVoice(false);
  }, []);

  useEffect(() => {
    let mounted = true;
    void loadStoredUserName().then((name) => {
      if (mounted) setUserName(name);
    });
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (demoMode) {
      void refreshVoiceStatus();
    } else {
      setTtsFeedback(null);
    }
  }, [demoMode, refreshVoiceStatus]);

  const handleSaveName = async () => {
    const cleaned = nameDraft.trim();
    setUserName(cleaned);
    setEditingName(false);
    await saveStoredUserName(cleaned);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = quickInput.trim();
    if (!cleaned) return;
    const target = routeIntent(cleaned);
    if (!target) {
      setPendingRouteText(cleaned);
      return;
    }
    setPendingRouteText(null);
    setQuickInput('');
    onSelectMode(target, cleaned);
  };

  const handlePickRoute = (mode: PandaMode) => {
    const payload = pendingRouteText ?? quickInput.trim();
    setPendingRouteText(null);
    setQuickInput('');
    onSelectMode(mode, payload || undefined);
  };

  const handleTtsTestResult = (info: PlaybackResultInfo) => {
    if (info.provider === 'elevenlabs') {
      setTtsFeedback(`Played via ElevenLabs (${info.model || 'multilingual'})`);
    } else {
      const reason = info.error ? ` — ${info.error}` : '';
      setTtsFeedback(`Browser speech used${reason}`);
    }
  };

  const langMeta = LANGUAGE_META[language] ?? LANGUAGE_META.EN;
  const greetingName = userName || 'there';
  const elevenLabsReady = Boolean(voiceBackend?.online && voiceBackend.elevenlabsConfigured);
  const barPlaceholder = language === 'EN' ? 'Ask or speak...' : langMeta.placeholder;

  return (
    <div className="space-y-4">
      {/* Greeting + Pill Ask/Speak Bar */}
      <section className="rounded-2xl border border-[#E2E8F0] bg-white p-4 surfie-card space-y-3.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            {editingName ? (
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  autoFocus
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleSaveName();
                    if (e.key === 'Escape') setEditingName(false);
                  }}
                  placeholder="Enter your name"
                  maxLength={32}
                  className="w-full max-w-[175px] rounded-xl border border-[#2563EB] bg-[#F4F7FB] px-2.5 py-1 text-sm font-bold text-[#0F172A] outline-none"
                />
                <button
                  type="button"
                  onClick={() => void handleSaveName()}
                  title="Save name"
                  aria-label="Save name"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-[#059669] text-white hover:bg-[#047857] cursor-pointer"
                >
                  <Check className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setEditingName(false)}
                  title="Cancel"
                  aria-label="Cancel name edit"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[#E2E8F0] bg-white text-[#64748B] hover:bg-[#F4F7FB] cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-1.5">
                <h1 className="font-display text-[22px] font-extrabold tracking-tight text-[#0F172A] leading-snug truncate">
                  Hi {greetingName}
                </h1>
                <button
                  type="button"
                  onClick={() => {
                    setNameDraft(userName);
                    setEditingName(true);
                  }}
                  title="Set or change your name"
                  aria-label="Edit your name"
                  className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[#94A3B8] hover:bg-[#EFF6FF] hover:text-[#2563EB] cursor-pointer shrink-0"
                >
                  <Pencil className="h-3 w-3" />
                </button>
              </div>
            )}
            <p className="text-[13px] font-medium text-[#475569] mt-0.5">
              What do you want to do today?
            </p>
          </div>
          <ReadAloudButton
            text={welcomeSpeech(userName, language)}
            language={language}
            compact
            label="Read greeting"
          />
        </div>

        {/* Pill-Shaped Ask or Speak Bar + Glowing Ocean Blue Mic */}
        <form onSubmit={handleSubmit} className="space-y-1.5">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <input
                type="text"
                value={quickInput}
                onChange={(e) => {
                  setQuickInput(e.target.value);
                  if (pendingRouteText) setPendingRouteText(null);
                }}
                placeholder={barPlaceholder}
                className="w-full rounded-full border border-[#E2E8F0] bg-[#F4F7FB] pl-4 pr-9 py-2.5 text-[13px] text-[#0F172A] placeholder:text-[#64748B] shadow-2xs transition-all hover:border-[#CBD5E1] focus:border-[#2563EB] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0EA5E9]/20"
              />
              <button
                type="submit"
                disabled={!quickInput.trim()}
                title="Go"
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1.5 text-[#2563EB] hover:bg-[#EFF6FF] disabled:opacity-35 cursor-pointer"
              >
                <Send className="h-3.5 w-3.5" />
              </button>
            </div>
            <VoiceInputButton
              language={language}
              compact
              variant="primary"
              onTranscript={(transcript) => {
                setQuickInput(transcript);
                setPendingRouteText(null);
              }}
              onStatusChange={setVoiceStatus}
            />
          </div>
          {voiceStatus && (
            <p className="text-[10px] font-medium text-[#0284C7] px-2 truncate">{voiceStatus}</p>
          )}
        </form>

        {/* Ambiguous prompt chooser */}
        {pendingRouteText && (
          <div className="rounded-xl border border-[#E2E8F0] bg-[#F4F7FB] p-2.5 space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-[10px] font-semibold text-[#475569]">
              <span className="truncate">Open &ldquo;{pendingRouteText}&rdquo; in:</span>
              <button
                type="button"
                onClick={() => setPendingRouteText(null)}
                className="text-[#94A3B8] hover:text-[#0F172A] cursor-pointer"
                aria-label="Dismiss"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {ACTION_ITEMS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handlePickRoute(item.id)}
                  className="rounded-full border border-[#BFDBFE] bg-white px-2.5 py-1 text-[10px] font-bold text-[#0284C7] hover:bg-[#EFF6FF] cursor-pointer"
                >
                  {item.shortLabel}
                </button>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* 5 Clean Consumer Cards */}
      <nav aria-label="Surfie tools" className="space-y-2.5">
        {ACTION_ITEMS.map((item, idx) => {
          const Icon = item.icon;
          const showBusyDot = item.id === 'compare' && isCompareBusy;

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectMode(item.id)}
              style={{ animationDelay: `${idx * 40}ms` }}
              className="group w-full flex items-center gap-3 rounded-2xl border border-[#E2E8F0] bg-white px-4 py-3 text-left surfie-interactive-card surfie-animate-in hover:border-[#7DD3FC] hover:bg-[#F0F9FF]/55 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0EA5E9]/40"
            >
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#EFF6FF] text-[#2563EB] transition-all duration-200 group-hover:bg-[#2563EB] group-hover:text-white group-hover:scale-105 group-hover:shadow-sm">
                <Icon className="h-[18px] w-[18px]" />
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="font-display text-[14.5px] font-bold text-[#0F172A] truncate">
                    {item.title}
                  </span>
                  {showBusyDot && (
                    <span
                      title="Comparison running"
                      className="h-2 w-2 rounded-full bg-[#0EA5E9] animate-pulse shrink-0"
                    />
                  )}
                </div>
                <p className="text-[12px] text-[#64748B] truncate mt-0.5">{item.description}</p>
              </div>

              <ChevronRight className="h-4 w-4 text-[#94A3B8] shrink-0 transition-transform duration-200 group-hover:translate-x-1 group-hover:text-[#2563EB]" />
            </button>
          );
        })}
      </nav>

      {/* Demo Helpers: Voice Backend Diagnostics (Hidden by default; shown only when Demo Mode is enabled) */}
      {demoMode && (
        <section className="rounded-2xl border border-[#BAE6FD] bg-[#F0F9FF]/70 px-3.5 py-2.5 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-[9px] font-bold uppercase tracking-wider text-[#0284C7]">
                Demo Helpers
              </span>
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold shrink-0 ${
                  elevenLabsReady
                    ? 'border-[#A7F3D0] bg-[#ECFDF5] text-[#059669]'
                    : 'border-[#FDE68A] bg-[#FEF3C7] text-[#D97706]'
                }`}
              >
                {elevenLabsReady ? 'ElevenLabs Ready' : 'Browser Fallback'}
              </span>
              <button
                type="button"
                onClick={() => void refreshVoiceStatus()}
                disabled={checkingVoice}
                title="Re-check ElevenLabs backend status"
                aria-label="Refresh voice status"
                className="rounded-md p-1 text-[#64748B] hover:bg-white hover:text-[#2563EB] cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${checkingVoice ? 'animate-spin' : ''}`} />
              </button>
            </div>

            <ReadAloudButton
              text={VOICE_SAMPLE_TEXT[language]}
              language={language}
              label="Test TTS"
              onPlaybackResult={handleTtsTestResult}
            />
          </div>

          {!elevenLabsReady && (
            <p className="text-[10px] text-[#475569] leading-snug">
              {voiceBackend?.online
                ? 'Backend online, but ELEVENLABS_API_KEY is empty in backend/.env.'
                : 'Start backend on port 8000 with ELEVENLABS_API_KEY in backend/.env for ElevenLabs STT/TTS.'}
            </p>
          )}

          {ttsFeedback && (
            <p className="text-[10px] font-medium text-[#0284C7] truncate">{ttsFeedback}</p>
          )}
        </section>
      )}
    </div>
  );
};
