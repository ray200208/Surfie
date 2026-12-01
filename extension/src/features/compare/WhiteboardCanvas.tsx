import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  Background,
  Controls,
  MiniMap,
  Handle,
  Position,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import {
  AlertTriangle,
  ArrowUpRight,
  Award,
  CheckCircle2,
  ExternalLink,
  MapPin,
  ShieldAlert,
  Sparkles,
  ToggleLeft,
  ToggleRight,
  X,
} from 'lucide-react';
import type {
  CompareSessionState,
  FieldSource,
  ScoreTier,
  SourcedField,
  WhiteboardOption,
} from './compareTypes';
import { formatMoney, tierLabel, toTier } from './trueCostEngine';

const TIER_PILL_STYLE: Record<ScoreTier, string> = {
  high: 'bg-[#ECFDF5] text-[#059669] border-[#A7F3D0]',
  med: 'bg-[#FFFBEB] text-[#D97706] border-[#FDE68A]',
  low: 'bg-[#FEF2F2] text-[#DC2626] border-[#FECACA]',
};

interface GoalNodeData extends Record<string, unknown> {
  goal: string;
  category: string;
  answers: Record<string, string>;
  winnerOption?: WhiteboardOption;
  winnerName: string;
  winnerCost: string;
  savingsSummary: string;
  rationale: string[];
  poweredBy: string;
  onJumpToAnchor: (
    option: WhiteboardOption,
    selector: string,
    message: string,
    variant: 'spotlight' | 'warning' | 'success',
    snippet?: string
  ) => void;
}

interface OptionNodeData extends Record<string, unknown> {
  option: WhiteboardOption;
  isWinner: boolean;
  onToggleAddon: (optionId: string) => void;
  onJumpToAnchor: (
    option: WhiteboardOption,
    selector: string,
    message: string,
    variant: 'spotlight' | 'warning' | 'success',
    snippet?: string
  ) => void;
  onInspectOption: (option: WhiteboardOption) => void;
}

const GoalNode: React.FC<NodeProps<Node<GoalNodeData>>> = ({ data }) => {
  const answerChips = Object.values(data.answers).filter(Boolean).slice(0, 3);
  return (
    <div className="w-[430px] rounded-2xl border-2 border-[#331E6D] bg-gradient-to-br from-[#331E6D] to-[#1E1B4B] p-4 text-white shadow-lg">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1 rounded-full bg-white/15 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#FDE68A]">
          <Sparkles className="h-3 w-3" /> {data.category} Comparison
        </span>
        <span className="rounded-full bg-[#059669] px-2 py-0.5 text-[9px] font-bold text-white truncate max-w-[160px]">
          {data.poweredBy}
        </span>
      </div>

      <div className="mt-2 text-base font-extrabold leading-snug">{data.goal}</div>

      {answerChips.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {answerChips.map((chip, i) => (
            <span
              key={i}
              className="rounded-md bg-white/10 px-2 py-0.5 text-[10px] font-medium text-purple-100"
            >
              {chip}
            </span>
          ))}
        </div>
      )}

      {/* Single Recommended Decision Block */}
      <div className="mt-3 rounded-xl bg-white/12 border border-white/15 p-3 space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-[#6EE7B7]">
              <Award className="h-3 w-3" /> Recommended Winner
            </div>
            <div className="text-sm font-extrabold text-white truncate">{data.winnerName}</div>
          </div>
          <div className="text-right shrink-0">
            <div className="text-[9px] uppercase text-purple-200">True Total</div>
            <div className="text-sm font-extrabold text-[#6EE7B7]">{data.winnerCost}</div>
          </div>
        </div>

        {data.rationale.length > 0 && (
          <ul className="space-y-1 text-[11px] text-purple-100">
            {data.rationale.slice(0, 3).map((line, idx) => (
              <li key={idx} className="flex items-start gap-1.5">
                <CheckCircle2 className="h-3 w-3 text-[#6EE7B7] shrink-0 mt-0.5" />
                <span>{line}</span>
              </li>
            ))}
          </ul>
        )}

        <div className="flex items-center justify-between gap-2 pt-1">
          <span className="rounded-md bg-white/10 px-2 py-0.5 text-[10px] font-semibold text-[#FDE68A] truncate">
            {data.savingsSummary}
          </span>
          {data.winnerOption && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                const w = data.winnerOption!;
                data.onJumpToAnchor(
                  w,
                  w.sources?.name?.selector || w.sourceSelector,
                  `Winner: ${w.name}`,
                  'success',
                  w.sources?.name?.snippet
                );
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-[#059669] hover:bg-[#047857] px-2.5 py-1 text-[10px] font-bold text-white cursor-pointer shrink-0"
            >
              Open Winner Page <ArrowUpRight className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      <Handle
        type="source"
        position={Position.Bottom}
        className="!bg-[#D9433B] !w-3 !h-3 !border-2 !border-white"
      />
    </div>
  );
};

const OptionNode: React.FC<NodeProps<Node<OptionNodeData>>> = ({ data }) => {
  const { option, isWinner, onToggleAddon, onJumpToAnchor, onInspectOption } = data;
  const hasTraps = option.darkPatterns.length > 0;
  const hasConflict = (option.dealbreakerFlags?.length ?? 0) > 0;
  const specEntries = Object.entries(option.specs).slice(0, 4);
  const scores = option.scores;
  const reasons = option.scoreReasons;
  const sources = option.sources || {};

  const jumpField = (
    e: React.MouseEvent,
    field: SourcedField,
    fallbackLabel: string,
    variant: 'spotlight' | 'warning' | 'success' = 'spotlight'
  ) => {
    e.stopPropagation();
    const src: FieldSource | undefined = sources[field];
    if (!src) return;
    const targetUrl = src.url || option.productUrl || option.url;
    onJumpToAnchor(
      { ...option, url: targetUrl },
      src.selector,
      `${fallbackLabel}: ${src.snippet}`,
      variant,
      src.snippet
    );
  };

  const baseSrc = sources.basePrice;
  const baseUnverified = option.basePrice !== null && baseSrc?.method === 'ai-unverified';
  const ratingSrc = sources.rating;
  const policySrc = sources.policy;

  const metricRows: Array<{
    key: 'value' | 'specs' | 'fit' | 'trust';
    label: string;
    score: number;
    reason?: string;
  }> = scores
    ? [
        { key: 'value', label: 'Value', score: scores.value, reason: reasons?.value },
        { key: 'specs', label: 'Specs', score: scores.specs, reason: reasons?.specs },
        { key: 'fit', label: 'Fit', score: scores.fit, reason: reasons?.fit },
        { key: 'trust', label: 'Rating', score: scores.trust, reason: reasons?.trust },
      ]
    : [];

  return (
    <div
      className={`w-[315px] rounded-2xl border bg-white p-3.5 shadow-md transition-all ${
        isWinner
          ? 'border-[#059669] ring-2 ring-[#059669]/20'
          : hasConflict
            ? 'border-[#FECACA]'
            : hasTraps
              ? 'border-[#FDE68A]'
              : 'border-[#E2E8F0]'
      }`}
    >
      <Handle
        type="target"
        position={Position.Top}
        className="!bg-[#331E6D] !w-3 !h-3 !border-2 !border-white"
      />

      {/* Header — clicking product title opens the product page */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onJumpToAnchor(
                { ...option, url: option.productUrl || option.url },
                sources.name?.selector || option.sourceSelector,
                option.name,
                isWinner ? 'success' : 'spotlight',
                sources.name?.snippet
              );
            }}
            title="Open product page"
            className="text-left text-sm font-extrabold text-[#1E1B4B] hover:text-[#331E6D] hover:underline cursor-pointer leading-tight line-clamp-2 inline-flex items-start gap-1"
          >
            <span>{option.name}</span>
            <ArrowUpRight className="h-3 w-3 shrink-0 mt-0.5 text-[#331E6D]" />
          </button>
          <div className="mt-0.5 flex flex-wrap items-center gap-1 font-mono text-[10px] text-[#64748B]">
            <span>{option.domain}</span>
            {option.rating && (
              <>
                <span>•</span>
                {ratingSrc ? (
                  <button
                    type="button"
                    onClick={(e) => jumpField(e, 'rating', 'Rating')}
                    className="inline-flex items-center gap-0.5 text-[#331E6D] hover:underline cursor-pointer font-sans font-semibold"
                    title={`Source: ${ratingSrc.snippet}`}
                  >
                    ★ {option.rating} <ExternalLink className="h-2.5 w-2.5" />
                  </button>
                ) : (
                  <span className="font-sans" title="No page source verified">
                    ★ {option.rating} <span className="text-[#94A3B8]">(no source)</span>
                  </span>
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
                  ? 'bg-[#FEF2F2] text-[#DC2626] border-[#FECACA]'
                  : hasTraps
                    ? 'bg-[#FFFBEB] text-[#D97706] border-[#FDE68A]'
                    : 'bg-[#F3F0FF] text-[#331E6D] border-[#DDD6FE]'
            }`}
          >
            {option.badge}
          </span>
          {option.scanStatus === 'search_only' && (
            <span className="rounded-full bg-[#FFFBEB] border border-[#FDE68A] px-1.5 py-0.5 text-[8px] font-bold text-[#D97706]">
              Search page only
            </span>
          )}
        </div>
      </div>

      {/* Sourced True-Cost Box */}
      <div className="mt-2.5 grid grid-cols-2 gap-2 rounded-xl bg-[#F8F9FC] border border-[#E2E8F0] p-2.5">
        <div>
          <div className="text-[9px] font-semibold uppercase text-[#64748B]">
            {option.category === 'service'
              ? 'True Monthly'
              : option.category === 'travel'
                ? 'Base Fare'
                : 'Base Price'}
          </div>
          {baseSrc && !baseUnverified ? (
            <button
              type="button"
              onClick={(e) => jumpField(e, 'basePrice', 'Base price')}
              className="inline-flex items-center gap-1 text-sm font-extrabold text-[#331E6D] hover:underline cursor-pointer"
              title={`Jump to source: ${baseSrc.snippet}`}
            >
              <span>
                {option.category === 'service'
                  ? formatMoney(option.effectiveMonthly, option.currency)
                  : formatMoney(option.basePrice, option.currency)}
              </span>
              <ExternalLink className="h-2.5 w-2.5 shrink-0" />
            </button>
          ) : (
            <div className="text-sm font-extrabold text-[#94A3B8]">
              {option.category === 'service'
                ? formatMoney(option.effectiveMonthly, option.currency)
                : formatMoney(option.basePrice, option.currency)}
              {option.basePrice !== null && (
                <span className="block text-[9px] font-semibold text-[#D97706]">
                  {baseUnverified ? '⚠ Unverified' : 'no source'}
                </span>
              )}
            </div>
          )}
        </div>
        <div className="border-l border-[#E2E8F0] pl-2.5">
          <div className="text-[9px] font-semibold uppercase text-[#64748B]">
            {option.category === 'service'
              ? '1st-Yr Total'
              : option.category === 'travel'
                ? 'All-In Trip'
                : 'All-In Price'}
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onInspectOption(option);
            }}
            className="text-left text-sm font-extrabold text-[#1E1B4B] hover:text-[#331E6D] hover:underline cursor-pointer"
            title="Inspect sourced cost breakdown"
          >
            {formatMoney(option.totalCost, option.currency)}
          </button>
        </div>
      </div>

      {/* Qualitative Tier Breakdown + Reasons (Zero numeric scores) */}
      {metricRows.length > 0 && (
        <div className="mt-2 rounded-lg bg-[#F8F9FC] border border-[#E2E8F0] p-2 space-y-1">
          {metricRows.map((m) => {
            const tier = toTier(m.score);
            return (
              <div key={m.key} className="flex items-start gap-1.5 text-[10px]">
                <span
                  className={`rounded-full border px-1.5 py-0.2 text-[9px] font-bold shrink-0 ${TIER_PILL_STYLE[tier]}`}
                >
                  {m.label}: {tierLabel(tier)}
                </span>
                {m.reason && (
                  <span className="text-[#475569] leading-tight line-clamp-1">{m.reason}</span>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Personal Preference / Dealbreaker Conflicts */}
      {hasConflict && (
        <div className="mt-1.5 space-y-1">
          {option.dealbreakerFlags!.slice(0, 2).map((flag, idx) => (
            <div
              key={idx}
              className="flex items-center gap-1 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-2 py-1 text-[10px] font-bold text-[#DC2626]"
            >
              <ShieldAlert className="h-3 w-3 shrink-0" />
              <span className="truncate">{flag}</span>
            </div>
          ))}
        </div>
      )}

      {/* Sourced Specs & Policy */}
      <div className="mt-2 space-y-1 text-[10px]">
        {specEntries.map(([k, v]) => {
          const specSrc = sources[`spec:${k}` as SourcedField];
          return (
            <div key={k} className="flex items-center justify-between gap-2">
              <span className="text-[#64748B] truncate">{k}:</span>
              {v ? (
                specSrc ? (
                  <button
                    type="button"
                    onClick={(e) => jumpField(e, `spec:${k}` as SourcedField, k)}
                    className="inline-flex items-center gap-1 font-semibold text-[#331E6D] hover:underline truncate max-w-[175px] cursor-pointer"
                    title={`Source: ${specSrc.snippet}`}
                  >
                    <span className="truncate">{v}</span>
                    <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                  </button>
                ) : (
                  <span className="font-semibold text-[#475569] truncate max-w-[175px]">
                    {v} <span className="text-[9px] text-[#94A3B8]">(no source)</span>
                  </span>
                )
              ) : (
                <span className="text-[#94A3B8]">Not stated</span>
              )}
            </div>
          );
        })}
        <div className="flex items-center justify-between gap-2">
          <span className="text-[#64748B]">Policy / Terms:</span>
          {option.contractOrPolicy ? (
            policySrc ? (
              <button
                type="button"
                onClick={(e) => jumpField(e, 'policy', 'Policy')}
                className="inline-flex items-center gap-1 font-semibold text-[#331E6D] hover:underline truncate max-w-[175px] cursor-pointer"
                title={`Source: ${policySrc.snippet}`}
              >
                <span className="truncate">{option.contractOrPolicy}</span>
                <ExternalLink className="h-2.5 w-2.5 shrink-0" />
              </button>
            ) : (
              <span className="font-semibold text-[#475569] truncate max-w-[175px]">
                {option.contractOrPolicy}
              </span>
            )
          ) : (
            <span className="font-bold italic text-[#D97706]">Not stated on this page</span>
          )}
        </div>
      </div>

      {/* Interactive Pre-Ticked Add-on Stripper */}
      {option.addonCost > 0 && sources.addon?.method !== 'ai-unverified' && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleAddon(option.id);
          }}
          className={`mt-2 w-full flex items-center justify-between gap-1.5 rounded-lg border px-2.5 py-1.5 text-[10px] font-bold transition-all cursor-pointer ${
            option.addonEnabled
              ? 'border-[#FDE68A] bg-[#FFFBEB] text-[#D97706] hover:bg-[#FEF3C7]'
              : 'border-[#A7F3D0] bg-[#ECFDF5] text-[#059669] hover:bg-[#D1FAE5]'
          }`}
          title="Toggle optional add-on to recalculate true cost live"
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

      {/* Dark-Pattern Warning Pills */}
      {option.darkPatterns.length > 0 && (
        <div className="mt-2 space-y-1">
          {option.darkPatterns.slice(0, 2).map((dp) => (
            <button
              key={dp.id}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onJumpToAnchor(option, dp.selector, dp.label, 'warning', dp.detail);
              }}
              className={`w-full flex items-center justify-between gap-1.5 rounded-lg border px-2 py-1 text-left text-[10px] font-bold transition-all cursor-pointer ${
                dp.severity === 'crimson'
                  ? 'border-[#FECACA] bg-[#FEF2F2] text-[#DC2626] hover:bg-[#FEE2E2]'
                  : 'border-[#FDE68A] bg-[#FFFBEB] text-[#D97706] hover:bg-[#FEF3C7]'
              }`}
            >
              <span className="flex items-center gap-1 min-w-0">
                {dp.severity === 'crimson' ? (
                  <ShieldAlert className="h-3 w-3 shrink-0" />
                ) : (
                  <AlertTriangle className="h-3 w-3 shrink-0" />
                )}
                <span className="truncate">{dp.label}</span>
              </span>
              <MapPin className="h-3 w-3 shrink-0 opacity-75" />
            </button>
          ))}
        </div>
      )}

      {/* Footer Actions */}
      <div className="mt-2.5 pt-2 border-t border-[#E2E8F0] flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onInspectOption(option);
          }}
          className="text-[10px] font-bold text-[#331E6D] hover:underline cursor-pointer"
        >
          Inspect Sources &amp; Cost
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onJumpToAnchor(
              { ...option, url: option.productUrl || option.url },
              sources.basePrice?.selector || option.sourceSelector,
              `${option.name}: ${formatMoney(option.totalCost, option.currency)}`,
              isWinner ? 'success' : 'spotlight',
              sources.basePrice?.snippet
            );
          }}
          className="inline-flex items-center gap-1 rounded-lg bg-[#F3F0FF] px-2 py-1 text-[10px] font-bold text-[#331E6D] hover:bg-[#E9E3FF] cursor-pointer"
        >
          Open Product <ExternalLink className="h-2.5 w-2.5" />
        </button>
      </div>
    </div>
  );
};

const nodeTypes = {
  goalNode: GoalNode,
  optionNode: OptionNode,
};

interface InnerFlowProps {
  nodes: Node[];
  edges: Edge[];
  compact: boolean;
}

const InnerFlow: React.FC<InnerFlowProps> = ({ nodes, edges, compact }) => {
  const { fitView } = useReactFlow();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const lastSizeRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 });

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const el = wrapperRef.current;
      if (el && el.clientWidth > 0 && el.clientHeight > 0) {
        lastSizeRef.current = { w: el.clientWidth, h: el.clientHeight };
        fitView({ padding: 0.14, duration: 200, minZoom: 0.75, maxZoom: 1.05 });
      }
    }, 120);
    return () => window.clearTimeout(timer);
  }, [nodes.length, compact, fitView]);

  useEffect(() => {
    const el = wrapperRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let raf = 0;
    const obs = new ResizeObserver(() => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w === 0 || h === 0) return;
      const prev = lastSizeRef.current;
      const dw = prev.w > 0 ? Math.abs(w - prev.w) / prev.w : 1;
      const dh = prev.h > 0 ? Math.abs(h - prev.h) / prev.h : 1;
      if (dw < 0.2 && dh < 0.2) return;
      lastSizeRef.current = { w, h };
      window.cancelAnimationFrame(raf);
      raf = window.requestAnimationFrame(() => {
        fitView({ padding: 0.14, duration: 150, minZoom: 0.75, maxZoom: 1.05 });
      });
    });
    obs.observe(el);
    return () => {
      window.cancelAnimationFrame(raf);
      obs.disconnect();
    };
  }, [fitView]);

  return (
    <div
      ref={wrapperRef}
      className={`w-full rounded-2xl border border-[#E2E8F0] bg-white overflow-hidden relative ${
        compact ? 'h-[370px]' : 'h-full min-h-[540px]'
      }`}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        fitView
        fitViewOptions={{ padding: 0.14, minZoom: 0.75, maxZoom: 1.05 }}
        minZoom={0.3}
        maxZoom={1.6}
        panOnScroll
        zoomOnScroll={false}
        zoomOnPinch
        proOptions={{ hideAttribution: true }}
      >
        <Background color="#CBD5E1" gap={20} size={1} />
        <Controls showInteractive={false} />
        {!compact && (
          <MiniMap
            nodeColor={(n) => (n.type === 'goalNode' ? '#331E6D' : '#CBD5E1')}
            maskColor="rgba(248, 249, 252, 0.75)"
          />
        )}
      </ReactFlow>
      <div className="pointer-events-none absolute top-2.5 right-2.5 rounded-lg bg-white/95 border border-[#E2E8F0] px-2.5 py-1 text-[10px] font-medium text-[#64748B] shadow-xs">
        Drag canvas • Scroll to pan • Pinch / +/- to zoom • Click any price or spec for source
      </div>
    </div>
  );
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
  compact = true,
  onToggleAddon,
  onJumpToAnchor,
  onSelectOption,
}) => {
  const [inspectedOptionId, setInspectedOptionId] = useState<string | null>(null);

  const visibleOptions = useMemo(
    () =>
      session.options.filter(
        (o) => o.scanStatus !== 'blocked_popup' && o.scanStatus !== 'error'
      ),
    [session.options]
  );

  const inspectedOption = useMemo(
    () => visibleOptions.find((o) => o.id === inspectedOptionId) ?? null,
    [visibleOptions, inspectedOptionId]
  );

  const winnerOption = useMemo(
    () => visibleOptions.find((o) => o.id === session.recommendation.winnerId),
    [visibleOptions, session.recommendation.winnerId]
  );

  const handleInspect = (opt: WhiteboardOption) => {
    setInspectedOptionId(opt.id);
    onSelectOption?.(opt);
  };

  const nodes: Node[] = useMemo(() => {
    const count = visibleOptions.length;
    const cols = Math.min(3, Math.max(1, count));
    const spacingX = 340;
    const rowHeight = 460;
    const totalTopWidth = Math.max(0, (cols - 1) * spacingX + 315);
    const goalX = Math.max(0, totalTopWidth / 2 - 215);

    const goalNode: Node<GoalNodeData> = {
      id: 'goal',
      type: 'goalNode',
      position: { x: goalX, y: 10 },
      data: {
        goal: session.normalizedGoal || session.prompt,
        category: session.category,
        answers: session.answers,
        winnerOption,
        winnerName: session.recommendation.winnerName,
        winnerCost: winnerOption
          ? formatMoney(winnerOption.totalCost, winnerOption.currency)
          : 'N/A',
        savingsSummary: session.recommendation.savingsSummary,
        rationale: session.recommendation.rationale,
        poweredBy: session.poweredBy,
        onJumpToAnchor,
      },
    };

    const optionNodes: Node<OptionNodeData>[] = visibleOptions.map((opt, idx) => {
      const col = idx % 3;
      const row = Math.floor(idx / 3);
      return {
        id: opt.id,
        type: 'optionNode',
        position: { x: col * spacingX, y: 270 + row * rowHeight },
        data: {
          option: opt,
          isWinner: opt.id === session.recommendation.winnerId,
          onToggleAddon,
          onJumpToAnchor,
          onInspectOption: handleInspect,
        },
      };
    });

    return [goalNode, ...optionNodes];
  }, [session, visibleOptions, winnerOption, onToggleAddon, onJumpToAnchor]);

  const edges: Edge[] = useMemo(
    () =>
      visibleOptions.map((opt) => {
        const isWinner = opt.id === session.recommendation.winnerId;
        const hasTraps = opt.darkPatterns.length > 0;
        return {
          id: `edge-goal-${opt.id}`,
          source: 'goal',
          target: opt.id,
          animated: true,
          style: {
            stroke: isWinner ? '#059669' : hasTraps ? '#D97706' : '#331E6D',
            strokeWidth: isWinner ? 2.5 : 2,
          },
        };
      }),
    [visibleOptions, session.recommendation.winnerId]
  );

  return (
    <div className={compact ? 'space-y-2.5' : 'h-full flex flex-col space-y-2.5'}>
      <ReactFlowProvider>
        <InnerFlow nodes={nodes} edges={edges} compact={compact} />
      </ReactFlowProvider>

      {compact && inspectedOption && (
        <div className="rounded-2xl border border-[#E2E8F0] bg-white p-3.5 shadow-sm space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="text-xs font-extrabold text-[#1E1B4B]">{inspectedOption.name}</div>
              <div className="font-mono text-[10px] text-[#64748B]">{inspectedOption.domain}</div>
            </div>
            <button
              type="button"
              onClick={() => setInspectedOptionId(null)}
              className="rounded-lg p-1 text-[#64748B] hover:bg-[#F8F9FC] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <div className="rounded-xl bg-[#ECFDF5] border border-[#A7F3D0] p-2 space-y-1">
              <div className="font-bold text-[#059669]">Pros</div>
              {inspectedOption.pros.map((p, i) => (
                <div key={i} className="flex items-start gap-1 text-[#1E1B4B]">
                  <CheckCircle2 className="h-3 w-3 text-[#059669] shrink-0 mt-0.5" />
                  <span>{p}</span>
                </div>
              ))}
            </div>
            <div className="rounded-xl bg-[#FFFBEB] border border-[#FDE68A] p-2 space-y-1">
              <div className="font-bold text-[#D97706]">Watch-outs</div>
              {inspectedOption.cons.map((c, i) => (
                <div key={i} className="flex items-start gap-1 text-[#1E1B4B]">
                  <AlertTriangle className="h-3 w-3 text-[#D97706] shrink-0 mt-0.5" />
                  <span>{c}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
