import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Compass,
  Crosshair,
  Eraser,
  Globe,
  Link2,
  Loader2,
  MousePointerClick,
  Search,
  Sparkles,
} from 'lucide-react';
import { sendToActiveTab, sendToTab, type PandaMessage } from '../../shared/messages';
import type { ExecutionLayer, LanguageCode, PageLink, PageSection } from '../../shared/types';
import { LANGUAGE_META, resolveBackendBaseUrl } from '../../shared/voiceClient';
import { useDemoMode } from '../../sidepanel/DemoModeContext';
import { ReadAloudButton } from '../../sidepanel/ReadAloudButton';
import { VoiceInputButton } from '../../sidepanel/VoiceInputButton';

interface DiscoveryPanelProps {
  language: LanguageCode;
  incomingQuery?: string | null;
  onConsumeIncomingQuery?: () => void;
  onLayerChange: (layer: ExecutionLayer) => void;
}

interface NavigateMatch {
  selector: string;
  snippet: string;
  reason: string;
  kind?: 'content' | 'link' | 'action';
  href?: string | null;
}

interface LinkedPageResult {
  url: string;
  title: string;
  snippet: string;
  reason: string;
  target_quote?: string;
  source_selector?: string;
  needs_browser_visit?: boolean;
  hop_path?: string[];
}

interface NavigateApiResponse {
  summary: string;
  matches: NavigateMatch[];
  linked_results?: LinkedPageResult[];
  pages_checked?: number;
  execution_layer?: ExecutionLayer;
  powered_by?: string;
}

interface PageMeta {
  url: string;
  title: string;
  sectionCount: number;
  linkCount: number;
}

const QUICK_SUGGESTIONS = ['pricing', 'refund policy', 'contact', 'deadlines'];

const LOCAL_STOPWORDS = new Set([
  'the',
  'a',
  'an',
  'is',
  'are',
  'to',
  'of',
  'in',
  'on',
  'for',
  'with',
  'where',
  'what',
  'how',
  'find',
  'show',
  'me',
  'this',
  'page',
  'about',
  'section',
  'button',
  'link',
  'can',
  'i',
  'do',
  'does',
  'please',
  'my',
]);

function normalizeUrlKey(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname.replace(/\/+$/, '') || '/';
    return `${u.origin.toLowerCase()}${path}${u.search}`;
  } catch {
    return url.trim().toLowerCase();
  }
}

function cleanDisplayPath(url: string): string {
  try {
    const u = new URL(url);
    return `${u.hostname}${u.pathname}${u.search}`.slice(0, 72);
  } catch {
    return url.slice(0, 72);
  }
}

function runLocalKeywordFallback(
  query: string,
  sections: PageSection[],
  links: PageLink[],
  allowLinks: boolean
): { summary: string; matches: NavigateMatch[]; linkedResults: LinkedPageResult[] } {
  const cleaned = query.trim().replace(/\s+/g, ' ');
  if (!sections.length && !links.length) {
    return {
      summary: 'No readable sections or links were found on this page.',
      matches: [],
      linkedResults: [],
    };
  }

  const words = (cleaned.toLowerCase().match(/[a-z0-9]{2,}/g) ?? []).filter(
    (w) => !LOCAL_STOPWORDS.has(w)
  );
  const phrase = words.join(' ') || cleaned.toLowerCase();

  const scored: Array<{ score: number; idx: number; sec: PageSection; reason: string }> = [];
  sections.forEach((sec, idx) => {
    const lower = sec.text.toLowerCase();
    let score = 0;
    let reason = '';

    if (phrase.length >= 2 && lower.includes(phrase)) {
      score = 10 + (['h1', 'h2', 'h3', 'h4', 'button', 'a', 'label'].includes(sec.tag) ? 2 : 0);
      reason = `Matches "${phrase}" in ${sec.tag}`;
    } else if (words.length > 0) {
      const hits = words.filter((w) => lower.includes(w));
      if (hits.length > 0) {
        score = (hits.length / words.length) * 8;
        reason = `Contains ${hits.map((h) => `"${h}"`).join(', ')}`;
      }
    }

    if (score > 0) {
      scored.push({ score, idx, sec, reason });
    }
  });

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);

  const seenSelectors = new Set<string>();
  const matches: NavigateMatch[] = [];
  for (const item of scored) {
    if (seenSelectors.has(item.sec.selector)) continue;
    seenSelectors.add(item.sec.selector);
    const kind: NavigateMatch['kind'] =
      item.sec.href || item.sec.tag === 'a'
        ? 'link'
        : item.sec.interactive || item.sec.tag === 'button' || item.sec.tag === 'summary'
          ? 'action'
          : 'content';
    matches.push({
      selector: item.sec.selector,
      snippet: item.sec.text.slice(0, 160),
      reason: item.reason,
      kind,
      href: item.sec.href ?? null,
    });
    if (matches.length >= 5) break;
  }

  const linkedResults: LinkedPageResult[] = [];
  if (allowLinks && links.length) {
    const scoredLinks: Array<{ score: number; idx: number; link: PageLink }> = [];
    links.forEach((lnk, idx) => {
      let pathPart = lnk.href;
      try {
        pathPart = new URL(lnk.href).pathname.replace(/[/_-]+/g, ' ');
      } catch {
        // keep raw href
      }
      const hay = `${lnk.text} ${pathPart}`.toLowerCase();
      let score = 0;
      if (phrase.length >= 2 && hay.includes(phrase)) {
        score = 10;
      } else if (words.length > 0) {
        const hits = words.filter((w) => hay.includes(w));
        if (hits.length > 0) score = (hits.length / words.length) * 8;
      }
      if (score >= 4) {
        scoredLinks.push({ score, idx, link: lnk });
      }
    });
    scoredLinks.sort((a, b) => b.score - a.score || a.idx - b.idx);
    for (const item of scoredLinks.slice(0, 4)) {
      linkedResults.push({
        url: item.link.href,
        title: item.link.text || item.link.href,
        snippet: `Navigable ${item.link.area} link: ${item.link.text}`,
        reason: `Link matches "${cleaned.slice(0, 48)}"`,
        target_quote: '',
        source_selector: item.link.selector,
        needs_browser_visit: true,
        hop_path: item.link.text ? [item.link.text] : [],
      });
    }
  }

  const summary = matches.length || linkedResults.length
    ? `Found ${matches.length} on-page match(es) and ${linkedResults.length} matching link(s) locally for "${cleaned.slice(0, 60)}".`
    : `No local matches found for "${cleaned.slice(0, 60)}" while backend is offline.`;

  return { summary, matches, linkedResults };
}

async function waitForTabLoad(tabId: number, timeoutMs = 12_000): Promise<void> {
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      window.clearTimeout(timer);
      // Allow brief SPA hydration settle after status=complete
      window.setTimeout(resolve, 600);
    };

    const onUpdated = (updatedId: number, info: { status?: string }) => {
      if (updatedId === tabId && info.status === 'complete') {
        finish();
      }
    };

    const timer = window.setTimeout(finish, timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
  });
}

export const DiscoveryPanel: React.FC<DiscoveryPanelProps> = ({
  language,
  incomingQuery,
  onConsumeIncomingQuery,
  onLayerChange,
}) => {
  const { demoMode } = useDemoMode();
  const [query, setQuery] = useState('');
  const [followLinks, setFollowLinks] = useState(true);
  const [voiceStatus, setVoiceStatus] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [navigatingUrl, setNavigatingUrl] = useState<string | null>(null);
  const [summary, setSummary] = useState<string | null>(null);
  const [matches, setMatches] = useState<NavigateMatch[]>([]);
  const [linkedResults, setLinkedResults] = useState<LinkedPageResult[]>([]);
  const [pagesChecked, setPagesChecked] = useState<number>(1);
  const [activeIndex, setActiveIndex] = useState<number>(0);
  const [spotlightActive, setSpotlightActive] = useState(false);
  const [poweredBy, setPoweredBy] = useState<string | null>(null);
  const [offlineNotice, setOfflineNotice] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [pageMeta, setPageMeta] = useState<PageMeta | null>(null);
  const [visitedUrls, setVisitedUrls] = useState<string[]>([]);
  const [navTrail, setNavTrail] = useState<string[]>([]);

  const matchesRef = useRef<NavigateMatch[]>([]);
  const activeIndexRef = useRef<number>(0);
  matchesRef.current = matches;
  activeIndexRef.current = activeIndex;

  const spotlightMatchAt = useCallback(
    async (list: NavigateMatch[], index: number): Promise<boolean> => {
      if (!list.length) return false;
      const safeIndex = ((index % list.length) + list.length) % list.length;
      const match = list[safeIndex];
      setActiveIndex(safeIndex);
      activeIndexRef.current = safeIndex;

      try {
        const hl = await sendToActiveTab({
          type: 'HIGHLIGHT_ELEMENT',
          payload: {
            selector: match.selector,
            message: match.reason || match.snippet,
            detail: match.snippet,
            variant: 'spotlight',
            matchNumber: safeIndex + 1,
            matchTotal: list.length,
            fallbackText: match.snippet.slice(0, 60),
          },
        });
        if (hl.ok) {
          setSpotlightActive(true);
          setErrorMessage(null);
          return true;
        }
        setSpotlightActive(false);
        setErrorMessage(
          hl.error ?? `Match ${safeIndex + 1} is currently hidden or off-screen.`
        );
        return false;
      } catch (err) {
        setSpotlightActive(false);
        setErrorMessage(
          err instanceof Error ? err.message : 'Unable to spotlight element on active tab.'
        );
        return false;
      }
    },
    []
  );

  const handleStep = useCallback(
    async (direction: 'prev' | 'next') => {
      const list = matchesRef.current;
      if (!list.length) return;
      const current = activeIndexRef.current;
      const nextIndex =
        direction === 'next'
          ? (current + 1) % list.length
          : (current - 1 + list.length) % list.length;
      await spotlightMatchAt(list, nextIndex);
    },
    [spotlightMatchAt]
  );

  useEffect(() => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.onMessage) return;

    const listener = (message: PandaMessage) => {
      if (message?.type !== 'NAVIGATE_SPOTLIGHT_STEP') return;
      const { direction } = message.payload;
      if (direction === 'close') {
        setSpotlightActive(false);
        return;
      }
      void handleStep(direction);
    };

    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, [handleStep]);

  const executeNavigate = useCallback(
    async (
      rawQuery: string,
      options?: { visitedUrls?: string[]; trailLabel?: string; keepTrail?: boolean }
    ) => {
      const cleaned = rawQuery.trim();
      if (!cleaned) {
        setErrorMessage('Enter or speak what you want to find on this site.');
        return;
      }

      const activeVisited = options?.visitedUrls ?? [];
      if (!options?.keepTrail) {
        setVisitedUrls([]);
        setNavTrail([]);
      } else if (options.trailLabel) {
        setNavTrail((prev) => [...prev.slice(-3), options.trailLabel!]);
      }

      setLoading(true);
      setErrorMessage(null);
      setOfflineNotice(null);
      setSummary(null);
      setMatches([]);
      setLinkedResults([]);
      setPagesChecked(1);
      setActiveIndex(0);
      setSpotlightActive(false);
      setPoweredBy(null);

      try {
        const extracted = await sendToActiveTab({ type: 'EXTRACT_PAGE_SECTIONS' });
        setPageMeta({
          url: extracted.url,
          title: extracted.title,
          sectionCount: extracted.sections.length,
          linkCount: extracted.links.length,
        });

        let resultSummary = '';
        let resultMatches: NavigateMatch[] = [];
        let resultLinked: LinkedPageResult[] = [];
        let checkedCount = 1;
        let layer: ExecutionLayer = 'LAYER_C_DOM';
        let sourceLabel = 'FastAPI + Gemini Flash';

        try {
          const baseUrl = await resolveBackendBaseUrl();
          const controller = new AbortController();
          const timer = window.setTimeout(() => controller.abort(), 22_000);

          let res: Response;
          try {
            res = await fetch(`${baseUrl}/api/explore/navigate`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                query: cleaned,
                language,
                url: extracted.url,
                title: extracted.title,
                sections: extracted.sections,
                links: extracted.links,
                allow_crawl: followLinks,
                visited_urls: activeVisited,
              }),
              signal: controller.signal,
            });
          } finally {
            window.clearTimeout(timer);
          }

          if (!res.ok) {
            let detail = `Backend returned ${res.status}`;
            try {
              const errBody = (await res.json()) as { detail?: string };
              if (errBody.detail) detail = errBody.detail;
            } catch {
              // ignore JSON parse failure
            }
            throw new Error(detail);
          }

          const data = (await res.json()) as NavigateApiResponse;
          resultSummary = (data.summary || '').trim();
          resultMatches = Array.isArray(data.matches) ? data.matches.slice(0, 5) : [];
          resultLinked = Array.isArray(data.linked_results)
            ? data.linked_results.slice(0, 4)
            : [];
          checkedCount =
            typeof data.pages_checked === 'number' && data.pages_checked >= 1
              ? data.pages_checked
              : 1;
          layer =
            data.execution_layer === 'LAYER_A_STRUCTURED'
              ? 'LAYER_A_STRUCTURED'
              : 'LAYER_C_DOM';
          sourceLabel = data.powered_by || 'FastAPI + Gemini Flash';
        } catch (backendErr) {
          const fallback = runLocalKeywordFallback(
            cleaned,
            extracted.sections,
            extracted.links,
            followLinks
          );
          resultSummary = fallback.summary;
          resultMatches = fallback.matches;
          resultLinked = fallback.linkedResults;
          checkedCount = 1;
          layer = 'LAYER_A_STRUCTURED';
          sourceLabel = 'Offline Local Keyword Fallback';
          setOfflineNotice(
            backendErr instanceof Error
              ? `${backendErr.message} — using local page & link search.`
              : 'Backend unavailable — using local page & link search.'
          );
        }

        onLayerChange(layer);
        setSummary(resultSummary);
        setMatches(resultMatches);
        matchesRef.current = resultMatches;
        setLinkedResults(resultLinked);
        setPagesChecked(checkedCount);
        setPoweredBy(sourceLabel);

        if (resultMatches.length > 0) {
          await spotlightMatchAt(resultMatches, 0);
        } else {
          await sendToActiveTab({ type: 'CLEAR_HIGHLIGHTS' }).catch(() => undefined);
        }
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Unable to inspect active tab.');
      } finally {
        setLoading(false);
      }
    },
    [followLinks, language, onLayerChange, spotlightMatchAt]
  );

  useEffect(() => {
    if (!incomingQuery?.trim()) return;
    const incoming = incomingQuery.trim();
    setQuery(incoming);
    onConsumeIncomingQuery?.();
    void executeNavigate(incoming);
  }, [incomingQuery, onConsumeIncomingQuery, executeNavigate]);

  const handleGoAndSpotlight = useCallback(
    async (item: LinkedPageResult) => {
      const targetUrl = (item.url || '').trim();
      if (!targetUrl) return;
      setNavigatingUrl(targetUrl);
      setErrorMessage(null);

      try {
        const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!activeTab?.id) {
          throw new Error('No active browser tab found.');
        }

        const prevUrl = pageMeta?.url || activeTab.url || '';
        const nextVisited = Array.from(
          new Set(
            [...visitedUrls, prevUrl]
              .filter(Boolean)
              .map(normalizeUrlKey)
          )
        );
        setVisitedUrls(nextVisited);

        await chrome.tabs.update(activeTab.id, { url: targetUrl });
        await waitForTabLoad(activeTab.id);

        const quote = (item.target_quote || '').trim();
        if (quote && !item.needs_browser_visit) {
          let spotlightOk = false;
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              const res = await sendToTab(activeTab.id, {
                type: 'SPOTLIGHT_BY_TEXT',
                payload: {
                  quote,
                  message: item.reason || item.title,
                  detail: item.snippet,
                  matchNumber: 1,
                  matchTotal: 1,
                },
              });
              if (res.ok) {
                spotlightOk = true;
                setSpotlightActive(true);
                setMatches([
                  {
                    selector: res.matchedSelector || 'body',
                    snippet: item.snippet,
                    reason: item.reason,
                    kind: 'content',
                  },
                ]);
                setActiveIndex(0);
                setSummary(item.snippet || item.reason);
                setLinkedResults([]);
                setPagesChecked(1);
                setNavTrail((prev) => [...prev.slice(-3), item.title]);
                setPageMeta({
                  url: targetUrl,
                  title: item.title,
                  sectionCount: 1,
                  linkCount: 0,
                });
                break;
              }
            } catch {
              if (attempt === 0) {
                await new Promise((r) => window.setTimeout(r, 700));
              }
            }
          }
          if (spotlightOk) return;
        }

        // Fallback or needs_browser_visit (auth/SPA): scan the newly opened page live
        await executeNavigate(query, {
          visitedUrls: nextVisited,
          trailLabel: item.title,
          keepTrail: true,
        });
      } catch (err) {
        setErrorMessage(
          err instanceof Error ? err.message : 'Unable to navigate to destination page.'
        );
      } finally {
        setNavigatingUrl(null);
      }
    },
    [executeNavigate, pageMeta?.url, query, visitedUrls]
  );

  const handleClickAndScan = useCallback(
    async (match: NavigateMatch) => {
      setErrorMessage(null);
      setLoading(true);
      try {
        const res = await sendToActiveTab({
          type: 'CLICK_NAV_ELEMENT',
          payload: {
            selector: match.selector,
            fallbackText: match.snippet.slice(0, 80),
          },
        });
        if (!res.ok) {
          setErrorMessage(res.error ?? 'Could not activate control.');
          setLoading(false);
          return;
        }
        await new Promise((r) => window.setTimeout(r, 750));
        await executeNavigate(query, {
          visitedUrls,
          trailLabel: res.clickedText || match.snippet.slice(0, 32),
          keepTrail: true,
        });
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Unable to click control.');
        setLoading(false);
      }
    },
    [executeNavigate, query, visitedUrls]
  );

  const handleShowLinkHere = async (selector: string, label: string, snippet: string) => {
    if (!selector) return;
    setErrorMessage(null);
    try {
      const hl = await sendToActiveTab({
        type: 'HIGHLIGHT_ELEMENT',
        payload: {
          selector,
          message: `Link: ${label}`,
          detail: snippet,
          variant: 'spotlight',
          fallbackText: label.slice(0, 50),
        },
      });
      if (hl.ok) {
        setSpotlightActive(true);
      } else {
        setErrorMessage(hl.error ?? 'Link is inside a collapsed menu or off-screen.');
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to spotlight link.');
    }
  };

  const handleClearOverlay = async () => {
    setErrorMessage(null);
    try {
      await sendToActiveTab({ type: 'CLEAR_HIGHLIGHTS' });
      setSpotlightActive(false);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to clear overlay.');
    }
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void executeNavigate(query);
  };

  const langMeta = LANGUAGE_META[language] ?? LANGUAGE_META.EN;
  const activeMatch = matches[activeIndex] ?? null;
  const readAloudPayload = summary
    ? activeMatch
      ? `${summary} Match ${activeIndex + 1} of ${matches.length}: ${activeMatch.reason}. ${activeMatch.snippet}`
      : summary
    : 'Smart Navigate searches the active page and linked pages by meaning, navigates to answers, and spotlights matches.';

  return (
    <div className="space-y-3.5">
      <form
        onSubmit={handleFormSubmit}
        className="rounded-2xl border border-[#E2E8F0] bg-white p-4 surfie-card space-y-3"
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5">
              <h2 className="font-display text-[16px] font-extrabold text-[#0F172A]">Smart Navigate</h2>
              <span className="rounded-full bg-[#EFF6FF] border border-[#BFDBFE] px-2 py-0.5 text-[10px] font-bold text-[#0284C7]">
                Site-Wide AI
              </span>
            </div>
            <p className="text-[12.5px] text-[#475569] mt-1 leading-relaxed">
              Searches this page &amp; navigable links, follows pages to find answers, and spotlights matches.
            </p>
          </div>
          <ReadAloudButton text={readAloudPayload} language={language} compact />
        </div>

        {/* Multilingual Voice / Text Query */}
        <div className="space-y-1">
          <div className="flex items-center gap-1.5">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#94A3B8]" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={langMeta.placeholder}
                className="w-full rounded-xl border border-[#E2E8F0] bg-[#F4F7FB] pl-9 pr-3 py-2 text-[13px] text-[#0F172A] placeholder:text-[#94A3B8] focus:border-[#2563EB] focus:bg-white focus:outline-none"
              />
            </div>
            <VoiceInputButton
              language={language}
              compact
              onTranscript={(text) => setQuery(text)}
              onStatusChange={setVoiceStatus}
            />
          </div>
          {voiceStatus && (
            <p className="text-[10px] font-medium text-[#0284C7] px-1 truncate">{voiceStatus}</p>
          )}
        </div>

        {/* Follow Links Toggle */}
        <div className="flex items-center justify-between gap-2 px-0.5">
          <label className="inline-flex items-center gap-2 text-[11px] font-semibold text-[#475569] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={followLinks}
              onChange={(e) => setFollowLinks(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-[#CBD5E1] accent-[#2563EB]"
            />
            <span className="inline-flex items-center gap-1">
              <Compass className="h-3 w-3 text-[#2563EB]" />
              Follow navigable links
            </span>
          </label>

          {navTrail.length > 0 && (
            <span className="text-[10px] font-medium text-[#64748B] truncate max-w-[150px]">
              Path: {navTrail.join(' › ')}
            </span>
          )}
        </div>

        {/* Quick Suggestion Chips */}
        {!summary && !loading && (
          <div className="flex flex-wrap gap-1.5">
            {QUICK_SUGGESTIONS.map((chip) => (
              <button
                key={chip}
                type="button"
                onClick={() => {
                  setQuery(chip);
                  void executeNavigate(chip);
                }}
                className="rounded-full border border-[#E2E8F0] bg-[#F4F7FB] px-2.5 py-1 text-[10px] font-semibold text-[#475569] hover:border-[#0EA5E9]/60 hover:bg-[#EFF6FF] hover:text-[#0284C7] cursor-pointer"
              >
                {chip}
              </button>
            ))}
          </div>
        )}

        <div className="flex items-center gap-2">
          <button
            type="submit"
            disabled={loading || navigatingUrl !== null}
            className="pp-cta-gradient flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2.5 text-[13px] font-bold text-white cursor-pointer disabled:opacity-65"
          >
            {loading ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {followLinks ? 'Scanning Site…' : 'Scanning Page…'}
              </>
            ) : (
              <>
                <Sparkles className="h-3.5 w-3.5" />
                Find &amp; Spotlight
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => void handleClearOverlay()}
            className="inline-flex items-center gap-1 rounded-xl border border-[#E2E8F0] bg-[#F4F7FB] px-3 py-2 text-xs font-semibold text-[#475569] hover:bg-[#E2E8F0]/50 cursor-pointer"
          >
            <Eraser className="h-3.5 w-3.5" />
            Clear
          </button>
        </div>

        {demoMode && offlineNotice && (
          <div className="flex items-start gap-2 rounded-xl border border-[#FDE68A] bg-[#FEF3C7] px-3 py-2 text-[11px] font-medium text-[#D97706]">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
            <span>{offlineNotice}</span>
          </div>
        )}

        {errorMessage && (
          <div className="flex items-start gap-2 rounded-xl border border-[#FECACA] bg-[#FEE2E2] px-3 py-2 text-[11px] font-semibold text-[#DC2626]">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
            <span>{errorMessage}</span>
          </div>
        )}
      </form>

      {/* Summary & Results */}
      {summary && (
        <div className="surfie-animate-in rounded-2xl border border-[#E2E8F0] bg-white p-4 surfie-card space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-1 min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-xs font-bold text-[#0F172A]">Answer</span>
                {pagesChecked > 1 && (
                  <span className="rounded-full bg-[#ECFDF5] border border-[#A7F3D0] px-2 py-0.5 text-[9px] font-bold text-[#059669]">
                    Checked {pagesChecked} pages
                  </span>
                )}
                {demoMode && poweredBy && (
                  <span className="rounded-full bg-[#F1F5F9] px-2 py-0.5 text-[9px] font-bold text-[#475569]">
                    {poweredBy}
                  </span>
                )}
              </div>
              <p className="text-xs text-[#475569] leading-relaxed">{summary}</p>
            </div>
            <ReadAloudButton text={summary} language={language} compact />
          </div>

          {/* Destination Linked Pages */}
          {linkedResults.length > 0 && (
            <div className="space-y-2 pt-1">
              <div className="flex items-center gap-1.5 text-[11px] font-bold text-[#0284C7]">
                <Link2 className="h-3.5 w-3.5" />
                <span>Found on Linked Pages</span>
              </div>

              {linkedResults.map((item, idx) => {
                const isJumping = navigatingUrl === item.url;
                return (
                  <div
                    key={`${item.url}-${idx}`}
                    className="rounded-xl border border-[#BFDBFE] bg-[#F0F9FF]/60 p-3 space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-0.5">
                        {item.hop_path && item.hop_path.length > 0 && (
                          <div className="text-[9px] font-bold text-[#0284C7] uppercase tracking-wide truncate">
                            {item.hop_path.join(' › ')}
                          </div>
                        )}
                        <div className="text-xs font-bold text-[#0F172A] truncate">
                          {item.title}
                        </div>
                        <div className="font-mono text-[10px] text-[#64748B] truncate">
                          {cleanDisplayPath(item.url)}
                        </div>
                      </div>
                      <ReadAloudButton
                        text={`${item.title}. ${item.reason}. ${item.snippet}`}
                        language={language}
                        compact
                      />
                    </div>

                    <div className="text-[11px] font-semibold text-[#2563EB]">{item.reason}</div>
                    <p className="text-[11px] text-[#475569] leading-snug line-clamp-3">
                      {item.snippet}
                    </p>

                    <div className="flex items-center gap-1.5 pt-0.5">
                      <button
                        type="button"
                        disabled={navigatingUrl !== null || loading}
                        onClick={() => void handleGoAndSpotlight(item)}
                        className="pp-cta-gradient flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-bold text-white cursor-pointer disabled:opacity-65"
                      >
                        {isJumping ? (
                          <>
                            <Loader2 className="h-3 w-3 animate-spin" />
                            Opening…
                          </>
                        ) : (
                          <>
                            <ArrowUpRight className="h-3.5 w-3.5" />
                            {item.needs_browser_visit ? 'Open & Scan' : 'Go & Spotlight'}
                          </>
                        )}
                      </button>

                      {item.source_selector && (
                        <button
                          type="button"
                          onClick={() =>
                            void handleShowLinkHere(
                              item.source_selector!,
                              item.title,
                              item.reason
                            )
                          }
                          title="Highlight this link on the current page"
                          className="inline-flex items-center gap-1 rounded-lg border border-[#BFDBFE] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#0284C7] hover:bg-[#EFF6FF] cursor-pointer"
                        >
                          <Crosshair className="h-3 w-3" />
                          Show link here
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Current-Page Spotlight Matches */}
          {matches.length > 0 && (
            <div className="space-y-2.5 pt-1">
              <div className="flex items-center justify-between gap-2 rounded-xl border border-[#BFDBFE] bg-[#EFF6FF] px-3 py-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="rounded-full bg-[#2563EB] px-2.5 py-0.5 text-[10px] font-bold text-white shrink-0">
                    {activeIndex + 1} of {matches.length}
                  </span>
                  <span className="text-[11px] font-semibold text-[#0284C7] truncate">
                    {spotlightActive ? 'Spotlight active' : 'Spotlight dismissed'}
                  </span>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleStep('prev')}
                    disabled={matches.length < 2}
                    title="Previous match"
                    className="inline-flex items-center gap-0.5 rounded-lg border border-[#BFDBFE] bg-white px-2 py-1 text-[11px] font-bold text-[#2563EB] hover:bg-[#EFF6FF] disabled:opacity-45 cursor-pointer"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    Prev
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleStep('next')}
                    disabled={matches.length < 2}
                    title="Next match"
                    className="inline-flex items-center gap-0.5 rounded-lg border border-[#BFDBFE] bg-white px-2 py-1 text-[11px] font-bold text-[#2563EB] hover:bg-[#EFF6FF] disabled:opacity-45 cursor-pointer"
                  >
                    Next
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                  {activeMatch && (
                    <ReadAloudButton
                      text={`${activeMatch.reason}. ${activeMatch.snippet}`}
                      language={language}
                      compact
                    />
                  )}
                </div>
              </div>

              <div className="space-y-2">
                {matches.map((match, idx) => {
                  const isActive = idx === activeIndex;
                  return (
                    <div
                      key={`${match.selector}-${idx}`}
                      className={`surfie-interactive-card rounded-xl border p-2.5 space-y-1.5 ${isActive
                        ? 'border-[#2563EB] bg-[#EFF6FF]'
                        : 'border-[#E2E8F0] bg-[#F4F7FB] hover:border-[#7DD3FC] hover:bg-white'
                        }`}
                    >
                      <button
                        type="button"
                        onClick={() => void spotlightMatchAt(matches, idx)}
                        className="w-full text-left cursor-pointer space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`text-[11px] font-bold ${isActive ? 'text-[#2563EB]' : 'text-[#0F172A]'
                              }`}
                          >
                            {idx + 1}. {match.reason}
                          </span>
                          {isActive && (
                            <span className="rounded-full bg-[#2563EB] px-1.5 py-0.5 text-[9px] font-bold text-white shrink-0">
                              Active
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-[#475569] line-clamp-2 leading-snug">
                          {match.snippet}
                        </p>
                      </button>

                      {match.kind === 'action' && (
                        <button
                          type="button"
                          disabled={loading}
                          onClick={() => void handleClickAndScan(match)}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#BFDBFE] bg-white px-2.5 py-1 text-[10px] font-bold text-[#0284C7] hover:bg-[#EFF6FF] cursor-pointer"
                        >
                          <MousePointerClick className="h-3 w-3" />
                          Click &amp; Scan
                        </button>
                      )}

                      {match.kind === 'link' && match.href && (
                        <button
                          type="button"
                          disabled={navigatingUrl !== null || loading}
                          onClick={() =>
                            void handleGoAndSpotlight({
                              url: match.href!,
                              title: match.snippet,
                              snippet: match.snippet,
                              reason: match.reason,
                              source_selector: match.selector,
                              needs_browser_visit: true,
                            })
                          }
                          className="inline-flex items-center gap-1 rounded-lg border border-[#BFDBFE] bg-white px-2.5 py-1 text-[10px] font-bold text-[#0284C7] hover:bg-[#EFF6FF] cursor-pointer"
                        >
                          <ArrowUpRight className="h-3 w-3" />
                          Go &amp; Scan
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {matches.length === 0 && linkedResults.length === 0 && (
            <div className="rounded-xl border border-[#E2E8F0] bg-[#F4F7FB] px-3 py-2.5 text-[11px] text-[#64748B]">
              No matching sections or links were found on this site. Try a broader phrase or different wording.
            </div>
          )}
        </div>
      )}

      {pageMeta && (
        <div className="rounded-2xl border border-[#E2E8F0] bg-white p-3.5 surfie-card space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#0F172A]">
              <Globe className="h-3.5 w-3.5 text-[#0284C7]" />
              Scanned Page
            </span>
            <div className="flex items-center gap-1">
              <span className="rounded-full bg-[#EFF6FF] border border-[#BFDBFE] px-2 py-0.5 text-[10px] font-bold text-[#0284C7]">
                {pageMeta.sectionCount} sections
              </span>
              <span className="rounded-full bg-[#F1F5F9] px-2 py-0.5 text-[10px] font-bold text-[#475569]">
                {pageMeta.linkCount} links
              </span>
            </div>
          </div>
          <div className="text-xs font-semibold text-[#0F172A] truncate">{pageMeta.title}</div>
          <div className="font-mono text-[10px] text-[#64748B] truncate">{pageMeta.url}</div>
        </div>
      )}
    </div>
  );
};
