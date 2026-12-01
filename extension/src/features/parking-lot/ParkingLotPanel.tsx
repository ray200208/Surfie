import React, { useEffect, useState } from 'react';
import { Lightbulb, Plus, Trash2 } from 'lucide-react';
import type { LanguageCode } from '../../shared/types';
import { LANGUAGE_META } from '../../shared/voiceClient';
import { ReadAloudButton } from '../../sidepanel/ReadAloudButton';
import { VoiceInputButton } from '../../sidepanel/VoiceInputButton';

interface ParkedIdea {
  id: string;
  text: string;
  createdAt: number;
}

interface ParkingLotPanelProps {
  language: LanguageCode;
  incomingIdea?: string | null;
  onConsumeIncomingIdea?: () => void;
}

const STORAGE_KEY = 'surfie_idea_parking_lot_v1';

async function loadIdeas(): Promise<ParkedIdea[]> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    return new Promise((resolve) => {
      chrome.storage.local.get([STORAGE_KEY], (res) => {
        const raw = res[STORAGE_KEY];
        resolve(Array.isArray(raw) ? (raw as ParkedIdea[]) : []);
      });
    });
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as ParkedIdea[]) : [];
  } catch {
    return [];
  }
}

async function persistIdeas(ideas: ParkedIdea[]): Promise<void> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [STORAGE_KEY]: ideas });
    return;
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(ideas));
  } catch {
    // ignore storage quota errors
  }
}

export const ParkingLotPanel: React.FC<ParkingLotPanelProps> = ({
  language,
  incomingIdea,
  onConsumeIncomingIdea,
}) => {
  const [ideas, setIdeas] = useState<ParkedIdea[]>([]);
  const [draft, setDraft] = useState('');
  const [voiceStatus, setVoiceStatus] = useState<string | null>(null);

  useEffect(() => {
    void loadIdeas().then(setIdeas);
  }, []);

  useEffect(() => {
    if (!incomingIdea?.trim()) return;
    setDraft(incomingIdea.trim());
    onConsumeIncomingIdea?.();
  }, [incomingIdea, onConsumeIncomingIdea]);

  const handleAddIdea = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = draft.trim();
    if (!cleaned) return;
    const next: ParkedIdea[] = [
      { id: `idea-${Date.now()}`, text: cleaned, createdAt: Date.now() },
      ...ideas,
    ];
    setIdeas(next);
    setDraft('');
    await persistIdeas(next);
  };

  const handleDelete = async (id: string) => {
    const next = ideas.filter((item) => item.id !== id);
    setIdeas(next);
    await persistIdeas(next);
  };

  const langMeta = LANGUAGE_META[language] ?? LANGUAGE_META.EN;

  return (
    <div className="space-y-3.5">
      <section className="rounded-2xl border border-[#E2E8F0] bg-white p-4 shadow-xs space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5">
              <h2 className="text-sm font-bold text-[#1E1B4B]">Idea Parking Lot</h2>
              <span className="rounded-full bg-[#FFFBEB] border border-[#FDE68A] px-2 py-0.5 text-[9px] font-bold text-[#B45309]">
                In Progress
              </span>
            </div>
            <p className="text-[11px] text-[#64748B] mt-1 leading-relaxed">
              Full tab-linked idea sorting is being built. Capture quick voice or text thoughts below in the meantime.
            </p>
          </div>
          <ReadAloudButton
            text="Idea Parking Lot is currently in progress. You can speak or type quick notes here and listen back anytime."
            language={language}
            compact
          />
        </div>

        <form onSubmit={(e) => void handleAddIdea(e)} className="space-y-2">
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={langMeta.placeholder}
              className="flex-1 rounded-xl border border-[#E2E8F0] bg-[#F8F9FC] px-3 py-2 text-xs text-[#1E1B4B] placeholder:text-[#94A3B8] focus:border-[#331E6D] focus:bg-white focus:outline-none"
            />
            <VoiceInputButton
              language={language}
              compact
              onTranscript={(text) => setDraft((prev) => (prev ? `${prev} ${text}` : text))}
              onStatusChange={setVoiceStatus}
            />
            <button
              type="submit"
              disabled={!draft.trim()}
              className="pp-cta-gradient inline-flex h-8 items-center gap-1 rounded-xl px-3 text-xs font-bold text-white shadow-xs disabled:opacity-45 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              Park
            </button>
          </div>
          {voiceStatus && (
            <p className="text-[10px] font-medium text-[#331E6D] px-1 truncate">{voiceStatus}</p>
          )}
        </form>
      </section>

      {ideas.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#CBD5E1] bg-white/70 p-6 text-center space-y-1.5">
          <Lightbulb className="h-5 w-5 text-[#94A3B8] mx-auto" />
          <div className="text-xs font-bold text-[#475569]">No parked ideas yet</div>
          <p className="text-[11px] text-[#64748B]">
            Tap the mic or type a thought above to save it locally.
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {ideas.map((idea) => (
            <div
              key={idea.id}
              className="rounded-2xl border border-[#E2E8F0] bg-white p-3 shadow-xs flex items-start justify-between gap-2"
            >
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium text-[#1E1B4B] break-words">{idea.text}</p>
                <span className="mt-1 block text-[10px] text-[#94A3B8]">
                  {new Date(idea.createdAt).toLocaleString([], {
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                <ReadAloudButton text={idea.text} language={language} compact />
                <button
                  type="button"
                  onClick={() => void handleDelete(idea.id)}
                  title="Delete idea"
                  aria-label="Delete idea"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#E2E8F0] bg-white text-[#94A3B8] hover:border-[#FECACA] hover:bg-[#FEF2F2] hover:text-[#DC2626] cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
