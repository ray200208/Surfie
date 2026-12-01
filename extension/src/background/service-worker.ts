import type { PandaMessage } from '../shared/messages';
import { DAILY_BRIEFING_ID, getVaultState } from '../shared/storage';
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
  runDailyBriefing,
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

chrome.runtime.onInstalled.addListener(() => {
  enableSidePanelOnActionClick();
});

chrome.runtime.onStartup.addListener(() => {
  enableSidePanelOnActionClick();
  getSchedules().then((list) => list.forEach((s) => { if (s.enabled) syncChromeAlarm(s); }));
});

// Ensure behavior is active immediately when the worker wakes up.
enableSidePanelOnActionClick();

/** Handle scheduled workflow alarms (background execution or user input prompt). */
chrome.alarms?.onAlarm.addListener(async (alarm) => {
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

  // Special built-in Daily Briefing recipe
  if (!isQuick && wf?.id === DAILY_BRIEFING_ID) {
    try {
      const data = await runDailyBriefing();
      const summary = [
        `Schedule: ${data.schedule.length ? data.schedule[0] : 'No events'}`,
        `Weather: ${data.weather}`,
        `Deadlines: ${data.deadlines.length ? data.deadlines[0] : 'None'}`,
      ].join(' | ');
      chrome.notifications?.create(`pp_briefing_${Date.now()}`, {
        type: 'basic',
        iconUrl: 'icons/icon48.png',
        title: 'Daily Briefing',
        message: summary,
        priority: 2,
      });
    } catch (err) {
      console.warn('[PandaPilot] Scheduled Daily Briefing failed:', err);
    }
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
 * Route messages cleanly between the Side Panel and the active tab's content script.
 */
chrome.runtime.onMessage.addListener((message: PandaMessage, _sender, sendResponse) => {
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
