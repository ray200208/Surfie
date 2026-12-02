export const OBSERVED_FEATURES = [
  'Lens Toggle',
  'Comparison View',
  'True-Cost Calculator',
  'Hidden-Fee Detector',
  'Focus Mode',
] as const;

export type ObservedFeature = (typeof OBSERVED_FEATURES)[number];

export type HealthStatus = 'healthy' | 'degraded' | 'down';

/**
 * Single configuration object holding all health thresholds and telemetry windows.
 */
export const HEALTH_THRESHOLDS = {
  /** Error rate below 5% and P95 below 2000ms => Healthy */
  healthyMaxErrorRate: 0.05,
  /** Error rate 5%–20% or P95 2000–4000ms => Degraded; above => Down */
  degradedMaxErrorRate: 0.2,
  healthyMaxP95Ms: 2000,
  degradedMaxP95Ms: 4000,
  /** Ring buffer size persisted in chrome.storage.local */
  ringBufferLimit: 500,
  /** Metric sliding windows */
  rpmWindowMs: 60_000,
  errorWindowMs: 5 * 60_000,
  latencyWindowMs: 15 * 60_000,
  chartBuckets: 15,
  /** Active heartbeat interval & expiry */
  heartbeatIntervalMs: 15_000,
  activeWindowMs: 60_000,
  /** Activity feed length */
  recentFeedLimit: 8,
} as const;

export const TELEMETRY_EVENTS_KEY = 'surfie_telemetry_events_v1';
export const TELEMETRY_HEARTBEATS_KEY = 'surfie_telemetry_heartbeats_v1';
export const TELEMETRY_INSTALL_ID_KEY = 'surfie_telemetry_install_id_v1';

export type ExecutionEngineTag =
  | 'Local DOM'
  | 'Local Engine'
  | 'Gemini Flash'
  | 'Gemini Nano'
  | 'Hybrid';

export interface TelemetryEventMeta {
  domain?: string;
  engine?: ExecutionEngineTag;
  detail?: string;
}

export interface TelemetryEvent {
  id: string;
  feature: ObservedFeature;
  timestamp: number;
  durationMs: number;
  ok: boolean;
  errorType?: string;
  domain?: string;
  engine?: ExecutionEngineTag;
  detail?: string;
}

export interface TelemetryHeartbeat {
  clientId: string;
  installId: string;
  lastSeen: number;
  hostname?: string;
}

export type HeartbeatMap = Record<string, TelemetryHeartbeat>;

export interface MinuteBucket {
  startMs: number;
  label: string;
  total: number;
  failed: number;
  avgLatencyMs: number | null;
  p95LatencyMs: number | null;
  features: Partial<Record<ObservedFeature, number>>;
}

export interface FeatureStatsRow {
  feature: ObservedFeature;
  calls: number;
  errors: number;
  p95Ms: number | null;
  status: HealthStatus;
  lastEngine?: ExecutionEngineTag;
  lastDomain?: string;
  lastErrorType?: string;
  lastAt?: number;
}

export interface ObservabilitySnapshot {
  computedAt: number;
  lastEventAt: number | null;
  hasActivity: boolean;
  totalStoredEvents: number;
  healthStatus: HealthStatus;
  healthSentence: string;
  requestsPerMin: number;
  errorRatePercent: number;
  failedLast5m: number;
  totalLast5m: number;
  avgLatencyMs: number | null;
  p95LatencyMs: number | null;
  minLatencyMs: number | null;
  maxLatencyMs: number | null;
  successRate15m: number | null;
  activeTabsNow: number;
  activeHosts: string[];
  minuteBuckets: MinuteBucket[];
  shortBuckets: MinuteBucket[];
  perFeature: FeatureStatsRow[];
  recentFeed: TelemetryEvent[];
}

/**
 * Derive a short, plain-language error category (never a raw stack trace).
 */
export function classifyErrorType(err: unknown): string {
  const msg =
    err instanceof Error
      ? `${err.name} ${err.message}`
      : typeof err === 'string'
        ? err
        : 'Unknown error';
  const lower = msg.toLowerCase();

  if (lower.includes('abort') || lower.includes('timeout') || lower.includes('timed out')) {
    return 'Timeout';
  }
  if (
    lower.includes('chrome://') ||
    lower.includes('internal page') ||
    lower.includes('restricted') ||
    lower.includes('cannot be scanned') ||
    lower.includes('unsupported')
  ) {
    return 'Unsupported page';
  }
  if (lower.includes('popup') || lower.includes('login') || lower.includes('captcha') || lower.includes('blocked')) {
    return 'Blocked page';
  }
  if (lower.includes('content script') || lower.includes('receiving end')) {
    return 'Page not ready';
  }
  if (lower.includes('no form') || lower.includes('no visible element') || lower.includes('not found')) {
    return 'No target found';
  }
  if (lower.includes('json') || lower.includes('parse') || lower.includes('syntax')) {
    return 'Parse error';
  }
  if (lower.includes('network') || lower.includes('fetch') || lower.includes('offline') || lower.includes('http ')) {
    return 'Network error';
  }
  return 'Action failed';
}

function nowPerf(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function generateShortId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Append an event to a capped ring buffer (pure helper shared by service worker and tests).
 */
export function appendToRingBuffer(
  existing: TelemetryEvent[],
  event: TelemetryEvent,
  limit: number = HEALTH_THRESHOLDS.ringBufferLimit
): TelemetryEvent[] {
  const next = [...existing, event];
  return next.length > limit ? next.slice(next.length - limit) : next;
}

/**
 * Prune stale heartbeats older than the active window (pure helper).
 */
export function pruneHeartbeats(
  map: HeartbeatMap,
  now: number = Date.now(),
  maxAgeMs: number = HEALTH_THRESHOLDS.activeWindowMs
): HeartbeatMap {
  const next: HeartbeatMap = {};
  for (const [key, entry] of Object.entries(map)) {
    if (entry && typeof entry.lastSeen === 'number' && now - entry.lastSeen <= maxAgeMs) {
      next[key] = entry;
    }
  }
  return next;
}

/**
 * Compute 95th percentile (nearest-rank) of a non-empty list of durations.
 */
export function computePercentile(values: number[], percentile: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((percentile / 100) * sorted.length) - 1;
  const idx = Math.max(0, Math.min(sorted.length - 1, rank));
  return Math.round(sorted[idx]);
}

export function evaluateHealthStatus(
  errorRate: number,
  p95Ms: number | null
): HealthStatus {
  const p95 = p95Ms ?? 0;
  if (
    errorRate > HEALTH_THRESHOLDS.degradedMaxErrorRate ||
    p95 > HEALTH_THRESHOLDS.degradedMaxP95Ms
  ) {
    return 'down';
  }
  if (
    errorRate >= HEALTH_THRESHOLDS.healthyMaxErrorRate ||
    p95 >= HEALTH_THRESHOLDS.healthyMaxP95Ms
  ) {
    return 'degraded';
  }
  return 'healthy';
}

function formatBucketLabel(ms: number, includeSeconds: boolean): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (!includeSeconds) return `${hh}:${mm}`;
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function buildTimeBuckets(
  events: TelemetryEvent[],
  now: number,
  bucketCount: number,
  bucketSizeMs: number
): MinuteBucket[] {
  const includeSeconds = bucketSizeMs < 60_000;
  const currentBucketStart = Math.floor(now / bucketSizeMs) * bucketSizeMs;
  const firstBucketStart = currentBucketStart - (bucketCount - 1) * bucketSizeMs;
  const durationsByBucket: number[][] = Array.from({ length: bucketCount }, () => []);

  const buckets: MinuteBucket[] = Array.from({ length: bucketCount }, (_, i) => {
    const startMs = firstBucketStart + i * bucketSizeMs;
    return {
      startMs,
      label: formatBucketLabel(startMs, includeSeconds),
      total: 0,
      failed: 0,
      avgLatencyMs: null,
      p95LatencyMs: null,
      features: {},
    };
  });

  for (const ev of events) {
    if (ev.timestamp < firstBucketStart || ev.timestamp > now + 5000) continue;
    const idx = Math.floor((ev.timestamp - firstBucketStart) / bucketSizeMs);
    if (idx >= 0 && idx < bucketCount) {
      const b = buckets[idx];
      b.total += 1;
      if (!ev.ok) b.failed += 1;
      b.features[ev.feature] = (b.features[ev.feature] ?? 0) + 1;
      durationsByBucket[idx].push(Math.max(0, ev.durationMs));
    }
  }

  for (let i = 0; i < bucketCount; i += 1) {
    const durs = durationsByBucket[i];
    if (durs.length > 0) {
      buckets[i].avgLatencyMs = Math.round(
        durs.reduce((sum, v) => sum + v, 0) / durs.length
      );
      buckets[i].p95LatencyMs = computePercentile(durs, 95);
    }
  }

  return buckets;
}

export function formatEventTime(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

/**
 * Deterministically compute all dashboard metrics from raw ring-buffer events and heartbeats.
 */
export function computeObservabilitySnapshot(
  events: TelemetryEvent[],
  heartbeats: HeartbeatMap,
  now: number = Date.now()
): ObservabilitySnapshot {
  const safeEvents = Array.isArray(events)
    ? events.filter(
        (e): e is TelemetryEvent =>
          Boolean(e) &&
          typeof e.timestamp === 'number' &&
          typeof e.durationMs === 'number' &&
          Number.isFinite(e.durationMs)
      )
    : [];

  const rpmCutoff = now - HEALTH_THRESHOLDS.rpmWindowMs;
  const errCutoff = now - HEALTH_THRESHOLDS.errorWindowMs;
  const latCutoff = now - HEALTH_THRESHOLDS.latencyWindowMs;

  const last1m = safeEvents.filter((e) => e.timestamp >= rpmCutoff && e.timestamp <= now + 5000);
  const last5m = safeEvents.filter((e) => e.timestamp >= errCutoff && e.timestamp <= now + 5000);
  const last15m = safeEvents.filter((e) => e.timestamp >= latCutoff && e.timestamp <= now + 5000);

  const requestsPerMin = last1m.length;
  const totalLast5m = last5m.length;
  const failedLast5m = last5m.filter((e) => !e.ok).length;
  const errorRate = totalLast5m > 0 ? failedLast5m / totalLast5m : 0;
  const errorRatePercent = totalLast5m > 0 ? Math.round(errorRate * 1000) / 10 : 0;

  const durations15m = last15m.map((e) => Math.max(0, e.durationMs));
  const avgLatencyMs =
    durations15m.length > 0
      ? Math.round(durations15m.reduce((sum, v) => sum + v, 0) / durations15m.length)
      : null;
  const p95LatencyMs = computePercentile(durations15m, 95);
  const minLatencyMs = durations15m.length > 0 ? Math.round(Math.min(...durations15m)) : null;
  const maxLatencyMs = durations15m.length > 0 ? Math.round(Math.max(...durations15m)) : null;
  const ok15m = last15m.filter((e) => e.ok).length;
  const successRate15m =
    last15m.length > 0 ? Math.round((ok15m / last15m.length) * 1000) / 10 : null;

  const activeMap = pruneHeartbeats(heartbeats, now, HEALTH_THRESHOLDS.activeWindowMs);
  const activeTabsNow = Object.keys(activeMap).length;
  const activeHosts = Array.from(
    new Set(
      Object.values(activeMap)
        .map((h) => h.hostname?.trim())
        .filter((h): h is string => Boolean(h))
    )
  ).slice(0, 6);

  const healthStatus = evaluateHealthStatus(errorRate, p95LatencyMs);
  const hasActivity = safeEvents.length > 0;

  let healthSentence = 'All systems healthy';
  if (!hasActivity) {
    healthSentence = 'All systems ready — waiting for activity';
  } else if (healthStatus === 'down') {
    healthSentence =
      errorRate > HEALTH_THRESHOLDS.degradedMaxErrorRate
        ? 'Errors detected'
        : 'Severe slowdown detected';
  } else if (healthStatus === 'degraded') {
    healthSentence =
      errorRate >= HEALTH_THRESHOLDS.healthyMaxErrorRate
        ? 'Elevated errors detected'
        : 'Slower than usual';
  }

  // 15 one-minute buckets (15m) + 12 fifteen-second buckets (3m live demo view)
  const minuteBuckets = buildTimeBuckets(last15m, now, HEALTH_THRESHOLDS.chartBuckets, 60_000);
  const shortBuckets = buildTimeBuckets(last15m, now, 12, 15_000);

  // Per-feature table over the last 15 minutes
  const perFeature: FeatureStatsRow[] = OBSERVED_FEATURES.map((feature) => {
    const fEvents = last15m.filter((e) => e.feature === feature);
    const fCalls = fEvents.length;
    const fErrors = fEvents.filter((e) => !e.ok).length;
    const fP95 = computePercentile(
      fEvents.map((e) => Math.max(0, e.durationMs)),
      95
    );
    const fErrRate = fCalls > 0 ? fErrors / fCalls : 0;
    const status = fCalls === 0 ? 'healthy' : evaluateHealthStatus(fErrRate, fP95);
    const latest = fEvents.length > 0 ? fEvents[fEvents.length - 1] : undefined;
    const latestErr = [...fEvents].reverse().find((e) => !e.ok);
    return {
      feature,
      calls: fCalls,
      errors: fErrors,
      p95Ms: fP95,
      status,
      lastEngine: latest?.engine,
      lastDomain: latest?.domain,
      lastErrorType: latestErr?.errorType,
      lastAt: latest?.timestamp,
    };
  });

  const recentFeed = [...safeEvents]
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, HEALTH_THRESHOLDS.recentFeedLimit);

  const lastEventAt = recentFeed.length > 0 ? recentFeed[0].timestamp : null;

  return {
    computedAt: now,
    lastEventAt,
    hasActivity,
    totalStoredEvents: safeEvents.length,
    healthStatus,
    healthSentence,
    requestsPerMin,
    errorRatePercent,
    failedLast5m,
    totalLast5m,
    avgLatencyMs,
    p95LatencyMs,
    minLatencyMs,
    maxLatencyMs,
    successRate15m,
    activeTabsNow,
    activeHosts,
    minuteBuckets,
    shortBuckets,
    perFeature,
    recentFeed,
  };
}

// ==================== CHROME RUNTIME BRIDGE ====================

async function emitEventDirectFallback(event: TelemetryEvent): Promise<void> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    const existing = await new Promise<TelemetryEvent[]>((resolve) => {
      chrome.storage.local.get([TELEMETRY_EVENTS_KEY], (res) => {
        const list = res[TELEMETRY_EVENTS_KEY];
        resolve(Array.isArray(list) ? (list as TelemetryEvent[]) : []);
      });
    });
    const next = appendToRingBuffer(existing, event);
    await chrome.storage.local.set({ [TELEMETRY_EVENTS_KEY]: next });
  }
}

/**
 * Send a recorded telemetry event through the service worker (with safe storage fallback).
 * Never throws so telemetry can never interfere with user features.
 */
export function recordTelemetryEvent(event: TelemetryEvent): void {
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      chrome.runtime.sendMessage(
        { type: 'TELEMETRY_RECORD_EVENT', payload: event },
        () => {
          const err = chrome.runtime.lastError;
          if (err) {
            void emitEventDirectFallback(event).catch(() => {});
          }
        }
      );
      return;
    }
    void emitEventDirectFallback(event).catch(() => {});
  } catch {
    // Telemetry must never break a feature
  }
}

export function safeHostFromUrl(rawUrl?: string | null): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const u = new URL(rawUrl);
    if (u.protocol === 'chrome:' || u.protocol === 'edge:' || u.protocol === 'about:') {
      return `${u.protocol}//${u.hostname}`.slice(0, 40);
    }
    return u.hostname.replace(/^www\./, '').slice(0, 48) || undefined;
  } catch {
    return undefined;
  }
}

export interface TrackOptions<T> {
  meta?: TelemetryEventMeta;
  onSuccessMeta?: (result: T) => TelemetryEventMeta | void;
  onErrorMeta?: (err: unknown) => TelemetryEventMeta | void;
}

/**
 * Wrap any synchronous or async feature entry point with real telemetry.
 * Re-throws original errors unchanged; swallows telemetry errors safely.
 */
export async function track<T>(
  feature: ObservedFeature,
  fn: () => Promise<T> | T,
  options?: TrackOptions<T>
): Promise<T> {
  const startTime = Date.now();
  const t0 = nowPerf();
  try {
    const result = await fn();
    const durationMs = Math.max(1, Math.round(nowPerf() - t0));
    let dynamicMeta: TelemetryEventMeta = {};
    try {
      dynamicMeta = (options?.onSuccessMeta?.(result) as TelemetryEventMeta | undefined) ?? {};
    } catch {
      /* never fail on meta builder */
    }
    const merged: TelemetryEventMeta = { ...options?.meta, ...dynamicMeta };
    recordTelemetryEvent({
      id: generateShortId(),
      feature,
      timestamp: startTime,
      durationMs,
      ok: true,
      ...(merged.domain ? { domain: merged.domain.slice(0, 48) } : {}),
      ...(merged.engine ? { engine: merged.engine } : {}),
      ...(merged.detail ? { detail: merged.detail.slice(0, 64) } : {}),
    });
    return result;
  } catch (err) {
    const durationMs = Math.max(1, Math.round(nowPerf() - t0));
    let errMeta: TelemetryEventMeta = {};
    try {
      errMeta = (options?.onErrorMeta?.(err) as TelemetryEventMeta | undefined) ?? {};
    } catch {
      /* ignore */
    }
    const merged: TelemetryEventMeta = { ...options?.meta, ...errMeta };
    recordTelemetryEvent({
      id: generateShortId(),
      feature,
      timestamp: startTime,
      durationMs,
      ok: false,
      errorType: classifyErrorType(err),
      ...(merged.domain ? { domain: merged.domain.slice(0, 48) } : {}),
      ...(merged.engine ? { engine: merged.engine } : {}),
      ...(merged.detail ? { detail: merged.detail.slice(0, 64) } : {}),
    });
    throw err;
  }
}

let cachedInstallId: string | null = null;

export async function getAnonymousInstallId(): Promise<string> {
  if (cachedInstallId) return cachedInstallId;
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      const existing = await new Promise<string | null>((resolve) => {
        chrome.storage.local.get([TELEMETRY_INSTALL_ID_KEY], (res) => {
          const val = res[TELEMETRY_INSTALL_ID_KEY];
          resolve(typeof val === 'string' && val.length > 0 ? val : null);
        });
      });
      if (existing) {
        cachedInstallId = existing;
        return existing;
      }
      const created = `inst-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
      cachedInstallId = created;
      await chrome.storage.local.set({ [TELEMETRY_INSTALL_ID_KEY]: created });
      return created;
    }
  } catch {
    // Fall through to ephemeral ID
  }
  cachedInstallId = `inst-${Math.random().toString(36).slice(2, 10)}`;
  return cachedInstallId;
}

/**
 * Emit a lightweight heartbeat for the current tab or sidepanel context.
 */
export async function emitTelemetryHeartbeat(
  clientId: string,
  hostname?: string
): Promise<void> {
  try {
    const installId = await getAnonymousInstallId();
    const payload: TelemetryHeartbeat = {
      clientId,
      installId,
      lastSeen: Date.now(),
      ...(hostname ? { hostname: hostname.replace(/^www\./, '').slice(0, 48) } : {}),
    };
    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      chrome.runtime.sendMessage({ type: 'TELEMETRY_HEARTBEAT', payload }, () => {
        void chrome.runtime.lastError;
      });
    }
  } catch {
    // Heartbeats must never fail loudly
  }
}

export async function clearTelemetryEvents(): Promise<void> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [TELEMETRY_EVENTS_KEY]: [] });
  }
}

/**
 * Load persisted telemetry events & active heartbeats from chrome.storage.local.
 */
export async function loadTelemetryState(): Promise<{
  events: TelemetryEvent[];
  heartbeats: HeartbeatMap;
}> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    return new Promise((resolve) => {
      chrome.storage.local.get([TELEMETRY_EVENTS_KEY, TELEMETRY_HEARTBEATS_KEY], (res) => {
        const rawEvents = res[TELEMETRY_EVENTS_KEY];
        const rawHeartbeats = res[TELEMETRY_HEARTBEATS_KEY];
        resolve({
          events: Array.isArray(rawEvents) ? (rawEvents as TelemetryEvent[]) : [],
          heartbeats:
            rawHeartbeats && typeof rawHeartbeats === 'object'
              ? (rawHeartbeats as HeartbeatMap)
              : {},
        });
      });
    });
  }
  return { events: [], heartbeats: {} };
}
