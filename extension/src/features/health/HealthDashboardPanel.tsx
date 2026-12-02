import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Cpu,
  Database,
  Mic,
  RefreshCw,
  Server,
  X,
} from 'lucide-react';
import {
  TELEMETRY_EVENTS_KEY,
  TELEMETRY_HEARTBEATS_KEY,
  HEALTH_THRESHOLDS,
  computeObservabilitySnapshot,
  formatEventTime,
  loadTelemetryState,
  type HealthStatus,
  type HeartbeatMap,
  type MinuteBucket,
  type TelemetryEvent,
} from '../../shared/telemetry';
import { getBackendUrl } from '../compare/apiClient';

interface BackendSystemStatus {
  checkedAt: number | null;
  checking: boolean;
  online: boolean;
  pingMs: number | null;
  backendHost: string;
  geminiConfigured: boolean;
  fastModel: string | null;
  serperConfigured: boolean;
  elevenlabsConfigured: boolean;
}

interface HealthDashboardPanelProps {
  onStatusChange?: (status: HealthStatus, hasActivity: boolean) => void;
  refreshSignal?: number;
}

function statusDotClass(status: HealthStatus): string {
  if (status === 'down') return 'bg-[#DC2626]';
  if (status === 'degraded') return 'bg-[#D97706]';
  return 'bg-[#059669]';
}

function statusBannerClass(status: HealthStatus): string {
  if (status === 'down') return 'border-[#FECACA] bg-[#FEF2F2] text-[#991B1B]';
  if (status === 'degraded') return 'border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]';
  return 'border-[#A7F3D0] bg-[#ECFDF5] text-[#065F46]';
}

function formatUpdatedAgo(lastUpdateMs: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((nowMs - lastUpdateMs) / 1000));
  if (diffSec < 5) return 'Updated just now';
  if (diffSec < 60) return `Updated ${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  return `Updated ${mins}m ago`;
}

export const HealthDashboardPanel: React.FC<HealthDashboardPanelProps> = ({
  onStatusChange,
  refreshSignal = 0,
}) => {
  const [events, setEvents] = useState<TelemetryEvent[]>([]);
  const [heartbeats, setHeartbeats] = useState<HeartbeatMap>({});
  const [now, setNow] = useState<number>(() => Date.now());
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number>(() => Date.now());
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [chartRange, setChartRange] = useState<'3m' | '15m'>('3m');
  const [backend, setBackend] = useState<BackendSystemStatus>({
    checkedAt: null,
    checking: true,
    online: false,
    pingMs: null,
    backendHost: '127.0.0.1:8000',
    geminiConfigured: false,
    fastModel: null,
    serperConfigured: false,
    elevenlabsConfigured: false,
  });

  const probeBackendSystems = useCallback(async () => {
    setBackend((prev) => ({ ...prev, checking: true }));
    const baseUrl = await getBackendUrl().catch(() => 'http://127.0.0.1:8000');
    let hostLabel = '127.0.0.1:8000';
    try {
      hostLabel = new URL(baseUrl).host;
    } catch {
      hostLabel = baseUrl;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 2500);
    const t0 = performance.now();
    try {
      const res = await fetch(`${baseUrl}/health`, { signal: controller.signal });
      const pingMs = Math.max(1, Math.round(performance.now() - t0));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        status?: string;
        geminiConfigured?: boolean;
        serperConfigured?: boolean;
        elevenlabsConfigured?: boolean;
        fastModel?: string;
      };
      setBackend({
        checkedAt: Date.now(),
        checking: false,
        online: data.status === 'ok',
        pingMs,
        backendHost: hostLabel,
        geminiConfigured: Boolean(data.geminiConfigured),
        fastModel: data.fastModel ?? null,
        serperConfigured: Boolean(data.serperConfigured),
        elevenlabsConfigured: Boolean(data.elevenlabsConfigured),
      });
    } catch {
      setBackend({
        checkedAt: Date.now(),
        checking: false,
        online: false,
        pingMs: null,
        backendHost: hostLabel,
        geminiConfigured: false,
        fastModel: null,
        serperConfigured: false,
        elevenlabsConfigured: false,
      });
    } finally {
      window.clearTimeout(timer);
    }
  }, []);

  useEffect(() => {
    void probeBackendSystems();
  }, [probeBackendSystems, refreshSignal]);

  useEffect(() => {
    let mounted = true;
    void loadTelemetryState().then((state) => {
      if (!mounted) return;
      setEvents(state.events);
      setHeartbeats(state.heartbeats);
      setLastUpdatedAt(Date.now());
    });

    const handleStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (areaName !== 'local') return;
      let changed = false;
      if (changes[TELEMETRY_EVENTS_KEY]) {
        const next = changes[TELEMETRY_EVENTS_KEY].newValue;
        setEvents(Array.isArray(next) ? (next as TelemetryEvent[]) : []);
        changed = true;
      }
      if (changes[TELEMETRY_HEARTBEATS_KEY]) {
        const next = changes[TELEMETRY_HEARTBEATS_KEY].newValue;
        setHeartbeats(
          next && typeof next === 'object' ? (next as HeartbeatMap) : {}
        );
        changed = true;
      }
      if (changed) {
        const ts = Date.now();
        setNow(ts);
        setLastUpdatedAt(ts);
      }
    };

    if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
      chrome.storage.onChanged.addListener(handleStorageChange);
    }

    const tick = window.setInterval(() => {
      setNow(Date.now());
    }, 1000);

    return () => {
      mounted = false;
      window.clearInterval(tick);
      if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
        chrome.storage.onChanged.removeListener(handleStorageChange);
      }
    };
  }, []);

  const snapshot = useMemo(
    () => computeObservabilitySnapshot(events, heartbeats, now),
    [events, heartbeats, now]
  );

  useEffect(() => {
    onStatusChange?.(snapshot.healthStatus, snapshot.hasActivity);
  }, [snapshot.healthStatus, snapshot.hasActivity, onStatusChange]);

  // Inline SVG dual-axis combo chart geometry (Throughput bars + Avg Latency overlay)
  const activeBuckets = chartRange === '3m' ? snapshot.shortBuckets : snapshot.minuteBuckets;
  const chartHeight = 190;
  const chartWidth = 680;
  const padLeft = 36;
  const padRight = 46;
  const padTop = 18;
  const padBottom = 28;
  const innerW = chartWidth - padLeft - padRight;
  const innerH = chartHeight - padTop - padBottom;

  const maxBucket = Math.max(4, ...activeBuckets.map((b) => b.total));
  const yMid = Math.round(maxBucket / 2);

  const latencyValues = activeBuckets
    .map((b) => b.avgLatencyMs)
    .filter((v): v is number => v !== null);
  const rawMaxLatency = latencyValues.length > 0 ? Math.max(...latencyValues) : 100;
  const maxLatencyScale = Math.max(
    50,
    Math.ceil((rawMaxLatency * 1.25) / 50) * 50
  );
  const midLatencyScale = Math.round(maxLatencyScale / 2);

  const slotW = innerW / activeBuckets.length;
  const barW = Math.max(14, Math.floor(slotW * 0.48));
  const hoveredBucket: MinuteBucket | null =
    hoveredIdx !== null ? (activeBuckets[hoveredIdx] ?? null) : null;
  const totalInChart = activeBuckets.reduce((s, b) => s + b.total, 0);
  const peakInChart = Math.max(0, ...activeBuckets.map((b) => b.total));

  const latencyPoints = activeBuckets
    .map((bucket, idx) => {
      if (bucket.avgLatencyMs === null) return null;
      const x = padLeft + idx * slotW + slotW / 2;
      const y =
        padTop + innerH - Math.min(1, bucket.avgLatencyMs / maxLatencyScale) * innerH;
      return { idx, x, y, ms: bucket.avgLatencyMs };
    })
    .filter((p): p is { idx: number; x: number; y: number; ms: number } => p !== null);

  const latencyPolyline = latencyPoints.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const slaY =
    HEALTH_THRESHOLDS.healthyMaxP95Ms <= maxLatencyScale
      ? padTop + innerH - (HEALTH_THRESHOLDS.healthyMaxP95Ms / maxLatencyScale) * innerH
      : null;

  return (
    <div className="space-y-5">
      {/* A. Health Banner (one line) */}
      <div
        role="status"
        className={`flex items-center justify-between gap-3 rounded-2xl border px-5 py-3 shadow-xs ${statusBannerClass(
          snapshot.healthStatus
        )}`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            className={`h-2.5 w-2.5 rounded-full shrink-0 ${statusDotClass(
              snapshot.healthStatus
            )}`}
          />
          <span className="text-sm font-bold truncate">{snapshot.healthSentence}</span>
        </div>
        <span className="text-xs font-medium opacity-80 shrink-0">
          {formatUpdatedAgo(lastUpdatedAt, now)}
        </span>
      </div>

      {/* B. Four KPI Cards in One Row */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
        <div className="rounded-2xl border border-[#E2E8F0] bg-white px-4 py-4 shadow-xs min-w-0">
          <div className="text-2xl font-extrabold tracking-tight text-[#1E1B4B] leading-none">
            {snapshot.requestsPerMin}
            <span className="text-xs font-semibold text-[#64748B] ml-1">/min</span>
          </div>
          <div className="mt-2 text-xs font-semibold text-[#64748B] truncate">
            Requests/min
          </div>
          <div className="mt-0.5 text-[11px] text-[#94A3B8] truncate">Last 60 seconds</div>
        </div>

        <div className="rounded-2xl border border-[#E2E8F0] bg-white px-4 py-4 shadow-xs min-w-0">
          <div
            className={`text-2xl font-extrabold tracking-tight leading-none ${
              snapshot.failedLast5m > 0 ? 'text-[#DC2626]' : 'text-[#1E1B4B]'
            }`}
          >
            {snapshot.errorRatePercent}
            <span className="text-xs font-semibold text-[#64748B] ml-0.5">%</span>
          </div>
          <div className="mt-2 text-xs font-semibold text-[#64748B] truncate">
            Error rate
          </div>
          <div className="mt-0.5 text-[11px] text-[#94A3B8] truncate">
            {snapshot.failedLast5m} failed of {snapshot.totalLast5m} (5m)
          </div>
        </div>

        <div className="rounded-2xl border border-[#E2E8F0] bg-white px-4 py-4 shadow-xs min-w-0">
          <div className="text-2xl font-extrabold tracking-tight text-[#1E1B4B] leading-none">
            {snapshot.avgLatencyMs ?? 0}
            <span className="text-xs font-semibold text-[#64748B] ml-1">ms</span>
          </div>
          <div className="mt-2 text-xs font-semibold text-[#64748B] truncate">
            Avg latency
          </div>
          <div className="mt-0.5 text-[11px] text-[#94A3B8] truncate">
            P95 {snapshot.p95LatencyMs ?? 0} ms (15m)
          </div>
        </div>

        <div className="rounded-2xl border border-[#E2E8F0] bg-white px-4 py-4 shadow-xs min-w-0">
          <div className="text-2xl font-extrabold tracking-tight text-[#1E1B4B] leading-none">
            {snapshot.activeTabsNow}
          </div>
          <div className="mt-2 text-xs font-semibold text-[#64748B] truncate">
            Active now
          </div>
          <div
            className="mt-0.5 text-[11px] text-[#94A3B8] truncate"
            title={snapshot.activeHosts.join(', ') || 'Tabs running Surfie'}
          >
            {snapshot.activeHosts.length > 0
              ? snapshot.activeHosts.slice(0, 2).join(', ')
              : 'tabs running Surfie'}
          </div>
        </div>
      </div>

      {/* Under-the-Hood Runtime Services Strip */}
      <section className="rounded-2xl border border-[#E2E8F0] bg-white px-4 py-3.5 shadow-xs">
        <div className="flex items-center justify-between gap-2 mb-3">
          <h2 className="text-xs font-bold text-[#1E1B4B]">Under the hood</h2>
          <button
            type="button"
            onClick={() => void probeBackendSystems()}
            disabled={backend.checking}
            className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] bg-[#F8F9FC] px-2 py-1 text-[10px] font-semibold text-[#475569] hover:border-[#331E6D]/40 hover:text-[#331E6D] cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${backend.checking ? 'animate-spin' : ''}`} />
            Check services
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          {/* FastAPI Backend */}
          <div className="rounded-xl border border-[#E2E8F0] bg-[#F8F9FC] px-3 py-2.5 min-w-0">
            <div className="flex items-center justify-between gap-1.5">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-[#1E1B4B] truncate">
                <Server className="h-3.5 w-3.5 text-[#331E6D] shrink-0" />
                Backend API
              </span>
              <span
                className={`h-2 w-2 rounded-full shrink-0 ${
                  backend.checking
                    ? 'bg-[#94A3B8]'
                    : backend.online
                      ? 'bg-[#059669]'
                      : 'bg-[#D97706]'
                }`}
              />
            </div>
            <div className="mt-1 text-[11px] font-semibold text-[#475569] truncate">
              {backend.checking
                ? 'Checking...'
                : backend.online
                  ? `Online · ${backend.pingMs} ms`
                  : 'Offline · local mode'}
            </div>
            <div className="text-[10px] text-[#94A3B8] font-mono truncate">
              {backend.backendHost}
            </div>
          </div>

          {/* Gemini AI Engine */}
          <div className="rounded-xl border border-[#E2E8F0] bg-[#F8F9FC] px-3 py-2.5 min-w-0">
            <div className="flex items-center justify-between gap-1.5">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-[#1E1B4B] truncate">
                <Cpu className="h-3.5 w-3.5 text-[#331E6D] shrink-0" />
                AI Engine
              </span>
              <span
                className={`h-2 w-2 rounded-full shrink-0 ${
                  backend.online && backend.geminiConfigured ? 'bg-[#059669]' : 'bg-[#D97706]'
                }`}
              />
            </div>
            <div className="mt-1 text-[11px] font-semibold text-[#475569] truncate">
              {backend.online && backend.geminiConfigured
                ? backend.fastModel || 'Gemini Flash'
                : 'Local deterministic'}
            </div>
            <div className="text-[10px] text-[#94A3B8] truncate">
              {backend.online && backend.serperConfigured
                ? 'Live web search on'
                : 'Zero-PII local rules'}
            </div>
          </div>

          {/* Voice Engine */}
          <div className="rounded-xl border border-[#E2E8F0] bg-[#F8F9FC] px-3 py-2.5 min-w-0">
            <div className="flex items-center justify-between gap-1.5">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-[#1E1B4B] truncate">
                <Mic className="h-3.5 w-3.5 text-[#331E6D] shrink-0" />
                Voice Engine
              </span>
              <span
                className={`h-2 w-2 rounded-full shrink-0 ${
                  backend.online && backend.elevenlabsConfigured ? 'bg-[#059669]' : 'bg-[#D97706]'
                }`}
              />
            </div>
            <div className="mt-1 text-[11px] font-semibold text-[#475569] truncate">
              {backend.online && backend.elevenlabsConfigured
                ? 'ElevenLabs ready'
                : 'Browser speech'}
            </div>
            <div className="text-[10px] text-[#94A3B8] truncate">
              EN · HI · TA · TE
            </div>
          </div>

          {/* Local Storage & Ring Buffer */}
          <div className="rounded-xl border border-[#E2E8F0] bg-[#F8F9FC] px-3 py-2.5 min-w-0">
            <div className="flex items-center justify-between gap-1.5">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-[#1E1B4B] truncate">
                <Database className="h-3.5 w-3.5 text-[#331E6D] shrink-0" />
                Event Buffer
              </span>
              <span className="h-2 w-2 rounded-full bg-[#059669] shrink-0" />
            </div>
            <div className="mt-1 text-[11px] font-semibold text-[#475569] truncate">
              {snapshot.totalStoredEvents} / {HEALTH_THRESHOLDS.ringBufferLimit} events
            </div>
            <div className="text-[10px] text-[#94A3B8] truncate">
              Local storage · Zero PII
            </div>
          </div>
        </div>
      </section>

      {/* C. One Chart: Throughput Bars + Avg Latency Overlay */}
      <section className="rounded-2xl border border-[#E2E8F0] bg-white p-5 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <h2 className="text-sm font-bold text-[#1E1B4B]">
              Throughput &amp; latency
            </h2>
            <div
              className="inline-flex rounded-lg bg-[#F1F5F9] p-0.5 text-[10px] font-bold"
              role="group"
              aria-label="Chart time window"
            >
              {(['3m', '15m'] as const).map((range) => (
                <button
                  key={range}
                  type="button"
                  onClick={() => {
                    setChartRange(range);
                    setHoveredIdx(null);
                  }}
                  className={`rounded-md px-2 py-0.5 transition-all cursor-pointer ${
                    chartRange === range
                      ? 'bg-white text-[#331E6D] shadow-xs'
                      : 'text-[#64748B] hover:text-[#1E1B4B]'
                  }`}
                >
                  {range === '3m' ? 'Live 3m (15s)' : '15m (1m)'}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-3 text-[11px] text-[#64748B]">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-xs bg-[#331E6D]" />
              Succeeded
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-xs bg-[#DC2626]" />
              Failed
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-3 rounded-full bg-[#059669]" />
              Avg latency (ms)
            </span>
          </div>
        </div>

        <div className="relative">
          <svg
            viewBox={`0 0 ${chartWidth} ${chartHeight}`}
            className="w-full h-auto block select-none"
            role="img"
            aria-label="Requests and average latency timeline"
            onMouseLeave={() => setHoveredIdx(null)}
          >
            {/* Gridlines + Left (req) & Right (ms) Y-axis labels */}
            {[
              { req: maxBucket, ms: maxLatencyScale, y: padTop },
              { req: yMid, ms: midLatencyScale, y: padTop + innerH / 2 },
              { req: 0, ms: 0, y: padTop + innerH },
            ].map((tick) => (
              <g key={tick.y}>
                <line
                  x1={padLeft}
                  x2={chartWidth - padRight}
                  y1={tick.y}
                  y2={tick.y}
                  stroke="#E2E8F0"
                  strokeWidth="1"
                  strokeDasharray={tick.req === 0 ? undefined : '3 3'}
                />
                <text
                  x={padLeft - 8}
                  y={tick.y + 3.5}
                  textAnchor="end"
                  fontSize="10.5"
                  fill="#94A3B8"
                >
                  {tick.req}
                </text>
                <text
                  x={chartWidth - padRight + 8}
                  y={tick.y + 3.5}
                  textAnchor="start"
                  fontSize="10"
                  fill="#059669"
                >
                  {tick.ms}ms
                </text>
              </g>
            ))}

            {/* 2s SLA threshold line when latency scale reaches it */}
            {slaY !== null && (
              <g>
                <line
                  x1={padLeft}
                  x2={chartWidth - padRight}
                  y1={slaY}
                  y2={slaY}
                  stroke="#D97706"
                  strokeWidth="1"
                  strokeDasharray="4 3"
                  opacity="0.7"
                />
                <text
                  x={padLeft + 4}
                  y={slaY - 4}
                  fontSize="9.5"
                  fontWeight="600"
                  fill="#D97706"
                >
                  2s target
                </text>
              </g>
            )}

            {/* Bars + X labels */}
            {activeBuckets.map((bucket, idx) => {
              const xCenter = padLeft + idx * slotW + slotW / 2;
              const xBar = xCenter - barW / 2;
              const totalH = (bucket.total / maxBucket) * innerH;
              const failH = (bucket.failed / maxBucket) * innerH;
              const okH = Math.max(0, totalH - failH);
              const yTop = padTop + innerH - totalH;
              const isHovered = hoveredIdx === idx;
              const lastIdx = activeBuckets.length - 1;
              const showXLabel =
                idx === 0 ||
                idx === lastIdx ||
                idx === Math.floor(lastIdx / 3) ||
                idx === Math.floor((lastIdx * 2) / 3);

              return (
                <g
                  key={bucket.startMs}
                  onMouseEnter={() => setHoveredIdx(idx)}
                  className="cursor-pointer"
                >
                  <rect
                    x={padLeft + idx * slotW}
                    y={padTop}
                    width={slotW}
                    height={innerH}
                    fill={isHovered ? '#F3F0FF' : 'transparent'}
                    rx="4"
                  />
                  {okH > 0 && (
                    <rect
                      x={xBar}
                      y={yTop + failH}
                      width={barW}
                      height={okH}
                      fill="#331E6D"
                      rx="3"
                    />
                  )}
                  {failH > 0 && (
                    <rect
                      x={xBar}
                      y={yTop}
                      width={barW}
                      height={failH}
                      fill="#DC2626"
                      rx="3"
                    />
                  )}
                  {bucket.total > 0 && (
                    <text
                      x={xCenter}
                      y={Math.max(padTop + 9, yTop - 4)}
                      textAnchor="middle"
                      fontSize="9.5"
                      fontWeight="700"
                      fill="#475569"
                    >
                      {bucket.total}
                    </text>
                  )}
                  {showXLabel && (
                    <text
                      x={xCenter}
                      y={chartHeight - 6}
                      textAnchor={idx === 0 ? 'start' : idx === lastIdx ? 'end' : 'middle'}
                      fontSize="10.5"
                      fill="#94A3B8"
                    >
                      {bucket.label}
                    </text>
                  )}
                </g>
              );
            })}

            {/* Avg latency overlay polyline & dots */}
            {latencyPoints.length >= 2 && (
              <polyline
                fill="none"
                stroke="#059669"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                points={latencyPolyline}
                pointerEvents="none"
              />
            )}
            {latencyPoints.map((pt) => {
              const slow = pt.ms >= HEALTH_THRESHOLDS.healthyMaxP95Ms;
              return (
                <circle
                  key={pt.idx}
                  cx={pt.x}
                  cy={pt.y}
                  r={hoveredIdx === pt.idx ? 5 : 3.5}
                  fill="#FFFFFF"
                  stroke={slow ? '#D97706' : '#059669'}
                  strokeWidth="2"
                  pointerEvents="none"
                />
              );
            })}
          </svg>

          {/* Rich Hover Tooltip (time, volume, failures, latency, features) */}
          {hoveredBucket && (
            <div className="pointer-events-none absolute top-1 left-10 rounded-xl border border-[#E2E8F0] bg-[#1E1B4B] px-3 py-2 text-[11px] text-white shadow-md space-y-0.5 max-w-[260px]">
              <div className="flex items-center gap-2">
                <span className="font-mono font-bold">{hoveredBucket.label}</span>
                <span className="opacity-50">•</span>
                <span>
                  {hoveredBucket.total} req
                  {hoveredBucket.failed > 0 && (
                    <span className="ml-1 text-[#FCA5A5] font-semibold">
                      ({hoveredBucket.failed} failed)
                    </span>
                  )}
                </span>
              </div>
              {hoveredBucket.avgLatencyMs !== null && (
                <div className="text-[10px] text-[#A7F3D0] font-mono">
                  Avg {hoveredBucket.avgLatencyMs} ms · P95 {hoveredBucket.p95LatencyMs ?? hoveredBucket.avgLatencyMs} ms
                </div>
              )}
              {Object.keys(hoveredBucket.features).length > 0 && (
                <div className="text-[10px] text-[#CBD5E1] truncate">
                  {Object.entries(hoveredBucket.features)
                    .map(([name, count]) => `${name} (${count})`)
                    .join(' · ')}
                </div>
              )}
            </div>
          )}

          {totalInChart === 0 && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center pb-5">
              <span className="rounded-full border border-[#E2E8F0] bg-[#F8F9FC] px-3.5 py-1.5 text-xs font-medium text-[#64748B]">
                {chartRange === '3m' && snapshot.hasActivity
                  ? 'No requests in the last 3m — switch to 15m or trigger a feature'
                  : 'No requests yet — use any Surfie feature to see live activity'}
              </span>
            </div>
          )}
        </div>

        {/* Compact Chart Insights Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#F1F5F9] pt-2.5 text-[11px] text-[#64748B]">
          <span>
            Success rate (15m):{' '}
            <strong className="text-[#1E1B4B] font-mono">
              {snapshot.successRate15m !== null ? `${snapshot.successRate15m}%` : '—'}
            </strong>
          </span>
          <span>
            Latency range:{' '}
            <strong className="text-[#1E1B4B] font-mono">
              {snapshot.minLatencyMs !== null && snapshot.maxLatencyMs !== null
                ? `${snapshot.minLatencyMs}–${snapshot.maxLatencyMs} ms`
                : '—'}
            </strong>
          </span>
          <span>
            Peak load:{' '}
            <strong className="text-[#1E1B4B] font-mono">
              {peakInChart} req/{chartRange === '3m' ? '15s' : 'min'}
            </strong>
          </span>
        </div>
      </section>

      {/* D. Two Compact Lists Side by Side */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Per-Feature Table (4 columns: Feature, Calls, Errors, P95) */}
        <section className="rounded-2xl border border-[#E2E8F0] bg-white p-5 shadow-xs space-y-3 min-w-0">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-[#1E1B4B]">Per-feature health (15m)</h2>
            <span className="text-[11px] text-[#94A3B8]">P95 latency</span>
          </div>

          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E2E8F0] text-[11px] font-semibold text-[#94A3B8]">
                <th className="pb-2 font-semibold">Feature</th>
                <th className="pb-2 text-right font-semibold">Calls</th>
                <th className="pb-2 text-right font-semibold">Errors</th>
                <th className="pb-2 text-right font-semibold">P95</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9] text-xs">
              {snapshot.perFeature.map((row) => (
                <tr key={row.feature}>
                  <td className="py-2.5 pr-2">
                    <div className="inline-flex items-center gap-2 min-w-0">
                      <span
                        className={`h-2 w-2 rounded-full shrink-0 ${
                          row.calls === 0 ? 'bg-[#CBD5E1]' : statusDotClass(row.status)
                        }`}
                      />
                      <span className="font-semibold text-[#1E1B4B] truncate">{row.feature}</span>
                    </div>
                    {(row.lastEngine || row.lastDomain || row.lastErrorType) && (
                      <div className="pl-4 mt-0.5 text-[10px] text-[#94A3B8] truncate max-w-[200px]">
                        {row.lastErrorType && row.errors > 0
                          ? `Last error: ${row.lastErrorType}`
                          : [row.lastEngine, row.lastDomain].filter(Boolean).join(' · ')}
                      </div>
                    )}
                  </td>
                  <td className="py-2.5 text-right font-mono text-[#475569] align-top">
                    {row.calls}
                  </td>
                  <td
                    className={`py-2.5 text-right font-mono align-top ${
                      row.errors > 0 ? 'text-[#DC2626] font-bold' : 'text-[#94A3B8]'
                    }`}
                  >
                    {row.errors}
                  </td>
                  <td className="py-2.5 text-right font-mono text-[#475569] whitespace-nowrap align-top">
                    {row.p95Ms !== null ? `${row.p95Ms} ms` : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        {/* Live Activity Feed (last 8 events with engine, domain & plain-language summary) */}
        <section className="rounded-2xl border border-[#E2E8F0] bg-white p-5 shadow-xs space-y-3 min-w-0">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-[#1E1B4B]">Live activity</h2>
            <span className="text-[11px] text-[#94A3B8]">Last 8 events</span>
          </div>

          {snapshot.recentFeed.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#E2E8F0] bg-[#F8F9FC] px-4 py-8 text-center text-xs text-[#64748B]">
              No activity recorded yet.
            </div>
          ) : (
            <ul className="divide-y divide-[#F1F5F9]">
              {snapshot.recentFeed.map((ev) => {
                const subline = [
                  ev.domain,
                  ev.ok ? ev.detail : ev.errorType || ev.detail,
                ]
                  .filter(Boolean)
                  .join(' — ');

                return (
                  <li key={ev.id} className="py-2.5 space-y-0.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-mono text-[11px] text-[#94A3B8] shrink-0">
                          {formatEventTime(ev.timestamp)}
                        </span>
                        <span className="font-semibold text-[#1E1B4B] truncate">
                          {ev.feature}
                        </span>
                        {ev.engine && (
                          <span className="rounded-md bg-[#F3F0FF] px-1.5 py-0.5 text-[10px] font-semibold text-[#331E6D] shrink-0">
                            {ev.engine}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {ev.ok ? (
                          <Check className="h-3.5 w-3.5 text-[#059669]" aria-label="Success" />
                        ) : (
                          <X className="h-3.5 w-3.5 text-[#DC2626]" aria-label="Failed" />
                        )}
                        <span className="font-mono text-[11px] text-[#475569] w-[52px] text-right">
                          {ev.durationMs} ms
                        </span>
                      </div>
                    </div>

                    {subline && (
                      <div
                        className={`pl-[64px] text-[11px] truncate ${
                          ev.ok ? 'text-[#64748B]' : 'text-[#DC2626]'
                        }`}
                      >
                        {subline}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
};
