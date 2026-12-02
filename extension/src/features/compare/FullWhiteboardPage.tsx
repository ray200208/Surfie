import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ExternalLink,
  LayoutGrid,
  Network,
  RefreshCw,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import { PandaEmblem } from '../../sidepanel/PandaEmblem';
import {
  COMPARE_SESSION_STORAGE_KEY,
  loadCompareSession,
  saveCompareSession,
  saveCompareToHistory,
} from './apiClient';
import type {
  ComparePriority,
  CompareSessionState,
  FieldSource,
  ScoreTier,
  SourcedField,
  WhiteboardOption,
} from './compareTypes';
import { DEMO_SCENARIOS } from './demoScenarios';
import { closeScannedTabs } from './sitePlanner';
import { extractFromTab, jumpAndHighlightTab } from './tabExtractor';
import {
  buildLocalOptionsFromExtractions,
  computeRecommendedDecision,
  extraCostItems,
  extractCriteriaKeys,
  formatMoney,
  normalizePriority,
  recalculateOptionCost,
  tierLabel,
  toTier,
} from './trueCostEngine';
import { WhiteboardCanvas } from './WhiteboardCanvas';
import { track } from '../../shared/telemetry';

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

export const FullWhiteboardPage: React.FC = () => {
  const [session, setSession] = useState<CompareSessionState | null>(null);
  const [viewMode, setViewMode] = useState<'canvas' | 'matrix'>('canvas');
  const [drawerOptionId, setDrawerOptionId] = useState<string | null>(null);
  const [activityOpen, setActivityOpen] = useState(false);
  const [rescanningUrl, setRescanningUrl] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      const saved = await loadCompareSession();
      if (saved) {
        setSession(saved);
      } else {
        setSession(DEMO_SCENARIOS[0].session);
      }
    })();

    if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
      const listener = (
        changes: Record<string, chrome.storage.StorageChange>,
        areaName: string
      ) => {
        if (areaName === 'local' && changes[COMPARE_SESSION_STORAGE_KEY]?.newValue) {
          const updated = changes[COMPARE_SESSION_STORAGE_KEY].newValue as CompareSessionState;
          setSession({
            ...updated,
            priority: normalizePriority(updated.priority as string | undefined),
          });
        }
      };
      chrome.storage.onChanged.addListener(listener);
      return () => chrome.storage.onChanged.removeListener(listener);
    }
    return undefined;
  }, []);

  const persist = useCallback(async (next: CompareSessionState) => {
    setSession(next);
    await saveCompareSession(next);
    await saveCompareToHistory(next);
  }, []);

  const handleToggleAddon = async (optionId: string) => {
    if (!session) return;
    const target = session.options.find((o) => o.id === optionId);
    await track(
      'True-Cost Calculator',
      async () => {
        const recalculated = session.options.map((opt) =>
          opt.id === optionId ? recalculateOptionCost(opt, !opt.addonEnabled) : opt
        );
        const { options, recommendation, priorityUsed } = computeRecommendedDecision(
          recalculated,
          session.answers,
          session.priority,
          session.dynamicWeights
        );
        await persist({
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
          domain: target?.domain,
          detail: target?.addonEnabled ? 'Stripped pre-ticked add-on' : 'Included optional add-on',
        },
      }
    );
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
        await persist({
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

  const handleJump = async (
    option: WhiteboardOption,
    selector: string,
    message: string,
    variant: 'spotlight' | 'warning' | 'success',
    snippet?: string
  ) => {
    const targetUrl = option.productUrl || option.url;
    const res = await jumpAndHighlightTab(option.tabId, targetUrl, selector, message, variant, snippet);
    setStatusNote(res.note || `Switched to ${option.domain} and highlighted source element.`);
  };

  const handleJumpSource = (
    option: WhiteboardOption,
    src: FieldSource | undefined,
    label: string
  ) => {
    if (!src) return;
    void handleJump(
      { ...option, productUrl: src.url || option.productUrl, url: src.url || option.url },
      src.selector,
      `${label}: ${src.snippet}`,
      'spotlight',
      src.snippet
    );
  };

  const handleCloseTabs = async () => {
    if (!session?.openedTabIds.length) return;
    await closeScannedTabs(session.openedTabIds);
    await persist({ ...session, openedTabIds: [] });
    setStatusNote('Closed background comparison tabs.');
  };

  const handleRescanSkipped = async (idx: number) => {
    if (!session?.skipped?.[idx]) return;
    const item = session.skipped[idx];
    setRescanningUrl(item.url);
    try {
      let targetTabId = item.tabId;
      if (targetTabId !== null && typeof chrome !== 'undefined' && chrome.tabs) {
        try {
          await chrome.tabs.get(targetTabId);
        } catch {
          targetTabId = null;
        }
      }
      if (targetTabId === null && typeof chrome !== 'undefined' && chrome.tabs) {
        const created = await chrome.tabs.create({ url: item.url, active: true });
        targetTabId = created.id ?? null;
        if (targetTabId !== null) {
          await new Promise((r) => window.setTimeout(r, 1800));
        }
      }
      if (targetTabId === null) {
        setStatusNote(`Could not open ${item.domain} to rescan.`);
        return;
      }

      const snap = await extractFromTab(targetTabId, item.domain, item.url);
      if (snap.scanStatus === 'blocked_popup' || snap.scanStatus === 'error') {
        const nextSkipped = [...(session.skipped || [])];
        nextSkipped[idx] = {
          ...item,
          tabId: targetTabId,
          reason: snap.scanNote || 'Still blocked by popup — dismiss it in the tab then Rescan',
        };
        await persist({ ...session, skipped: nextSkipped });
        setStatusNote(`${item.domain} is still blocked. Dismiss the popup in the tab and try Rescan again.`);
        return;
      }

      const built = buildLocalOptionsFromExtractions([snap], session.category, session.answers);
      const newOpt: WhiteboardOption = {
        ...built.options[0],
        id: `opt-rescan-${Date.now()}`,
      };
      const mergedOptions = [...session.options, newOpt];
      const ranked = computeRecommendedDecision(
        mergedOptions,
        session.answers,
        session.priority,
        session.dynamicWeights
      );
      const nextSkipped = (session.skipped || []).filter((_, i) => i !== idx);
      await persist({
        ...session,
        options: ranked.options,
        recommendation: ranked.recommendation,
        priority: ranked.priorityUsed,
        criteriaKeys: extractCriteriaKeys(ranked.options),
        skipped: nextSkipped,
        updatedAt: new Date().toISOString(),
      });
      setStatusNote(`Added ${newOpt.name} from ${item.domain}.`);
    } finally {
      setRescanningUrl(null);
    }
  };

  const visibleOptions = useMemo(
    () =>
      (session?.options ?? []).filter(
        (o) => o.scanStatus !== 'blocked_popup' && o.scanStatus !== 'error'
      ),
    [session]
  );

  const selectedOption = useMemo(
    () => visibleOptions.find((o) => o.id === drawerOptionId) ?? null,
    [visibleOptions, drawerOptionId]
  );

  const criteriaKeys = useMemo(
    () =>
      session
        ? session.criteriaKeys?.length
          ? session.criteriaKeys.slice(0, 4)
          : extractCriteriaKeys(visibleOptions).slice(0, 4)
        : [],
    [session, visibleOptions]
  );

  const activityCount =
    (session?.skipped?.length ?? 0) + (session?.quarantinedInjections?.length ?? 0);

  if (!session) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F4F7FB] text-sm font-semibold text-[#475569]">
        Loading Surfie Visual Whiteboard...
      </div>
    );
  }

  return (
    <div className="h-screen flex flex-col bg-[#F4F7FB] text-[#0F172A] overflow-hidden relative">
      {/* Top Bar */}
      <header className="bg-white border-b border-[#E2E8F0] px-5 py-2.5 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <PandaEmblem size={28} />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-extrabold tracking-tight text-[#0F172A] truncate">
                {session.normalizedGoal || session.prompt}
              </h1>
              <span className="rounded-full bg-[#EFF6FF] border border-[#BFDBFE] px-2.5 py-0.5 text-[10px] font-bold uppercase text-[#0284C7]">
                {session.category}
              </span>
            </div>
            <p className="text-[11px] text-[#64748B] truncate">
              {session.poweredBy} • Base price, extra costs &amp; specs traced back to page
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl bg-[#F1F5F9] p-1 text-xs font-semibold">
            {PRIORITY_OPTIONS.map((p) => {
              const active = normalizePriority(session.priority as string | undefined) === p.id;
              const label =
                p.id === 'balanced' && session.dynamicWeights ? 'Smart (Prompt)' : p.label;
              return (
                <button
                  key={p.id}
                  type="button"
                  title={p.id === 'balanced' ? session.dynamicWeights?.reason : undefined}
                  onClick={() => void handlePriorityChange(p.id)}
                  className={`rounded-lg px-2.5 py-1 cursor-pointer ${
                    active ? 'bg-white text-[#2563EB] shadow-xs font-bold' : 'text-[#64748B]'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          <div className="inline-flex rounded-xl bg-[#F1F5F9] p-1 text-xs font-semibold">
            <button
              type="button"
              onClick={() => setViewMode('canvas')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1 cursor-pointer ${
                viewMode === 'canvas' ? 'bg-white text-[#2563EB] shadow-xs font-bold' : 'text-[#64748B]'
              }`}
            >
              <Network className="h-3.5 w-3.5" /> Whiteboard
            </button>
            <button
              type="button"
              onClick={() => setViewMode('matrix')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1 cursor-pointer ${
                viewMode === 'matrix' ? 'bg-white text-[#2563EB] shadow-xs font-bold' : 'text-[#64748B]'
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5" /> Table
            </button>
          </div>

          <button
            type="button"
            onClick={() => setActivityOpen((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold cursor-pointer ${
              activityCount > 0
                ? 'border-[#FDE68A] bg-[#FEF3C7] text-[#D97706] hover:bg-[#FDE68A]/70'
                : 'border-[#E2E8F0] bg-white text-[#475569] hover:bg-[#F4F7FB]'
            }`}
          >
            <Activity className="h-3.5 w-3.5" /> Agent activity ({activityCount})
          </button>

          {session.openedTabIds.length > 0 && (
            <button
              type="button"
              onClick={() => void handleCloseTabs()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#FECACA] bg-[#FEE2E2] px-3 py-1.5 text-xs font-bold text-[#DC2626] hover:bg-[#FECACA] cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" /> Close {session.openedTabIds.length} Tabs
            </button>
          )}
        </div>
      </header>

      {statusNote && (
        <div className="mx-4 mt-2 flex items-center justify-between rounded-xl border border-[#BFDBFE] bg-[#EFF6FF] px-3.5 py-1.5 text-xs font-semibold text-[#0284C7] shrink-0">
          <span className="truncate">{statusNote}</span>
          <button type="button" onClick={() => setStatusNote(null)} className="cursor-pointer ml-2">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Full-Screen Whiteboard or Table Workspace */}
      <main className="flex-1 min-h-0 p-4 overflow-hidden">
        {viewMode === 'canvas' ? (
          <WhiteboardCanvas
            session={session}
            compact={false}
            onToggleAddon={(id) => void handleToggleAddon(id)}
            onJumpToAnchor={(opt, sel, msg, variant, snippet) =>
              void handleJump(opt, sel, msg, variant, snippet)
            }
            onSelectOption={(opt) => setDrawerOptionId(opt.id)}
          />
        ) : (
          <div className="h-full overflow-auto rounded-2xl border border-[#E2E8F0] bg-white p-4 shadow-xs">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#E2E8F0] text-[#64748B]">
                  <th className="py-2.5 pr-4 font-bold">Option</th>
                  <th className="py-2.5 pr-4 font-bold">Assessment</th>
                  <th className="py-2.5 pr-4 font-bold">Base Price</th>
                  <th className="py-2.5 pr-4 font-bold">Extra Costs</th>
                  <th className="py-2.5 pr-4 font-bold">Rating</th>
                  {criteriaKeys.map((key) => (
                    <th key={key} className="py-2.5 pr-4 font-bold">
                      {key}
                    </th>
                  ))}
                  <th className="py-2.5 pr-4 font-bold">Policy</th>
                  <th className="py-2.5 font-bold">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
                {visibleOptions.map((opt) => {
                  const isWinner = opt.id === session.recommendation.winnerId;
                  const hasConflict = (opt.dealbreakerFlags?.length ?? 0) > 0;
                  const sources = opt.sources || {};
                  const baseSrc = sources.basePrice;
                  const ratingSrc = sources.rating;
                  const policySrc = sources.policy;
                  const unverifiedBase =
                    opt.basePrice !== null && baseSrc?.method === 'ai-unverified';
                  const extras = extraCostItems(opt);

                  return (
                    <tr
                      key={opt.id}
                      onClick={() => {
                        const targetSrc = baseSrc || sources.name;
                        void handleJump(
                          { ...opt, url: targetSrc?.url || opt.productUrl || opt.url },
                          targetSrc?.selector || opt.sourceSelector,
                          `${opt.name}: ${formatMoney(opt.basePrice, opt.currency)}`,
                          isWinner ? 'success' : 'spotlight',
                          targetSrc?.snippet || opt.name
                        );
                      }}
                      className={`cursor-pointer hover:bg-[#F4F7FB] ${
                        isWinner ? 'bg-[#ECFDF5]/40' : hasConflict ? 'bg-[#FEE2E2]/40' : ''
                      }`}
                    >
                      <td className="py-3 pr-4">
                        <div className="inline-flex items-center gap-1 font-extrabold text-[#0F172A] hover:text-[#2563EB]">
                          <span>{opt.name}</span>
                          <ArrowUpRight className="h-3 w-3 shrink-0 text-[#2563EB]" />
                        </div>
                        <div className="flex items-center gap-1.5 mt-0.5">
                          <span className="font-mono text-[10px] text-[#64748B]">{opt.domain}</span>
                          {isWinner && (
                            <span className="rounded-full bg-[#ECFDF5] border border-[#A7F3D0] px-1.5 py-0.2 text-[9px] font-bold text-[#059669]">
                              Winner
                            </span>
                          )}
                          {opt.scanStatus === 'search_only' && (
                            <span className="rounded-full bg-[#FEF3C7] border border-[#FDE68A] px-1.5 py-0.2 text-[9px] font-bold text-[#D97706]">
                              Search page
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="py-3 pr-4">
                        {opt.scores ? (
                          <div className="flex flex-wrap gap-1 max-w-[230px]">
                            {(
                              [
                                ['Value', opt.scores.value, opt.scoreReasons?.value],
                                ['Specs', opt.scores.specs, opt.scoreReasons?.specs],
                                ['Fit', opt.scores.fit, opt.scoreReasons?.fit],
                                ['Rating', opt.scores.trust, opt.scoreReasons?.trust],
                              ] as const
                            ).map(([lbl, val, reason]) => {
                              const tier = toTier(val);
                              return (
                                <span
                                  key={lbl}
                                  title={reason}
                                  className={`rounded-full border px-1.5 py-0.2 text-[9px] font-bold ${TIER_PILL_STYLE[tier]}`}
                                >
                                  {lbl}: {tierLabel(tier)}
                                </span>
                              );
                            })}
                          </div>
                        ) : (
                          <span className="text-[#94A3B8]">—</span>
                        )}
                      </td>

                      <td className="py-3 pr-4">
                        {baseSrc && !unverifiedBase ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleJumpSource(opt, baseSrc, 'Base price');
                            }}
                            className="inline-flex items-center gap-1 font-extrabold text-[#2563EB] hover:underline cursor-pointer"
                            title={`Source: ${baseSrc.snippet}`}
                          >
                            <span>{formatMoney(opt.basePrice, opt.currency)}</span>
                            <ExternalLink className="h-3 w-3 shrink-0" />
                          </button>
                        ) : (
                          <span className="font-extrabold text-[#94A3B8]">
                            {formatMoney(opt.basePrice, opt.currency)}
                            {opt.basePrice !== null && (
                              <span className="block text-[9px] font-semibold text-[#D97706]">
                                {unverifiedBase ? '⚠ Unverified' : 'no source'}
                              </span>
                            )}
                          </span>
                        )}
                      </td>

                      <td className="py-3 pr-4 space-y-1">
                        {extras.length === 0 ? (
                          <span className="text-[#94A3B8]">None detected</span>
                        ) : (
                          extras.map((item) =>
                            item.source && !item.unverified ? (
                              <div key={item.key}>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleJumpSource(opt, item.source, item.label);
                                  }}
                                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#D97706] hover:underline cursor-pointer"
                                  title={`Source: ${item.source.snippet}`}
                                >
                                  <span>
                                    {item.label}: {item.displayValue}
                                  </span>
                                  <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                                </button>
                              </div>
                            ) : (
                              <div key={item.key} className="text-[11px] text-[#94A3B8]">
                                {item.label}: {item.displayValue} (⚠ unverified)
                              </div>
                            )
                          )
                        )}
                      </td>

                      <td className="py-3 pr-4">
                        {opt.rating ? (
                          ratingSrc ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleJumpSource(opt, ratingSrc, 'Rating');
                              }}
                              className="inline-flex items-center gap-1 text-[#2563EB] font-semibold hover:underline cursor-pointer"
                              title={`Source: ${ratingSrc.snippet}`}
                            >
                              <span>{opt.rating}</span>
                              <ExternalLink className="h-3 w-3 shrink-0" />
                            </button>
                          ) : (
                            <span className="text-[#475569]">{opt.rating}</span>
                          )
                        ) : (
                          <span className="text-[#94A3B8]">Not stated</span>
                        )}
                      </td>

                      {criteriaKeys.map((key) => {
                        const val = opt.specs?.[key];
                        const specSrc = sources[`spec:${key}` as SourcedField];
                        return (
                          <td key={key} className="py-3 pr-4">
                            {val && specSrc ? (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleJumpSource(opt, specSrc, key);
                                }}
                                className="inline-flex items-center gap-1 text-[#2563EB] font-semibold hover:underline cursor-pointer text-left"
                                title={`Source: ${specSrc.snippet}`}
                              >
                                <span>{val}</span>
                                <ExternalLink className="h-3 w-3 shrink-0" />
                              </button>
                            ) : (
                              <span className="text-[#94A3B8]">Not stated</span>
                            )}
                          </td>
                        );
                      })}

                      <td className="py-3 pr-4">
                        {opt.contractOrPolicy && policySrc ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleJumpSource(opt, policySrc, 'Policy');
                            }}
                            className="inline-flex items-center gap-1 text-[#2563EB] font-semibold hover:underline cursor-pointer text-left"
                            title={`Source: ${policySrc.snippet}`}
                          >
                            <span>{opt.contractOrPolicy}</span>
                            <ExternalLink className="h-3 w-3 shrink-0" />
                          </button>
                        ) : (
                          <span className="text-[#94A3B8]">Not stated</span>
                        )}
                      </td>

                      <td className="py-3">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setDrawerOptionId(opt.id);
                          }}
                          className="rounded-lg border border-[#E2E8F0] bg-[#F4F7FB] px-2.5 py-1 text-[11px] font-bold text-[#2563EB] hover:bg-[#EFF6FF] cursor-pointer"
                        >
                          Details
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </main>

      {/* Slide-over Source & Cost Inspector Drawer */}
      {selectedOption && (
        <aside className="fixed top-14 right-4 bottom-4 w-[380px] max-w-[92vw] z-40 rounded-2xl border border-[#E2E8F0] bg-white p-4 shadow-xl overflow-y-auto space-y-4">
          <div className="flex items-start justify-between gap-2 border-b border-[#E2E8F0] pb-3">
            <div className="min-w-0">
              <span className="rounded-full bg-[#EFF6FF] border border-[#BFDBFE] px-2.5 py-0.5 text-[10px] font-bold text-[#0284C7]">
                {selectedOption.badge}
              </span>
              <h2 className="mt-1.5 text-sm font-extrabold text-[#0F172A]">
                {selectedOption.name}
              </h2>
              <p className="font-mono text-xs text-[#64748B] truncate">{selectedOption.domain}</p>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() =>
                  void handleJump(
                    selectedOption,
                    selectedOption.sources?.basePrice?.selector ||
                      selectedOption.sources?.name?.selector ||
                      selectedOption.sourceSelector,
                    selectedOption.name,
                    'spotlight',
                    selectedOption.sources?.basePrice?.snippet ||
                      selectedOption.sources?.name?.snippet ||
                      selectedOption.name
                  )
                }
                className="pp-cta-gradient inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-bold text-white cursor-pointer"
              >
                Open Page <ExternalLink className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setDrawerOptionId(null)}
                className="rounded-lg p-1 text-[#64748B] hover:bg-[#F4F7FB] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Sourced Base Price + Possible Extra Costs */}
          <div className="rounded-xl bg-[#F4F7FB] border border-[#E2E8F0] p-3 space-y-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-[#0F172A]">Base Price</span>
              {selectedOption.sources?.basePrice &&
              selectedOption.sources.basePrice.method !== 'ai-unverified' ? (
                <button
                  type="button"
                  onClick={() =>
                    handleJumpSource(
                      selectedOption,
                      selectedOption.sources?.basePrice,
                      'Base price'
                    )
                  }
                  className="inline-flex items-center gap-1 font-extrabold text-sm text-[#2563EB] hover:underline cursor-pointer"
                >
                  <span>{formatMoney(selectedOption.basePrice, selectedOption.currency)}</span>
                  <ExternalLink className="h-3 w-3" />
                </button>
              ) : (
                <span className="font-extrabold text-sm text-[#94A3B8]">
                  {formatMoney(selectedOption.basePrice, selectedOption.currency)}
                </span>
              )}
            </div>

            <div className="border-t border-[#E2E8F0] pt-2 space-y-1.5">
              <div className="font-bold text-[#475569]">Possible Extra Costs</div>
              {extraCostItems(selectedOption).length === 0 ? (
                <div className="text-[#94A3B8]">No extra fees detected on page.</div>
              ) : (
                extraCostItems(selectedOption).map((item) => (
                  <div key={item.key} className="flex items-center justify-between gap-2">
                    <span className="text-[#475569]">{item.label}</span>
                    {item.source && !item.unverified ? (
                      <button
                        type="button"
                        onClick={() => handleJumpSource(selectedOption, item.source, item.label)}
                        className="inline-flex items-center gap-1 font-semibold text-[#D97706] hover:underline cursor-pointer"
                        title={`Source: ${item.source.snippet}`}
                      >
                        <span>{item.displayValue}</span>
                        <ExternalLink className="h-3 w-3" />
                      </button>
                    ) : (
                      <span className="text-[#94A3B8]">
                        {item.displayValue} {item.unverified ? '(⚠ unverified)' : '(no source)'}
                      </span>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Qualitative Metric Tiers + Reasons */}
          {selectedOption.scores && (
            <div className="space-y-1.5 text-xs">
              <div className="font-bold text-[#0F172A]">Why It Ranked Here</div>
              {(
                [
                  ['Value', selectedOption.scores.value, selectedOption.scoreReasons?.value],
                  ['Specs', selectedOption.scores.specs, selectedOption.scoreReasons?.specs],
                  ['Fit', selectedOption.scores.fit, selectedOption.scoreReasons?.fit],
                  ['Rating', selectedOption.scores.trust, selectedOption.scoreReasons?.trust],
                ] as const
              ).map(([lbl, score, reason]) => {
                const tier = toTier(score);
                return (
                  <div
                    key={lbl}
                    className="flex items-start justify-between gap-2 rounded-lg bg-[#F4F7FB] px-2.5 py-1.5"
                  >
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-bold shrink-0 ${TIER_PILL_STYLE[tier]}`}
                    >
                      {lbl}: {tierLabel(tier)}
                    </span>
                    <span className="text-[11px] text-[#475569] text-right">{reason || '—'}</span>
                  </div>
                );
              })}
            </div>
          )}

          {/* Sourced Specifications */}
          <div className="space-y-1.5 text-xs">
            <div className="font-bold text-[#0F172A]">Verified Specifications</div>
            {Object.entries(selectedOption.specs).filter(([, v]) => Boolean(v)).length === 0 ? (
              <div className="rounded-lg bg-[#F4F7FB] px-2.5 py-2 text-[#94A3B8]">
                No verified specifications extracted from page text.
              </div>
            ) : (
              Object.entries(selectedOption.specs)
                .filter(([, v]) => Boolean(v))
                .map(([k, v]) => {
                  const specSrc = selectedOption.sources?.[`spec:${k}` as SourcedField];
                  return (
                    <div
                      key={k}
                      className="flex items-center justify-between gap-2 rounded-lg bg-[#F4F7FB] px-2.5 py-1.5"
                    >
                      <span className="text-[#64748B]">{k}</span>
                      {specSrc ? (
                        <button
                          type="button"
                          onClick={() => handleJumpSource(selectedOption, specSrc, k)}
                          className="inline-flex items-center gap-1 font-semibold text-[#2563EB] hover:underline cursor-pointer text-right"
                          title={`Source: ${specSrc.snippet}`}
                        >
                          <span>{v}</span>
                          <ExternalLink className="h-3 w-3 shrink-0" />
                        </button>
                      ) : (
                        <span className="font-semibold text-[#475569]">{v}</span>
                      )}
                    </div>
                  );
                })
            )}
          </div>

          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <div className="rounded-xl bg-[#ECFDF5] border border-[#A7F3D0] p-2.5 space-y-1">
              <div className="font-bold text-[#059669]">Pros</div>
              {selectedOption.pros.map((p, i) => (
                <div key={i} className="flex items-start gap-1 text-[#0F172A]">
                  <CheckCircle2 className="h-3 w-3 text-[#059669] shrink-0 mt-0.5" />
                  <span>{p}</span>
                </div>
              ))}
            </div>
            <div className="rounded-xl bg-[#FEF3C7] border border-[#FDE68A] p-2.5 space-y-1">
              <div className="font-bold text-[#D97706]">Watch-outs</div>
              {selectedOption.cons.map((c, i) => (
                <div key={i} className="flex items-start gap-1 text-[#0F172A]">
                  <AlertTriangle className="h-3 w-3 text-[#D97706] shrink-0 mt-0.5" />
                  <span>{c}</span>
                </div>
              ))}
            </div>
          </div>
        </aside>
      )}

      {/* Agent Activity Drawer (Skipped/Blocked Sites + Quarantined Injections) */}
      {activityOpen && (
        <aside className="fixed top-14 left-4 bottom-4 w-[380px] max-w-[92vw] z-40 rounded-2xl border border-[#E2E8F0] bg-white p-4 shadow-xl overflow-y-auto space-y-4">
          <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-2.5">
            <div className="flex items-center gap-1.5 text-sm font-extrabold text-[#0F172A]">
              <Activity className="h-4 w-4 text-[#2563EB]" />
              Agent Activity ({activityCount})
            </div>
            <button
              type="button"
              onClick={() => setActivityOpen(false)}
              className="rounded-lg p-1 text-[#64748B] hover:bg-[#F4F7FB] cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="space-y-2 text-xs">
            <div className="font-bold text-[#475569]">Skipped / Popup-Blocked Sites</div>
            {(session.skipped?.length ?? 0) === 0 ? (
              <div className="rounded-xl border border-[#E2E8F0] bg-[#F4F7FB] p-3 text-[#64748B]">
                All scanned sites loaded cleanly with no popup blocks.
              </div>
            ) : (
              session.skipped!.map((item, idx) => (
                <div
                  key={`${item.domain}-${idx}`}
                  className="rounded-xl border border-[#FDE68A] bg-[#FEF3C7] p-3 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-[#0F172A]">{item.domain}</span>
                    <span className="text-[10px] font-semibold text-[#D97706]">{item.reason}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        void jumpAndHighlightTab(item.tabId, item.url, '', item.domain, 'warning')
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] font-bold text-[#2563EB] cursor-pointer"
                    >
                      Open tab <ExternalLink className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      disabled={rescanningUrl === item.url}
                      onClick={() => void handleRescanSkipped(idx)}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#2563EB] px-2.5 py-1 text-[11px] font-bold text-white disabled:opacity-50 cursor-pointer"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${rescanningUrl === item.url ? 'animate-spin' : ''}`}
                      />
                      Rescan
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          {session.quarantinedInjections.length > 0 && (
            <div className="rounded-xl border border-[#FECACA] bg-[#FEE2E2] p-3 space-y-2 text-xs">
              <div className="flex items-center gap-1.5 font-bold text-[#DC2626]">
                <ShieldAlert className="h-4 w-4" />
                Quarantined Prompt Injections ({session.quarantinedInjections.length})
              </div>
              {session.quarantinedInjections.map((inj) => (
                <div key={inj.id} className="rounded-lg bg-white border border-[#FECACA] p-2">
                  <div className="font-mono text-[10px] text-[#DC2626]">&quot;{inj.snippet}&quot;</div>
                  <div className="mt-1 text-[10px] text-[#DC2626]">{inj.reason}</div>
                </div>
              ))}
            </div>
          )}
        </aside>
      )}
    </div>
  );
};
