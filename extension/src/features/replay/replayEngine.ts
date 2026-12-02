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

/** Normalized lowercase hostname from URL, or '' if invalid. */
export function hostnameOf(url?: string): string {
  if (!url) return '';
  try {
    return new URL(url).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return '';
  }
}

/** Resolve the best starting URL for a saved or recorded workflow. */
export function deriveStartingUrl(
  workflow?: WorkflowRecipe,
  recordedStart?: string,
  firstStepUrl?: string
): string | undefined {
  const direct = (recordedStart || workflow?.startUrl || firstStepUrl || '').trim();
  if (direct) return direct;
  const pattern = workflow?.urlPattern?.trim() ?? '';
  const m = pattern.match(/^\*:\/\/([^/*]+)\/?/i);
  if (m && m[1] && m[1] !== '*') {
    return `https://${m[1]}/`;
  }
  return undefined;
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
 * Wait until `tabId` finishes loading (`status === 'complete'`) on `expectedHost` after opening or
 * navigating to a starting URL. Avoids resolving prematurely on an unrelated prior page's `complete`.
 */
async function waitForTabNavigationComplete(
  tabId: number,
  expectedHost: string,
  isAborted: () => boolean,
  timeoutMs = 15000
): Promise<void> {
  if (isAborted()) return;

  await new Promise<void>((resolve) => {
    let settled = false;
    let sawLoading = false;

    const cleanup = () => {
      if (settled) return;
      settled = true;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      clearTimeout(timeoutTimer);
      clearInterval(pollTimer);
      resolve();
    };

    const matchesHost = (url?: string) => !expectedHost || hostnameOf(url) === expectedHost;

    const onUpdated = (
      updatedId: number,
      changeInfo: { status?: string },
      tab: chrome.tabs.Tab
    ) => {
      if (updatedId !== tabId) return;
      if (isAborted()) {
        cleanup();
        return;
      }
      if (changeInfo.status === 'loading') {
        sawLoading = true;
        return;
      }
      if (changeInfo.status === 'complete' && (matchesHost(tab?.url) || sawLoading)) {
        cleanup();
      }
    };

    const checkTab = async () => {
      if (settled) return;
      if (isAborted()) {
        cleanup();
        return;
      }
      try {
        const tab = await chrome.tabs.get(tabId);
        if (tab?.status === 'loading') {
          sawLoading = true;
          return;
        }
        if (tab?.status === 'complete' && matchesHost(tab.url)) {
          cleanup();
        }
      } catch {
        cleanup();
      }
    };

    chrome.tabs.onUpdated.addListener(onUpdated);
    const timeoutTimer = setTimeout(cleanup, timeoutMs);
    const pollTimer = setInterval(() => {
      void checkTab();
    }, 300);

    // Give chrome.tabs.update / tabs.create a brief moment to flip into loading before initial check
    setTimeout(() => {
      void checkTab();
    }, 250);
  });
}

/**
 * Ensure a browser tab is open on `startingUrl` and fully loaded before Step 1 executes.
 * If the active tab is already on the same hostname, reuses it; otherwise activates a matching
 * open tab or opens `startingUrl` (replacing a blank tab or creating a new active tab).
 */
export async function ensureStartingTab(
  startingUrl: string,
  isAborted: () => boolean,
  onStatus?: (msg: string) => void
): Promise<number | undefined> {
  if (!/^https?:\/\//i.test(startingUrl)) {
    return (await getActiveTab())?.id;
  }

  const targetHost = hostnameOf(startingUrl);
  const active = await getActiveTab();
  const activeHost = hostnameOf(active?.url);

  if (active?.id !== undefined && targetHost && activeHost === targetHost) {
    if (pageKey(active.url) === pageKey(startingUrl) || pageMatchesStep(active.url, startingUrl)) {
      await waitForTabLoaded(active.id, 15000);
      return active.id;
    }
    onStatus?.(`Opening ${targetHost}…`);
    await safeUpdateTab(active.id, { url: startingUrl });
    await waitForTabNavigationComplete(active.id, targetHost, isAborted, 15000);
    if (!isAborted()) {
      await sleep(350);
    }
    return active.id;
  }

  const tabs = await chrome.tabs.query({ currentWindow: true });
  const exactMatch = tabs.find((t) => t.id !== undefined && pageKey(t.url) === pageKey(startingUrl));
  if (exactMatch?.id !== undefined) {
    await safeUpdateTab(exactMatch.id, { active: true });
    await waitForTabLoaded(exactMatch.id, 15000);
    return exactMatch.id;
  }

  const isBlankTab =
    active?.id !== undefined &&
    (!active.url || /^(chrome:\/\/newtab|edge:\/\/newtab|about:blank)/i.test(active.url));

  onStatus?.(`Opening ${targetHost || startingUrl}…`);
  let targetTabId: number | undefined;
  if (isBlankTab && active?.id !== undefined) {
    await safeUpdateTab(active.id, { url: startingUrl, active: true });
    targetTabId = active.id;
  } else {
    const created = await chrome.tabs.create({ url: startingUrl, active: true });
    targetTabId = created.id;
  }

  if (targetTabId !== undefined && !isAborted()) {
    await waitForTabNavigationComplete(targetTabId, targetHost, isAborted, 15000);
    if (!isAborted()) {
      await sleep(350);
    }
  }
  return targetTabId;
}

/**
 * Make sure `targetTabId` (or the active tab if omitted) is on the page where `step` was recorded.
 * Locking onto `targetTabId` lets the user switch tabs freely while replay keeps running.
 */
export async function ensureStepPage(
  step: WorkflowStep,
  isAborted: () => boolean,
  targetTabId?: number,
  preventAssignmentUrlOverwrite = false
): Promise<number | undefined> {
  if (!step.url) return targetTabId;
  const isClassroomDetailsStep = /classroom\.google\.com\/.*\/a\/[^/]+\/details/i.test(step.url);
  const waitMs = isClassroomDetailsStep ? 8000 : 4000;
  const startMs = Date.now();
  const end = startMs + waitMs;
  let triedViewInstructions = false;

  while (Date.now() < end) {
    if (isAborted()) return targetTabId;
    const tab = targetTabId !== undefined ? await chrome.tabs.get(targetTabId).catch(() => undefined) : await getActiveTab();
    const bothClassroomDetails =
      Boolean(tab?.url && /classroom\.google\.com\/.*\/a\/[^/]+\/details/i.test(tab.url)) &&
      isClassroomDetailsStep;
    if (tab && (pageMatchesStep(tab.url, step.url) || bothClassroomDetails)) {
      if (tab.id !== undefined) await waitForTabLoaded(tab.id);
      return tab.id;
    }

    // If user clicked an assignment on Classroom Classwork, it may expand an accordion
    // showing a "View instructions" link instead of immediately navigating to `/details`.
    if (
      isClassroomDetailsStep &&
      !triedViewInstructions &&
      Date.now() - startMs >= 1500 &&
      tab?.id !== undefined &&
      tab.url &&
      /classroom\.google\.com\/.*\/(w|c)\//i.test(tab.url) &&
      !/\/details/i.test(tab.url)
    ) {
      triedViewInstructions = true;
      try {
        const res = await sendToTab(tab.id, {
          type: 'REPLAY_STEP',
          payload: {
            step: {
              action: 'click',
              selector: '',
              targetText: 'View instructions',
              label: 'View instructions',
              target: { tag: 'a', text: 'View instructions' },
            },
            confirmed: false,
          },
        });
        if (res.ok && res.clickPoint) {
          await trustedClickViaDebugger(tab.id, res.clickPoint.x, res.clickPoint.y, res.clickPoint.frameUrl);
        }
      } catch {
        /* ignore if View instructions isn't present */
      }
    }

    await nextTabEvent(300);
  }

  if (preventAssignmentUrlOverwrite && isClassroomDetailsStep) {
    throw new Error(
      'Could not open the selected assignment details page. Check that the assignment name matches what is visible on Classroom.'
    );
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

/** Normalize a local file path or `file://` URL (stripping quotes and decoding URI components). */
export function normalizeUploadPath(raw: string): string {
  let clean = raw.trim().replace(/^["']+|["']+$/g, '');
  if (/^file:\/\//i.test(clean)) {
    try {
      const u = new URL(clean);
      let p = decodeURIComponent(u.pathname);
      // Windows file:///C:/Users/... -> C:\Users\...
      if (/^\/[A-Za-z]:\//.test(p)) {
        p = p.slice(1).replace(/\//g, '\\');
      }
      clean = p;
    } catch {
      clean = clean.replace(/^file:\/\/\/?/i, '');
    }
  }
  return clean;
}

function collectDocRoots(node: Record<string, unknown> | undefined, out: number[] = []): number[] {
  if (!node || typeof node !== 'object') return out;
  if (typeof node.nodeId === 'number' && (node.nodeType === 9 || node.nodeType === 11)) out.push(node.nodeId);
  if (node.contentDocument && typeof node.contentDocument === 'object') {
    collectDocRoots(node.contentDocument as Record<string, unknown>, out);
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectDocRoots(child as Record<string, unknown>, out);
  }
  if (Array.isArray(node.shadowRoots)) {
    for (const sr of node.shadowRoots) collectDocRoots(sr as Record<string, unknown>, out);
  }
  return out;
}

/** Helper: attach to a single Debuggee (tabId or OOPIF targetId), find `<input type="file">`, and set files. */
async function trySetFileOnTarget(
  target: chrome.debugger.Debuggee,
  selector: string,
  filePath: string
): Promise<boolean> {
  let attached = false;
  try {
    await chrome.debugger.attach(target, '1.3');
    attached = true;
    const doc = (await chrome.debugger.sendCommand(target, 'DOM.getDocument', { depth: -1, pierce: true })) as {
      root?: Record<string, unknown>;
    };
    const docRoots = collectDocRoots(doc?.root);
    for (const sel of [selector, 'input[type="file"]']) {
      if (!sel) continue;
      for (const rootId of docRoots) {
        try {
          const found = (await chrome.debugger.sendCommand(target, 'DOM.querySelector', {
            nodeId: rootId,
            selector: sel,
          })) as { nodeId?: number };
          if (found?.nodeId) {
            await chrome.debugger.sendCommand(target, 'DOM.setFileInputFiles', {
              nodeId: found.nodeId,
              files: [filePath],
            });
            // Ensure React/Closure listeners see the file selection immediately
            try {
              const resolved = (await chrome.debugger.sendCommand(target, 'DOM.resolveNode', {
                nodeId: found.nodeId,
              })) as { object?: { objectId?: string } };
              if (resolved?.object?.objectId) {
                await chrome.debugger.sendCommand(target, 'Runtime.callFunctionOn', {
                  objectId: resolved.object.objectId,
                  functionDeclaration: `function() {
                    this.dispatchEvent(new Event('input', { bubbles: true }));
                    this.dispatchEvent(new Event('change', { bubbles: true }));
                  }`,
                });
              }
            } catch {
              /* DOM.setFileInputFiles already fires native change on most browsers */
            }
            return true;
          }
        } catch {
          /* try next root/selector */
        }
      }
    }
    return false;
  } finally {
    if (attached) {
      try {
        await chrome.debugger.detach(target);
      } catch {
        /* ignore */
      }
    }
  }
}

async function clickPointOnAttachedTarget(
  target: chrome.debugger.Debuggee,
  x: number,
  y: number
): Promise<void> {
  await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x,
    y,
    button: 'none',
  });
  await sleep(30);
  await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x,
    y,
    button: 'left',
    clickCount: 1,
  });
  await sleep(35);
  await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x,
    y,
    button: 'left',
    clickCount: 1,
  });
}

/**
 * Fallback for Google Drive Picker / modern SPA uploaders that create `<input type="file">`
 * dynamically in memory or open a native chooser via JS on `Browse` click:
 * Arms `Page.setInterceptFileChooserDialog`, switches to `Upload` tab if needed, clicks `Browse`,
 * and supplies `filePath` directly to `Page.fileChooserOpened`.
 */
async function tryInterceptFileChooserOnTarget(
  target: chrome.debugger.Debuggee,
  filePath: string
): Promise<boolean> {
  const probeExpression = `(() => {
    const collectDocs = (doc, offsetX, offsetY, out = []) => {
      out.push({ doc, offsetX, offsetY });
      const iframes = doc.querySelectorAll('iframe');
      for (const fr of iframes) {
        try {
          if (fr.contentDocument) {
            const r = fr.getBoundingClientRect();
            collectDocs(fr.contentDocument, offsetX + r.left, offsetY + r.top, out);
          }
        } catch {}
      }
      return out;
    };
    const isVisible = (el) => {
      const s = (el.ownerDocument?.defaultView || window).getComputedStyle(el);
      if (s.display === 'none' || s.visibility === 'hidden' || parseFloat(s.opacity || '1') === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const docs = collectDocs(document, 0, 0);
    for (const { doc, offsetX, offsetY } of docs) {
      const tabs = Array.from(doc.querySelectorAll('[role="tab"], button, div[aria-selected]'));
      for (const el of tabs) {
        if (!isVisible(el)) continue;
        const txt = (el.textContent || '').trim().toLowerCase();
        if (txt === 'upload' && el.getAttribute('aria-selected') === 'false') {
          const r = el.getBoundingClientRect();
          return { action: 'click_tab', x: Math.round(offsetX + r.left + r.width / 2), y: Math.round(offsetY + r.top + r.height / 2) };
        }
      }
    }
    for (const { doc } of docs) {
      if (doc.querySelector('input[type="file"]')) {
        return { action: 'has_input' };
      }
    }
    const browseExact = /^(browse|browse files|choose file|select files|select files from your device|upload from (your )?computer)$/i;
    for (const { doc, offsetX, offsetY } of docs) {
      const btns = Array.from(doc.querySelectorAll('button, [role="button"], a'));
      const match =
        btns.find((el) => {
          if (!isVisible(el)) return false;
          const lbl = ((el.textContent || '') + ' ' + (el.getAttribute('aria-label') || '')).replace(/\\s+/g, ' ').trim();
          return browseExact.test(lbl);
        }) ||
        btns.find((el) => {
          if (!isVisible(el)) return false;
          const lbl = ((el.textContent || '') + ' ' + (el.getAttribute('aria-label') || '')).replace(/\\s+/g, ' ').trim();
          return /\\bbrowse\\b/i.test(lbl);
        });
      if (match) {
        match.scrollIntoView({ behavior: 'auto', block: 'center' });
        const r = match.getBoundingClientRect();
        return { action: 'click_browse', x: Math.round(offsetX + r.left + r.width / 2), y: Math.round(offsetY + r.top + r.height / 2) };
      }
    }
    return null;
  })()`;

  let attached = false;
  let onEvent:
    | ((source: chrome.debugger.DebuggerSession, method: string, params?: object) => void)
    | null = null;

  try {
    await chrome.debugger.attach(target, '1.3');
    attached = true;
    await chrome.debugger.sendCommand(target, 'DOM.enable').catch(() => { /* ignore */ });
    await chrome.debugger.sendCommand(target, 'Page.enable');
    await chrome.debugger.sendCommand(target, 'Page.setInterceptFileChooserDialog', { enabled: true });

    const runProbe = async () => {
      const res = (await chrome.debugger.sendCommand(target, 'Runtime.evaluate', {
        expression: probeExpression,
        returnByValue: true,
      })) as { result?: { value?: { action?: string; x?: number; y?: number } | null } };
      return res?.result?.value ?? null;
    };

    let probe = await runProbe();
    if (probe?.action === 'click_tab' && typeof probe.x === 'number' && typeof probe.y === 'number') {
      await clickPointOnAttachedTarget(target, probe.x, probe.y);
      await sleep(650);
      probe = await runProbe();
    }

    if (probe?.action === 'has_input') {
      const doc = (await chrome.debugger.sendCommand(target, 'DOM.getDocument', { depth: -1, pierce: true })) as {
        root?: Record<string, unknown>;
      };
      for (const rootId of collectDocRoots(doc?.root)) {
        try {
          const found = (await chrome.debugger.sendCommand(target, 'DOM.querySelector', {
            nodeId: rootId,
            selector: 'input[type="file"]',
          })) as { nodeId?: number };
          if (found?.nodeId) {
            await chrome.debugger.sendCommand(target, 'DOM.setFileInputFiles', {
              nodeId: found.nodeId,
              files: [filePath],
            });
            return true;
          }
        } catch {
          /* try next root */
        }
      }
    }

    if (probe?.action === 'click_browse' && typeof probe.x === 'number' && typeof probe.y === 'number') {
      const chooserPromise = new Promise<{ backendNodeId?: number } | null>((resolve) => {
        const timer = setTimeout(() => resolve(null), 5000);
        onEvent = (source, method, params) => {
          const matchesTarget =
            (target.targetId && source.targetId === target.targetId) ||
            (target.tabId !== undefined && source.tabId === target.tabId);
          if (matchesTarget && method === 'Page.fileChooserOpened') {
            clearTimeout(timer);
            resolve((params ?? {}) as { backendNodeId?: number });
          }
        };
        chrome.debugger.onEvent.addListener(onEvent);
      });

      await clickPointOnAttachedTarget(target, probe.x, probe.y);
      const chooser = await chooserPromise;
      if (chooser && typeof chooser.backendNodeId === 'number') {
        await chrome.debugger.sendCommand(target, 'DOM.setFileInputFiles', {
          backendNodeId: chooser.backendNodeId,
          files: [filePath],
        });
        return true;
      }
    }

    return false;
  } catch {
    return false;
  } finally {
    if (onEvent) {
      chrome.debugger.onEvent.removeListener(onEvent);
    }
    if (attached) {
      try {
        await chrome.debugger.sendCommand(target, 'Page.setInterceptFileChooserDialog', { enabled: false });
      } catch {
        /* ignore */
      }
      try {
        await chrome.debugger.detach(target);
      } catch {
        /* ignore */
      }
    }
  }
}

/** Attach chrome.debugger to set a local file path or `file://` link on `<input type="file">` (including OOPIF iframes & JS Browse pickers). */
export async function uploadFileViaDebugger(
  tabId: number,
  selector: string,
  filePath: string
): Promise<void> {
  if (!chrome.debugger?.attach) {
    throw new Error('chrome.debugger API unavailable. Ensure "debugger" permission is enabled and reload the extension.');
  }

  const cleanPath = normalizeUploadPath(filePath);

  // Initial settle delay so laggy modals / Google Drive Picker iframes finish mounting before first probe
  await sleep(1500);

  let lastErr: unknown;
  for (let attempt = 0; attempt < 12; attempt++) {
    try {
      // 1. If a Google Drive Picker OOPIF iframe is open, target it FIRST so we don't hit an unrelated
      //    hidden <input type="file"> on the parent Classroom page.
      const allTargets = await chrome.debugger.getTargets();
      const pickerTargets = allTargets.filter(
        (t) =>
          t.id &&
          !t.attached &&
          /docs\.google\.com\/(picker|upload)|drive\.google\.com\/picker|picker/i.test(t.url ?? '')
      );
      for (const pt of pickerTargets) {
        try {
          const uploaded =
            (await trySetFileOnTarget({ targetId: pt.id }, selector, cleanPath)) ||
            (await tryInterceptFileChooserOnTarget({ targetId: pt.id }, cleanPath));
          if (uploaded) {
            // Wait until Google Drive Picker finishes uploading and closes its iframe (up to 25s)
            const waitEnd = Date.now() + 25000;
            while (Date.now() < waitEnd) {
              await sleep(600);
              try {
                const targets = await chrome.debugger.getTargets();
                if (!targets.some((t) => t.id === pt.id)) break;
              } catch {
                break;
              }
            }
            await sleep(1800); // let Classroom render the attachment & flip "Mark as done" -> "Hand in"
            return;
          }
        } catch {
          /* try next */
        }
      }

      // 2. Try main tab (handles Gmail, GChat, Moodle, standard portals, same-origin iframes)
      if (
        (await trySetFileOnTarget({ tabId }, selector, cleanPath)) ||
        (await tryInterceptFileChooserOnTarget({ tabId }, cleanPath))
      ) {
        await sleep(1500);
        return;
      }

      // 3. Try any other child iframe targets belonging to this tab
      const otherChildren = allTargets.filter(
        (t) => t.id && !t.attached && t.tabId === tabId && !pickerTargets.some((p) => p.id === t.id)
      );
      for (const ct of otherChildren) {
        try {
          if (
            (await trySetFileOnTarget({ targetId: ct.id }, selector, cleanPath)) ||
            (await tryInterceptFileChooserOnTarget({ targetId: ct.id }, cleanPath))
          ) {
            await sleep(2500);
            return;
          }
        } catch {
          /* try next */
        }
      }

      throw new Error(`File input not found for selector "${selector}".`);
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (attempt < 11 && /Could not find node with given id|not found/i.test(msg)) {
        await sleep(1000);
        continue;
      }
      throw new Error(`File upload failed: ${msg}`);
    }
  }
  const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
  throw new Error(`File upload failed: ${msg}`);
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

/**
 * Dispatch a real trusted mouse click with cursor movement via chrome.debugger.
 * Supports both top-level pages (e.g. Google Classroom Wiz menus) and cross-origin OOPIF iframes (e.g. Google Picker).
 */
export async function trustedClickViaDebugger(
  tabId: number,
  x: number,
  y: number,
  frameUrl?: string
): Promise<void> {
  if (!chrome.debugger?.attach) {
    throw new Error('chrome.debugger API unavailable.');
  }

  let target: chrome.debugger.Debuggee = { tabId };
  if (frameUrl) {
    try {
      const allTargets = await chrome.debugger.getTargets();
      const match = allTargets.find(
        (t) => t.id && !t.attached && (t.url === frameUrl || (t.url && frameUrl.startsWith(t.url.split('#')[0])))
      );
      if (match?.id) {
        target = { targetId: match.id };
      }
    } catch {
      /* fall back to tabId */
    }
  }

  let attached = false;
  try {
    await chrome.debugger.attach(target, '1.3');
    attached = true;

    // Smooth cursor movement into the target point so iframe/menu hover & focus states activate
    const startX = Math.max(0, x - 36);
    const startY = Math.max(0, y - 24);
    for (let step = 1; step <= 3; step++) {
      const mx = Math.round(startX + ((x - startX) * step) / 3);
      const my = Math.round(startY + ((y - startY) * step) / 3);
      await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: mx,
        y: my,
        button: 'none',
      });
      await sleep(25);
    }

    await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      clickCount: 1,
    });
    await sleep(30);
    await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      clickCount: 1,
    });
  } finally {
    if (attached) {
      try {
        await chrome.debugger.detach(target);
      } catch {
        /* ignore */
      }
    }
  }
}

/** Send REPLAY_STEP to a specific tabId (supports background multitasking + iframe uploads + trusted clicks). */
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
      if (step.action === 'upload') {
        const filePath = (step.filePath ?? step.value ?? '').trim();
        if (!filePath) {
          return { ok: false, status: 'not_found', error: 'No local file path or link provided for upload step.' };
        }
        // Try content script first only for targetText row matching, otherwise go straight to
        // chrome.debugger with `pierce: true` + OOPIF + fileChooser targeting so cross-origin iframes (Google Picker) work.
        let targetSelector = step.selector || 'input[type="file"]';
        if (step.targetText) {
          try {
            const res = await sendToTab(tabId, {
              type: 'REPLAY_STEP',
              payload: { step, confirmed, expectedLabel },
            });
            if (res.ok && res.resolvedSelector) targetSelector = res.resolvedSelector;
          } catch {
            /* iframe or loading — debugger will pierce directly */
          }
        }
        await uploadFileViaDebugger(tabId, targetSelector, filePath);
        return { ok: true, status: 'executed', matchedText: step.label || 'File uploaded' };
      }

      const res = await sendToTab(tabId, {
        type: 'REPLAY_STEP',
        payload: { step, confirmed, expectedLabel },
      });
      if (res.ok && res.clickPoint) {
        await trustedClickViaDebugger(tabId, res.clickPoint.x, res.clickPoint.y, res.clickPoint.frameUrl);
        await sleep(600); // let Classroom dropdowns / Picker modal finish opening before next step
      }
      return res;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
      if (step.action === 'upload' && /No local file path|permission/i.test(lastErr)) {
        return { ok: false, status: 'not_found', error: lastErr };
      }
    }
    await nextTabEvent(500);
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
    url: 'https://www.google.com/search?q=today+weather',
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

  const LINK_STEP_DELAY_MS = 3000; // Pause between links so each page is visible during screen recording

  try {
    const weatherItems = await scrapeUrl('https://www.google.com/search?q=today+weather', 'weather', 'Weather', 0);
    await sleep(LINK_STEP_DELAY_MS);
    const scheduleItems = await scrapeUrl('https://calendar.google.com/calendar/u/0/r/day', 'calendar', "Today's Schedule", 1);
    await sleep(LINK_STEP_DELAY_MS);
    const assignedItems = await scrapeUrl('https://classroom.google.com/u/0/a/not-turned-in/all', 'classroom', 'Assignment Deadlines', 2);
    await sleep(LINK_STEP_DELAY_MS);
    const missingItems = await scrapeUrl('https://classroom.google.com/u/0/a/missing/all', 'classroom', 'Missing Assignments', 2);
    await sleep(LINK_STEP_DELAY_MS);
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
