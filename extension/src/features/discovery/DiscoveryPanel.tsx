import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Compass,
  Eraser,
  Globe,
  Search,
  Sparkles,
} from 'lucide-react';
import { sendToActiveTab } from '../../shared/messages';
import type { ExecutionLayer, LanguageCode, PageContext } from '../../shared/types';
import { LANGUAGE_META } from '../../shared/voiceClient';
import { ReadAloudButton } from '../../sidepanel/ReadAloudButton';
import { VoiceInputButton } from '../../sidepanel/VoiceInputButton';
import { requestSmartNavigate, type SmartNavigateMatch } from './navigateClient';

interface DiscoveryPanelProps {
  language: LanguageCode;
  incomingQuery?: string | null;
  onConsumeIncomingQuery?: () => void;
  onLayerChange: (layer: ExecutionLayer) => void;
}

const QUICK_CHIPS = ['Pricing', 'Login / Sign in', 'Contact', 'Downloads'];

export const DiscoveryPanel: React.FC<DiscoveryPanelProps> = ({
  language,
  incomingQuery,
  onConsumeIncomingQuery,
  onLayerChange,
}) => {
  const [pageContext, setPageContext] = useState<PageContext | null>(null);
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<SmartNavigateMatch[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [poweredBy, setPoweredBy] = useState<string>('');
  const [voiceStatus, setVoiceStatus] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const spotlightMatch = useCallback(
    async (match: SmartNavigateMatch, index: number, total: number) => {
      onLayerChange('LAYER_C_DOM');
      const hl = await sendToActiveTab({
        type: 'HIGHLIGHT_ELEMENT',
        payload: {
          selector: match.selector,
          message: `${match.label} (${index + 1}/${total})${match.reason ? ` — ${match.reason}` : ''}`,
          variant: 'spotlight',
          textFallback: match.label,
        },
      });
      if (hl.ok) {
        setStatusMessage(`Spotlighting ${index + 1} of ${total}: "${match.label}"`);
        setErrorMessage(null);
      } else {
        setErrorMessage(hl.error ?? `Could not highlight "${match.label}" on page.`);
      }
    },
    [onLayerChange]
  );

  const runSmartSearch = useCallback(
    async (overrideQuery?: string) => {
      const targetQuery = (overrideQuery ?? query).trim();
      setLoading(true);
      setErrorMessage(null);
      setStatusMessage(null);
      onLayerChange('LAYER_A_STRUCTURED');

      try {
        const [ctx, extracted] = await Promise.all([
          sendToActiveTab({ type: 'PING_PAGE' }),
          sendToActiveTab({ type: 'EXTRACT_PAGE_SECTIONS' }),
        ]);
        setPageContext(ctx);

        if (!extracted.sections.length) {
          setMatches([]);
          setErrorMessage('No navigable headings or interactive sections found on this page.');
          return;
        }

        const result = await requestSmartNavigate(
          targetQuery || 'key sections',
          extracted.url,
          extracted.title,
          extracted.sections
        );

        setMatches(result.matches);
        setPoweredBy(result.poweredBy);
        setActiveIndex(0);

        if (result.matches.length > 0) {
          await spotlightMatch(result.matches[0], 0, result.matches.length);
        } else {
          setErrorMessage('No matching sections found. Try another keyword.');
        }
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Unable to reach active tab.');
      } finally {
        setLoading(false);
      }
    },
    [onLayerChange, query, spotlightMatch]
  );

  useEffect(() => {
    if (!incomingQuery?.trim()) return;
    const text = incomingQuery.trim();
    setQuery(text);
    onConsumeIncomingQuery?.();
    void runSmartSearch(text);
  }, [incomingQuery, onConsumeIncomingQuery, runSmartSearch]);

  const handleCycle = async (delta: -1 | 1) => {
    if (matches.length === 0) return;
    const nextIdx = (activeIndex + delta + matches.length) % matches.length;
    setActiveIndex(nextIdx);
    await spotlightMatch(matches[nextIdx], nextIdx, matches.length);
  };

  const handleClearOverlay = async () => {
    setErrorMessage(null);
    try {
      await sendToActiveTab({ type: 'CLEAR_HIGHLIGHTS' });
      setStatusMessage('Cleared page spotlight.');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to clear overlay.');
    }
  };

  const langMeta = LANGUAGE_META[language] ?? LANGUAGE_META.EN;
  const activeMatch = matches[activeIndex];

  return (
    <div className="space-y-3.5">
      <div className="rounded-2xl border border-[#E2E8F0] bg-white p-4 shadow-xs space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5">
              <Compass className="h-4 w-4 text-[#331E6D]" />
              <h2 className="text-sm font-bold text-[#1E1B4B]">Smart Navigate</h2>
            </div>
            <p className="text-[11px] text-[#64748B] mt-1 leading-relaxed">
              Ask what section or button you need — Surfie finds matching areas on the page and spotlights them one by one.
            </p>
          </div>
          <ReadAloudButton
            text={
              activeMatch
                ? `Found ${matches.length} matches. Currently highlighting ${activeMatch.label}. ${activeMatch.reason}`
                : 'Type or speak what you are looking for on this webpage, and Surfie will spotlight it.'
            }
            language={language}
            compact
          />
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runSmartSearch();
          }}
          className="space-y-2"
        >
          <div className="flex items-center gap-1.5">
            <div className="relative flex-1">
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={langMeta.placeholder}
                className="w-full rounded-xl border border-[#E2E8F0] bg-[#F8F9FC] pl-3 pr-8 py-2 text-xs text-[#1E1B4B] placeholder:text-[#94A3B8] focus:border-[#331E6D] focus:bg-white focus:outline-none"
              />
              <Search className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[#94A3B8]" />
            </div>
            <VoiceInputButton
              language={language}
              compact
              onTranscript={(text) => setQuery(text)}
              onStatusChange={setVoiceStatus}
            />
          </div>

          <div className="flex flex-wrap gap-1">
            {QUICK_CHIPS.map((chip) => (
              <button
                key={chip}
                type="button"
                onClick={() => {
                  setQuery(chip);
                  void runSmartSearch(chip);
                }}
                className="rounded-lg border border-[#E2E8F0] bg-[#F8F9FC] px-2 py-0.5 text-[10px] font-semibold text-[#475569] hover:border-[#331E6D]/40 hover:bg-[#F3F0FF] hover:text-[#331E6D] cursor-pointer"
              >
                {chip}
              </button>
            ))}
          </div>

          {voiceStatus && (
            <p className="text-[10px] font-medium text-[#331E6D] px-1 truncate">{voiceStatus}</p>
          )}

          <div className="flex items-center gap-2 pt-0.5">
            <button
              type="submit"
              disabled={loading}
              className="pp-cta-gradient flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold text-white shadow-sm cursor-pointer disabled:opacity-65"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {loading ? 'Finding Sections…' : 'Find & Spotlight'}
            </button>

            <button
              type="button"
              onClick={() => void handleClearOverlay()}
              className="inline-flex items-center gap-1 rounded-xl border border-[#E2E8F0] bg-[#F8F9FC] px-3 py-2 text-xs font-semibold text-[#475569] hover:bg-[#F1F5F9] cursor-pointer"
            >
              <Eraser className="h-3.5 w-3.5" />
              Clear
            </button>
          </div>
        </form>

        {statusMessage && (
          <div className="flex items-center gap-2 rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] px-3 py-2 text-[11px] font-semibold text-[#059669]">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{statusMessage}</span>
          </div>
        )}

        {errorMessage && (
          <div className="flex items-center gap-2 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[11px] font-semibold text-[#D97706]">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>{errorMessage}</span>
          </div>
        )}
      </div>

      {matches.length > 0 && (
        <section className="rounded-2xl border border-[#E2E8F0] bg-white p-3.5 shadow-xs space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-bold text-[#1E1B4B]">
                Matches ({activeIndex + 1} of {matches.length})
              </h3>
              {poweredBy && <p className="text-[10px] text-[#64748B]">{poweredBy}</p>}
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => void handleCycle(-1)}
                disabled={matches.length <= 1}
                aria-label="Previous match"
                className="inline-flex items-center gap-0.5 rounded-lg border border-[#E2E8F0] bg-[#F8F9FC] px-2 py-1 text-[10px] font-bold text-[#331E6D] hover:bg-[#F3F0FF] disabled:opacity-45 cursor-pointer"
              >
                <ChevronLeft className="h-3.5 w-3.5" /> Prev
              </button>
              <button
                type="button"
                onClick={() => void handleCycle(1)}
                disabled={matches.length <= 1}
                aria-label="Next match"
                className="inline-flex items-center gap-0.5 rounded-lg border border-[#E2E8F0] bg-[#F8F9FC] px-2 py-1 text-[10px] font-bold text-[#331E6D] hover:bg-[#F3F0FF] disabled:opacity-45 cursor-pointer"
              >
                Next <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <ul className="space-y-1.5">
            {matches.map((match, idx) => {
              const selected = idx === activeIndex;
              return (
                <li key={`${match.selector}-${idx}`}>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveIndex(idx);
                      void spotlightMatch(match, idx, matches.length);
                    }}
                    className={`w-full rounded-xl border p-2.5 text-left transition cursor-pointer ${
                      selected
                        ? 'border-[#331E6D] bg-[#F5F3FF]'
                        : 'border-[#E2E8F0] bg-[#F8F9FC] hover:border-[#331E6D]/40'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-bold text-[#1E1B4B]">{match.label}</span>
                      <span className="shrink-0 rounded-full border border-[#DDD6FE] bg-white px-2 py-0.5 text-[10px] font-bold text-[#331E6D]">
                        {Math.round(match.confidence * 100)}%
                      </span>
                    </div>
                    {match.reason && (
                      <p className="mt-1 text-[11px] text-[#475569] leading-snug">{match.reason}</p>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {pageContext && (
        <div className="rounded-2xl border border-[#E2E8F0] bg-white p-3.5 shadow-xs space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#1E1B4B]">
              <Globe className="h-3.5 w-3.5 text-[#331E6D]" />
              Active Page
            </span>
            <span className="rounded-full bg-[#F3F0FF] px-2 py-0.5 text-[10px] font-bold text-[#331E6D] uppercase">
              {pageContext.detectedDomainType}
            </span>
          </div>
          <div className="text-xs font-semibold text-[#1E1B4B] truncate">{pageContext.title}</div>
          <div className="font-mono text-[10px] text-[#64748B] truncate">{pageContext.url}</div>
        </div>
      )}
    </div>
  );
};
