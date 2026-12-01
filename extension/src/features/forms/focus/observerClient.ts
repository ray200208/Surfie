import type { FocusScanPageResponse } from './scanMessages';
import { sendToActiveTab } from './tabMessaging';

export async function startObservingForm(): Promise<void> {
  try {
    await sendToActiveTab({ type: 'FOCUS_WATCH_START' as const }, { ok: false });
  } catch {
    // Ignore when page cannot be observed.
  }
}

export async function stopObservingForm(): Promise<void> {
  try {
    await sendToActiveTab({ type: 'FOCUS_WATCH_STOP' as const }, { ok: false });
  } catch {
    // Ignore when tab closed or navigated away.
  }
}

/**
 * Ask the content-script observer to re-check for async dropdown options / conditional fields
 * after a choice field is live-filled.
 */
export async function nudgeFormObserver(): Promise<void> {
  try {
    await sendToActiveTab({ type: 'FOCUS_WATCH_NUDGE' as const }, { ok: false });
  } catch {
    // Best-effort nudge.
  }
}

/**
 * Wait until the webpage's dynamic DOM mutations & loading indicators have settled,
 * then return the freshly scanned page snapshot.
 */
export async function waitForFormSettle(
  minWaitMs = 350,
  quietMs = 500,
  maxWaitMs = 3000
): Promise<FocusScanPageResponse | null> {
  try {
    const fallback: { ok: boolean; snapshot?: FocusScanPageResponse } = { ok: false };
    const res = await sendToActiveTab(
      { type: 'FOCUS_WAIT_SETTLE' as const, minWaitMs, quietMs, maxWaitMs },
      fallback
    );
    return res.ok && res.snapshot?.ok ? res.snapshot : null;
  } catch {
    return null;
  }
}

export function subscribeToFormDeltas(
  onDelta: (snapshot: FocusScanPageResponse) => void
): () => void {
  if (typeof chrome === 'undefined' || !chrome.runtime?.onMessage) {
    return () => {};
  }
  const listener = (message: unknown) => {
    if (
      typeof message === 'object' &&
      message !== null &&
      'type' in message &&
      (message as { type: unknown }).type === 'FOCUS_DOM_DELTA' &&
      'snapshot' in message
    ) {
      const snapshot = (message as { snapshot: FocusScanPageResponse }).snapshot;
      if (snapshot && snapshot.ok) {
        onDelta(snapshot);
      }
    }
  };
  chrome.runtime.onMessage.addListener(listener);
  return () => chrome.runtime.onMessage.removeListener(listener);
}
