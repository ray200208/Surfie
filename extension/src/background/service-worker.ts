import type { PandaMessage, PandaResponseMap } from '../shared/messages';
import type { ParkingMediaType, PendingParkingCapture } from '../shared/types';
import {
  PARKING_ALARM_PREFIX,
  PARKING_NOTIF_PREFIX,
  buildParkedDeepLinkUrl,
  getParkedItems,
  getVaultState,
  setPendingParkingCapture,
} from '../shared/storage';
import {
  HEALTH_THRESHOLDS,
  TELEMETRY_EVENTS_KEY,
  TELEMETRY_HEARTBEATS_KEY,
  appendToRingBuffer,
  pruneHeartbeats,
  type HeartbeatMap,
  type TelemetryEvent,
  type TelemetryHeartbeat,
} from '../shared/telemetry';
import {
  ALARM_PREFIX,
  PENDING_TRIGGER_KEY,
  SCHEDULES_KEY,
  getSchedules,
  syncChromeAlarm,
} from '../features/replay/scheduleEngine';
import {
  MESSAGING_APPS,
  type MessagingAppId,
  buildUniversalMessageSteps,
  focusTabWindow,
  humanDelay,
  isHighStakesStep,
  isSensitiveStep,
  openAppForExecution,
  sendStepToTab,
} from '../features/replay/replayEngine';

/**
 * Configure Chrome Side Panel to open automatically when clicking the toolbar icon.
 */
function enableSidePanelOnActionClick(): void {
  if (chrome.sidePanel?.setPanelBehavior) {
    chrome.sidePanel
      .setPanelBehavior({ openPanelOnActionClick: true })
      .catch((err) => console.warn('[PandaPilot] setPanelBehavior failed:', err));
  }
}

const PARK_MENU_ID = 'surfie-park-item';

function registerParkingContextMenu(): void {
  if (!chrome.contextMenus) return;
  chrome.contextMenus.removeAll(() => {
    void chrome.runtime.lastError;
    chrome.contextMenus.create(
      {
        id: PARK_MENU_ID,
        title: 'Park to Surfie',
        contexts: ['selection', 'link', 'image', 'video', 'audio', 'page'],
      },
      () => {
        void chrome.runtime.lastError;
      }
    );
  });
}

chrome.runtime.onInstalled.addListener(() => {
  enableSidePanelOnActionClick();
  registerParkingContextMenu();
});

chrome.runtime.onStartup.addListener(() => {
  enableSidePanelOnActionClick();
  registerParkingContextMenu();
  getSchedules().then((list) => list.forEach((s) => { if (s.enabled) syncChromeAlarm(s); }));
});

// Ensure behavior is active immediately when the worker wakes up.
enableSidePanelOnActionClick();
registerParkingContextMenu();

function resolveClickedMediaType(info: chrome.contextMenus.OnClickData): ParkingMediaType {
  if (info.mediaType === 'video') return 'video';
  if (info.mediaType === 'audio') return 'audio';
  if (info.mediaType === 'image') return 'image';
  if (info.linkUrl) return 'link';
  if (info.selectionText) return 'selection';
  return 'page';
}

chrome.contextMenus?.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== PARK_MENU_ID) return;

  // Open Side Panel synchronously inside the user gesture before any async work.
  if (tab?.id !== undefined && chrome.sidePanel?.open) {
    chrome.sidePanel.open({ tabId: tab.id }).catch(() => {
      if (tab.windowId !== undefined) {
        chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
      }
    });
  } else if (tab?.windowId !== undefined && chrome.sidePanel?.open) {
    chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  }

  void (async () => {
    let tabContext: PandaResponseMap['CAPTURE_PARKING_CONTEXT'] | null = null;
    if (tab?.id !== undefined) {
      tabContext = await new Promise<PandaResponseMap['CAPTURE_PARKING_CONTEXT'] | null>((resolve) => {
        chrome.tabs.sendMessage(
          tab.id!,
          { type: 'CAPTURE_PARKING_CONTEXT' } satisfies PandaMessage,
          (res: PandaResponseMap['CAPTURE_PARKING_CONTEXT'] | undefined) => {
            if (chrome.runtime.lastError || !res) resolve(null);
            else resolve(res);
          }
        );
      });
    }

    const selectionText = (info.selectionText || tabContext?.selectionText || '').trim();
    let mediaType = resolveClickedMediaType(info);
    if (mediaType === 'page' && tabContext?.mediaTypeHint) {
      mediaType = tabContext.mediaTypeHint;
    }

    const capture: PendingParkingCapture = {
      url: tabContext?.url || info.pageUrl || tab?.url || '',
      pageTitle: tabContext?.title || tab?.title || '',
      mediaType,
      ...(selectionText ? { selectionText } : {}),
      ...(info.linkUrl ? { linkUrl: info.linkUrl } : {}),
      ...(info.srcUrl ? { srcUrl: info.srcUrl } : {}),
      ...(tabContext?.timestampSec != null ? { timestampSec: tabContext.timestampSec } : {}),
      ...(tabContext?.selector ? { selector: tabContext.selector } : {}),
      capturedAt: Date.now(),
    };

    await setPendingParkingCapture(capture);
    chrome.runtime
      .sendMessage({
        type: 'PARKING_CAPTURE_READY',
        payload: capture,
      } satisfies PandaMessage)
      .catch(() => { /* Side Panel still opening; will read pending capture on mount */ });
  })();
});

/** Handle scheduled workflow alarms & Idea Parking Lot reminder notifications. */
chrome.alarms?.onAlarm.addListener(async (alarm) => {
  if (alarm.name.startsWith(PARKING_ALARM_PREFIX)) {
    const parkedId = alarm.name.slice(PARKING_ALARM_PREFIX.length);
    const items = await getParkedItems();
    const item = items.find((entry) => entry.id === parkedId);
    if (!item) return;

    chrome.notifications?.create(`${PARKING_NOTIF_PREFIX}${item.id}`, {
      type: 'basic',
      iconUrl: 'icons/icon48.png',
      title: `Surfie Reminder: ${item.cleanTitle}`,
      message: item.reminder.label || item.contextTranscript || item.pageTitle || 'Open parked item',
      priority: 2,
    });
    return;
  }

  if (!alarm.name.startsWith(ALARM_PREFIX)) return;
  const scheduleId = alarm.name.slice(ALARM_PREFIX.length);
  const schedules = await getSchedules();
  const sched = schedules.find((s) => s.id === scheduleId);
  if (!sched || !sched.enabled) return;

  // Reschedule the next occurrence immediately
  const nextRunAt = await syncChromeAlarm(sched);
  const updatedList = schedules.map((s) =>
    s.id === sched.id ? { ...s, lastRunAt: Date.now(), nextRunAt } : s
  );
  await chrome.storage.local.set({ [SCHEDULES_KEY]: updatedList });

  const isQuick = sched.source === 'quick_send' && sched.quickSend;
  const vault = isQuick ? null : await getVaultState();
  const wf = isQuick ? null : vault?.workflows.find((w) => w.id === sched.workflowId) ?? null;
  if (!isQuick && !wf) return;

  const displayName = isQuick ? sched.workflowName : wf!.name;

  // Mode 2: Prompt user for message/file at scheduled time
  if (sched.promptForInput) {
    await chrome.storage.local.set({
      [PENDING_TRIGGER_KEY]: {
        scheduleId: sched.id,
        workflowId: sched.workflowId,
        workflowName: displayName,
        triggeredAt: Date.now(),
      },
    });
    chrome.notifications?.create(`pp_prompt_${sched.id}`, {
      type: 'basic',
      iconUrl: 'icons/icon48.png',
      title: `PandaPilot: "${displayName}" is due`,
      message: 'Open PandaPilot Replay to enter your message or file and run.',
      priority: 2,
    });
    chrome.runtime
      .sendMessage({
        type: 'SCHEDULE_TRIGGERED',
        payload: { workflowId: sched.workflowId, workflowName: displayName },
      } satisfies PandaMessage)
      .catch(() => { /* Side Panel closed */ });
    return;
  }

  // Mode 1: Run automatically in an unfocused background window
  let startUrl: string | undefined;
  let steps = wf?.steps ?? [];
  if (isQuick && sched.quickSend) {
    const app = MESSAGING_APPS.find((a) => a.id === sched.quickSend!.appId);
    startUrl = app?.url;
    steps = buildUniversalMessageSteps(
      sched.quickSend.appId as MessagingAppId,
      sched.quickSend.recipient,
      sched.quickSend.message,
      sched.quickSend.subject,
      sched.quickSend.filePath
    );
  } else if (wf) {
    startUrl = wf.startUrl ?? wf.steps.find((s) => s.url)?.url;
  }
  if (!startUrl || !steps.length) return;

  const emitProgress = (
    statuses: ('pending' | 'running' | 'awaiting' | 'completed' | 'failed' | 'skipped')[],
    activeStepIndex: number | null,
    result: { ok: boolean; msg: string } | null = null
  ) => {
    chrome.runtime
      .sendMessage({
        type: 'SCHEDULE_PROGRESS',
        payload: { workflowName: displayName, steps, statuses: [...statuses], activeStepIndex, result },
      } satisfies PandaMessage)
      .catch(() => { /* Side Panel closed */ });
  };

  try {
    const statuses: ('pending' | 'running' | 'awaiting' | 'completed' | 'failed' | 'skipped')[] =
      steps.map(() => 'pending');
    emitProgress(statuses, 0, null);
    const { tabId } = await openAppForExecution(startUrl, 'background', false);
    let failed = false;
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      if (isSensitiveStep(step)) {
        statuses[i] = 'skipped';
        emitProgress(statuses, i);
        continue;
      }
      if (isHighStakesStep(step)) {
        statuses[i] = 'awaiting';
        emitProgress(statuses, i, {
          ok: false,
          msg: `Paused before "${step.label || step.selector}" for your approval.`,
        });
        await focusTabWindow(tabId);
        chrome.notifications?.create(`pp_gate_${sched.id}`, {
          type: 'basic',
          iconUrl: 'icons/icon48.png',
          title: `PandaPilot: Ready to confirm "${displayName}"`,
          message: `Paused before "${step.label || step.selector}" for your approval.`,
          priority: 2,
        });
        return;
      }
      statuses[i] = 'running';
      emitProgress(statuses, i);
      const res = await sendStepToTab(tabId, step, false, () => false, 12000);
      if (res.status === 'requires_confirmation') {
        statuses[i] = 'awaiting';
        emitProgress(statuses, i, { ok: false, msg: res.error ?? 'Awaiting confirmation.' });
        await focusTabWindow(tabId);
        return;
      }
      if (!res.ok) {
        statuses[i] = 'failed';
        emitProgress(statuses, null, {
          ok: false,
          msg: `Scheduled step ${i + 1} failed: ${res.error ?? res.status}`,
        });
        failed = true;
        break;
      }
      statuses[i] = 'completed';
      emitProgress(statuses, i);
      if (i < steps.length - 1) await humanDelay();
    }
    if (!failed) {
      emitProgress(statuses, null, {
        ok: true,
        msg: `Scheduled "${displayName}" completed (${steps.length} steps).`,
      });
    }
  } catch (err) {
    console.warn('[PandaPilot] Scheduled background run failed:', err);
  }
});

chrome.notifications?.onClicked.addListener(async (notificationId) => {
  if (!notificationId.startsWith(PARKING_NOTIF_PREFIX)) return;
  const parkedId = notificationId.slice(PARKING_NOTIF_PREFIX.length);
  chrome.notifications.clear(notificationId);

  const items = await getParkedItems();
  const item = items.find((entry) => entry.id === parkedId);
  const targetUrl = item ? buildParkedDeepLinkUrl(item) : '';
  if (!targetUrl || !targetUrl.startsWith('http')) return;

  try {
    const baseUrl = targetUrl.split('#')[0];
    const existingTabs = await chrome.tabs.query({ url: [`${baseUrl.split('?')[0]}*`] });
    const matchTab = existingTabs.find((t) => t.id !== undefined && (t.url === targetUrl || t.url?.startsWith(baseUrl)));
    if (matchTab?.id !== undefined) {
      await chrome.tabs.update(matchTab.id, { active: true, url: targetUrl });
      if (matchTab.windowId !== undefined) {
        await chrome.windows.update(matchTab.windowId, { focused: true });
      }
    } else {
      await chrome.tabs.create({ url: targetUrl, active: true });
    }
  } catch {
    await chrome.tabs.create({ url: targetUrl, active: true }).catch(() => {});
  }
});

/**
 * Broadcast active tab metadata to any open Side Panel listener.
 */
function broadcastActiveTab(tabId: number, url?: string, title?: string): void {
  const message: PandaMessage = {
    type: 'ACTIVE_TAB_UPDATED',
    payload: {
      tabId,
      url: url ?? '',
      title: title ?? '',
    },
  };

  chrome.runtime.sendMessage(message).catch(() => {
    // Side Panel may not be open; ignore expected "receiving end does not exist" error.
  });
}

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    const tab = await chrome.tabs.get(tabId);
    broadcastActiveTab(tabId, tab.url, tab.title);
  } catch {
    // Tab may have been closed before query completed.
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (tab.active && (changeInfo.status === 'complete' || changeInfo.url || changeInfo.title)) {
    broadcastActiveTab(tabId, tab.url, tab.title);
  }
});

/**
 * Serialized telemetry storage queue so concurrent events never overwrite each other
 * and data survives MV3 service-worker sleep + extension reloads.
 */
let telemetryWriteChain: Promise<void> = Promise.resolve();

function enqueueTelemetryEvent(event: TelemetryEvent): Promise<void> {
  telemetryWriteChain = telemetryWriteChain
    .then(async () => {
      const res = await chrome.storage.local.get([TELEMETRY_EVENTS_KEY]);
      const existing = Array.isArray(res[TELEMETRY_EVENTS_KEY])
        ? (res[TELEMETRY_EVENTS_KEY] as TelemetryEvent[])
        : [];
      const next = appendToRingBuffer(existing, event, HEALTH_THRESHOLDS.ringBufferLimit);
      await chrome.storage.local.set({ [TELEMETRY_EVENTS_KEY]: next });
    })
    .catch(() => {
      /* Telemetry persistence must never crash the service worker */
    });
  return telemetryWriteChain;
}

function enqueueHeartbeat(key: string, heartbeat: TelemetryHeartbeat): Promise<void> {
  telemetryWriteChain = telemetryWriteChain
    .then(async () => {
      const res = await chrome.storage.local.get([TELEMETRY_HEARTBEATS_KEY]);
      const existing =
        res[TELEMETRY_HEARTBEATS_KEY] && typeof res[TELEMETRY_HEARTBEATS_KEY] === 'object'
          ? (res[TELEMETRY_HEARTBEATS_KEY] as HeartbeatMap)
          : {};
      const now = Date.now();
      const pruned = pruneHeartbeats(existing, now, HEALTH_THRESHOLDS.activeWindowMs);
      pruned[key] = { ...heartbeat, clientId: key, lastSeen: now };
      await chrome.storage.local.set({ [TELEMETRY_HEARTBEATS_KEY]: pruned });
    })
    .catch(() => {
      /* Ignore heartbeat errors */
    });
  return telemetryWriteChain;
}

function removeTabHeartbeat(tabId: number): void {
  const key = `tab-${tabId}`;
  telemetryWriteChain = telemetryWriteChain
    .then(async () => {
      const res = await chrome.storage.local.get([TELEMETRY_HEARTBEATS_KEY]);
      const existing =
        res[TELEMETRY_HEARTBEATS_KEY] && typeof res[TELEMETRY_HEARTBEATS_KEY] === 'object'
          ? ({ ...(res[TELEMETRY_HEARTBEATS_KEY] as HeartbeatMap) })
          : {};
      if (key in existing) {
        delete existing[key];
        await chrome.storage.local.set({ [TELEMETRY_HEARTBEATS_KEY]: existing });
      }
    })
    .catch(() => {});
}

const SECURITY_REPORT_STORAGE_KEY = 'surfie_latest_security_report_v1';
const lastFlaggedFingerprintByTab = new Map<number, string>();

function openSafetyPopupWindow(): void {
  if (!chrome.runtime?.getURL) return;
  const guardUrl = chrome.runtime.getURL('guard.html');

  const createSmallWindow = () => {
    if (chrome.windows?.create) {
      void chrome.windows.create({
        url: guardUrl,
        type: 'popup',
        width: 420,
        height: 580,
        focused: true,
      });
    } else if (chrome.tabs?.create) {
      void chrome.tabs.create({ url: guardUrl, active: true });
    }
  };

  if (chrome.tabs?.query) {
    chrome.tabs.query({ url: guardUrl }, (existing) => {
      const first = existing?.[0];
      if (first?.id !== undefined && first.windowId !== undefined) {
        void chrome.tabs.update(first.id, { active: true });
        void chrome.windows?.update(first.windowId, { focused: true });
      } else {
        createSmallWindow();
      }
    });
  } else {
    createSmallWindow();
  }
}

chrome.tabs.onRemoved.addListener((tabId) => {
  removeTabHeartbeat(tabId);
  lastFlaggedFingerprintByTab.delete(tabId);
});

/**
 * Route messages cleanly between the Side Panel and the active tab's content script.
 */
chrome.runtime.onMessage.addListener((message: PandaMessage, sender, sendResponse) => {
  if (message?.type === 'SECURITY_REPORT_UPDATED') {
    const report = message.payload;
    const tabId = typeof sender?.tab?.id === 'number' ? sender.tab.id : null;
    void chrome.storage.local.set({
      [SECURITY_REPORT_STORAGE_KEY]: { tabId, report },
    });

    if (report && Array.isArray(report.threats) && report.threats.length > 0) {
      const fp = `${report.url}|${report.threats
        .map((t) => t.id)
        .sort()
        .join(',')}`;
      const prev = tabId !== null ? lastFlaggedFingerprintByTab.get(tabId) : undefined;
      if (prev !== fp) {
        if (tabId !== null) lastFlaggedFingerprintByTab.set(tabId, fp);
        openSafetyPopupWindow();
      }
    } else if (tabId !== null) {
      lastFlaggedFingerprintByTab.delete(tabId);
    }
    return false;
  }

  if (message?.type === 'OPEN_SAFETY_WINDOW') {
    const payload = message.payload;
    if (payload?.report) {
      void chrome.storage.local.set({
        [SECURITY_REPORT_STORAGE_KEY]: {
          tabId: payload.tabId ?? null,
          report: payload.report,
        },
      });
    }
    openSafetyPopupWindow();
    sendResponse({ ok: true });
    return false;
  }

  if (message?.type === 'TELEMETRY_RECORD_EVENT') {
    void enqueueTelemetryEvent(message.payload).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message?.type === 'TELEMETRY_HEARTBEAT') {
    const key =
      typeof sender?.tab?.id === 'number'
        ? `tab-${sender.tab.id}`
        : message.payload?.clientId || 'sidepanel';
    void enqueueHeartbeat(key, message.payload).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message?.type === 'ROUTE_TO_ACTIVE_TAB') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const activeTab = tabs[0];
      if (!activeTab?.id) {
        sendResponse({ ok: false, error: 'No active tab available.' });
        return;
      }

      chrome.tabs.sendMessage(activeTab.id, message.payload, (response) => {
        const err = chrome.runtime.lastError;
        if (err) {
          sendResponse({ ok: false, error: err.message });
          return;
        }
        sendResponse(response);
      });
    });
    return true; // Keep async message channel open
  }

  return false;
});
