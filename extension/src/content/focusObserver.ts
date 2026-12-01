import { scanPage, SURFIE_ID_ATTR } from './focusScan';
import type { FocusScanPageResponse } from '../features/forms/focus/scanMessages';

const DEBOUNCE_MS = 320;
const ASYNC_NUDGE_DELAYS = [400, 1000, 2000];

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
  const type = (message as { type: unknown }).type;
  if (type === 'FOCUS_WATCH_START') {
    startWatching();
    sendResponse({ ok: true });
    return false;
  }
  if (type === 'FOCUS_WATCH_STOP') {
    stopWatching();
    sendResponse({ ok: true });
    return false;
  }
  if (type === 'FOCUS_WATCH_NUDGE') {
    scheduleAsyncNudges();
    sendResponse({ ok: true });
    return false;
  }
  return false;
});
