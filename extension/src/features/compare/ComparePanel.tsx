import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  Award,
  CheckCircle2,
  ChevronRight,
  Clock,
  ExternalLink,
  Globe,
  Loader2,
  Maximize2,
  Plus,
  RefreshCw,
  RotateCcw,
  Server,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { ExecutionLayer, LanguageCode } from '../../shared/types';
import { track } from '../../shared/telemetry';
import { LANGUAGE_META } from '../../shared/voiceClient';
import { useDemoMode } from '../../sidepanel/DemoModeContext';
import { ReadAloudButton } from '../../sidepanel/ReadAloudButton';
import { VoiceInputButton } from '../../sidepanel/VoiceInputButton';
import {
  checkBackendHealth,
  clearCompareHistory,
  DEFAULT_BACKEND_URL,
  deleteCompareHistoryItem,
  getBackendUrl,
  loadCompareHistory,
  probeBackendGemini,
  requestAnalyze,
  requestClarify,
  requestDiscover,
  saveBackendUrl,
  saveCompareSession,
  saveCompareToHistory,
} from './apiClient';
import type {
  BackendHealth,
  ClarifyingQuestion,
  CompareCategory,
  CompareEntryMode,
  CompareFlowStep,
  ComparePriority,
  CompareSessionState,
  DynamicWeights,
  RawTabExtraction,
  ScoreTier,
  SiteCandidate,
  SkippedSite,
  WhiteboardOption,
} from './compareTypes';
import { DEMO_SCENARIOS } from './demoScenarios';
import {
  closeScannedTabs,
  detectCategory,
  extractBudgetRange,
  openAndScanSites,
} from './sitePlanner';
import { extractFromTab, jumpAndHighlightTab } from './tabExtractor';
import {
  computeRecommendedDecision,
  extractCriteriaKeys,
  formatMoney,
  normalizePriority,
  tierLabel,
  toTier,
} from './trueCostEngine';

interface ComparePanelProps {
  language?: LanguageCode;
  incomingPrompt?: string | null;
  onConsumeIncomingPrompt?: () => void;
  onLayerChange: (layer: ExecutionLayer) => void;
  onBusyChange?: (busy: boolean) => void;
}

const PRIORITY_OPTIONS: { id: ComparePriority; label: string }[] = [
  { id: 'balanced', label: 'Balanced' },
  { id: 'best_specs', label: 'Best Specs' },
  { id: 'lowest_cost', label: 'Lowest Price' },
  { id: 'best_rated', label: 'Best Rated' },
];

const TIER_PILL_STYLE: Record<ScoreTier, string> = {
  high: 'bg-[#ECFDF5] text-[#059669] border-[#A7F3D0]',
  med: 'bg-[#FFFBEB] text-[#D97706] border-[#FDE68A]',
  low: 'bg-[#FEF2F2] text-[#DC2626] border-[#FECACA]',
};

interface OpenTabItem {
  id: number;
  title: string;
  url: string;
}

interface ScanProgressItem {
  siteId: string;
  label: string;
  step: string;
  done: boolean;
}

export const ComparePanel: React.FC<ComparePanelProps> = ({
  language = 'EN',
  incomingPrompt,
  onConsumeIncomingPrompt,
  onLayerChange,
  onBusyChange,
}) => {
  const { demoMode } = useDemoMode();
  const [entryMode, setEntryMode] = useState<CompareEntryMode>('ask');
  const [flowStep, setFlowStep] = useState<CompareFlowStep>('input');
  const [voiceStatus, setVoiceStatus] = useState<string | null>(null);

  // Backend status & settings
  const [backendUrl, setBackendUrl] = useState(DEFAULT_BACKEND_URL);
  const [backendUrlInput, setBackendUrlInput] = useState(DEFAULT_BACKEND_URL);
  const [health, setHealth] = useState<BackendHealth>({ online: false, geminiConfigured: false });
  const [probingGemini, setProbingGemini] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  // Ask & Browse state
  const [prompt, setPrompt] = useState('');
  const [category, setCategory] = useState<CompareCategory>('product');
  const [normalizedGoal, setNormalizedGoal] = useState('');
  const [questions, setQuestions] = useState<ClarifyingQuestion[]>([]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [sites, setSites] = useState<SiteCandidate[]>([]);
  const [selectedSiteIds, setSelectedSiteIds] = useState<string[]>([]);
  const [customSiteUrl, setCustomSiteUrl] = useState('');
  const [poweredBy, setPoweredBy] = useState('Local Deterministic Engine');
  const [dynamicWeights, setDynamicWeights] = useState<DynamicWeights | null>(null);
  const [searchProvider, setSearchProvider] = useState('Gemini Search Grounding');
  const [discoveringProducts, setDiscoveringProducts] = useState(false);

  // Open Tabs state
  const [openTabs, setOpenTabs] = useState<OpenTabItem[]>([]);
  const [selectedTabIds, setSelectedTabIds] = useState<number[]>([]);
  const [openTabsDealbreakers, setOpenTabsDealbreakers] = useState('');
  const [loadingTabs, setLoadingTabs] = useState(false);

  // Scanning, Results & History
  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [scanProgress, setScanProgress] = useState<ScanProgressItem[]>([]);
  const [session, setSession] = useState<CompareSessionState | null>(null);
  const [history, setHistory] = useState<CompareSessionState[]>([]);
  const [firewallDrawerOpen, setFirewallDrawerOpen] = useState(false);
  const [anchorNote, setAnchorNote] = useState<string | null>(null);
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);

  const refreshHealth = useCallback(async (urlToTest: string) => {
    const res = await checkBackendHealth(urlToTest);
    setHealth(res);
  }, []);

  const handleProbeGemini = async () => {
    setProbingGemini(true);
    const res = await probeBackendGemini(backendUrl);
    setHealth(res);
    setProbingGemini(false);
  };

  useEffect(() => {
    onBusyChange?.(busyMessage !== null || flowStep === 'scanning');
  }, [busyMessage, flowStep, onBusyChange]);

  useEffect(() => {
    if (!incomingPrompt?.trim()) return;
    setPrompt(incomingPrompt.trim());
    setEntryMode('ask');
    setFlowStep('input');
    onConsumeIncomingPrompt?.();
  }, [incomingPrompt, onConsumeIncomingPrompt]);

  const loadOpenTabs = useCallback(() => {
    if (typeof chrome === 'undefined' || !chrome.tabs?.query) return;
    setLoadingTabs(true);
    chrome.tabs.query({ currentWindow: true }, (found) => {
      const normalized: OpenTabItem[] = found
        .filter((t): t is chrome.tabs.Tab & { id: number } => typeof t.id === 'number')
        .map((t) => ({
          id: t.id,
          title: t.title || t.url || 'Untitled Tab',
          url: t.url || '',
        }));
      setOpenTabs(normalized);
      setLoadingTabs(false);
    });
  }, []);

  useEffect(() => {
    onLayerChange('LAYER_A_STRUCTURED');
    loadOpenTabs();
    void (async () => {
      const url = await getBackendUrl();
      setBackendUrl(url);
      setBackendUrlInput(url);
      await refreshHealth(url);
      const savedHistory = await loadCompareHistory();
      setHistory(savedHistory);
    })();
  }, [loadOpenTabs, onLayerChange, refreshHealth]);

  const persistSession = useCallback(
    async (next: CompareSessionState, recordHistory = true) => {
      setSession(next);
      onLayerChange(next.executionLayer);
      await saveCompareSession(next);
      if (recordHistory) {
        const updatedHistory = await saveCompareToHistory(next);
        setHistory(updatedHistory);
      }
    },
    [onLayerChange]
  );

  const handleSaveBackendUrl = async () => {
    const saved = await saveBackendUrl(backendUrlInput);
    setBackendUrl(saved);
    await refreshHealth(saved);
    setSettingsOpen(false);
  };

  const handleLoadDemo = async (presetKey: (typeof DEMO_SCENARIOS)[number]['key']) => {
    const found = DEMO_SCENARIOS.find((d) => d.key === presetKey);
    if (!found) return;
    setAnchorNote(null);
    setFirewallDrawerOpen(false);
    await persistSession({ ...found.session, updatedAt: new Date().toISOString() });
    setEntryMode('ask');
    setFlowStep('whiteboard');
  };

  const handleStartClarify = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = prompt.trim();
    if (!cleaned) return;
    setBusyMessage('Planning clarifying questions & candidate sites...');
    setAnchorNote(null);
    setFallbackNotice(null);

    const plan = await requestClarify(
      cleaned,
      openTabs.map((t) => t.title),
      backendUrl
    );
    if (plan.fallbackReason) {
      setFallbackNotice(plan.fallbackReason);
    }
    setCategory(plan.category);
    setNormalizedGoal(plan.normalizedGoal);
    setQuestions(plan.questions);
    const defaultAnswers: Record<string, string> = {};
    for (const q of plan.questions) {
      defaultAnswers[q.id] = q.chips[0] ?? '';
    }
    setAnswers(defaultAnswers);
    setSites(plan.suggestedSites);
    setSelectedSiteIds(plan.suggestedSites.filter((s) => s.defaultSelected).map((s) => s.id));
    setDynamicWeights(null);
    setPoweredBy(plan.poweredBy);
    setBusyMessage(null);
    setFlowStep('clarify');
  };

  const handleDiscoverProducts = async () => {
    const cleaned = prompt.trim();
    if (!cleaned) return;
    setDiscoveringProducts(true);
    setBusyMessage(
      health.serperConfigured
        ? 'Finding matching products via Serper + Gemini...'
        : 'Finding matching products via Gemini Search Grounding...'
    );
    setFallbackNotice(null);

    const result = await requestDiscover(cleaned, category, answers, backendUrl);
    if (result.fallbackReason) {
      setFallbackNotice(result.fallbackReason);
    }
    setNormalizedGoal(result.normalizedGoal || normalizedGoal);
    setSites(result.products);
    setSelectedSiteIds(result.products.filter((p) => p.defaultSelected).map((p) => p.id));
    setDynamicWeights(result.weights);
    setSearchProvider(result.searchProvider);
    setPoweredBy(result.poweredBy);
    setBusyMessage(null);
    setDiscoveringProducts(false);
    setFlowStep('sites');
  };

  const applySiteCountPreset = (count: 3 | 5) => {
    setSelectedSiteIds(sites.slice(0, count).map((s) => s.id));
  };

  const handleAddCustomSite = () => {
    const rawInput = customSiteUrl.trim();
    if (!rawInput) return;
    const looksLikeUrl = /^https?:\/\//i.test(rawInput) || /\.[a-z]{2,}(\/|$)/i.test(rawInput);
    if (looksLikeUrl) {
      const normalized = /^https?:\/\//i.test(rawInput) ? rawInput : `https://${rawInput}`;
      try {
        const parsed = new URL(normalized);
        const id = `custom-${Date.now()}`;
        const added: SiteCandidate = {
          id,
          name: parsed.hostname,
          domain: parsed.hostname.replace(/^www\./, ''),
          url: parsed.toString(),
          reason: 'User-added store/product URL',
          defaultSelected: true,
          kind: 'product',
        };
        setSites((prev) => [...prev, added]);
        setSelectedSiteIds((prev) => [...prev, id]);
        setCustomSiteUrl('');
        return;
      } catch {
        // fall through to treat as product name
      }
    }

    const id = `custom-${Date.now()}`;
    const host = /\b(usa|usd|united states)\b|\$/i.test(prompt) ? 'amazon.com' : 'amazon.in';
    const added: SiteCandidate = {
      id,
      name: rawInput,
      domain: host,
      url: `https://www.${host}/s?k=${encodeURIComponent(rawInput)}`,
      reason: 'Custom product added by you',
      defaultSelected: true,
      kind: 'product',
    };
    setSites((prev) => [...prev, added]);
    setSelectedSiteIds((prev) => [...prev, id]);
    setCustomSiteUrl('');
  };

  const finalizeAnalysis = async (
    goalPrompt: string,
    targetCategory: CompareCategory,
    userAnswers: Record<string, string>,
    extractions: RawTabExtraction[],
    openedTabIds: number[],
    skipped: SkippedSite[] = []
  ) => {
    onLayerChange('LAYER_C_DOM');
    setBusyMessage(
      health.online && health.geminiConfigured
        ? 'Synthesizing extracted prices via FastAPI + Gemini Flash...'
        : 'Running deterministic true-cost & dark-pattern engine...'
    );

    let analyzed: Awaited<ReturnType<typeof requestAnalyze>>;
    try {
      analyzed = await track(
        'Comparison View',
        async () => {
          if (extractions.length === 0) {
            throw new Error(
              skipped[0]?.reason || 'All scanned sites were blocked by popups or unsupported pages.'
            );
          }
          return requestAnalyze(
            goalPrompt,
            targetCategory,
            userAnswers,
            extractions,
            backendUrl,
            dynamicWeights
          );
        },
        {
          meta: {
            domain:
              extractions.length === 1
                ? extractions[0].domain
                : `${extractions.length || skipped.length} tabs`,
          },
          onSuccessMeta: (res) => ({
            engine: /gemini/i.test(res.poweredBy) ? 'Gemini Flash' : 'Local Engine',
            detail: `${res.options.length} options compared${
              res.recommendation.winnerName ? ` · top: ${res.recommendation.winnerName.slice(0, 24)}` : ''
            }`,
          }),
          onErrorMeta: () => ({
            engine: 'Local DOM',
            detail: `${skipped.length} tab${skipped.length === 1 ? '' : 's'} blocked or failed`,
          }),
        }
      );
    } catch {
      analyzed = {
        normalizedGoal: normalizedGoal || goalPrompt,
        options: [],
        recommendation: {
          winnerId: '',
          runnerUpId: null,
          winnerName: 'No Options',
          headline: 'All scanned sites were blocked by popups',
          rationale: ['Open Agent activity to dismiss popups and rescan.'],
          savingsSummary: 'Check Agent activity',
        },
        priorityUsed: normalizePriority(undefined),
        criteriaKeys: [],
        poweredBy: 'Local Deterministic Engine',
        executionLayer: 'LAYER_C_DOM' as const,
      };
    }
    if ('fallbackReason' in analyzed && analyzed.fallbackReason) {
      setFallbackNotice(analyzed.fallbackReason);
    } else {
      setFallbackNotice(null);
    }
    const quarantinedInjections = extractions.flatMap((ext) => ext.quarantinedInjections);

    const nextSession: CompareSessionState = {
      id: `cmp-${Date.now()}`,
      prompt: goalPrompt,
      normalizedGoal: analyzed.normalizedGoal || normalizedGoal || goalPrompt,
      category: targetCategory,
      answers: userAnswers,
      options: analyzed.options,
      recommendation: analyzed.recommendation,
      priority: analyzed.priorityUsed,
      dynamicWeights: analyzed.dynamicWeights ?? dynamicWeights ?? undefined,
      searchProvider,
      criteriaKeys:
        analyzed.criteriaKeys.length > 0
          ? analyzed.criteriaKeys
          : extractCriteriaKeys(analyzed.options),
      quarantinedInjections,
      skipped,
      openedTabIds,
      poweredBy: analyzed.poweredBy,
      executionLayer: analyzed.executionLayer,
      updatedAt: new Date().toISOString(),
    };

    setBusyMessage(null);
    setFirewallDrawerOpen(false);
    await persistSession(nextSession, true);
    setFlowStep('whiteboard');
  };

  const handleBrowseAndCompare = async () => {
    const approvedSites = sites.filter((s) => selectedSiteIds.includes(s.id));
    if (approvedSites.length === 0) return;

    setFlowStep('scanning');
    setScanProgress(
      approvedSites.map((s) => ({
        siteId: s.id,
        label: s.name,
        step: 'Queued in allowlist...',
        done: false,
      }))
    );

    const { extractions, openedTabIds, skipped } = await openAndScanSites(
      approvedSites,
      (update) => {
        setScanProgress((prev) =>
          prev.map((item) =>
            item.siteId === update.siteId
              ? { ...item, step: update.step, done: update.done }
              : item
          )
        );
      },
      prompt.trim(),
      sites,
      extractBudgetRange(prompt, answers)
    );

    await finalizeAnalysis(prompt.trim(), category, answers, extractions, openedTabIds, skipped);
  };

  const handleCompareOpenTabs = async () => {
    const chosen = openTabs.filter((t) => selectedTabIds.includes(t.id));
    if (chosen.length === 0) return;

    setEntryMode('ask');
    setFlowStep('scanning');
    setScanProgress(
      chosen.map((t) => ({
        siteId: String(t.id),
        label: t.title.slice(0, 32),
        step: 'Scanning live DOM...',
        done: false,
      }))
    );

    const extractions: RawTabExtraction[] = [];
    const skipped: SkippedSite[] = [];
    for (const tab of chosen) {
      const snap = await extractFromTab(tab.id, tab.title, tab.url);
      if (snap.scanStatus === 'blocked_popup' || snap.scanStatus === 'error') {
        skipped.push({
          domain: snap.domain,
          url: snap.url || tab.url,
          tabId: tab.id,
          reason: snap.scanNote || 'Blocked by popup or unable to scan',
        });
      } else {
        extractions.push(snap);
      }
      setScanProgress((prev) =>
        prev.map((item) =>
          item.siteId === String(tab.id)
            ? {
                ...item,
                step:
                  snap.scanStatus === 'blocked_popup'
                    ? 'Popup blocked — sent to Agent activity'
                    : `Extracted (${snap.detectedPrices.length} price signals)`,
                done: true,
              }
            : item
        )
      );
    }

    const inferredPrompt = `Compare ${chosen.length} Open Chrome Tabs`;
    const inferredCategory = detectCategory(chosen.map((c) => c.title).join(' '));
    const tabAnswers: Record<string, string> = {};
    if (openTabsDealbreakers.trim()) {
      tabAnswers.dealbreakers = openTabsDealbreakers.trim();
    }
    await finalizeAnalysis(inferredPrompt, inferredCategory, tabAnswers, extractions, [], skipped);
  };

  const handlePriorityChange = async (nextPriority: ComparePriority) => {
    if (!session) return;
    await track(
      'True-Cost Calculator',
      async () => {
        const { options, recommendation, priorityUsed } = computeRecommendedDecision(
          session.options,
          session.answers,
          nextPriority,
          session.dynamicWeights
        );
        await persistSession({
          ...session,
          options,
          recommendation,
          priority: priorityUsed,
          updatedAt: new Date().toISOString(),
        });
      },
      {
        meta: {
          engine: 'Local Engine',
          domain: `${session.options.length} options`,
          detail: `Re-ranked by ${nextPriority.replace('_', ' ')}`,
        },
      }
    );
  };

  const handleOpenHistoryItem = async (item: CompareSessionState) => {
    setAnchorNote(null);
    setFirewallDrawerOpen(false);
    await persistSession(item, false);
    setEntryMode('ask');
    setFlowStep('whiteboard');
  };

  const handleDeleteHistoryItem = async (id: string) => {
    const updated = await deleteCompareHistoryItem(id);
    setHistory(updated);
  };

  const handleClearHistory = async () => {
    await clearCompareHistory();
    setHistory([]);
  };

  const handleJumpToAnchor = async (
    option: WhiteboardOption,
    selector: string,
    message: string,
    variant: 'spotlight' | 'warning' | 'success',
    snippet?: string
  ) => {
    const res = await jumpAndHighlightTab(
      option.tabId,
      option.productUrl || option.url,
      selector,
      message,
      variant,
      snippet
    );
    if (res.note) {
      setAnchorNote(res.note);
    } else {
      setAnchorNote(`Highlighted "${option.name}" on ${option.domain}.`);
    }
  };

  const handleOpenFullWhiteboard = () => {
    if (typeof chrome !== 'undefined' && chrome.tabs?.create && chrome.runtime?.getURL) {
      chrome.tabs.create({ url: chrome.runtime.getURL('whiteboard.html') });
    }
  };

  const handleCloseScannedTabs = async () => {
    if (!session?.openedTabIds.length) return;
    await closeScannedTabs(session.openedTabIds);
    await persistSession({ ...session, openedTabIds: [] });
    setAnchorNote('Closed background comparison tabs — workspace clutter cleared.');
  };

  const winnerOption = useMemo(
    () => session?.options.find((o) => o.id === session.recommendation.winnerId),
    [session]
  );

  return (
    <div className="space-y-3.5">
      {/* Clean Segmented Tabs: Ask | Open Tabs | History */}
      <div className="rounded-2xl border border-[#E2E8F0] bg-white p-2 surfie-card">
        <div className="grid grid-cols-3 gap-1 rounded-full bg-[#F1F5F9] p-1 text-[11px] font-semibold">
          <button
            type="button"
            onClick={() => {
              if (entryMode === 'ask' && flowStep === 'whiteboard') {
                setFlowStep('input');
              }
              setEntryMode('ask');
            }}
            className={`rounded-full px-2 py-1.5 transition-all cursor-pointer ${
              entryMode === 'ask'
                ? 'bg-white text-[#2563EB] shadow-xs font-bold'
                : 'text-[#64748B] hover:text-[#0F172A]'
            }`}
          >
            Ask
          </button>
          <button
            type="button"
            onClick={() => {
              setEntryMode('tabs');
              loadOpenTabs();
            }}
            className={`rounded-full px-2 py-1.5 transition-all cursor-pointer ${
              entryMode === 'tabs'
                ? 'bg-white text-[#2563EB] shadow-xs font-bold'
                : 'text-[#64748B] hover:text-[#0F172A]'
            }`}
          >
            Open Tabs ({openTabs.length})
          </button>
          <button
            type="button"
            onClick={() => setEntryMode('history')}
            className={`rounded-full px-2 py-1.5 transition-all cursor-pointer ${
              entryMode === 'history'
                ? 'bg-white text-[#2563EB] shadow-xs font-bold'
                : 'text-[#64748B] hover:text-[#0F172A]'
            }`}
          >
            History ({history.length})
          </button>
        </div>
      </div>

      {/* Demo Helpers (Hidden when Demo Mode is OFF) */}
      {demoMode && (
        <div className="rounded-2xl border border-[#BAE6FD] bg-[#F0F9FF]/70 p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-bold uppercase tracking-wider text-[#0284C7]">
              Demo Helpers
            </span>
            <button
              type="button"
              onClick={() => setSettingsOpen((prev) => !prev)}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold cursor-pointer ${
                health.online && health.geminiConfigured
                  ? 'border-[#A7F3D0] bg-[#ECFDF5] text-[#059669]'
                  : health.online
                    ? 'border-[#FDE68A] bg-[#FEF3C7] text-[#D97706]'
                    : 'border-[#E2E8F0] bg-white text-[#64748B]'
              }`}
              title="Configure FastAPI backend URL"
            >
              <Server className="h-3 w-3" />
              {health.online && health.geminiConfigured
                ? 'FastAPI + Gemini'
                : health.online
                  ? 'FastAPI (No Key)'
                  : 'Local Engine'}
              <Settings2 className="h-2.5 w-2.5 opacity-75" />
            </button>
          </div>

          {settingsOpen && (
            <div className="rounded-xl border border-[#E2E8F0] bg-white p-2.5 space-y-2 text-[11px]">
              <div className="flex items-center justify-between font-bold text-[#0F172A]">
                <span>FastAPI Backend URL</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={probingGemini}
                    onClick={() => void handleProbeGemini()}
                    className="inline-flex items-center gap-1 rounded-md border border-[#BFDBFE] bg-[#EFF6FF] px-2 py-0.5 text-[10px] font-bold text-[#0284C7] hover:bg-[#DBEAFE] cursor-pointer disabled:opacity-50"
                  >
                    {probingGemini ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
                    {probingGemini ? 'Testing...' : 'Test Live Gemini'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void refreshHealth(backendUrl)}
                    className="inline-flex items-center gap-1 text-[10px] text-[#2563EB] cursor-pointer"
                  >
                    <RefreshCw className="h-3 w-3" /> Re-check
                  </button>
                </div>
              </div>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={backendUrlInput}
                  onChange={(e) => setBackendUrlInput(e.target.value)}
                  className="flex-1 rounded-lg border border-[#E2E8F0] bg-[#F4F7FB] px-2.5 py-1 font-mono text-[10px] focus:border-[#2563EB] focus:bg-white focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => void handleSaveBackendUrl()}
                  className="rounded-lg bg-[#2563EB] px-2.5 py-1 text-[10px] font-bold text-white cursor-pointer"
                >
                  Save
                </button>
              </div>
              {health.liveOk !== undefined && (
                <div
                  className={`rounded-lg border px-2.5 py-1.5 text-[10px] font-semibold ${
                    health.liveOk
                      ? 'border-[#A7F3D0] bg-[#ECFDF5] text-[#059669]'
                      : 'border-[#FECACA] bg-[#FEE2E2] text-[#DC2626]'
                  }`}
                >
                  {health.liveOk
                    ? `Live Gemini OK • ${health.activeModel || health.fastModel} (${health.latencyMs ?? 0}ms)`
                    : `Live Gemini failed: ${health.error || 'Unavailable'}`}
                </div>
              )}
              <p className="text-[10px] text-[#64748B]">
                Model chain: {health.fallbackModels?.join(' → ') || health.fastModel || 'gemini-3.6-flash'} • Serper Search:{' '}
                <span className={health.serperConfigured ? 'font-bold text-[#059669]' : 'text-[#D97706]'}>
                  {health.serperConfigured ? 'Configured' : 'Not set (using Gemini Search Grounding)'}
                </span>
              </p>
            </div>
          )}

          {/* Quick 1-Click Demo Presets */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[10px] font-bold uppercase tracking-wider text-[#64748B]">
              Instant Demo:
            </span>
            {DEMO_SCENARIOS.map((preset) => (
              <button
                key={preset.key}
                type="button"
                onClick={() => void handleLoadDemo(preset.key)}
                className="rounded-full border border-[#BFDBFE] bg-white px-2.5 py-0.5 text-[10px] font-semibold text-[#0284C7] hover:border-[#2563EB] hover:bg-[#EFF6FF] transition-all cursor-pointer"
              >
                {preset.shortLabel}
              </button>
            ))}
          </div>
        </div>
      )}

      {fallbackNotice && (
        <div className="flex items-start justify-between gap-2 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[11px] font-medium text-[#92400E]">
          <span className="break-words">{fallbackNotice}</span>
          <button
            type="button"
            onClick={() => setFallbackNotice(null)}
            className="shrink-0 text-[#92400E] hover:text-[#78350F] cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* ENTRY MODE: OPEN TABS PICKER */}
      {entryMode === 'tabs' && (
        <div className="rounded-2xl border border-[#E2E8F0] bg-white p-4 surfie-card space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-[#0F172A]">Compare Open Tabs</h2>
              <p className="text-[11px] text-[#475569]">
                Pick 2–5 open tabs to scan and map onto the Visual Whiteboard.
              </p>
            </div>
            <button
              type="button"
              onClick={loadOpenTabs}
              title="Refresh Open Tabs"
              className="rounded-lg border border-[#E2E8F0] bg-[#F4F7FB] p-1.5 text-[#475569] hover:text-[#2563EB] cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingTabs ? 'animate-spin' : ''}`} />
            </button>
          </div>

          <div className="space-y-1.5 max-h-[240px] overflow-y-auto pr-1">
            {openTabs.map((tab) => {
              const checked = selectedTabIds.includes(tab.id);
              return (
                <label
                  key={tab.id}
                  className={`flex items-center gap-2.5 rounded-xl border p-2 cursor-pointer transition-all ${
                    checked
                      ? 'border-[#2563EB] bg-[#EFF6FF]'
                      : 'border-[#E2E8F0] bg-[#F4F7FB] hover:bg-white'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() =>
                      setSelectedTabIds((prev) =>
                        prev.includes(tab.id) ? prev.filter((i) => i !== tab.id) : [...prev, tab.id]
                      )
                    }
                    className="h-3.5 w-3.5 accent-[#2563EB] cursor-pointer shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold text-[#0F172A] truncate">{tab.title}</div>
                    <div className="font-mono text-[10px] text-[#64748B] truncate">{tab.url}</div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.preventDefault();
                      chrome.tabs?.update(tab.id, { active: true });
                    }}
                    className="rounded-md p-1 text-[#64748B] hover:text-[#2563EB] cursor-pointer"
                    title="Switch to tab"
                  >
                    <ExternalLink className="h-3 w-3" />
                  </button>
                </label>
              );
            })}
          </div>

          <div className="rounded-xl border border-[#E2E8F0] bg-[#F4F7FB] p-2.5 space-y-1.5">
            <label className="block text-[10px] font-bold uppercase tracking-wider text-[#0284C7]">
              Personal Preferences / Dealbreakers (Optional)
            </label>
            <input
              type="text"
              value={openTabsDealbreakers}
              onChange={(e) => setOpenTabsDealbreakers(e.target.value)}
              placeholder="e.g., No breathable mesh (pet would damage it), must have lumbar support"
              className="w-full rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-[11px] text-[#0F172A] focus:border-[#2563EB] focus:outline-none"
            />
          </div>

          <button
            type="button"
            disabled={selectedTabIds.length === 0}
            onClick={() => void handleCompareOpenTabs()}
            className="pp-cta-gradient w-full rounded-xl py-2.5 text-xs font-bold text-white disabled:opacity-45 cursor-pointer"
          >
            Compare {selectedTabIds.length} Selected Tab{selectedTabIds.length === 1 ? '' : 's'}
          </button>
        </div>
      )}

      {/* ENTRY MODE: HISTORY TAB */}
      {entryMode === 'history' && (
        <div className="rounded-2xl border border-[#E2E8F0] bg-white p-4 surfie-card space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-[#0F172A]">Comparison History</h2>
              <p className="text-[11px] text-[#475569]">
                Confirmed comparisons are saved here so tab switches never interrupt your current work.
              </p>
            </div>
            {history.length > 0 && (
              <button
                type="button"
                onClick={() => void handleClearHistory()}
                className="rounded-lg border border-[#FECACA] bg-[#FEE2E2] px-2 py-1 text-[10px] font-bold text-[#DC2626] hover:bg-[#FECACA] cursor-pointer shrink-0"
              >
                Clear All
              </button>
            )}
          </div>

          {history.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#CBD5E1] bg-[#F4F7FB] p-5 text-center space-y-1.5">
              <Clock className="h-5 w-5 text-[#94A3B8] mx-auto" />
              <div className="text-xs font-bold text-[#475569]">No saved comparisons yet</div>
              <p className="text-[11px] text-[#64748B]">
                Run a guided comparison or compare open tabs to save your results here.
              </p>
            </div>
          ) : (
            <div className="space-y-2 max-h-[360px] overflow-y-auto pr-1">
              {history.map((item) => {
                const winner = item.options.find((o) => o.id === item.recommendation.winnerId);
                return (
                  <div
                    key={item.id}
                    className="surfie-interactive-card rounded-xl border border-[#E2E8F0] bg-[#F4F7FB] p-2.5 hover:border-[#7DD3FC] hover:bg-white space-y-1.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => void handleOpenHistoryItem(item)}
                        className="text-left min-w-0 flex-1 cursor-pointer"
                      >
                        <div className="flex items-center gap-1.5">
                          <span className="rounded-full bg-[#EFF6FF] border border-[#BFDBFE] px-2 py-0.5 text-[9px] font-bold uppercase text-[#0284C7]">
                            {item.category}
                          </span>
                          <span className="text-[10px] text-[#64748B]">
                            {new Date(item.updatedAt).toLocaleString([], {
                              month: 'short',
                              day: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        </div>
                        <div className="mt-1 text-xs font-bold text-[#0F172A] truncate">
                          {item.normalizedGoal || item.prompt}
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleDeleteHistoryItem(item.id)}
                        title="Remove from history"
                        className="rounded-md p-1 text-[#94A3B8] hover:bg-[#FEE2E2] hover:text-[#DC2626] cursor-pointer shrink-0"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-2 text-[10px]">
                      <span className="font-semibold text-[#059669] truncate">
                        Winner: {item.recommendation.winnerName}
                        {winner ? ` • ${formatMoney(winner.basePrice, winner.currency)}` : ''}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleOpenHistoryItem(item)}
                        className="font-bold text-[#2563EB] hover:underline shrink-0 cursor-pointer"
                      >
                        Open ({item.options.length}) →
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ENTRY MODE: ASK & BROWSE STEPPER */}
      {entryMode === 'ask' && flowStep === 'input' && (
        <form
          onSubmit={(e) => void handleStartClarify(e)}
          className="rounded-2xl border border-[#E2E8F0] bg-white p-4 surfie-card space-y-3"
        >
          <div>
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#0284C7]">
              Compare
            </span>
            <h2 className="font-display text-[16px] font-extrabold text-[#0F172A] mt-0.5">
              What do you want to compare?
            </h2>
            <p className="text-[12.5px] text-[#475569] mt-0.5 leading-relaxed">
              Products, broadband/SaaS plans, or travel — Surfie asks quick questions, scans top picks, and recommends the winner.
            </p>
          </div>

          <div className="space-y-1.5">
            <div className="relative">
              <textarea
                rows={3}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder={
                  language === 'EN'
                    ? 'e.g., Compare ANC headphones under ₹15,000 for coding & travel'
                    : LANGUAGE_META[language]?.placeholder
                }
                className="w-full rounded-xl border border-[#E2E8F0] bg-[#F4F7FB] p-3 pr-11 text-[13px] text-[#0F172A] placeholder:text-[#94A3B8] focus:border-[#2563EB] focus:bg-white focus:outline-none resize-none"
              />
              <div className="absolute right-2 bottom-2">
                <VoiceInputButton
                  language={language}
                  compact
                  onTranscript={(text) => setPrompt((prev) => (prev ? `${prev} ${text}` : text))}
                  onStatusChange={setVoiceStatus}
                />
              </div>
            </div>
            {voiceStatus && (
              <p className="text-[11px] font-medium text-[#0284C7] px-1 truncate">{voiceStatus}</p>
            )}
          </div>

          <button
            type="submit"
            disabled={!prompt.trim() || Boolean(busyMessage)}
            className="pp-cta-gradient w-full inline-flex items-center justify-center gap-1.5 rounded-xl py-2.5 text-[13px] font-bold text-white disabled:opacity-50 cursor-pointer"
          >
            {busyMessage ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> {busyMessage}
              </>
            ) : (
              <>
                <Sparkles className="h-3.5 w-3.5" /> Ask Clarifying Questions
              </>
            )}
          </button>

          {session && (
            <button
              type="button"
              onClick={() => setFlowStep('whiteboard')}
              className="w-full text-center text-[11px] font-semibold text-[#2563EB] hover:underline cursor-pointer"
            >
              Resume Last Whiteboard ({session.normalizedGoal}) →
            </button>
          )}
        </form>
      )}

      {/* STEP 2: CLARIFYING Q&A */}
      {entryMode === 'ask' && flowStep === 'clarify' && (
        <div className="surfie-animate-in rounded-2xl border border-[#E2E8F0] bg-white p-4 surfie-card space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <span className="rounded-full bg-[#EFF6FF] border border-[#BFDBFE] px-2 py-0.5 text-[10px] font-bold uppercase text-[#0284C7]">
                {demoMode ? `${category} • ${poweredBy}` : category}
              </span>
              <h3 className="text-sm font-extrabold text-[#0F172A] mt-1">Quick Clarifications</h3>
            </div>
            <button
              type="button"
              onClick={() => setFlowStep('input')}
              className="text-[11px] font-semibold text-[#64748B] hover:text-[#0F172A] cursor-pointer"
            >
              Edit Prompt
            </button>
          </div>

          <div className="space-y-3">
            {questions.map((q, idx) => (
              <div key={q.id} className="rounded-xl border border-[#E2E8F0] bg-[#F4F7FB] p-2.5 space-y-2">
                <div className="text-xs font-bold text-[#0F172A]">
                  {idx + 1}. {q.question}
                </div>
                <div className="flex flex-wrap gap-1">
                  {q.chips.map((chip) => {
                    const active = answers[q.id] === chip;
                    return (
                      <button
                        key={chip}
                        type="button"
                        onClick={() => setAnswers((prev) => ({ ...prev, [q.id]: chip }))}
                        className={`rounded-full px-2.5 py-1 text-[10px] font-semibold transition-all cursor-pointer border ${
                          active
                            ? 'border-[#2563EB] bg-[#2563EB] text-white'
                            : 'border-[#E2E8F0] bg-white text-[#475569] hover:border-[#0EA5E9]/60'
                        }`}
                      >
                        {chip}
                      </button>
                    );
                  })}
                </div>
                <input
                  type="text"
                  value={answers[q.id] ?? ''}
                  onChange={(e) => setAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))}
                  placeholder={q.placeholder || 'Or type your preference...'}
                  className="w-full rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] text-[#0F172A] focus:border-[#2563EB] focus:outline-none"
                />
              </div>
            ))}

            <div className="rounded-xl border border-[#BFDBFE] bg-[#EFF6FF]/60 p-2.5 space-y-1.5">
              <label className="block text-xs font-bold text-[#0284C7]">
                4. Personal Preferences / Dealbreakers (Optional)
              </label>
              <input
                type="text"
                value={answers.dealbreakers ?? ''}
                onChange={(e) => setAnswers((prev) => ({ ...prev, dealbreakers: e.target.value }))}
                placeholder="e.g., No breathable mesh (pet would damage it), must have lumbar support"
                className="w-full rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-[11px] text-[#0F172A] focus:border-[#2563EB] focus:outline-none"
              />
              <p className="text-[10px] text-[#64748B]">
                Options conflicting with your constraints are automatically flagged and down-ranked.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={discoveringProducts || Boolean(busyMessage)}
            onClick={() => void handleDiscoverProducts()}
            className="pp-cta-gradient w-full inline-flex items-center justify-center gap-1.5 rounded-xl py-2.5 text-xs font-bold text-white disabled:opacity-50 cursor-pointer"
          >
            {discoveringProducts || busyMessage ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> {busyMessage || 'Discovering products...'}
              </>
            ) : (
              <>
                Find Matching Products <ChevronRight className="h-3.5 w-3.5" />
              </>
            )}
          </button>
        </div>
      )}

      {/* STEP 3: SHORTLISTED PRODUCTS (OR SITE FALLBACK) + DYNAMIC WEIGHTS */}
      {entryMode === 'ask' && flowStep === 'sites' && (
        <div className="rounded-2xl border border-[#E2E8F0] bg-white p-4 surfie-card space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <span className="text-[10px] font-bold uppercase tracking-wider text-[#059669]">
                {searchProvider}
              </span>
              <h3 className="text-sm font-extrabold text-[#0F172A]">
                {sites.some((s) => s.kind === 'product')
                  ? `Shortlisted Products (${selectedSiteIds.length})`
                  : `Approve Sites to Browse (${selectedSiteIds.length})`}
              </h3>
            </div>
            <div className="inline-flex rounded-lg bg-[#F1F5F9] p-0.5 text-[10px] font-bold">
              <button
                type="button"
                onClick={() => applySiteCountPreset(3)}
                className={`rounded-md px-2 py-0.5 cursor-pointer ${
                  selectedSiteIds.length === 3 ? 'bg-white text-[#2563EB] shadow-xs' : 'text-[#64748B]'
                }`}
              >
                Quick 3
              </button>
              <button
                type="button"
                onClick={() => applySiteCountPreset(5)}
                className={`rounded-md px-2 py-0.5 cursor-pointer ${
                  selectedSiteIds.length >= 5 ? 'bg-white text-[#2563EB] shadow-xs' : 'text-[#64748B]'
                }`}
              >
                Deep 5
              </button>
            </div>
          </div>

          {dynamicWeights && (
            <div className="rounded-xl border border-[#BFDBFE] bg-[#EFF6FF]/65 p-2.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[10px] font-bold text-[#0284C7]">
                <span>Dynamic Prompt Weights</span>
                <div className="flex flex-wrap gap-1">
                  {(
                    [
                      ['Value', dynamicWeights.value],
                      ['Specs', dynamicWeights.specs],
                      ['Fit', dynamicWeights.fit],
                      ['Rating', dynamicWeights.trust],
                    ] as const
                  ).map(([lbl, wt]) => {
                    const tier: ScoreTier = wt >= 0.32 ? 'high' : wt >= 0.2 ? 'med' : 'low';
                    return (
                      <span
                        key={lbl}
                        className={`rounded-full border px-1.5 py-0.2 text-[9px] font-bold ${TIER_PILL_STYLE[tier]}`}
                      >
                        {lbl}: {tierLabel(tier)}
                      </span>
                    );
                  })}
                </div>
              </div>
              <p className="text-[10px] text-[#475569] leading-snug">{dynamicWeights.reason}</p>
            </div>
          )}

          <div className="space-y-1.5 max-h-[240px] overflow-y-auto pr-1">
            {sites.map((site) => {
              const checked = selectedSiteIds.includes(site.id);
              return (
                <label
                  key={site.id}
                  className={`flex items-start gap-2 rounded-xl border p-2.5 cursor-pointer transition-all ${
                    checked
                      ? 'border-[#2563EB] bg-[#EFF6FF]'
                      : 'border-[#E2E8F0] bg-[#F4F7FB] hover:bg-white'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() =>
                      setSelectedSiteIds((prev) =>
                        prev.includes(site.id) ? prev.filter((i) => i !== site.id) : [...prev, site.id]
                      )
                    }
                    className="mt-0.5 h-3.5 w-3.5 accent-[#2563EB] cursor-pointer shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-xs font-bold text-[#0F172A] leading-snug">
                        {site.name}
                      </span>
                      <div className="text-right shrink-0">
                        {site.estimatedPrice ? (
                          <span className="block text-xs font-extrabold text-[#059669]">
                            ~{formatMoney(site.estimatedPrice, site.currency || 'INR')}
                          </span>
                        ) : null}
                        <span className="font-mono text-[10px] text-[#64748B]">{site.domain}</span>
                      </div>
                    </div>
                    <p className="text-[10px] text-[#475569] mt-0.5">{site.reason}</p>
                  </div>
                </label>
              );
            })}
          </div>

          <div className="flex gap-1.5">
            <input
              type="text"
              value={customSiteUrl}
              onChange={(e) => setCustomSiteUrl(e.target.value)}
              placeholder="Add product name or URL (https://...)"
              className="flex-1 rounded-xl border border-[#E2E8F0] bg-[#F4F7FB] px-2.5 py-1.5 text-[11px] text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none"
            />
            <button
              type="button"
              onClick={handleAddCustomSite}
              className="inline-flex items-center gap-1 rounded-xl border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-[11px] font-bold text-[#2563EB] hover:bg-[#EFF6FF] cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" /> Add
            </button>
          </div>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setFlowStep('clarify')}
              className="rounded-xl border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-bold text-[#475569] cursor-pointer"
            >
              Back
            </button>
            <button
              type="button"
              disabled={selectedSiteIds.length === 0}
              onClick={() => void handleBrowseAndCompare()}
              className="pp-cta-gradient flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-bold text-white disabled:opacity-45 cursor-pointer"
            >
              <Globe className="h-3.5 w-3.5" />{' '}
              {sites.some((s) => s.kind === 'product')
                ? `Verify & Compare ${selectedSiteIds.length} Products`
                : `Approve & Browse ${selectedSiteIds.length} Sites`}
            </button>
          </div>
        </div>
      )}

      {/* STEP 4: LIVE SCANNING PROGRESS */}
      {entryMode === 'ask' && flowStep === 'scanning' && (
        <div className="rounded-2xl border border-[#E2E8F0] bg-white p-4 surfie-card space-y-3">
          <div className="flex items-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin text-[#2563EB]" />
            <div>
              <h3 className="text-sm font-extrabold text-[#0F172A]">Browsing &amp; Extracting</h3>
              <p className="text-[11px] text-[#64748B]">
                {busyMessage || 'Scanning product prices, policies & specs...'}
              </p>
            </div>
          </div>

          <div className="space-y-1.5">
            {scanProgress.map((item) => (
              <div
                key={item.siteId}
                className="flex items-center justify-between gap-2 rounded-xl border border-[#E2E8F0] bg-[#F4F7FB] px-3 py-2 text-[11px]"
              >
                <span className="font-bold text-[#0F172A] truncate">{item.label}</span>
                <span
                  className={`inline-flex items-center gap-1 text-[10px] font-semibold shrink-0 ${
                    item.done ? 'text-[#059669]' : 'text-[#2563EB]'
                  }`}
                >
                  {item.done ? (
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  ) : (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  )}
                  {item.step}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* STEP 5: COMPACT WINNER SUMMARY + FULL WHITEBOARD LAUNCHER */}
      {entryMode === 'ask' && flowStep === 'whiteboard' && session && (
        <div className="surfie-animate-in space-y-2.5">
          {/* Compact Winner Card */}
          <div className="rounded-2xl border border-[#A7F3D0] bg-gradient-to-br from-[#ECFDF5] via-white to-[#F4F7FB] p-4 surfie-card space-y-2.5 shadow-sm">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <span className="inline-flex items-center gap-1 rounded-full bg-[#059669] px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white">
                  <Award className="h-3 w-3" /> Top Match
                </span>
                {winnerOption ? (
                  <button
                    type="button"
                    onClick={() =>
                      void handleJumpToAnchor(
                        winnerOption,
                        winnerOption.sources?.basePrice?.selector ||
                          winnerOption.sources?.name?.selector ||
                          winnerOption.sourceSelector,
                        winnerOption.name,
                        'success',
                        winnerOption.sources?.basePrice?.snippet ||
                          winnerOption.sources?.name?.snippet ||
                          winnerOption.name
                      )
                    }
                    className="mt-1.5 text-left text-sm font-extrabold text-[#0F172A] hover:text-[#2563EB] hover:underline inline-flex items-start gap-1 cursor-pointer"
                  >
                    <span>{winnerOption.name}</span>
                    <ArrowUpRight className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[#059669]" />
                  </button>
                ) : (
                  <h3 className="mt-1.5 text-sm font-extrabold text-[#0F172A]">
                    {session.recommendation.headline}
                  </h3>
                )}
                {winnerOption && (
                  <div className="font-mono text-[10px] text-[#64748B]">{winnerOption.domain}</div>
                )}
              </div>

              <div className="flex items-start gap-2 shrink-0">
                {winnerOption && (
                  <div className="text-right">
                    <div className="text-[10px] font-semibold uppercase text-[#64748B]">
                      Base Price
                    </div>
                    <div className="text-base font-extrabold text-[#059669]">
                      {formatMoney(winnerOption.basePrice, winnerOption.currency)}
                    </div>
                  </div>
                )}
                <ReadAloudButton
                  text={
                    winnerOption
                      ? `Top match: ${winnerOption.name}, ${formatMoney(winnerOption.basePrice, winnerOption.currency)}. ${session.recommendation.rationale.slice(0, 2).join(' ')}`
                      : `${session.recommendation.headline}. ${session.recommendation.rationale.slice(0, 2).join(' ')}`
                  }
                  language={language}
                  compact
                />
              </div>
            </div>

            {winnerOption?.scores && (
              <div className="flex flex-wrap gap-1">
                {(
                  [
                    ['Value', winnerOption.scores.value, winnerOption.scoreReasons?.value],
                    ['Specs', winnerOption.scores.specs, winnerOption.scoreReasons?.specs],
                    ['Fit', winnerOption.scores.fit, winnerOption.scoreReasons?.fit],
                    ['Rating', winnerOption.scores.trust, winnerOption.scoreReasons?.trust],
                  ] as const
                ).map(([lbl, score, reason]) => {
                  const tier = toTier(score);
                  return (
                    <span
                      key={lbl}
                      title={reason}
                      className={`rounded-full border px-2 py-0.5 text-[9px] font-bold ${TIER_PILL_STYLE[tier]}`}
                    >
                      {lbl}: {tierLabel(tier)}
                    </span>
                  );
                })}
              </div>
            )}

            <ul className="space-y-1">
              {session.recommendation.rationale.slice(0, 2).map((line, idx) => (
                <li key={idx} className="flex items-start gap-1.5 text-[11px] text-[#475569]">
                  <CheckCircle2 className="h-3.5 w-3.5 text-[#059669] shrink-0 mt-0.5" />
                  <span>{line}</span>
                </li>
              ))}
            </ul>

            <button
              type="button"
              onClick={handleOpenFullWhiteboard}
              className="pp-cta-gradient w-full inline-flex items-center justify-center gap-1.5 rounded-xl py-2.5 text-xs font-bold text-white cursor-pointer"
            >
              <Maximize2 className="h-3.5 w-3.5" /> Open Full Whiteboard ({session.options.length} Options)
            </button>
          </div>

          {/* Live Multi-Criteria Priority Switcher */}
          <div className="rounded-2xl border border-[#E2E8F0] bg-white px-3 py-2 surfie-card flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-[#64748B]">
              <SlidersHorizontal className="h-3 w-3 text-[#2563EB]" /> Weighting
            </span>
            <div className="inline-flex flex-wrap rounded-xl bg-[#F1F5F9] p-0.5 text-[10px] font-semibold">
              {PRIORITY_OPTIONS.map((p) => {
                const active = normalizePriority(session.priority as string | undefined) === p.id;
                const label = p.id === 'balanced' && session.dynamicWeights ? 'Smart (Prompt)' : p.label;
                return (
                  <button
                    key={p.id}
                    type="button"
                    title={p.id === 'balanced' ? session.dynamicWeights?.reason : undefined}
                    onClick={() => void handlePriorityChange(p.id)}
                    className={`rounded-lg px-2 py-0.5 transition-all cursor-pointer ${
                      active
                        ? 'bg-white text-[#2563EB] shadow-xs font-bold'
                        : 'text-[#64748B] hover:text-[#0F172A]'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Action Bar: Agent Activity, Close Tabs, New Compare */}
          <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-2xl border border-[#E2E8F0] bg-white px-3 py-2 surfie-card">
            <div className="flex flex-wrap items-center gap-1.5">
              {(session.skipped?.length || 0) + session.quarantinedInjections.length > 0 && (
                <button
                  type="button"
                  onClick={() => setFirewallDrawerOpen((prev) => !prev)}
                  className="inline-flex items-center gap-1 rounded-xl border border-[#FDE68A] bg-[#FEF3C7] px-2.5 py-1.5 text-[10px] font-bold text-[#D97706] hover:bg-[#FDE68A]/70 cursor-pointer"
                >
                  <Activity className="h-3 w-3" />
                  Agent activity ({(session.skipped?.length || 0) + session.quarantinedInjections.length})
                </button>
              )}

              {session.openedTabIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleCloseScannedTabs()}
                  className="inline-flex items-center gap-1 rounded-xl border border-[#FECACA] bg-[#FEE2E2] px-2.5 py-1.5 text-[10px] font-bold text-[#DC2626] hover:bg-[#FECACA] cursor-pointer"
                >
                  <Trash2 className="h-3 w-3" /> Close {session.openedTabIds.length} Tabs
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => {
                setFlowStep('input');
                setAnchorNote(null);
              }}
              className="inline-flex items-center gap-1 rounded-xl border border-[#E2E8F0] bg-[#F4F7FB] px-2.5 py-1.5 text-[10px] font-bold text-[#475569] hover:text-[#0F172A] cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" /> New Compare
            </button>
          </div>

          {firewallDrawerOpen &&
            ((session.skipped?.length || 0) > 0 || session.quarantinedInjections.length > 0) && (
              <div className="rounded-xl border border-[#E2E8F0] bg-white p-3 text-[11px] space-y-2 surfie-card">
                <div className="flex items-center justify-between font-bold text-[#0F172A]">
                  <span>Agent Activity &amp; Firewall</span>
                  <button
                    type="button"
                    onClick={() => setFirewallDrawerOpen(false)}
                    className="cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                {(session.skipped || []).map((s, idx) => (
                  <div
                    key={`${s.domain}-${idx}`}
                    className="rounded-lg border border-[#FDE68A] bg-[#FEF3C7] p-2 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-[#0F172A] truncate">{s.domain}</div>
                      <div className="text-[10px] text-[#D97706] truncate">{s.reason}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        void jumpAndHighlightTab(s.tabId, s.url, '', s.domain, 'warning')
                      }
                      className="rounded-lg bg-white border border-[#E2E8F0] px-2 py-1 text-[10px] font-bold text-[#2563EB] shrink-0 cursor-pointer"
                    >
                      Open tab
                    </button>
                  </div>
                ))}
                {session.quarantinedInjections.map((inj) => (
                  <div key={inj.id} className="rounded-lg bg-[#FEE2E2] border border-[#FECACA] p-2 space-y-1">
                    <div className="font-mono text-[10px] text-[#DC2626] break-words">
                      &quot;{inj.snippet}&quot;
                    </div>
                    <div className="flex items-center justify-between text-[10px] text-[#DC2626]">
                      <span>{inj.reason}</span>
                      <span className="font-mono font-bold">{inj.domain}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}

          {anchorNote && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-[#BFDBFE] bg-[#EFF6FF] px-3 py-1.5 text-[10px] font-semibold text-[#0284C7]">
              <span className="truncate">{anchorNote}</span>
              <button type="button" onClick={() => setAnchorNote(null)} className="cursor-pointer">
                <X className="h-3 w-3" />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
