import type {
  FillFieldInstruction,
  FillFieldsResult,
  HighlightTarget,
  PageContext,
  PageLink,
  PageSection,
  PageSnapshot,
  ParkingMediaType,
  PendingParkingCapture,
  VisibleDomElement,
  WorkflowStep,
} from './types';
import type { PageSecurityReport } from './securityTypes';
import type { TelemetryEvent, TelemetryHeartbeat } from './telemetry';

export interface ReplayStepResult {
  ok: boolean;
  status:
    | 'executed'
    | 'skipped_sensitive'
    | 'requires_confirmation'
    | 'label_mismatch'
    | 'origin_mismatch'
    | 'not_found';
  matchedText?: string;
  /** Unique selector for a resolved `<input type="file">` (used by chrome.debugger DOM.setFileInputFiles). */
  resolvedSelector?: string;
  /** Viewport coordinates (and optional iframe URL) for a trusted chrome.debugger click with cursor motion. */
  clickPoint?: { x: number; y: number; frameUrl?: string };
  error?: string;
}

export type PandaMessage =
  | { type: 'PING_PAGE' }
  | { type: 'SCAN_PAGE_SECURITY' }
  | { type: 'SECURITY_REPORT_UPDATED'; payload: PageSecurityReport }
  | { type: 'OPEN_SAFETY_WINDOW'; payload?: { tabId?: number | null; report?: PageSecurityReport | null } }
  | { type: 'TELEMETRY_RECORD_EVENT'; payload: TelemetryEvent }
  | { type: 'TELEMETRY_HEARTBEAT'; payload: TelemetryHeartbeat }
  | { type: 'HIGHLIGHT_ELEMENT'; payload: HighlightTarget }
  | { type: 'CLEAR_HIGHLIGHTS' }
  | { type: 'EXTRACT_VISIBLE_DOM' }
  | { type: 'EXTRACT_PAGE_SECTIONS' }
  | { type: 'NAVIGATE_SPOTLIGHT_STEP'; payload: { direction: 'prev' | 'next' | 'close' } }
  | { type: 'CLICK_NAV_ELEMENT'; payload: { selector: string; fallbackText?: string } }
  | {
      type: 'SPOTLIGHT_BY_TEXT';
      payload: {
        quote: string;
        message: string;
        detail?: string;
        matchNumber?: number;
        matchTotal?: number;
      };
    }
  | { type: 'CAPTURE_PARKING_CONTEXT' }
  | { type: 'FILL_SAFE_FIELDS'; payload: { fields: FillFieldInstruction[] } }
  | { type: 'START_RECORDING' }
  | { type: 'STOP_RECORDING' }
  | { type: 'REPLAY_STEP'; payload: { step: WorkflowStep; confirmed?: boolean; expectedLabel?: string } }
  | { type: 'CAPTURE_SNAPSHOT' }
  | { type: 'RESTORE_SNAPSHOT'; payload: { snapshot: PageSnapshot } }
  | { type: 'SCRAPE_BRIEFING'; payload: { source: 'calendar' | 'weather' | 'classroom' } }
  | { type: 'ACTIVE_TAB_UPDATED'; payload: { tabId: number; url: string; title: string } }
  | { type: 'PARKING_CAPTURE_READY'; payload: PendingParkingCapture }
  | { type: 'SCHEDULE_TRIGGERED'; payload: { workflowId: string; workflowName: string } }
  | {
      type: 'SCHEDULE_PROGRESS';
      payload: {
        workflowName: string;
        steps: WorkflowStep[];
        statuses: ('pending' | 'running' | 'awaiting' | 'completed' | 'failed' | 'skipped')[];
        activeStepIndex: number | null;
        result?: { ok: boolean; msg: string } | null;
      };
    }
  | { type: 'ROUTE_TO_ACTIVE_TAB'; payload: Exclude<PandaMessage, { type: 'ROUTE_TO_ACTIVE_TAB' }> };

export interface PandaResponseMap {
  PING_PAGE: PageContext;
  SCAN_PAGE_SECURITY: PageSecurityReport;
  HIGHLIGHT_ELEMENT: { ok: boolean; matchedSelector?: string; error?: string };
  CLEAR_HIGHLIGHTS: { ok: boolean };
  EXTRACT_VISIBLE_DOM: { elements: VisibleDomElement[]; url: string };
  EXTRACT_PAGE_SECTIONS: { url: string; title: string; sections: PageSection[]; links: PageLink[] };
  CLICK_NAV_ELEMENT: { ok: boolean; clickedText?: string; error?: string };
  SPOTLIGHT_BY_TEXT: { ok: boolean; matchedSelector?: string; error?: string };
  CAPTURE_PARKING_CONTEXT: {
    url: string;
    title: string;
    selectionText: string;
    timestampSec: number | null;
    selector: string;
    mediaTypeHint: ParkingMediaType | null;
  };
  FILL_SAFE_FIELDS: FillFieldsResult;
  START_RECORDING: { ok: boolean; recording: boolean };
  STOP_RECORDING: { ok: boolean; steps: WorkflowStep[] };
  REPLAY_STEP: ReplayStepResult;
  CAPTURE_SNAPSHOT: PageSnapshot;
  RESTORE_SNAPSHOT: { ok: boolean };
  SCRAPE_BRIEFING: { items: string[] };
}

export type RequestMessageType = keyof PandaResponseMap;

/**
 * Send a strictly typed message to the background service worker.
 */
export async function sendToBackground<T = unknown>(message: PandaMessage): Promise<T> {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response: T) => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve(response);
    });
  });
}

const MISSING_RECEIVER_ERR =
  'Content script not loaded on this tab yet. Refresh the webpage once and try again.';

function isMissingReceiverError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /receiving end does not exist|could not establish connection/i.test(msg);
}

function rawSendToTab<T extends RequestMessageType>(
  tabId: number,
  message: Extract<PandaMessage, { type: T }>
): Promise<PandaResponseMap[T]> {
  return new Promise((resolve, reject) => {
    try {
      chrome.tabs.sendMessage(tabId, message, (response: PandaResponseMap[T]) => {
        const err = chrome.runtime.lastError;
        if (err) {
          reject(new Error(err.message || MISSING_RECEIVER_ERR));
          return;
        }
        resolve(response);
      });
    } catch (syncErr) {
      reject(syncErr instanceof Error ? syncErr : new Error(String(syncErr)));
    }
  });
}

/**
 * Send a strictly typed message to a specific tab ID (enables background multitasking).
 * If the content script isn't loaded yet on an http(s) tab, injects content.js once,
 * waits 150ms, and retries once.
 */
export async function sendToTab<T extends RequestMessageType>(
  tabId: number,
  message: Extract<PandaMessage, { type: T }>,
  knownUrl?: string
): Promise<PandaResponseMap[T]> {
  try {
    return await rawSendToTab(tabId, message);
  } catch (firstErr) {
    if (isMissingReceiverError(firstErr)) {
      let url = knownUrl ?? '';
      if (!url && typeof chrome !== 'undefined' && chrome.tabs?.get) {
        url = (await chrome.tabs.get(tabId).catch(() => undefined))?.url ?? '';
      }

      const canInject =
        (url.startsWith('http://') || url.startsWith('https://')) &&
        typeof chrome !== 'undefined' &&
        Boolean(chrome.scripting?.executeScript);

      if (canInject) {
        try {
          await chrome.scripting.executeScript({
            target: { tabId },
            files: ['content.js'],
          });
          await new Promise<void>((r) => setTimeout(r, 150));
          return await rawSendToTab(tabId, message);
        } catch {
          throw new Error(MISSING_RECEIVER_ERR);
        }
      }
    }

    throw new Error(MISSING_RECEIVER_ERR);
  }
}

/**
 * Send a strictly typed message directly to the currently active Chrome tab's content script.
 * Automatically injects content.js once on http(s) tabs if needed, and returns a helpful error
 * on restricted chrome:// or extension pages.
 */
export async function sendToActiveTab<T extends RequestMessageType>(
  message: Extract<PandaMessage, { type: T }>
): Promise<PandaResponseMap[T]> {
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!activeTab?.id) {
    throw new Error('No active browser tab found.');
  }

  const url = activeTab.url ?? '';
  if (
    url.startsWith('chrome://') ||
    url.startsWith('chrome-extension://') ||
    url.startsWith('edge://') ||
    url.startsWith('about:')
  ) {
    throw new Error('PandaPilot cannot inspect Chrome internal pages. Open any normal website tab.');
  }

  return sendToTab(activeTab.id, message, url);
}
