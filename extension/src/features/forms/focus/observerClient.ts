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
 * at 400ms, 1000ms, and 2000ms after a choice field is live-filled.
 */
export async function nudgeFormObserver(): Promise<void> {
  try {
    await sendToActiveTab({ type: 'FOCUS_WATCH_NUDGE' as const }, { ok: false });
  } catch {
    // Best-effort nudge.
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
