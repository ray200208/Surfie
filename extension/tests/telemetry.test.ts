import test from 'node:test';
import assert from 'node:assert/strict';

import {
  HEALTH_THRESHOLDS,
  OBSERVED_FEATURES,
  TELEMETRY_EVENTS_KEY,
  appendToRingBuffer,
  classifyErrorType,
  computeObservabilitySnapshot,
  computePercentile,
  evaluateHealthStatus,
  pruneHeartbeats,
  track,
  type HeartbeatMap,
  type TelemetryEvent,
} from '../src/shared/telemetry';

function installMockChrome() {
  const storage = new Map<string, unknown>();
  const sentMessages: unknown[] = [];

  (globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: {
      lastError: undefined,
      sendMessage(message: { type?: string; payload?: TelemetryEvent }, cb?: (res: unknown) => void) {
        sentMessages.push(message);
        if (message?.type === 'TELEMETRY_RECORD_EVENT' && message.payload) {
          const existing = (storage.get(TELEMETRY_EVENTS_KEY) as TelemetryEvent[] | undefined) ?? [];
          storage.set(
            TELEMETRY_EVENTS_KEY,
            appendToRingBuffer(existing, message.payload, HEALTH_THRESHOLDS.ringBufferLimit)
          );
        }
        cb?.({ ok: true });
      },
    },
    storage: {
      local: {
        get(keys: string[], cb: (res: Record<string, unknown>) => void) {
          const out: Record<string, unknown> = {};
          for (const k of keys) out[k] = storage.get(k);
          cb(out);
        },
        async set(obj: Record<string, unknown>) {
          for (const [k, v] of Object.entries(obj)) storage.set(k, v);
        },
      },
    },
  };

  return { storage, sentMessages };
}

test('Acceptance 4: zero activity produces clean empty state with zeros and no NaN', () => {
  const now = 1_770_000_000_000;
  const snap = computeObservabilitySnapshot([], {}, now);
  assert.equal(snap.hasActivity, false);
  assert.equal(snap.healthStatus, 'healthy');
  assert.equal(snap.requestsPerMin, 0);
  assert.equal(snap.errorRatePercent, 0);
  assert.equal(snap.failedLast5m, 0);
  assert.equal(snap.avgLatencyMs, null);
  assert.equal(snap.p95LatencyMs, null);
  assert.equal(snap.activeTabsNow, 0);
  assert.equal(snap.minuteBuckets.length, 15);
  assert.equal(snap.perFeature.length, 5);
  assert.equal(snap.recentFeed.length, 0);
  assert.ok(!Number.isNaN(snap.errorRatePercent));
  assert.ok(snap.perFeature.every((row) => row.calls === 0 && row.errors === 0 && row.p95Ms === null));
});

test('Acceptance 1 & 3: tracking all 5 features persists in ring buffer and updates KPIs & feed', async () => {
  const { storage } = installMockChrome();

  for (const feature of OBSERVED_FEATURES) {
    const val = await track(feature, async () => `${feature}-ok`);
    assert.equal(val, `${feature}-ok`);
  }

  const persisted = (storage.get(TELEMETRY_EVENTS_KEY) as TelemetryEvent[] | undefined) ?? [];
  assert.equal(persisted.length, 5);

  const snap = computeObservabilitySnapshot(persisted, {
    'tab-1': { clientId: 'tab-1', installId: 'inst-1', lastSeen: Date.now() },
    sidepanel: { clientId: 'sidepanel', installId: 'inst-1', lastSeen: Date.now() },
  });

  assert.equal(snap.hasActivity, true);
  assert.equal(snap.healthStatus, 'healthy');
  assert.equal(snap.requestsPerMin, 5);
  assert.equal(snap.errorRatePercent, 0);
  assert.equal(snap.failedLast5m, 0);
  assert.equal(snap.activeTabsNow, 2);
  assert.ok(snap.avgLatencyMs !== null && snap.avgLatencyMs >= 1);
  assert.ok(snap.p95LatencyMs !== null && snap.p95LatencyMs >= 1);
  assert.equal(snap.recentFeed.length, 5);
  for (const row of snap.perFeature) {
    assert.equal(row.calls, 1);
    assert.equal(row.errors, 0);
    assert.equal(row.status, 'healthy');
  }
});

test('Acceptance 2 & 5: track() records genuine failure, re-throws unchanged, and flips health banner', async () => {
  const { storage } = installMockChrome();

  // Trigger 1 success + 1 real failure (50% error rate => Down)
  await track('Focus Mode', async () => 'ok');

  await assert.rejects(
    () =>
      track('Lens Toggle', async () => {
        throw new Error('PandaPilot cannot inspect Chrome internal pages. Open any normal website tab.');
      }),
    /Chrome internal pages/
  );

  const persisted = (storage.get(TELEMETRY_EVENTS_KEY) as TelemetryEvent[] | undefined) ?? [];
  assert.equal(persisted.length, 2);
  const failedEv = persisted.find((e) => !e.ok);
  assert.ok(failedEv);
  assert.equal(failedEv?.feature, 'Lens Toggle');
  assert.equal(failedEv?.errorType, 'Unsupported page');

  const snap = computeObservabilitySnapshot(persisted, {});
  assert.equal(snap.failedLast5m, 1);
  assert.equal(snap.errorRatePercent, 50);
  assert.equal(snap.healthStatus, 'down');
  assert.equal(snap.healthSentence, 'Errors detected');
});

test('Acceptance 5: broken telemetry transport never breaks wrapped feature', async () => {
  (globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: {
      sendMessage() {
        throw new Error('Extension context invalidated');
      },
    },
  };
  const result = await track('True-Cost Calculator', () => 42_000);
  assert.equal(result, 42_000);
});

test('Ring buffer caps at 500 events, thresholds match spec, and stale heartbeats expire at 60s', () => {
  let buf: TelemetryEvent[] = [];
  for (let i = 0; i < 530; i += 1) {
    buf = appendToRingBuffer(buf, {
      id: `e-${i}`,
      feature: 'Comparison View',
      timestamp: 1_000_000 + i * 100,
      durationMs: 100,
      ok: true,
    });
  }
  assert.equal(buf.length, 500);
  assert.equal(buf[0].id, 'e-30');
  assert.equal(buf[499].id, 'e-529');

  // Health thresholds from single HEALTH_THRESHOLDS config
  assert.equal(evaluateHealthStatus(0.04, 1500), 'healthy');
  assert.equal(evaluateHealthStatus(0.05, 1500), 'degraded');
  assert.equal(evaluateHealthStatus(0.01, 2500), 'degraded');
  assert.equal(evaluateHealthStatus(0.21, 500), 'down');
  assert.equal(evaluateHealthStatus(0.0, 4500), 'down');

  // P95 percentile accuracy
  assert.equal(computePercentile([100, 200, 300, 400, 500, 600, 700, 800, 900, 5000], 95), 5000);

  // Heartbeat pruning at 60s
  const now = 2_000_000;
  const hb: HeartbeatMap = {
    fresh: { clientId: 'fresh', installId: 'a', lastSeen: now - 15_000 },
    stale: { clientId: 'stale', installId: 'a', lastSeen: now - 65_000 },
  };
  const pruned = pruneHeartbeats(hb, now);
  assert.deepEqual(Object.keys(pruned), ['fresh']);

  // Plain-language error classifier
  assert.equal(classifyErrorType(new Error('Request timed out after 10s')), 'Timeout');
  assert.equal(classifyErrorType(new Error('Blocked by login popup')), 'Blocked page');
});
