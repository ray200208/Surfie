import { sendToActiveTab, sendToTab, type ReplayStepResult } from '../../shared/messages';
import { deleteWorkflowRecipe, saveAllWorkflowRecipes, saveWorkflowRecipe } from '../../shared/storage';
import type { DailyBriefingData, PageSnapshot, WorkflowRecipe, WorkflowStep } from '../../shared/types';

export type StepStatus = 'pending' | 'running' | 'awaiting' | 'completed' | 'failed' | 'skipped';

const HIGH_STAKES = /(submit|send\b|hand\s*in|turn\s*in|resubmit|place\s*order|checkout|pay\b|pay\s*now|buy\s*now|confirm\s*order|purchase|book\s*now|finali[sz]e|authorize|grant\s+access|allow\s+access|delete\s+account|remove\s+account|transfer|subscribe|upgrade|download)/i;
const SENSITIVE = /(password|passwd|pwd|otp|cvv|cvc|pin\b|card.?number)/i;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Click steps that likely submit a form / place an order. */
export function isHighStakesStep(step: WorkflowStep): boolean {
  if (step.action !== 'click') return false;
  const text = `${step.label ?? ''} ${step.selector}`;
  return HIGH_STAKES.test(text) || /type=["']?submit/i.test(step.selector);
}

/** Password / OTP / card fields are never replayed. */
export function isSensitiveStep(step: WorkflowStep): boolean {
  return step.action === 'fill' && SENSITIVE.test(`${step.label ?? ''} ${step.selector}`);
}

/** Random 500–800ms pause to mimic a human. */
export function humanDelay(): Promise<void> {
  return sleep(500 + Math.random() * 300);
}

export function buildRecipe(name: string, steps: WorkflowStep[], startUrl?: string): WorkflowRecipe {
  const rawStart = startUrl ?? steps.find((s) => s.url)?.url;
  const start = rawStart ? normalizeUrl(rawStart) : undefined;
  let urlPattern = '*://*/*';
  try {
    const first = start;
    if (first) urlPattern = `*://${new URL(first).hostname}/*`;
  } catch {
    /* keep default */
  }
  return {
    id: `wf-${Date.now()}`,
    name,
    urlPattern,
    startUrl: start,
    createdAt: Date.now(),
    steps: steps
      .filter((s) => !isSensitiveStep(s))
      .map((s) => ({ ...s, url: s.url ? normalizeUrl(s.url) : undefined })),
  };
}

export const persistRecipe = (recipe: WorkflowRecipe) => saveWorkflowRecipe(recipe);
export const removeRecipe = (id: string) => deleteWorkflowRecipe(id);
export const saveWorkflowOrder = (workflows: WorkflowRecipe[]) => saveAllWorkflowRecipes(workflows);

// ==================== Cross-tab recording buffer ====================
// Keep key in sync with src/content/index.ts
export const REC_KEY = 'pandapilot_rec_buffer_v1';
export interface RecBuffer {
  active: boolean;
  steps: WorkflowStep[];
  rev: number;
  startUrl?: string;
}
const EMPTY_BUFFER: RecBuffer = { active: false, steps: [], rev: 0 };

export async function getRecBuffer(): Promise<RecBuffer> {
  const r = await chrome.storage.local.get(REC_KEY);
  return (r[REC_KEY] as RecBuffer | undefined) ?? EMPTY_BUFFER;
}

/** Start/stop recording in every tab. Returns the buffer as it was before the change. */
export async function setRecActive(active: boolean, startUrl?: string): Promise<RecBuffer> {
  const cur = await getRecBuffer();
  const next: RecBuffer = { active, steps: [], rev: cur.rev + 1, startUrl: active ? startUrl : undefined };
  await chrome.storage.local.set({ [REC_KEY]: next });
  return cur;
}

export function watchRecBuffer(cb: (b: RecBuffer) => void): () => void {
  const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === 'local' && changes[REC_KEY]) cb((changes[REC_KEY].newValue as RecBuffer) ?? EMPTY_BUFFER);
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

// ==================== Navigation-aware replay ====================
const KEEP_PARAMS = ['q', 'v', 'search_query', 'list', 'id'];

/** Shorten noisy URLs (e.g. Google `/webhp?hl=...&zx=...` -> `https://www.google.com/`). */
export function normalizeUrl(url?: string): string {
  if (!url) return '';
  try {
    const u = new URL(url);
    let pathname = u.pathname;
    if (/(^|\.)google\./i.test(u.hostname) && pathname === '/webhp') {
      pathname = '/';
    }
    const kept = new URLSearchParams();
    for (const key of KEEP_PARAMS) {
      const val = u.searchParams.get(key);
      if (val) kept.set(key, val);
    }
    const qs = kept.toString();
    return `${u.origin}${pathname}${qs ? `?${qs}` : ''}`;
  } catch {
    return url;
  }
}

/** Page identity: normalized URL without trailing slash. */
export const pageKey = (url?: string) => {
  const norm = normalizeUrl(url);
  if (!norm) return '';
  try {
    const u = new URL(norm);
    return `${u.origin}${u.pathname}`.replace(/\/$/, '') + u.search;
  } catch {
    return '';
  }
};

export async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

/** Resolve on the next tab update/activation event, or after `ms` as a safety net. */
function nextTabEvent(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      chrome.tabs.onUpdated.removeListener(done);
      chrome.tabs.onActivated.removeListener(done);
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(done, ms);
    chrome.tabs.onUpdated.addListener(done);
    chrome.tabs.onActivated.addListener(done);
  });
}

/** Event-driven wait until the active tab finished loading. */
async function waitForActiveTabLoaded(timeoutMs = 15000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const tab = await getActiveTab();
    if (tab && tab.status === 'complete') return;
    await nextTabEvent(500);
  }
}

/** Flexible page match for mid-workflow steps (allows SPA sub-routes like /messaging vs /messaging/thread/<id>). */
function pageMatchesStep(currentUrl?: string, stepUrl?: string): boolean {
  if (!stepUrl) return true;
  if (pageKey(currentUrl) === pageKey(stepUrl)) return true;
  try {
    const cur = new URL(currentUrl ?? '');
    const want = new URL(stepUrl);
    if (cur.origin !== want.origin) return false;
    const curSeg = cur.pathname.split('/').filter(Boolean)[0];
    const wantSeg = want.pathname.split('/').filter(Boolean)[0];
    return Boolean(curSeg && curSeg === wantSeg && !want.searchParams.get('q') && !want.searchParams.get('v'));
  } catch {
    return false;
  }
}

/** Retry chrome.tabs.update briefly if Chrome throws "Tabs cannot be edited right now (user may be dragging a tab)". */
async function safeUpdateTab(tabId: number, props: chrome.tabs.UpdateProperties): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await chrome.tabs.update(tabId, props);
      return;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/cannot be edited right now/i.test(msg) || attempt === 4) throw err;
      await sleep(350);
    }
  }
}

/**
 * Make sure `targetTabId` (or the active tab if omitted) is on the page where `step` was recorded.
 * Locking onto `targetTabId` lets the user switch tabs freely while replay keeps running.
 */
export async function ensureStepPage(
  step: WorkflowStep,
  isAborted: () => boolean,
  targetTabId?: number
): Promise<number | undefined> {
  if (!step.url) return targetTabId;
  const end = Date.now() + 4000;
  while (Date.now() < end) {
    if (isAborted()) return targetTabId;
    const tab = targetTabId !== undefined ? await chrome.tabs.get(targetTabId).catch(() => undefined) : await getActiveTab();
    if (tab && pageMatchesStep(tab.url, step.url)) {
      if (tab.id !== undefined) await waitForTabLoaded(tab.id);
      return tab.id;
    }
    await nextTabEvent(300);
  }

  const tabs = await chrome.tabs.query({ currentWindow: true });
  const match = tabs.find((t) => pageMatchesStep(t.url, step.url));
  if (match?.id) {
    if (targetTabId === undefined) await safeUpdateTab(match.id, { active: true });
    await waitForTabLoaded(match.id);
    return match.id;
  }

  const cur = targetTabId !== undefined ? await chrome.tabs.get(targetTabId).catch(() => undefined) : await getActiveTab();
  if (cur?.id) {
    await safeUpdateTab(cur.id, { url: step.url });
    await nextTabEvent(500);
    await waitForTabLoaded(cur.id);
    return cur.id;
  }
  throw new Error(`Expected page ${step.url} but the browser is on ${cur?.url ?? 'an unknown page'}`);
}

/** Attach chrome.debugger to set a local file path on `<input type="file">`, detaching cleanly in `finally`. */
export async function uploadFileViaDebugger(
  tabId: number,
  selector: string,
  filePath: string
): Promise<void> {
  if (!chrome.debugger?.attach) {
    throw new Error('chrome.debugger API unavailable. Ensure "debugger" permission is enabled and reload the extension.');
  }
  const target: chrome.debugger.Debuggee = { tabId };
  let attached = false;
  try {
    await chrome.debugger.attach(target, '1.3');
    attached = true;
    let lastErr: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const doc = (await chrome.debugger.sendCommand(target, 'DOM.getDocument', { depth: -1, pierce: true })) as {
          root?: { nodeId?: number };
        };
        if (!doc?.root?.nodeId) {
          throw new Error('Failed to retrieve DOM document root via chrome.debugger.');
        }
        const found = (await chrome.debugger.sendCommand(target, 'DOM.querySelector', {
          nodeId: doc.root.nodeId,
          selector,
        })) as { nodeId?: number };
        if (!found?.nodeId) {
          throw new Error(`File input not found for selector "${selector}".`);
        }
        await chrome.debugger.sendCommand(target, 'DOM.setFileInputFiles', {
          nodeId: found.nodeId,
          files: [filePath],
        });
        return;
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        if (attempt < 2 && /Could not find node with given id|not found/i.test(msg)) {
          await sleep(400);
          continue;
        }
        throw err;
      }
    }
    throw lastErr;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`File upload failed: ${msg}`);
  } finally {
    if (attached) {
      try {
        await chrome.debugger.detach(target);
      } catch {
        /* tab may have navigated or closed */
      }
    }
  }
}

export type MessagingAppId =
  | 'gmail'
  | 'linkedin'
  | 'whatsapp'
  | 'telegram'
  | 'teams'
  | 'gchat'
  | 'snapchat'
  | 'discord'
  | 'slack'
  | 'instagram';

export interface MessagingAppConfig {
  id: MessagingAppId;
  label: string;
  url: string;
  needsSubject?: boolean;
}

export const MESSAGING_APPS: MessagingAppConfig[] = [
  { id: 'gmail', label: 'Gmail', url: 'https://mail.google.com/mail/u/0/#inbox', needsSubject: true },
  { id: 'whatsapp', label: 'WhatsApp Web', url: 'https://web.whatsapp.com/' },
  { id: 'linkedin', label: 'LinkedIn', url: 'https://www.linkedin.com/messaging/' },
  { id: 'gchat', label: 'Google Chat', url: 'https://chat.google.com/' },
  { id: 'discord', label: 'Discord', url: 'https://discord.com/channels/@me' },
  { id: 'snapchat', label: 'Snapchat Web', url: 'https://web.snapchat.com/' },
  { id: 'telegram', label: 'Telegram Web', url: 'https://web.telegram.org/a/' },
  { id: 'teams', label: 'Microsoft Teams', url: 'https://teams.microsoft.com/' },
  { id: 'slack', label: 'Slack', url: 'https://app.slack.com/client' },
  { id: 'instagram', label: 'Instagram DMs', url: 'https://www.instagram.com/direct/inbox/' },
];

/** Switch to an already-open tab for the app, or navigate the active tab to its URL. */
export async function openOrSwitchToApp(appUrl: string): Promise<void> {
  const want = new URL(appUrl);
  const tabs = await chrome.tabs.query({ currentWindow: true });
  const existing = tabs.find((t) => {
    try {
      return new URL(t.url ?? '').origin === want.origin;
    } catch {
      return false;
    }
  });
  if (existing?.id) {
    await chrome.tabs.update(existing.id, { active: true });
    let curPath = '';
    try {
      curPath = new URL(existing.url ?? '').pathname;
    } catch {
      curPath = '';
    }
    const wantPath = want.pathname.replace(/\/$/, '');
    if (wantPath && !curPath.startsWith(wantPath)) {
      await chrome.tabs.update(existing.id, { url: appUrl });
      await nextTabEvent(600);
    }
    await waitForActiveTabLoaded();
    return;
  }
  const active = await getActiveTab();
  if (active?.id) {
    await chrome.tabs.update(active.id, { url: appUrl });
  } else {
    await chrome.tabs.create({ url: appUrl });
  }
  await nextTabEvent(600);
  await waitForActiveTabLoaded();
}

/** Build semantic, 0-token steps for sending a message (with optional file attachment) on any supported app. */
export function buildUniversalMessageSteps(
  appId: MessagingAppId,
  recipient: string,
  message: string,
  subject = '',
  filePath = ''
): WorkflowStep[] {
  const r = recipient.trim();
  const m = message.trim();
  const s = subject.trim();
  const f = filePath.trim();
  const uploadStep: WorkflowStep | null = f
    ? { action: 'upload', selector: 'input[type="file"]', filePath: f, value: f, label: 'Attach file' }
    : null;

  if (appId === 'gmail') {
    const steps: WorkflowStep[] = [
      { action: 'click', selector: '[gh="cm"]', targetText: 'Compose', label: 'Compose' },
      { action: 'fill', selector: 'input[aria-label*="To"], input[peoplekit-id]', value: r, label: 'To recipients' },
    ];
    if (s) {
      steps.push({ action: 'fill', selector: 'input[name="subjectbox"]', value: s, label: 'Subject' });
    }
    if (m) {
      steps.push({ action: 'fill', selector: 'div[aria-label="Message Body"][contenteditable="true"]', value: m, label: 'Message Body' });
    }
    if (uploadStep) steps.push(uploadStep);
    steps.push({ action: 'click', selector: 'div[aria-label*="Send"][role="button"]', label: 'Send' });
    return steps;
  }

  if (appId === 'whatsapp') {
    const steps: WorkflowStep[] = [
      { action: 'fill', selector: 'div[role="textbox"][aria-label*="Search"], div[contenteditable="true"][data-tab="3"]', value: r, label: 'Search chat' },
      { action: 'click', selector: '', targetText: r, label: r },
    ];
    if (m) steps.push({ action: 'fill', selector: 'footer div[role="textbox"][contenteditable="true"]', value: m, label: 'Type a message' });
    if (uploadStep) steps.push(uploadStep);
    steps.push({ action: 'click', selector: 'button[aria-label="Send"], span[data-icon="send"]', label: 'Send' });
    return steps;
  }

  if (appId === 'telegram') {
    const steps: WorkflowStep[] = [
      { action: 'fill', selector: 'input#telegram-search-input, input[placeholder*="Search"]', value: r, label: 'Search' },
      { action: 'click', selector: '', targetText: r, label: r },
    ];
    if (m) steps.push({ action: 'fill', selector: '#editable-message-text, div[contenteditable="true"][role="textbox"]', value: m, label: 'Message' });
    if (uploadStep) steps.push(uploadStep);
    steps.push({ action: 'click', selector: 'button[aria-label*="Send"], button.send', label: 'Send' });
    return steps;
  }

  // Universal generic chat pipeline (LinkedIn, Google Chat, Discord, Snapchat, Teams, Slack, Instagram):
  const sendWithEnter = appId === 'discord' || appId === 'snapchat';
  const steps: WorkflowStep[] = [{ action: 'click', selector: '', targetText: r, label: r }];
  if (m) {
    steps.push({ action: 'fill', selector: 'div[role="textbox"][contenteditable="true"], [contenteditable="true"], textarea', value: m, label: 'Message' });
  }
  if (uploadStep) steps.push(uploadStep);
  steps.push(
    sendWithEnter
      ? { action: 'keypress', selector: 'div[role="textbox"][contenteditable="true"], [contenteditable="true"], textarea', value: 'Enter', label: 'Send (Enter)' }
      : { action: 'click', selector: 'button[type="submit"], button[aria-label*="Send"], div[role="button"][aria-label*="Send"]', label: 'Send' }
  );
  return steps;
}

/** Event-driven wait until a specific tab finishes loading. */
export async function waitForTabLoaded(tabId: number, timeoutMs = 15000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab && tab.status === 'complete') return;
    } catch {
      return;
    }
    await nextTabEvent(500);
  }
}

export type ExecutionMode = 'background' | 'current';

/**
 * Open the app either in a background multitasking window (leaving the user's current tab untouched)
 * or in the current tab (optionally capturing a PageSnapshot first so we can restore scroll, video
 * timestamp, and typed drafts afterward).
 */
export async function openAppForExecution(
  appUrl: string,
  mode: ExecutionMode,
  captureForRestore: boolean
): Promise<{ tabId: number; snapshot: PageSnapshot | null }> {
  if (mode === 'background') {
    const win = await chrome.windows.create({
      url: appUrl,
      focused: false,
      width: 1120,
      height: 820,
    });
    const tabId = win?.tabs?.[0]?.id;
    if (!tabId) throw new Error('Failed to open background window for multitasking.');
    await nextTabEvent(600);
    await waitForTabLoaded(tabId);
    return { tabId, snapshot: null };
  }

  const active = await getActiveTab();
  if (!active?.id) throw new Error('No active browser tab found.');
  let snapshot: PageSnapshot | null = null;
  if (captureForRestore && active.url && !active.url.startsWith('chrome://')) {
    try {
      snapshot = await sendToTab(active.id, { type: 'CAPTURE_SNAPSHOT' });
    } catch {
      snapshot = { url: active.url, scrollX: 0, scrollY: 0, videos: [], inputs: [] };
    }
  }
  await chrome.tabs.update(active.id, { url: appUrl });
  await nextTabEvent(600);
  await waitForTabLoaded(active.id);
  return { tabId: active.id, snapshot };
}

/** Navigate `tabId` back to `snapshot.url` and restore scroll position, video timestamp, and typed drafts. */
export async function restoreTabSnapshot(tabId: number, snapshot: PageSnapshot): Promise<void> {
  await chrome.tabs.update(tabId, { url: snapshot.url, active: true });
  await nextTabEvent(600);
  await waitForTabLoaded(tabId);
  const end = Date.now() + 8000;
  while (Date.now() < end) {
    try {
      await sendToTab(tabId, { type: 'RESTORE_SNAPSHOT', payload: { snapshot } });
      return;
    } catch {
      await nextTabEvent(400);
    }
  }
}

export async function focusTabWindow(tabId: number): Promise<void> {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab.windowId !== undefined) {
      await chrome.windows.update(tab.windowId, { focused: true });
    }
    await chrome.tabs.update(tabId, { active: true });
  } catch {
    /* ignore if tab/window closed */
  }
}

/** Send REPLAY_STEP to a specific tabId (supports background multitasking + file uploads). */
export async function sendStepToTab(
  tabId: number,
  step: WorkflowStep,
  confirmed: boolean,
  isAborted: () => boolean,
  timeoutMs = 12000,
  expectedLabel?: string
): Promise<ReplayStepResult> {
  const end = Date.now() + timeoutMs;
  let lastErr = 'Timed out';
  while (Date.now() < end && !isAborted()) {
    try {
      await waitForTabLoaded(tabId, 8000);
      const res = await sendToTab(tabId, {
        type: 'REPLAY_STEP',
        payload: { step, confirmed, expectedLabel },
      });
      if (step.action === 'upload' && res.ok) {
        const filePath = (step.filePath ?? step.value ?? '').trim();
        if (!filePath) {
          return { ok: false, status: 'not_found', error: 'No local file path provided for upload step.' };
        }
        const targetSelector = res.resolvedSelector || step.selector;
        await uploadFileViaDebugger(tabId, targetSelector, filePath);
      }
      return res;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
      if (step.action === 'upload' && lastErr.startsWith('File upload failed:')) {
        return { ok: false, status: 'not_found', error: lastErr };
      }
    }
    await nextTabEvent(400);
  }
  return { ok: false, status: 'not_found', error: lastErr };
}

/**
 * Open one unfocused background window, read Today's Schedule (Google Calendar),
 * Weather Today (Google), and Assignment Deadlines (Google Classroom), then close it.
 */
export async function runDailyBriefing(
  onProgress?: (msg: string, stepIdx?: number) => void
): Promise<DailyBriefingData> {
  const win = await chrome.windows.create({
    url: 'https://www.google.com/search?q=weather',
    focused: false,
    width: 1120,
    height: 820,
  });
  const tabId = win?.tabs?.[0]?.id;
  const winId = win?.id;
  if (!tabId) throw new Error('Could not open background window for Daily Briefing.');

  const scrapeUrl = async (
    url: string,
    source: 'calendar' | 'weather' | 'classroom',
    label: string,
    stepIdx: number
  ): Promise<string[]> => {
    onProgress?.(`Checking ${label}…`, stepIdx);
    await chrome.tabs.update(tabId, { url });
    await nextTabEvent(600);
    await waitForTabLoaded(tabId, 12000);
    await sleep(1600); // let SPA / Calendar / Classroom hydrate
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const res = await sendToTab(tabId, { type: 'SCRAPE_BRIEFING', payload: { source } });
        if (res.items.length > 0 || attempt === 3) return res.items;
      } catch {
        /* content script still loading */
      }
      await sleep(700);
    }
    return [];
  };

  try {
    const weatherItems = await scrapeUrl('https://www.google.com/search?q=weather', 'weather', 'Weather', 0);
    const scheduleItems = await scrapeUrl('https://calendar.google.com/calendar/u/0/r/day', 'calendar', "Today's Schedule", 1);
    const assignedItems = await scrapeUrl('https://classroom.google.com/u/0/a/not-turned-in/all', 'classroom', 'Assignment Deadlines', 2);
    const missingItems = await scrapeUrl('https://classroom.google.com/u/0/a/missing/all', 'classroom', 'Missing Assignments', 2);
    const deadlineItems = [
      ...missingItems.map((m) => `[MISSING] ${m}`),
      ...assignedItems,
    ];

    return {
      schedule: scheduleItems,
      weather: weatherItems.length ? weatherItems.join('\n') : 'Unavailable (check Google Weather)',
      deadlines: deadlineItems,
      capturedAt: Date.now(),
    };
  } finally {
    if (winId !== undefined) {
      chrome.windows.remove(winId).catch(() => { /* already closed */ });
    }
  }
}

/** Send REPLAY_STEP; only retries when the content script isn't reachable yet (page still loading). */
export async function sendStepWithRetry(
  step: WorkflowStep,
  confirmed: boolean,
  isAborted: () => boolean,
  timeoutMs = 10000,
  expectedLabel?: string
): Promise<ReplayStepResult> {
  const end = Date.now() + timeoutMs;
  let lastErr = 'Timed out';
  while (Date.now() < end && !isAborted()) {
    try {
      await waitForActiveTabLoaded(8000);
      const res = await sendToActiveTab({
        type: 'REPLAY_STEP',
        payload: { step, confirmed, expectedLabel },
      });
      if (step.action === 'upload' && res.ok) {
        const filePath = (step.filePath ?? step.value ?? '').trim();
        if (!filePath) {
          return { ok: false, status: 'not_found', error: 'No local file path provided for upload step.' };
        }
        const tab = await getActiveTab();
        if (!tab?.id) {
          return { ok: false, status: 'not_found', error: 'No active tab available for file upload.' };
        }
        const targetSelector = res.resolvedSelector || step.selector;
        await uploadFileViaDebugger(tab.id, targetSelector, filePath);
      }
      return res;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
      if (step.action === 'upload' && lastErr.startsWith('File upload failed:')) {
        return { ok: false, status: 'not_found', error: lastErr };
      }
    }
    await nextTabEvent(400);
  }
  return { ok: false, status: 'not_found', error: lastErr };
}
