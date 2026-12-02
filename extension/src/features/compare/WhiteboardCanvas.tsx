import React, { useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Award,
  CheckCircle2,
  ExternalLink,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  ToggleLeft,
  ToggleRight,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  CompareSessionState,
  FieldSource,
  ScoreTier,
  SourcedField,
  WhiteboardOption,
} from './compareTypes';
import { extraCostItems, formatMoney, tierLabel, toTier } from './trueCostEngine';

const TIER_PILL_STYLE: Record<ScoreTier, string> = {
  high: 'bg-[#ECFDF5] text-[#059669] border-[#A7F3D0]',
  med: 'bg-[#FFFBEB] text-[#D97706] border-[#FDE68A]',
  low: 'bg-[#FEF2F2] text-[#DC2626] border-[#FECACA]',
};

interface WhiteboardCanvasProps {
  session: CompareSessionState;
  compact?: boolean;
  onToggleAddon: (optionId: string) => void;
  onJumpToAnchor: (
    option: WhiteboardOption,
    selector: string,
    message: string,
    variant: 'spotlight' | 'warning' | 'success',
    snippet?: string
  ) => void;
  onSelectOption?: (option: WhiteboardOption) => void;
}

export const WhiteboardCanvas: React.FC<WhiteboardCanvasProps> = ({
  session,
  compact = false,
  onToggleAddon,
  onJumpToAnchor,
  onSelectOption,
}) => {
  const [zoomPct, setZoomPct] = useState(100);

  const visibleOptions = useMemo(
    () =>
      session.options.filter(
        (o) => o.scanStatus !== 'blocked_popup' && o.scanStatus !== 'error'
      ),
    [session.options]
  );

  const winnerOption = useMemo(
    () => visibleOptions.find((o) => o.id === session.recommendation.winnerId),
    [visibleOptions, session.recommendation.winnerId]
  );

  const gridClass = useMemo(() => {
    const count = visibleOptions.length;
    if (count <= 1) return 'grid-cols-1 max-w-md mx-auto';
    if (count === 2) return 'grid-cols-1 md:grid-cols-2 max-w-4xl mx-auto';
    if (count === 3) return 'grid-cols-1 md:grid-cols-3';
    if (count === 4) return 'grid-cols-1 md:grid-cols-2 xl:grid-cols-4';
    return 'grid-cols-1 md:grid-cols-2 xl:grid-cols-3';
  }, [visibleOptions.length]);

  const jumpOptionMain = (option: WhiteboardOption, isWinner: boolean) => {
    const sources = option.sources || {};
    const targetSrc = sources.basePrice || sources.name;
    onJumpToAnchor(
      { ...option, url: targetSrc?.url || option.productUrl || option.url },
      targetSrc?.selector || option.sourceSelector,
      `${option.name}: ${formatMoney(option.basePrice, option.currency)}`,
      isWinner ? 'success' : 'spotlight',
      targetSrc?.snippet || option.name
    );
  };

  const jumpField = (
    e: React.MouseEvent,
    option: WhiteboardOption,
    src: FieldSource | undefined,
    label: string,
    variant: 'spotlight' | 'warning' | 'success' = 'spotlight'
  ) => {
    e.stopPropagation();
    if (!src) return;
    onJumpToAnchor(
      { ...option, url: src.url || option.productUrl || option.url },
      src.selector,
      `${label}: ${src.snippet}`,
      variant,
      src.snippet
    );
  };

  const answerChips = Object.values(session.answers).filter(Boolean).slice(0, 3);

  return (
    <div
      className={`${
        compact ? 'max-h-[460px]' : 'h-full'
      } overflow-y-auto rounded-2xl border border-[#E2E8F0] bg-[#F4F7FB] p-4 space-y-4`}
    >
      {/* Top Toolbar: Goal Chips + Zoom Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <span className="inline-flex items-center gap-1 rounded-full bg-[#2563EB] px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white">
            <Sparkles className="h-3 w-3 text-[#BAE6FD]" /> {visibleOptions.length} Options
          </span>
          {answerChips.map((chip, i) => (
            <span
              key={i}
              className="rounded-full border border-[#E2E8F0] bg-white px-2.5 py-0.5 text-[10px] font-medium text-[#475569]"
            >
              {chip}
            </span>
          ))}
        </div>

        <div className="inline-flex items-center gap-1 rounded-xl border border-[#E2E8F0] bg-white px-2 py-1 text-[11px] font-semibold text-[#475569] shadow-2xs">
          <button
            type="button"
            onClick={() => setZoomPct((z) => Math.max(75, z - 10))}
            className="rounded-md p-1 hover:bg-[#F1F5F9] cursor-pointer"
            title="Zoom out"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <span className="min-w-[38px] text-center font-bold text-[#0F172A]">{zoomPct}%</span>
          <button
            type="button"
            onClick={() => setZoomPct((z) => Math.min(125, z + 10))}
            className="rounded-md p-1 hover:bg-[#F1F5F9] cursor-pointer"
            title="Zoom in"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          {zoomPct !== 100 && (
            <button
              type="button"
              onClick={() => setZoomPct(100)}
              className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[10px] text-[#2563EB] hover:bg-[#EFF6FF] cursor-pointer"
              title="Reset zoom"
            >
              <RotateCcw className="h-3 w-3" /> Reset
            </button>
          )}
        </div>
      </div>

      {/* Scalable Board Container */}
      <div style={{ zoom: zoomPct / 100 }} className="space-y-4">
        {/* Single Top Recommendation Bar */}
        <div
          onClick={() => {
            if (winnerOption) jumpOptionMain(winnerOption, true);
          }}
          className={`rounded-2xl border-2 border-[#7DD3FC]/50 bg-gradient-to-r from-[#1E3A8A] via-[#2563EB] to-[#0EA5E9] p-4 text-white shadow-md ${
            winnerOption ? 'cursor-pointer hover:border-[#BAE6FD]' : ''
          }`}
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#E0F2FE]">
                <Award className="h-3 w-3" /> Recommended Pick
              </div>
              <div className="text-base font-extrabold leading-snug text-white">
                {session.recommendation.winnerName}
              </div>
              {session.recommendation.rationale.length > 0 && (
                <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-sky-100">
                  {session.recommendation.rationale.slice(0, 2).map((line, idx) => (
                    <li key={idx} className="flex items-start gap-1.5">
                      <CheckCircle2 className="h-3.5 w-3.5 text-[#A7F3D0] shrink-0 mt-0.5" />
                      <span>{line}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {winnerOption && (
              <div className="flex items-center gap-3 shrink-0">
                <div className="text-right">
                  <div className="text-[10px] uppercase tracking-wide text-sky-100">
                    Base Price
                  </div>
                  <div className="text-lg font-extrabold text-[#FFFFFF]">
                    {formatMoney(winnerOption.basePrice, winnerOption.currency)}
                    {winnerOption.category === 'service' &&
                      winnerOption.billingCycle === 'monthly' && (
                        <span className="text-xs font-normal text-sky-100">/mo</span>
                      )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    jumpOptionMain(winnerOption, true);
                  }}
                  className="inline-flex items-center gap-1 rounded-xl bg-[#059669] hover:bg-[#047857] px-3 py-2 text-xs font-bold text-white cursor-pointer shadow-xs"
                >
                  Open Winner Page <ArrowUpRight className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Auto-Allotted Option Cards Grid */}
        {visibleOptions.length === 0 ? (
          <div className="rounded-2xl border border-[#E2E8F0] bg-white p-8 text-center text-xs text-[#64748B]">
            No readable product pages yet. Check Agent activity in the top bar to open and rescan blocked tabs.
          </div>
        ) : (
          <div className={`grid gap-4 ${gridClass}`}>
            {visibleOptions.map((option) => {
              const isWinner = option.id === session.recommendation.winnerId;
              const hasTraps = option.darkPatterns.length > 0;
              const hasConflict = (option.dealbreakerFlags?.length ?? 0) > 0;
              const sources = option.sources || {};
              const baseSrc = sources.basePrice;
              const baseUnverified =
                option.basePrice !== null && baseSrc?.method === 'ai-unverified';
              const ratingSrc = sources.rating;
              const policySrc = sources.policy;
              const extras = extraCostItems(option);
              const sourcedSpecEntries = Object.entries(option.specs)
                .filter(([k, v]) => Boolean(v) && Boolean(sources[`spec:${k}` as SourcedField]))
                .slice(0, 3);

              const scores = option.scores;
              const reasons = option.scoreReasons;
              const metricPills = scores
                ? ([
                    ['Value', scores.value, reasons?.value],
                    ['Specs', scores.specs, reasons?.specs],
                    ['Fit', scores.fit, reasons?.fit],
                    ['Rating', scores.trust, reasons?.trust],
                  ] as const)
                : [];

              return (
                <div
                  key={option.id}
                  onClick={() => jumpOptionMain(option, isWinner)}
                  className={`rounded-2xl border bg-white p-4 surfie-card transition-all cursor-pointer flex flex-col justify-between gap-3 hover:shadow-md hover:border-[#0EA5E9]/60 ${
                    isWinner
                      ? 'border-[#059669] ring-2 ring-[#059669]/15'
                      : hasConflict
                        ? 'border-[#FECACA]'
                        : hasTraps
                          ? 'border-[#FDE68A]'
                          : 'border-[#E2E8F0]'
                  }`}
                >
                  <div className="space-y-3">
                    {/* Header */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-extrabold text-[#0F172A] leading-snug line-clamp-2 inline-flex items-start gap-1">
                          <span>{option.name}</span>
                          <ArrowUpRight className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[#2563EB]" />
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-[#64748B]">
                          <span>{option.domain}</span>
                          {option.rating && (
                            <>
                              <span>•</span>
                              {ratingSrc ? (
                                <button
                                  type="button"
                                  onClick={(e) => jumpField(e, option, ratingSrc, 'Rating')}
                                  className="inline-flex items-center gap-0.5 font-sans font-semibold text-[#2563EB] hover:underline cursor-pointer"
                                  title={`Source: ${ratingSrc.snippet}`}
                                >
                                  ★ {option.rating} <ExternalLink className="h-2.5 w-2.5" />
                                </button>
                              ) : (
                                <span className="font-sans">★ {option.rating}</span>
                              )}
                            </>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-col items-end gap-1 shrink-0">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[9px] font-bold border ${
                            isWinner
                              ? 'bg-[#ECFDF5] text-[#059669] border-[#A7F3D0]'
                              : hasConflict
                                ? 'bg-[#FEE2E2] text-[#DC2626] border-[#FECACA]'
                                : hasTraps
                                  ? 'bg-[#FEF3C7] text-[#D97706] border-[#FDE68A]'
                                  : 'bg-[#EFF6FF] text-[#0284C7] border-[#BFDBFE]'
                          }`}
                        >
                          {option.badge}
                        </span>
                        {option.scanStatus === 'search_only' && (
                          <span className="rounded-full bg-[#FEF3C7] border border-[#FDE68A] px-1.5 py-0.2 text-[8px] font-bold text-[#D97706]">
                            Search page only
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Base Price ONLY */}
                    <div className="rounded-xl bg-[#F4F7FB] border border-[#E2E8F0] px-3 py-2.5 flex items-center justify-between gap-2">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-[#64748B]">
                        {option.category === 'travel' ? 'Base Fare' : 'Base Price'}
                      </span>
                      {baseSrc && !baseUnverified ? (
                        <button
                          type="button"
                          onClick={(e) => jumpField(e, option, baseSrc, 'Base price')}
                          className="inline-flex items-center gap-1 text-base font-extrabold text-[#2563EB] hover:underline cursor-pointer"
                          title={`Jump to source: ${baseSrc.snippet}`}
                        >
                          <span>{formatMoney(option.basePrice, option.currency)}</span>
                          <ExternalLink className="h-3 w-3 shrink-0" />
                        </button>
                      ) : (
                        <div className="text-right">
                          <span className="text-base font-extrabold text-[#94A3B8]">
                            {formatMoney(option.basePrice, option.currency)}
                          </span>
                          {option.basePrice !== null && (
                            <span className="block text-[9px] font-semibold text-[#D97706]">
                              {baseUnverified ? '⚠ Unverified' : 'no source'}
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Compact Qualitative Tier Pills (hover for full reason) */}
                    {metricPills.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {metricPills.map(([label, score, reason]) => {
                          const tier = toTier(score);
                          return (
                            <span
                              key={label}
                              title={reason}
                              className={`rounded-full border px-2 py-0.5 text-[9px] font-bold ${TIER_PILL_STYLE[tier]}`}
                            >
                              {label}: {tierLabel(tier)}
                            </span>
                          );
                        })}
                      </div>
                    )}

                    {/* Conflicts */}
                    {hasConflict && (
                      <div className="flex items-center gap-1 rounded-lg border border-[#FECACA] bg-[#FEE2E2] px-2 py-1 text-[10px] font-bold text-[#DC2626]">
                        <ShieldAlert className="h-3 w-3 shrink-0" />
                        <span className="truncate">{option.dealbreakerFlags![0]}</span>
                      </div>
                    )}

                    {/* Sourced Specs & Policy */}
                    {(sourcedSpecEntries.length > 0 || (option.contractOrPolicy && policySrc)) && (
                      <div className="space-y-1 text-[11px]">
                        {sourcedSpecEntries.map(([k, v]) => {
                          const specSrc = sources[`spec:${k}` as SourcedField]!;
                          return (
                            <div key={k} className="flex items-center justify-between gap-2">
                              <span className="text-[#64748B] truncate">{k}</span>
                              <button
                                type="button"
                                onClick={(e) => jumpField(e, option, specSrc, k)}
                                className="inline-flex items-center gap-1 font-semibold text-[#2563EB] hover:underline truncate max-w-[180px] cursor-pointer"
                                title={`Source: ${specSrc.snippet}`}
                              >
                                <span className="truncate">{v}</span>
                                <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                              </button>
                            </div>
                          );
                        })}
                        {option.contractOrPolicy && policySrc && (
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[#64748B]">Policy</span>
                            <button
                              type="button"
                              onClick={(e) => jumpField(e, option, policySrc, 'Policy')}
                              className="inline-flex items-center gap-1 font-semibold text-[#2563EB] hover:underline truncate max-w-[180px] cursor-pointer"
                              title={`Source: ${policySrc.snippet}`}
                            >
                              <span className="truncate">{option.contractOrPolicy}</span>
                              <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Pre-ticked add-on toggle when verified */}
                    {option.addonCost > 0 && sources.addon?.method !== 'ai-unverified' && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleAddon(option.id);
                        }}
                        className={`w-full flex items-center justify-between gap-1.5 rounded-lg border px-2.5 py-1.5 text-[10px] font-bold transition-all cursor-pointer ${
                          option.addonEnabled
                            ? 'border-[#FDE68A] bg-[#FEF3C7] text-[#D97706] hover:bg-[#FDE68A]/70'
                            : 'border-[#A7F3D0] bg-[#ECFDF5] text-[#059669] hover:bg-[#D1FAE5]'
                        }`}
                      >
                        <span className="truncate">
                          {option.addonEnabled
                            ? `Add-on ON: ${option.addonLabel || 'Optional cover'}`
                            : `Stripped add-on (Saved ${formatMoney(option.savingsIfAddonsRemoved, option.currency)})`}
                        </span>
                        {option.addonEnabled ? (
                          <ToggleRight className="h-4 w-4 shrink-0" />
                        ) : (
                          <ToggleLeft className="h-4 w-4 shrink-0" />
                        )}
                      </button>
                    )}

                    {/* Bottom Possible Extra Costs */}
                    <div className="rounded-xl border border-[#E2E8F0] bg-[#F4F7FB] px-2.5 py-2 space-y-1 text-[10px]">
                      <div className="font-bold uppercase tracking-wider text-[#64748B]">
                        Possible extra costs
                      </div>
                      {extras.length === 0 ? (
                        <div className="text-[#94A3B8]">No extra fees detected on page</div>
                      ) : (
                        extras.map((item) => (
                          <div key={item.key} className="flex items-center justify-between gap-2">
                            <span className="text-[#475569] truncate">{item.label}</span>
                            {item.source && !item.unverified ? (
                              <button
                                type="button"
                                onClick={(e) =>
                                  jumpField(e, option, item.source, item.label, 'warning')
                                }
                                className="inline-flex items-center gap-1 font-bold text-[#D97706] hover:underline cursor-pointer shrink-0"
                                title={`Source: ${item.source.snippet}`}
                              >
                                <span>{item.displayValue}</span>
                                <ExternalLink className="h-2.5 w-2.5" />
                              </button>
                            ) : (
                              <span className="text-[#94A3B8] font-semibold shrink-0">
                                {item.displayValue} {item.unverified ? '(⚠ unverified)' : '(no source)'}
                              </span>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  </div>

                  {/* Footer */}
                  <div className="pt-2 border-t border-[#E2E8F0] flex items-center justify-between gap-2 text-[10px]">
                    <span className="text-[#94A3B8]">Click card to open source</span>
                    {onSelectOption && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectOption(option);
                        }}
                        className="font-bold text-[#2563EB] hover:underline cursor-pointer"
                      >
                        Details &amp; Reasons →
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
