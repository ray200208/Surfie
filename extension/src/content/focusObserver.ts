import { scanPage, SURFIE_ID_ATTR } from './focusScan';
import type { FocusScanPageResponse } from '../features/forms/focus/scanMessages';

const DEBOUNCE_MS = 320;
const ASYNC_NUDGE_DELAYS = [500, 1200, 2400];

let observer: MutationObserver | null = null;
let debounceTimer: number | null = null;
let nudgeTimers: number[] = [];
let lastSignature = '';

function buildSnapshotSignature(scan: FocusScanPageResponse): string {
  return scan.elements
    .map((el) => `${el.id}|${el.kind}|${el.disabled ? 1 : 0}|${el.options.map((o) => o.value).join(',')}`)
    .join(';;');
}

function emitIfChanged(): void {
  debounceTimer = null;
  if (!observer) return;
  try {
    const snapshot = scanPage();
    if (!snapshot.ok) return;
    const signature = buildSnapshotSignature(snapshot);
    if (signature === lastSignature) return;
    lastSignature = signature;
    chrome.runtime.sendMessage({
      type: 'FOCUS_DOM_DELTA',
      snapshot,
    }).catch(() => {
      // Side panel may be closed; ignore quietly.
    });
  } catch {
    // Ignore transient DOM mutation errors.
  }
}

function scheduleAsyncNudges(): void {
  clearNudgeTimers();
  if (!observer) return;
  for (const delay of ASYNC_NUDGE_DELAYS) {
    const timer = window.setTimeout(() => emitIfChanged(), delay);
    nudgeTimers.push(timer);
  }
}

function clearNudgeTimers(): void {
  for (const timer of nudgeTimers) {
    window.clearTimeout(timer);
  }
  nudgeTimers = [];
}

function isRelevantMutation(mutation: MutationRecord): boolean {
  const target = mutation.target;
  if (target instanceof Element) {
    if (target.closest('#pandapilot-shadow-root') || target.closest('#pandapilot-focus-spotlight-host')) {
      return false;
    }
  }
  if (mutation.type === 'attributes') {
    if (mutation.attributeName === SURFIE_ID_ATTR) return false;
    return true;
  }
  return mutation.addedNodes.length > 0 || mutation.removedNodes.length > 0;
}

function hasVisibleLoadingIndicator(): boolean {
  try {
    const busyNodes = document.querySelectorAll(
      '[aria-busy="true"], [role="progressbar"], .loading, .spinner, [class*="spinner"], [class*="loader"]'
    );
    for (const node of Array.from(busyNodes)) {
      if (node.closest('#pandapilot-shadow-root') || node.closest('#pandapilot-focus-spotlight-host')) {
        continue;
      }
      const style = window.getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') continue;
      const rect = node.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) return true;
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Waits until dynamic DOM changes (async dropdown loads, conditional fields, loading spinners)
 * finish settling before returning a fresh `scanPage()` snapshot.
 */
function waitForDomSettle(
  minWaitMs = 350,
  quietMs = 500,
  maxWaitMs = 3000
): Promise<{ ok: boolean; snapshot: FocusScanPageResponse }> {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    let settled = false;
    let quietTimer: number | null = null;
    let pollTimer: number | null = null;
    let maxTimer: number | null = null;
    let settleObserver: MutationObserver | null = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      if (quietTimer !== null) window.clearTimeout(quietTimer);
      if (pollTimer !== null) window.clearInterval(pollTimer);
      if (maxTimer !== null) window.clearTimeout(maxTimer);
      settleObserver?.disconnect();
      try {
        const snapshot = scanPage();
        if (snapshot.ok) {
          lastSignature = buildSnapshotSignature(snapshot);
        }
        resolve({ ok: snapshot.ok, snapshot });
      } catch {
        resolve({
          ok: false,
          snapshot: {
            ok: false,
            elements: [],
            excluded: [],
            stats: { frames: 0, skippedFrames: 0, shadowRoots: 0, capped: false },
            pageTitle: document.title || '',
          },
        });
      }
    };

    const scheduleQuietCheck = () => {
      if (settled) return;
      if (quietTimer !== null) window.clearTimeout(quietTimer);
      const elapsed = Date.now() - startedAt;
      const remainingMin = Math.max(0, minWaitMs - elapsed);
      const delay = Math.max(quietMs, remainingMin);
      quietTimer = window.setTimeout(() => {
        if (hasVisibleLoadingIndicator() && Date.now() - startedAt < maxWaitMs - 200) {
          scheduleQuietCheck();
          return;
        }
        finish();
      }, delay);
    };

    if (document.body) {
      settleObserver = new MutationObserver((mutations) => {
        if (mutations.some(isRelevantMutation)) {
          scheduleQuietCheck();
        }
      });
      settleObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['hidden', 'style', 'class', 'disabled', 'aria-hidden', 'aria-disabled', 'aria-busy'],
      });
    }

    // Also poll select option counts briefly in case options populate inside Shadow DOM / same-origin iframe
    let prevSig = '';
    try {
      prevSig = buildSnapshotSignature(scanPage());
    } catch {
      prevSig = '';
    }
    pollTimer = window.setInterval(() => {
      if (settled) return;
      try {
        const nextSig = buildSnapshotSignature(scanPage());
        if (nextSig !== prevSig) {
          prevSig = nextSig;
          scheduleQuietCheck();
        }
      } catch {
        // Ignore transient errors during polling
      }
    }, 250);

    maxTimer = window.setTimeout(finish, maxWaitMs);
    scheduleQuietCheck();
  });
}

function startWatching(): void {
  stopWatching();
  if (!document.body) return;
  try {
    lastSignature = buildSnapshotSignature(scanPage());
  } catch {
    lastSignature = '';
  }

  observer = new MutationObserver((mutations) => {
    if (!mutations.some(isRelevantMutation)) return;
    if (debounceTimer !== null) window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(emitIfChanged, DEBOUNCE_MS);
  });

  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['hidden', 'style', 'class', 'disabled', 'aria-hidden', 'aria-disabled'],
  });
}

function stopWatching(): void {
  if (debounceTimer !== null) {
    window.clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  clearNudgeTimers();
  observer?.disconnect();
  observer = null;
  lastSignature = '';
}

window.addEventListener('pagehide', stopWatching);

chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
  if (typeof message !== 'object' || message === null || !('type' in message)) return false;
  const msg = message as { type: unknown; minWaitMs?: number; quietMs?: number; maxWaitMs?: number };
  if (msg.type === 'FOCUS_WATCH_START') {
    startWatching();
    sendResponse({ ok: true });
    return false;
  }
  if (msg.type === 'FOCUS_WATCH_STOP') {
    stopWatching();
    sendResponse({ ok: true });
    return false;
  }
  if (msg.type === 'FOCUS_WATCH_NUDGE') {
    scheduleAsyncNudges();
    sendResponse({ ok: true });
    return false;
  }
  if (msg.type === 'FOCUS_WAIT_SETTLE') {
    void waitForDomSettle(msg.minWaitMs, msg.quietMs, msg.maxWaitMs).then((res) => {
      sendResponse(res);
    });
    return true;
  }
  return false;
});
