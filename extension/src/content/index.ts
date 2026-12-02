import type { PandaMessage, ReplayStepResult } from '../shared/messages';
import type {
  DomainType,
  FillFieldInstruction,
  FillFieldsResult,
  PageContext,
  PageLink,
  PageSection,
  PageSnapshot,
  ParkingMediaType,
  VisibleDomElement,
  StepTarget,
  WorkflowStep,
} from '../shared/types';
import { getSensitiveFieldReason, isOtpInputMetadata } from '../features/forms/focus/fieldSafety';
import { clearHighlights, highlightElement } from './shadowOverlay';
import { originsMatch, sanitizeUntrustedTextForLlm } from '../shared/securitySanitizer';
import { HEALTH_THRESHOLDS, emitTelemetryHeartbeat } from '../shared/telemetry';
import './surfGuard';
import './focusSpotlight';
import './focusScan';
import './focusFill';
import './focusObserver';

function detectDomainType(url: string): DomainType {
  const lower = url.toLowerCase();
  if (
    lower.includes('.edu') ||
    lower.includes('lms.') ||
    lower.includes('moodle') ||
    lower.includes('classroom') ||
    lower.includes('campus')
  ) {
    return 'college';
  }
  if (
    lower.includes('amazon') ||
    lower.includes('flipkart') ||
    lower.includes('pricing') ||
    lower.includes('plans') ||
    lower.includes('shop') ||
    lower.includes('cart')
  ) {
    return 'shopping';
  }
  if (
    lower.includes('.gov') ||
    lower.includes('portal') ||
    lower.includes('apply') ||
    lower.includes('register')
  ) {
    return 'portal';
  }
  return 'general';
}

function isElementVisibleInViewport(el: Element): boolean {
  const style = window.getComputedStyle(el);
  if (
    style.display === 'none' ||
    style.visibility === 'hidden' ||
    parseFloat(style.opacity || '1') === 0
  ) {
    return false;
  }

  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;

  return (
    rect.bottom >= 0 &&
    rect.right >= 0 &&
    rect.top <= (window.innerHeight || document.documentElement.clientHeight) &&
    rect.left <= (window.innerWidth || document.documentElement.clientWidth)
  );
}

function buildSelectorForElement(el: Element, fallbackIndex = 0): string {
  if (el.id) {
    return `#${CSS.escape(el.id)}`;
  }
  const nameAttr = el.getAttribute('name');
  if (nameAttr) {
    return `${el.tagName.toLowerCase()}[name="${CSS.escape(nameAttr)}"]`;
  }
  const ariaLabel = el.getAttribute('aria-label');
  if (ariaLabel) {
    return `${el.tagName.toLowerCase()}[aria-label="${CSS.escape(ariaLabel)}"]`;
  }
  const parent = el.parentElement;
  if (parent) {
    const sameTagSiblings = Array.from(parent.children).filter(
      (child) => child.tagName === el.tagName
    );
    const idx = sameTagSiblings.indexOf(el);
    if (idx >= 0) {
      return `${el.tagName.toLowerCase()}:nth-of-type(${idx + 1})`;
    }
  }
  return `${el.tagName.toLowerCase()}:nth-of-type(${fallbackIndex + 1})`;
}

function cleanNotificationBadge(s: string): string {
  return s
    .replace(/,?\s*\d+\s+(new\s+)?notif(?:ication)?s?/gi, '')
    .replace(/,?\s*\d+\s+unread(\s+messages?)?/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function resolveLabelText(el: Element): string {
  if (el.id) {
    const label = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
    if (label?.textContent?.trim()) return cleanNotificationBadge(label.textContent.trim());
  }
  const parentLabel = el.closest('label');
  if (parentLabel?.textContent?.trim()) return cleanNotificationBadge(parentLabel.textContent.trim());

  const aria = el.getAttribute('aria-label');
  if (aria?.trim()) return cleanNotificationBadge(aria.trim());

  const placeholder = el.getAttribute('placeholder');
  if (placeholder?.trim()) return cleanNotificationBadge(placeholder.trim());

  const text = el.textContent?.trim();
  if (text) return cleanNotificationBadge(text.slice(0, 60));

  return el.getAttribute('name') || el.tagName.toLowerCase();
}

function isSensitiveField(el: Element): boolean {
  const isFormControl =
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement;
  const isEditable = el instanceof HTMLElement && el.isContentEditable;
  if (!isFormControl && !isEditable && el.getAttribute('role') !== 'textbox') {
    return false;
  }

  const type = el instanceof HTMLInputElement ? (el.type || 'text').toLowerCase() : el.tagName.toLowerCase();
  if (type === 'password') return true;
  if (
    el instanceof HTMLInputElement &&
    isOtpInputMetadata(
      el.maxLength,
      type,
      el.getAttribute('inputmode') ?? '',
      el.getAttribute('pattern') ?? ''
    )
  ) {
    return true;
  }

  let webkitTextSecurity: string | undefined;
  try {
    const style = window.getComputedStyle(el) as CSSStyleDeclaration & { webkitTextSecurity?: string };
    webkitTextSecurity = style?.webkitTextSecurity;
  } catch {
    webkitTextSecurity = undefined;
  }

  return (
    getSensitiveFieldReason({
      type,
      autocomplete: el.getAttribute('autocomplete') ?? '',
      name: el.getAttribute('name') ?? '',
      id: el.id ?? '',
      label: resolveLabelText(el),
      placeholder: el.getAttribute('placeholder') ?? '',
      ariaLabel: el.getAttribute('aria-label') ?? '',
      webkitTextSecurity,
    }) !== null
  );
}

function isFinalSubmitElement(el: Element): boolean {
  if (el instanceof HTMLButtonElement && el.type.toLowerCase() === 'submit') return true;
  if (el instanceof HTMLInputElement && el.type.toLowerCase() === 'submit') return true;
  const label = `${el.textContent ?? ''} ${el.getAttribute('value') ?? ''} ${el.getAttribute('aria-label') ?? ''}`.toLowerCase();
  return /\b(submit|send|hand in|turn in|resubmit|place order|confirm|pay now|checkout|complete|authorize|grant access|allow access|delete account|remove account|transfer|subscribe|upgrade|download)\b/.test(label);
}

function buildPageContext(): PageContext {
  const inputs = Array.from(document.querySelectorAll('input, textarea, select')).filter((el) =>
    isElementVisibleInViewport(el)
  );
  return {
    tabId: -1,
    url: window.location.href,
    title: document.title || window.location.hostname,
    inputCount: inputs.length,
    hasForm: document.querySelectorAll('form').length > 0 || inputs.length >= 2,
    detectedDomainType: detectDomainType(window.location.href),
  };
}

function extractVisibleInteractiveDom(): VisibleDomElement[] {
  const candidates = Array.from(
    document.querySelectorAll('input, textarea, select, button, a[href]')
  );
  const results: VisibleDomElement[] = [];

  for (const el of candidates) {
    if (!isElementVisibleInViewport(el)) continue;
    if (el instanceof HTMLInputElement && el.type.toLowerCase() === 'hidden') continue;

    const index = results.length;
    results.push({
      index,
      tag: el.tagName.toLowerCase(),
      type:
        el instanceof HTMLInputElement
          ? (el.type || 'text').toLowerCase()
          : el.tagName.toLowerCase(),
      selector: buildSelectorForElement(el, index),
      label: resolveLabelText(el),
      placeholder: el.getAttribute('placeholder') ?? '',
      name: el.getAttribute('name') ?? '',
      isSensitive: isSensitiveField(el),
    });

    if (results.length >= 40) break;
  }

  return results;
}

const NAV_TAG_ATTR = 'data-surfie-nav-id';
let navTagCounter = 0;
let lastContextMenuTarget: Element | null = null;

document.addEventListener(
  'contextmenu',
  (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target && !target.closest('#pandapilot-shadow-root')) {
      lastContextMenuTarget = target;
    }
  },
  true
);

function uniqueSectionSelector(el: Element): string {
  const existingTag = el.getAttribute(NAV_TAG_ATTR);
  if (existingTag) {
    const sel = `[${NAV_TAG_ATTR}="${CSS.escape(existingTag)}"]`;
    if (document.querySelectorAll(sel).length === 1) return sel;
  }
  const robust = buildRobustSelector(el);
  try {
    if (robust && document.querySelectorAll(robust).length === 1) {
      return robust;
    }
  } catch {
    // Tag element below
  }
  const navId = `nav-${navTagCounter++}`;
  el.setAttribute(NAV_TAG_ATTR, navId);
  return `[${NAV_TAG_ATTR}="${CSS.escape(navId)}"]`;
}

function captureParkingContext(): {
  url: string;
  title: string;
  selectionText: string;
  timestampSec: number | null;
  selector: string;
  mediaTypeHint: ParkingMediaType | null;
} {
  const selectionText = (window.getSelection()?.toString() ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);
  const target = lastContextMenuTarget;

  let mediaEl: HTMLMediaElement | null = null;
  if (target instanceof HTMLVideoElement || target instanceof HTMLAudioElement) {
    mediaEl = target;
  } else if (target) {
    mediaEl = target.querySelector('video, audio') ?? target.closest('video, audio');
  }
  if (!mediaEl) {
    const allMedia = Array.from(document.querySelectorAll('video, audio')).filter(
      (m): m is HTMLMediaElement => m instanceof HTMLMediaElement && isRenderedElement(m)
    );
    mediaEl = allMedia.find((m) => !m.paused && m.currentTime > 0) ?? allMedia.find((m) => m.currentTime > 0) ?? null;
  }

  const timestampSec =
    mediaEl && Number.isFinite(mediaEl.currentTime) && mediaEl.currentTime > 0
      ? Math.floor(mediaEl.currentTime)
      : null;

  let mediaTypeHint: ParkingMediaType | null = null;
  if (mediaEl instanceof HTMLVideoElement) mediaTypeHint = 'video';
  else if (mediaEl instanceof HTMLAudioElement) mediaTypeHint = 'audio';
  else if (selectionText) mediaTypeHint = 'selection';
  else if (target?.closest('a[href]')) mediaTypeHint = 'link';
  else if (target?.tagName.toLowerCase() === 'img') mediaTypeHint = 'image';

  const selectorTarget = target && isRenderedElement(target) ? target : mediaEl;
  const selector = selectorTarget ? uniqueSectionSelector(selectorTarget) : '';

  return {
    url: window.location.href,
    title: document.title || window.location.hostname,
    selectionText,
    timestampSec,
    selector,
    mediaTypeHint,
  };
}

function fillSafeFields(fields: FillFieldInstruction[]): FillFieldsResult {
  let filledCount = 0;
  let skippedSensitiveCount = 0;
  const missingSelectors: string[] = [];

  for (const item of fields) {
    let el: Element | null = null;
    try {
      el = document.querySelector(item.selector);
    } catch {
      missingSelectors.push(item.selector);
      continue;
    }

    if (!el) {
      missingSelectors.push(item.selector);
      continue;
    }

    // HARD CREDENTIAL BOUNDARY: Never auto-fill password or sensitive inputs
    if (isSensitiveField(el)) {
      skippedSensitiveCount += 1;
      continue;
    }

    if (
      el instanceof HTMLInputElement ||
      el instanceof HTMLTextAreaElement ||
      el instanceof HTMLSelectElement
    ) {
      el.focus();
      el.value = item.value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      filledCount += 1;
    }
  }

  return { filledCount, skippedSensitiveCount, missingSelectors };
}

// ==================== RECORDING (MODE 4) ====================
// Recording state lives in chrome.storage.local so it survives page navigations
// and follows the user across tabs. Keep key in sync with features/replay/replayEngine.ts.
const REC_KEY = 'pandapilot_rec_buffer_v1';
interface RecBuffer {
  active: boolean;
  steps: WorkflowStep[];
  rev: number;
  startUrl?: string;
}

let isRecording = false;
let recordedSteps: WorkflowStep[] = [];
let recRev = 0;
let recStartUrl: string | undefined;

function persistBuffer(): void {
  recRev += 1;
  chrome.storage.local.set({
    [REC_KEY]: { active: isRecording, steps: recordedSteps, rev: recRev, startUrl: recStartUrl },
  });
}

const normText = (s?: string | null) => (s ?? '').replace(/\s+/g, ' ').trim();

function buildRobustSelector(el: Element): string {
  const tag = el.tagName.toLowerCase();
  if (el.id) return `#${CSS.escape(el.id)}`;
  const unique = (sel: string) => {
    try {
      return document.querySelectorAll(sel).length === 1;
    } catch {
      return false;
    }
  };
  const nameAttr = el.getAttribute('name');
  if (nameAttr) {
    const s = `${tag}[name="${CSS.escape(nameAttr)}"]`;
    if (unique(s)) return s;
  }
  const aria = el.getAttribute('aria-label');
  if (aria) {
    const s = `${tag}[aria-label="${CSS.escape(aria)}"]`;
    if (unique(s)) return s;
  }
  const parts: string[] = [];
  let cur: Element | null = el;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    if (cur.id) {
      parts.unshift(`#${CSS.escape(cur.id)}`);
      break;
    }
    const node: Element = cur;
    const parent: Element | null = node.parentElement;
    const t = node.tagName.toLowerCase();
    if (!parent) {
      parts.unshift(t);
      break;
    }
    const idx = Array.from(parent.children).filter((c) => c.tagName === node.tagName).indexOf(node) + 1;
    parts.unshift(`${t}:nth-of-type(${idx})`);
    cur = parent;
  }
  if (!parts.length) return tag;
  if (!parts[0].startsWith('#')) parts.unshift('body');
  return parts.join(' > ');
}

function xpathFor(el: Element): string {
  const parts: string[] = [];
  let cur: Element | null = el;
  while (cur && cur !== document.documentElement) {
    let i = 1;
    let sib = cur.previousElementSibling;
    while (sib) {
      if (sib.tagName === cur.tagName) i += 1;
      sib = sib.previousElementSibling;
    }
    parts.unshift(`${cur.tagName.toLowerCase()}[${i}]`);
    cur = cur.parentElement;
  }
  return `/html/${parts.join('/')}`;
}

function describeTarget(el: Element): StepTarget {
  const parents: string[] = [];
  let p = el.parentElement;
  while (p && parents.length < 3 && p !== document.body) {
    parents.push(`${p.tagName.toLowerCase()}${p.id ? `#${p.id}` : ''}${p.getAttribute('role') ? `[role=${p.getAttribute('role')}]` : ''}`);
    p = p.parentElement;
  }
  let href: string | undefined;
  if (el instanceof HTMLAnchorElement && el.href) {
    try {
      href = new URL(el.href).pathname + new URL(el.href).search;
    } catch {
      href = undefined;
    }
  }
  return {
    tag: el.tagName.toLowerCase(),
    type: el instanceof HTMLInputElement ? el.type : undefined,
    id: el.id || undefined,
    name: el.getAttribute('name') || undefined,
    ariaLabel: el.getAttribute('aria-label') ? cleanNotificationBadge(el.getAttribute('aria-label')!) : undefined,
    placeholder: el.getAttribute('placeholder') || undefined,
    role: el.getAttribute('role') || undefined,
    text: cleanNotificationBadge(normText(el.textContent).slice(0, 80)) || undefined,
    href,
    xpath: xpathFor(el),
    parents,
  };
}

function buildStep(action: WorkflowStep['action'], el: Element, extra: Partial<WorkflowStep> = {}): WorkflowStep {
  return {
    selector: buildRobustSelector(el),
    action,
    label: resolveLabelText(el),
    target: describeTarget(el),
    ...extra,
  };
}

function pushStep(step: WorkflowStep): void {
  const s: WorkflowStep = { ...step, url: window.location.href, ts: Date.now() };
  // Read latest buffer from storage before appending so another tab can never wipe prior steps.
  chrome.storage.local.get([REC_KEY], (r) => {
    const buf = r[REC_KEY] as RecBuffer | undefined;
    if (!buf?.active) return;
    const steps = [...(buf.steps ?? [])];
    const prev = steps[steps.length - 1];
    const mergeable =
      prev &&
      prev.url === s.url &&
      prev.action === s.action &&
      prev.selector === s.selector &&
      (s.action === 'fill' || s.action === 'scroll' || s.action === 'seek');
    if (mergeable) steps[steps.length - 1] = s;
    else steps.push(s);
    recordedSteps = steps;
    recStartUrl = buf.startUrl ?? recStartUrl;
    recRev = (buf.rev ?? recRev) + 1;
    chrome.storage.local.set({
      [REC_KEY]: { active: true, steps, rev: recRev, startUrl: recStartUrl },
    });
  });
}

// Debounced actions (scroll / video seek): committed once the user settles.
let scrollTimer: number | undefined;
let seekTimer: number | undefined;
let pendingVideo: HTMLVideoElement | null = null;

function commitScroll(): void {
  scrollTimer = undefined;
  if (!isRecording) return;
  const x = Math.round(window.scrollX);
  const y = Math.round(window.scrollY);
  if (x === 0 && y === 0) return;
  pushStep({ selector: 'body', action: 'scroll', value: `${x},${y}`, label: `Scroll to y=${y}` });
}

function commitSeek(): void {
  seekTimer = undefined;
  const v = pendingVideo;
  pendingVideo = null;
  if (!isRecording || !v || v.currentTime < 0.5) return;
  const t = Math.round(v.currentTime * 10) / 10;
  pushStep(buildStep('seek', v, { value: String(t), label: `Seek video to ${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}` }));
}

function flushPending(): void {
  if (scrollTimer !== undefined) {
    window.clearTimeout(scrollTimer);
    commitScroll();
  }
  if (seekTimer !== undefined) {
    window.clearTimeout(seekTimer);
    commitSeek();
  }
}

function cancelPending(): void {
  if (scrollTimer !== undefined) window.clearTimeout(scrollTimer);
  if (seekTimer !== undefined) window.clearTimeout(seekTimer);
  scrollTimer = undefined;
  seekTimer = undefined;
  pendingVideo = null;
}

const CLICKABLE =
  'button, a, input, textarea, select, summary, video, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [onclick]';

function handleRecordClick(event: MouseEvent): void {
  if (!isRecording) return;
  if (!(event.target instanceof Element)) return;
  if (event.target.closest('#pandapilot-shadow-root, #surfie-guard-banner-root')) return;
  let target: Element | null = event.target.closest(CLICKABLE);
  if (!target && event.target instanceof HTMLElement && event.target !== document.body && event.target !== document.documentElement) {
    target = event.target;
  }
  if (!target) return;
  if (isSensitiveField(target)) return;
  if (target instanceof HTMLInputElement && ['checkbox', 'radio', 'password', 'file'].includes(target.type.toLowerCase())) return;
  flushPending();
  pushStep(buildStep('click', target));
}

function handleRecordChange(event: Event): void {
  if (!isRecording) return;
  const target = event.target;
  if (
    !(target instanceof HTMLInputElement) &&
    !(target instanceof HTMLTextAreaElement) &&
    !(target instanceof HTMLSelectElement)
  ) {
    return;
  }

  // HARD CREDENTIAL BOUNDARY: Never record passwords, OTPs, CVVs, or PINs
  if (isSensitiveField(target)) {
    return;
  }
  flushPending();

  if (target instanceof HTMLInputElement && target.type === 'file') {
    const fileName = target.files?.[0]?.name || target.value;
    pushStep(buildStep('upload', target, { filePath: fileName, value: fileName }));
    return;
  }

  if (target instanceof HTMLInputElement && (target.type === 'checkbox' || target.type === 'radio')) {
    pushStep(buildStep('check', target, { value: String(target.checked) }));
    return;
  }
  pushStep(buildStep('fill', target, { value: target.value }));
}

function handleKeydown(event: KeyboardEvent): void {
  if (!isRecording || event.key !== 'Enter' || event.isComposing) return;
  const active = document.activeElement instanceof Element ? document.activeElement : document.body;
  if (active.closest('#pandapilot-shadow-root, #surfie-guard-banner-root')) return;
  if (isSensitiveField(active)) return;
  flushPending();
  // Make sure the typed text is stored as its own step before Enter (the change event may fire late).
  if ((active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) && active.value !== '') {
    pushStep(buildStep('fill', active, { value: active.value }));
  }
  pushStep(buildStep('keypress', active, { value: 'Enter', label: `Press Enter (${resolveLabelText(active)})` }));
}

function handleScroll(event: Event): void {
  if (!isRecording || event.target !== document) return;
  if (scrollTimer !== undefined) window.clearTimeout(scrollTimer);
  scrollTimer = window.setTimeout(commitScroll, 500);
}

function handleVideoEvent(event: Event): void {
  if (!isRecording || !(event.target instanceof HTMLVideoElement)) return;
  pendingVideo = event.target;
  if (seekTimer !== undefined) window.clearTimeout(seekTimer);
  seekTimer = window.setTimeout(commitSeek, 600);
}

function handleRecordInput(event: Event): void {
  if (!isRecording) return;
  const target = event.target;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
    if (
      isSensitiveField(target) ||
      (target instanceof HTMLInputElement && (target.type === 'checkbox' || target.type === 'radio'))
    ) {
      return;
    }
    if (!target.value) return;
    pushStep(buildStep('fill', target, { value: target.value }));
    return;
  }
  if (!(target instanceof HTMLElement)) return;
  const editable = target.isContentEditable
    ? target.closest('[contenteditable], [role="textbox"]') ?? target
    : null;
  if (!(editable instanceof HTMLElement) || isSensitiveField(editable)) return;
  const val = (editable.innerText || editable.textContent || '').trim();
  if (!val) return;
  pushStep(buildStep('fill', editable, { value: val }));
}

function attachRecordListeners(): void {
  document.addEventListener('click', handleRecordClick, true);
  document.addEventListener('change', handleRecordChange, true);
  document.addEventListener('input', handleRecordInput, true);
  document.addEventListener('keydown', handleKeydown, true);
  document.addEventListener('seeked', handleVideoEvent, true);
  document.addEventListener('pause', handleVideoEvent, true);
  window.addEventListener('scroll', handleScroll, true);
  window.addEventListener('pagehide', flushPending);
}

function detachRecordListeners(): void {
  document.removeEventListener('click', handleRecordClick, true);
  document.removeEventListener('change', handleRecordChange, true);
  document.removeEventListener('input', handleRecordInput, true);
  document.removeEventListener('keydown', handleKeydown, true);
  document.removeEventListener('seeked', handleVideoEvent, true);
  document.removeEventListener('pause', handleVideoEvent, true);
  window.removeEventListener('scroll', handleScroll, true);
  window.removeEventListener('pagehide', flushPending);
  cancelPending();
}

function applyBuffer(buf: RecBuffer | undefined): void {
  const active = Boolean(buf?.active);
  const rev = buf?.rev ?? 0;
  if (rev >= recRev) {
    recordedSteps = buf?.steps ?? [];
    recStartUrl = buf?.startUrl;
    recRev = rev;
  }
  if (active && !isRecording) {
    isRecording = true;
    attachRecordListeners();
  } else if (!active && isRecording) {
    isRecording = false;
    detachRecordListeners();
  }
}

// Resume recording after navigation / in newly opened tabs.
chrome.storage.local.get([REC_KEY], (r) => applyBuffer(r[REC_KEY] as RecBuffer | undefined));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[REC_KEY]) applyBuffer(changes[REC_KEY].newValue as RecBuffer | undefined);
});

function startRecording(): { ok: boolean; recording: boolean } {
  recordedSteps = [];
  recStartUrl = window.location.href;
  if (!isRecording) {
    isRecording = true;
    attachRecordListeners();
  }
  persistBuffer();
  return { ok: true, recording: true };
}

function stopRecording(): { ok: boolean; steps: WorkflowStep[] } {
  flushPending();
  const snapshot = [...recordedSteps];
  if (isRecording) {
    isRecording = false;
    detachRecordListeners();
  }
  recordedSteps = [];
  persistBuffer();
  return { ok: true, steps: snapshot };
}

// ==================== STEP REPLAY WITH SAFETY GATE (MODE 4) ====================
const lc = (s?: string | null) => normText(s).toLowerCase();

/** Leading identifying phrase (e.g. person's name before a changing message preview/timestamp). */
function leadPhrase(s: string): string {
  const words = s.split(' ').filter(Boolean);
  return words.slice(0, 2).join(' ').slice(0, 24);
}

/** For clicks, the recorded text must still be compatible so we never hit an unrelated element. */
function textCompatible(el: Element, step: WorkflowStep): boolean {
  const want = lc(step.target?.text || step.target?.ariaLabel);
  if (!want || step.action !== 'click') return true;
  // Don't enforce text match on big container divs (e.g. Gmail compose wrapper whose inner text changes).
  if (want.length > 40 || want.includes('loading')) return true;
  const have = lc(el.textContent || el.getAttribute('aria-label'));
  if (!have) return false;
  const lead = leadPhrase(want);
  return (
    have.includes(want.slice(0, 30)) ||
    want.includes(have.slice(0, 30)) ||
    (lead.length >= 3 && have.includes(lead))
  );
}

function isFillableElement(el: Element): boolean {
  return (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement ||
    (el instanceof HTMLElement && (el.isContentEditable || el.getAttribute('role') === 'textbox'))
  );
}

function isRenderedElement(el: Element): boolean {
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity || '1') === 0) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

const ROW_CONTAINER_SELECTOR =
  'tr, li, article, section, [role="listitem"], [role="row"], [class*="card"], [class*="item"], [class*="assignment"], [class*="row"], form';

function isClickableControl(el: Element): boolean {
  return (
    el instanceof HTMLAnchorElement ||
    el instanceof HTMLButtonElement ||
    (el instanceof HTMLInputElement && ['submit', 'button'].includes(el.type.toLowerCase())) ||
    el.getAttribute('role') === 'button' ||
    el.getAttribute('role') === 'link'
  );
}

/** Avoid clicking overflow/three-dots menus (`⋮`) or "Copy link" icon buttons inside assignment rows. */
function isAuxMenuControl(el: Element): boolean {
  const aria = (el.getAttribute('aria-label') ?? '').trim();
  const title = (el.getAttribute('title') ?? '').trim();
  const combined = `${aria} ${title}`.toLowerCase();
  if (el.getAttribute('aria-haspopup') === 'menu') return true;
  if (/more options|options menu|copy link|more actions/i.test(combined)) return true;
  if (!normText(el.textContent) && !(el instanceof HTMLAnchorElement && el.getAttribute('href'))) {
    return true;
  }
  return false;
}

/**
 * Text-first lookup for portal/assignment items (e.g. assignment title).
 * If the matched element is a heading, label, or container, searches its enclosing
 * row/card/item container for the relevant clickable control or `<input type="file">`.
 */
function findByTargetText(step: WorkflowStep): Element | null {
  const want = lc(step.targetText);
  if (!want) return null;

  const onMessagingPage = /\/(messaging|messages|direct|chat)/i.test(window.location.pathname);
  const isProfileLink = (el: Element) => {
    const a = el instanceof HTMLAnchorElement ? el : el.closest('a[href]');
    return Boolean(onMessagingPage && a instanceof HTMLAnchorElement && /\/in\//i.test(a.getAttribute('href') ?? ''));
  };

  const candidates = Array.from(
    document.querySelectorAll(
      'h1, h2, h3, h4, h5, h6, a, button, li, tr, td, [role="listitem"], [role="row"], [role="button"], [role="menuitem"], span, p, div'
    )
  ).filter((el) => !el.closest('#pandapilot-shadow-root') && isRenderedElement(el) && !isProfileLink(el));

  const exact = candidates
    .filter((el) => lc(el.textContent) === want)
    .sort((a, b) => a.querySelectorAll('*').length - b.querySelectorAll('*').length);
  const partial = candidates
    .filter((el) => lc(el.textContent).includes(want))
    .sort((a, b) => (a.textContent?.length ?? 0) - (b.textContent?.length ?? 0));

  const matches = exact.length ? exact : partial;
  for (const el of matches) {
    if (step.action === 'upload') {
      if (el instanceof HTMLInputElement && el.type === 'file') return el;
      let container: Element | null = el.closest(ROW_CONTAINER_SELECTOR) ?? el.parentElement;
      for (let depth = 0; depth < 3 && container && container !== document.body; depth++) {
        const fileInput = container.querySelector('input[type="file"]');
        if (fileInput) return fileInput;
        container = container.parentElement?.closest(ROW_CONTAINER_SELECTOR) ?? container.parentElement;
      }
      continue;
    }

    if (step.action === 'click') {
      if (isClickableControl(el) && !isAuxMenuControl(el)) return el;
      const ancestorClick = el.closest('a[href], button, [role="button"], [role="link"]');
      if (ancestorClick && isRenderedElement(ancestorClick) && !isAuxMenuControl(ancestorClick)) {
        return ancestorClick;
      }
      let container: Element | null = el.closest(`[data-stream-item-id], ${ROW_CONTAINER_SELECTOR}`) ?? el.parentElement;
      for (let depth = 0; depth < 2 && container && container !== document.body; depth++) {
        const detailsLink = Array.from(container.querySelectorAll('a[href*="/a/"], a[href*="/details"]')).find((c) =>
          isRenderedElement(c)
        );
        if (detailsLink) return detailsLink;

        const matchingControl = Array.from(
          container.querySelectorAll('a[href], button, [role="button"], input[type="submit"], input[type="button"]')
        ).find((c) => {
          if (!isRenderedElement(c) || isAuxMenuControl(c)) return false;
          const lbl = lc(`${c.textContent ?? ''} ${c.getAttribute('aria-label') ?? ''}`);
          return lbl.includes(want) || /view (instructions|assignment|details)/i.test(lbl);
        });
        if (matchingControl) return matchingControl;

        container = container.parentElement?.closest(`[data-stream-item-id], ${ROW_CONTAINER_SELECTOR}`) ?? null;
      }
      return el;
    }

    return el;
  }
  return null;
}

/** Resolve the recorded element: targetText → open dialog → open menu → selector → id → XPath → stable attributes → exact text. */
function resolveStepElement(step: WorkflowStep): Element | null {
  if (step.targetText) {
    // Strictly match by overridden/requested targetText (e.g. Assignment Name) without falling back to an old recorded URL/selector.
    return findByTargetText(step);
  }

  // If a modal dialog (e.g. Google Classroom's "Hand in your work?" dialog) is open, prefer matching
  // click targets inside the topmost visible dialog so we don't click the obscured button behind it.
  if (step.action === 'click') {
    const openDialogs = Array.from(
      document.querySelectorAll('[role="dialog"], [role="alertdialog"], [aria-modal="true"]')
    ).filter((d) => !d.closest('#pandapilot-shadow-root') && isRenderedElement(d));
    if (openDialogs.length) {
      const topDialog = openDialogs[openDialogs.length - 1];
      const wantBtn = lc(step.label || step.target?.text || step.target?.ariaLabel);
      if (wantBtn) {
        const dialogButtons = Array.from(
          topDialog.querySelectorAll('button, [role="button"], a[href], input[type="submit"], input[type="button"]')
        ).filter((el) => isRenderedElement(el));
        const exactDialogBtn = dialogButtons.find(
          (el) => lc(el.textContent) === wantBtn || lc(el.getAttribute('aria-label')) === wantBtn
        );
        if (exactDialogBtn) return exactDialogBtn;
        const partialDialogBtn = dialogButtons.find(
          (el) => lc(el.textContent).includes(wantBtn) || lc(el.getAttribute('aria-label')).includes(wantBtn)
        );
        if (partialDialogBtn) return partialDialogBtn;
        if (/^(hand\s*in|turn\s*in|resubmit)$/i.test(wantBtn)) {
          const submitSynBtn = dialogButtons.find((el) =>
            /^(hand\s*in|turn\s*in|resubmit)$/i.test(lc(el.textContent || el.getAttribute('aria-label')))
          );
          if (submitSynBtn) return submitSynBtn;
        }
      }
    }

    // If a dropdown menu (e.g. Classroom's `Add or create` menu) is open, match menu items cleanly
    // while ignoring leading Material Icon ligature tokens like `attach_file File` or `add Link`.
    const openMenus = Array.from(document.querySelectorAll('[role="menu"]')).filter(
      (m) => !m.closest('#pandapilot-shadow-root') && isRenderedElement(m)
    );
    if (openMenus.length) {
      const topMenu = openMenus[openMenus.length - 1];
      const cleanMenuLabel = (raw?: string | null) =>
        lc(raw).replace(/^[a-z0-9]+_[a-z0-9_]+\s+/, '').trim();
      const wantMenu = cleanMenuLabel(step.label || step.target?.text || step.target?.ariaLabel);
      if (wantMenu) {
        const menuItems = Array.from(topMenu.querySelectorAll('[role="menuitem"], button, a')).filter((el) =>
          isRenderedElement(el)
        );
        const exactMenu = menuItems.find(
          (el) => cleanMenuLabel(el.textContent) === wantMenu || lc(el.getAttribute('aria-label')) === wantMenu
        );
        if (exactMenu) return exactMenu;
        const partialMenu = menuItems.find(
          (el) => cleanMenuLabel(el.textContent).includes(wantMenu) || lc(el.getAttribute('aria-label')).includes(wantMenu)
        );
        if (partialMenu) return partialMenu;
      }
    }
  }

  const t = step.target;
  const ok = (el: Element | null): el is Element =>
    !!el &&
    (step.action === 'upload' || isRenderedElement(el)) &&
    (!t || t.tag === '*' || el.tagName.toLowerCase() === t.tag) &&
    (step.action !== 'fill' || isFillableElement(el)) &&
    (step.action !== 'upload' || (el instanceof HTMLInputElement && el.type === 'file')) &&
    textCompatible(el, step);

  if (step.selector) {
    try {
      const el = document.querySelector(step.selector);
      if (ok(el)) return el;
    } catch {
      /* invalid selector, fall through */
    }
  }
  if (!t) return null;

  if (step.selector && t.id) {
    const el = document.getElementById(t.id);
    if (ok(el)) return el;
  }
  if (step.selector && t.xpath) {
    try {
      const n = document.evaluate(t.xpath, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue;
      if (n instanceof Element && ok(n)) return n;
    } catch {
      /* ignore */
    }
  }

  const cands =
    t.tag && t.tag !== '*'
      ? Array.from(document.getElementsByTagName(t.tag)).filter((el) => ok(el))
      : [];
  if (step.selector) {
    const byAttr = cands.find((el) => {
      if (t.name && el.getAttribute('name') === t.name) return true;
      if (t.ariaLabel && el.getAttribute('aria-label') === t.ariaLabel) return true;
      if (t.placeholder && el.getAttribute('placeholder') === t.placeholder) return true;
      if (t.href && el instanceof HTMLAnchorElement) {
        try {
          const u = new URL(el.href);
          return u.pathname + u.search === t.href;
        } catch {
          return false;
        }
      }
      return false;
    });
    if (byAttr) return byAttr;
  }

  if (step.action === 'upload') {
    const fileInputs = Array.from(document.querySelectorAll('input[type="file"]')).filter(
      (el) => !el.closest('#pandapilot-shadow-root')
    );
    if (fileInputs.length === 1) return fileInputs[0];
    if (fileInputs.length > 1) {
      // Prefer an <input type="file"> whose own or enclosing container's aria-label/data-tooltip/title mentions attach/upload.
      const attachMatch = fileInputs.find((inp) => {
        const container = inp.closest('label, button, [role="button"], form, div') ?? inp;
        const desc = `${inp.getAttribute('aria-label') ?? ''} ${inp.getAttribute('title') ?? ''} ${container.getAttribute('aria-label') ?? ''} ${container.getAttribute('data-tooltip') ?? ''} ${container.getAttribute('title') ?? ''}`;
        return /attach|upload|add file|paperclip|file/i.test(desc);
      });
      return attachMatch ?? fileInputs[fileInputs.length - 1];
    }
  }

  const isTextboxStep =
    step.action === 'fill' ||
    t.role === 'textbox' ||
    /write a message|type a message/i.test(`${step.label ?? ''} ${t.ariaLabel ?? ''}`);

  if (isTextboxStep) {
    const isRenderedFill = (el: Element) => {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity || '1') === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const editables = Array.from(
      document.querySelectorAll('[contenteditable="true"], [role="textbox"], textarea, input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="submit"]):not([type="button"])')
    ).filter((el) => !el.closest('#pandapilot-shadow-root') && isRenderedFill(el));

    const byAriaOrPh = editables.find((el) => {
      if (t.ariaLabel && cleanNotificationBadge(el.getAttribute('aria-label') ?? '').toLowerCase() === t.ariaLabel.toLowerCase()) return true;
      if (t.placeholder && (el.getAttribute('placeholder') ?? '').toLowerCase() === t.placeholder.toLowerCase()) return true;
      return false;
    });
    if (byAriaOrPh) return byAriaOrPh;

    if (t.role === 'textbox' || t.tag === 'div') {
      const textbox = editables.find((el) => el.getAttribute('role') === 'textbox' || (el instanceof HTMLElement && el.isContentEditable));
      if (textbox) return textbox;
    }
  }

  // Universal accessible-name fallback across all tags (aria-label, data-tooltip, title)
  const wantLabel = lc(t.ariaLabel || step.label);
  if (wantLabel && wantLabel.length <= 40) {
    const labeled = Array.from(document.querySelectorAll('[aria-label], [data-tooltip], [title]')).filter(
      (el) => !el.closest('#pandapilot-shadow-root') && isRenderedElement(el)
    );
    const byLabel = labeled.find((el) => {
      const a = lc(cleanNotificationBadge(el.getAttribute('aria-label') ?? ''));
      const dt = lc(el.getAttribute('data-tooltip'));
      const ti = lc(el.getAttribute('title'));
      return a === wantLabel || dt === wantLabel || ti === wantLabel;
    });
    if (byLabel) return byLabel;
  }

  const wantText = lc(t.text);
  if (wantText) {
    const byText = cands.filter((el) => lc(el.textContent) === wantText);
    if (byText.length) {
      return byText.find((el) => isElementVisibleInViewport(el)) ?? byText[0];
    }
    const lead = leadPhrase(wantText);
    if (lead.length >= 3) {
      const byLead = cands.filter((el) => {
        const txt = lc(el.textContent);
        return txt.startsWith(lead) || txt.includes(lead);
      });
      if (byLead.length) {
        return byLead.find((el) => isElementVisibleInViewport(el)) ?? byLead[0];
      }
    }
    // Cross-tag fallback (handles overridden target text like "Madhu" / "xyz" or changed list DOM tags)
    const isRendered = (el: Element) => {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity || '1') === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const broad = Array.from(
      document.querySelectorAll('a, button, li, [role="listitem"], [role="button"], [role="menuitem"], [role="option"], h1, h2, h3, h4, h5, h6, span, p, div')
    ).filter((el) => !el.closest('#pandapilot-shadow-root') && isRendered(el));
    const exactBroad = broad
      .filter((el) => lc(el.textContent) === wantText)
      .sort((a, b) => a.querySelectorAll('*').length - b.querySelectorAll('*').length);
    if (exactBroad.length) return exactBroad[0];
    const needle = lead.length >= 3 ? lead : wantText;
    const matchBroad = broad
      .filter((el) => lc(el.textContent).includes(needle))
      .sort((a, b) => (a.textContent?.length ?? 0) - (b.textContent?.length ?? 0));
    if (matchBroad.length) return matchBroad[0];
  }
  return null;
}

/** Event-based wait: resolves as soon as the element appears in the DOM. */
function waitForStepElement(step: WorkflowStep, timeoutMs = 12000): Promise<Element | null> {
  return new Promise((resolve) => {
    const first = resolveStepElement(step);
    if (first) {
      resolve(first);
      return;
    }
    let obs: MutationObserver | null = null;
    let timer = 0;
    const finish = (el: Element | null) => {
      obs?.disconnect();
      window.clearTimeout(timer);
      resolve(el);
    };
    obs = new MutationObserver(() => {
      const el = resolveStepElement(step);
      if (el) finish(el);
    });
    timer = window.setTimeout(() => finish(resolveStepElement(step)), timeoutMs);
    obs.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
  });
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  const proto = Object.getPrototypeOf(el);
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
}

async function replayStep(
  step: WorkflowStep,
  confirmed = false,
  expectedLabel?: string
): Promise<ReplayStepResult> {
  if (step.action === 'scroll') {
    const [x, y] = (step.value ?? '0,0').split(',').map(Number);
    window.scrollTo({ left: x || 0, top: y || 0, behavior: 'auto' });
    return { ok: true, status: 'executed', matchedText: step.label };
  }

  // Origin Pinning: prevent open-redirect / hijacked tabs from receiving replayed fills, clicks, or uploads
  if (step.url && !originsMatch(window.location.href, step.url)) {
    let expectedOrigin = step.url;
    try {
      expectedOrigin = new URL(step.url).origin;
    } catch {
      /* keep raw url */
    }
    return {
      ok: false,
      status: 'origin_mismatch',
      error: `SECURITY GATE ABORTED — Tab origin (${window.location.origin}) does not match recorded workflow origin (${expectedOrigin}).`,
    };
  }

  const el = await waitForStepElement(step);
  if (!el) {
    return {
      ok: false,
      status: 'not_found',
      error: `Could not find "${step.label || step.selector}" on ${window.location.href}`,
    };
  }

  // Hard Credential Boundary: strictly skip password / sensitive inputs
  if (isSensitiveField(el)) {
    return {
      ok: false,
      status: 'skipped_sensitive',
      error: 'Hard credential boundary: password/sensitive fields cannot be replayed automatically.',
    };
  }

  const matchedText = resolveLabelText(el);

  if (step.action === 'click') {
    // Mandatory Pre-Submit Safety Gate: never auto-click a final submit without explicit confirmed: true
    if (isFinalSubmitElement(el) && !confirmed) {
      return {
        ok: false,
        status: 'requires_confirmation',
        matchedText,
        error: `Pre-Submit Safety Gate paused before clicking "${matchedText}". Pass confirmed: true after user approval.`,
      };
    }

    // Just-in-Time Re-Verification: abort if the live target button text/aria-label mutated after preview
    if (confirmed && expectedLabel && expectedLabel.trim()) {
      const liveText = cleanNotificationBadge(
        normText(el.getAttribute('aria-label') || el.textContent || (el as HTMLInputElement).value || matchedText)
      );
      const expectedNorm = lc(cleanNotificationBadge(expectedLabel));
      const liveNorm = lc(liveText);
      const labelsMatch =
        liveNorm === expectedNorm ||
        (expectedNorm.length >= 3 && liveNorm.includes(expectedNorm)) ||
        (liveNorm.length >= 3 && expectedNorm.includes(liveNorm));
      if (!labelsMatch) {
        return {
          ok: false,
          status: 'label_mismatch',
          matchedText: liveText,
          error: `SAFETY GATE ABORTED — Target button mutated between preview ("${expectedLabel.trim()}") and click ("${liveText || 'unknown'}")!`,
        };
      }
    }

    if (el instanceof HTMLElement) {
      const clickTarget =
        el instanceof HTMLAnchorElement || el instanceof HTMLButtonElement
          ? el
          : (el.closest('[role="menuitem"], a[href], button') as HTMLElement | null) ?? el;
      const preRect = clickTarget.getBoundingClientRect();
      const inViewport =
        preRect.width > 0 &&
        preRect.height > 0 &&
        preRect.top >= 0 &&
        preRect.bottom <= window.innerHeight &&
        preRect.left >= 0 &&
        preRect.right <= window.innerWidth;
      if (!inViewport) {
        clickTarget.scrollIntoView({ behavior: 'auto', block: 'center' });
      }
      const r = clickTarget.getBoundingClientRect();
      const isIframe = window !== window.top;
      const needsTrustedClick =
        isIframe || /classroom\.google\.com|docs\.google\.com\/picker/i.test(window.location.href);

      if (needsTrustedClick && r.width > 0 && r.height > 0) {
        return {
          ok: true,
          status: 'executed',
          matchedText,
          clickPoint: {
            x: Math.round(r.left + r.width / 2),
            y: Math.round(r.top + r.height / 2),
            frameUrl: isIframe ? window.location.href : undefined,
          },
        };
      }

      // Respond first: the click may navigate away and kill this page's message channel.
      window.setTimeout(() => {
        const rect = clickTarget.getBoundingClientRect();
        const opts = {
          bubbles: true,
          cancelable: true,
          view: window,
          button: 0,
          buttons: 1,
          clientX: rect.left + rect.width / 2,
          clientY: rect.top + rect.height / 2,
        };
        clickTarget.focus?.();
        clickTarget.dispatchEvent(new PointerEvent('pointerdown', opts));
        clickTarget.dispatchEvent(new MouseEvent('mousedown', opts));
        clickTarget.dispatchEvent(new PointerEvent('pointerup', { ...opts, buttons: 0 }));
        clickTarget.dispatchEvent(new MouseEvent('mouseup', { ...opts, buttons: 0 }));
        clickTarget.click();
      }, 40);
      return { ok: true, status: 'executed', matchedText };
    }
  }

  if (step.action === 'upload' && el instanceof HTMLInputElement && el.type === 'file') {
    const uploadId = `pp-upload-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    el.setAttribute('data-pandapilot-upload-id', uploadId);
    el.scrollIntoView({ behavior: 'auto', block: 'center' });
    return {
      ok: true,
      status: 'executed',
      matchedText,
      resolvedSelector: `input[type="file"][data-pandapilot-upload-id="${uploadId}"]`,
    };
  }

  if (step.action === 'check' && el instanceof HTMLInputElement) {
    el.checked = step.value === undefined ? true : step.value === 'true';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, status: 'executed', matchedText };
  }

  if (
    step.action === 'fill' &&
    (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement)
  ) {
    el.scrollIntoView({ behavior: 'auto', block: 'center' });
    el.focus();
    setNativeValue(el, step.value ?? '');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    // Commit recipient/email chips (e.g. Gmail "To recipients") with Enter.
    if (
      el instanceof HTMLInputElement &&
      (/recipient|^to\b/i.test(`${step.label ?? ''} ${el.getAttribute('aria-label') ?? ''}`) ||
        /@.+\./.test(step.value ?? ''))
    ) {
      const enter = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
      el.dispatchEvent(new KeyboardEvent('keydown', enter));
      el.dispatchEvent(new KeyboardEvent('keyup', enter));
    }
    return { ok: true, status: 'executed', matchedText };
  }

  if (step.action === 'fill' && el instanceof HTMLElement && (el.isContentEditable || el.getAttribute('role') === 'textbox')) {
    const val = step.value ?? '';
    el.scrollIntoView({ behavior: 'auto', block: 'center' });
    el.click();
    el.focus();

    // Place selection explicitly inside the editor (or its inner <p>) so execCommand/paste works on LinkedIn/DraftJS/ProseMirror.
    const sel = window.getSelection();
    if (sel) {
      const range = document.createRange();
      const innerP = el.querySelector('p');
      range.selectNodeContents(innerP ?? el);
      sel.removeAllRanges();
      sel.addRange(range);
    }

    // execCommand('insertText') natively handles \n line breaks and fires beforeinput + input.
    let inserted = false;
    try {
      inserted = document.execCommand('insertText', false, val);
    } catch {
      inserted = false;
    }

    if (!inserted) {
      const escaped = val
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/\r?\n/g, '<br>');
      const innerP = el.querySelector('p');
      if (innerP) {
        innerP.innerHTML = escaped;
      } else {
        el.innerHTML = `<p>${escaped}</p>`;
      }
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: val }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return { ok: true, status: 'executed', matchedText };
  }

  if (step.action === 'keypress') {
    const key = step.value || 'Enter';
    const target = el as HTMLElement;
    target.focus?.();
    window.setTimeout(() => {
      const init = { key, code: key, keyCode: 13, which: 13, bubbles: true, cancelable: true };
      const notPrevented = target.dispatchEvent(new KeyboardEvent('keydown', init));
      target.dispatchEvent(new KeyboardEvent('keypress', init));
      target.dispatchEvent(new KeyboardEvent('keyup', init));
      // Synthetic key events don't submit forms natively, so do it for the Enter case.
      if (notPrevented && key === 'Enter') {
        const form = (target as HTMLInputElement).form;
        if (form) {
          const searchy = form.getAttribute('role') === 'search' || /search/i.test(form.getAttribute('action') ?? '');
          if (target instanceof HTMLInputElement || (target instanceof HTMLTextAreaElement && searchy)) form.requestSubmit();
        }
      }
    }, 40);
    return { ok: true, status: 'executed', matchedText };
  }

  if (step.action === 'seek' && el instanceof HTMLVideoElement) {
    // On YouTube, wait if a pre-roll ad is playing so we seek the actual video, not the ad.
    const adWaitEnd = Date.now() + 35000;
    while (Date.now() < adWaitEnd) {
      const player = document.getElementById('movie_player');
      if (!player || (!player.classList.contains('ad-showing') && !player.classList.contains('ad-interrupting'))) {
        break;
      }
      await new Promise<void>((r) => window.setTimeout(r, 500));
    }

    const targetTime = Number(step.value ?? 0);
    if (el.readyState < 1) {
      await new Promise<void>((resolve) => {
        el.addEventListener('loadedmetadata', () => resolve(), { once: true });
        window.setTimeout(resolve, 5000);
      });
    }
    el.currentTime = targetTime;
    return { ok: true, status: 'executed', matchedText: step.label };
  }

  return {
    ok: false,
    status: 'not_found',
    error: `Element "${step.selector}" does not support action "${step.action}".`,
  };
}

function capturePageSnapshot(): PageSnapshot {
  const videos = Array.from(document.querySelectorAll('video'))
    .filter((v) => v.currentTime > 0)
    .map((v) => ({
      selector: buildRobustSelector(v),
      currentTime: v.currentTime,
      paused: v.paused,
    }));

  const inputs: PageSnapshot['inputs'] = [];
  const fields = Array.from(
    document.querySelectorAll('input, textarea, [contenteditable="true"], [role="textbox"]')
  ).filter((el) => !el.closest('#pandapilot-shadow-root') && isRenderedElement(el));

  for (const el of fields) {
    if (isSensitiveField(el)) continue;
    if (el instanceof HTMLInputElement) {
      const t = (el.type || 'text').toLowerCase();
      if (['password', 'hidden', 'checkbox', 'radio', 'file', 'submit', 'button'].includes(t)) {
        continue;
      }
      if (el.value) inputs.push({ selector: buildRobustSelector(el), value: el.value });
    } else if (el instanceof HTMLTextAreaElement) {
      if (el.value) inputs.push({ selector: buildRobustSelector(el), value: el.value });
    } else if (el instanceof HTMLElement && el.isContentEditable) {
      const text = (el.innerText || '').trim();
      if (text) inputs.push({ selector: buildRobustSelector(el), value: text, isContentEditable: true });
    }
    if (inputs.length >= 10) break;
  }

  // Also capture inner scrollable containers (e.g. web PDF viewers, Google Drive, Docs, chat lists)
  const scrollContainers = Array.from(document.querySelectorAll('div, main, section, article'))
    .filter((el) => el.scrollTop > 0 || el.scrollLeft > 0)
    .sort((a, b) => b.scrollHeight - a.scrollHeight)
    .slice(0, 5)
    .map((el) => ({
      selector: buildRobustSelector(el),
      scrollTop: Math.round(el.scrollTop),
      scrollLeft: Math.round(el.scrollLeft),
    }));

  return {
    url: window.location.href,
    scrollX: Math.round(window.scrollX),
    scrollY: Math.round(window.scrollY),
    scrollContainers,
    videos,
    inputs,
  };
}

async function restorePageSnapshot(snapshot: PageSnapshot): Promise<{ ok: boolean }> {
  // Restore scroll position (window + inner scrollable containers, with retry after dynamic render)
  const applyScrolls = () => {
    if (snapshot.scrollX || snapshot.scrollY) {
      window.scrollTo({ left: snapshot.scrollX, top: snapshot.scrollY, behavior: 'auto' });
    }
    for (const c of snapshot.scrollContainers ?? []) {
      try {
        const el = document.querySelector(c.selector);
        if (el) {
          el.scrollTop = c.scrollTop;
          el.scrollLeft = c.scrollLeft;
        }
      } catch {
        /* ignore */
      }
    }
  };
  applyScrolls();
  window.setTimeout(applyScrolls, 700);
  window.setTimeout(applyScrolls, 1500);

  // Restore video timestamps
  for (const vInfo of snapshot.videos) {
    const v =
      (document.querySelector(vInfo.selector) as HTMLVideoElement | null) ??
      document.querySelector('video');
    if (v) {
      if (v.readyState < 1) {
        await new Promise<void>((resolve) => {
          v.addEventListener('loadedmetadata', () => resolve(), { once: true });
          window.setTimeout(resolve, 4000);
        });
      }
      v.currentTime = vInfo.currentTime;
      if (!vInfo.paused) {
        v.play().catch(() => { /* autoplay may require gesture */ });
      }
    }
  }

  // Restore non-sensitive typed drafts (search queries, mid-message drafts, etc.)
  for (const inp of snapshot.inputs) {
    let el: Element | null = null;
    try {
      el = document.querySelector(inp.selector);
    } catch {
      el = null;
    }
    if (!el || isSensitiveField(el)) continue;
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      el.focus();
      setNativeValue(el, inp.value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } else if (inp.isContentEditable && el instanceof HTMLElement && el.isContentEditable) {
      el.focus();
      const sel = window.getSelection();
      if (sel) {
        const range = document.createRange();
        range.selectNodeContents(el);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      try {
        document.execCommand('insertText', false, inp.value);
      } catch {
        el.textContent = inp.value;
      }
    }
  }

  return { ok: true };
}

interface WeatherInput {
  tempNext3h: number;
  todayMin: number;
  todayMax: number;
  popNext3h: number;
  cloudCoverNext3h: number;
}

function compute3HourRating(w: WeatherInput): number {
  const range = Math.max(2, w.todayMax - w.todayMin);
  const baseline = w.todayMin + 0.6 * range;
  const tOpt = Math.min(27, Math.max(18, baseline));
  const sigma = Math.max(4.0, range / 2);

  const sTemp = 100 * Math.exp(-Math.pow(w.tempNext3h - tOpt, 2) / (2 * sigma * sigma));
  const sCloud = w.tempNext3h >= tOpt
    ? 60 + 0.4 * w.cloudCoverNext3h
    : 100 - 0.4 * w.cloudCoverNext3h;

  const popClamped = Math.min(100, Math.max(0, w.popNext3h));
  const pPop = 100 * Math.pow(popClamped / 100, 1.6);

  const score = (0.7 * sTemp + 0.3 * sCloud) - pPop;
  return Math.round(Math.max(0, Math.min(100, score)));
}

function estimateCloudCover(cond: string): number {
  const c = cond.toLowerCase();
  if (/clear|sunny/.test(c)) return 10;
  if (/mostly sunny|mostly clear|fair/.test(c)) return 25;
  if (/partly/.test(c)) return 50;
  if (/mostly cloudy|broken/.test(c)) return 75;
  if (/overcast|cloudy|fog|mist|haze/.test(c)) return 88;
  if (/rain|shower|storm|drizzle|thunder/.test(c)) return 95;
  return 45;
}

async function scrapeBriefing(source: 'calendar' | 'weather' | 'classroom'): Promise<{ items: string[] }> {
  const clean = (s?: string | null) => sanitizeUntrustedTextForLlm(s ?? '').replace(/\s+/g, ' ').trim();

  if (source === 'weather') {
    const tempEl = Array.from(document.querySelectorAll('#wob_tm')).find((el) => isRenderedElement(el)) ?? document.querySelector('#wob_tm');
    const curTemp = parseFloat(clean(tempEl?.textContent));
    const cond = clean(document.querySelector('#wob_dc')?.textContent);

    // Filter by isRenderedElement so hidden Fahrenheit (.wob_t with display:none) is never mixed with Celsius!
    const dayTemps = Array.from(document.querySelectorAll('.wob_df:first-child .wob_t'))
      .filter((el) => isRenderedElement(el))
      .map((el) => parseFloat(clean(el.textContent)))
      .filter((n) => !Number.isNaN(n) && n > -40 && n < 60);
    const todayMax = dayTemps.length ? Math.max(...dayTemps) : (Number.isNaN(curTemp) ? 32 : curTemp + 4);
    const todayMin = dayTemps.length >= 2 ? Math.min(...dayTemps) : (Number.isNaN(curTemp) ? 24 : curTemp - 4);
    const tempVal = Number.isNaN(curTemp) ? Math.round((todayMin + todayMax) / 2) : curTemp;
    const avgTemp = Math.round(((todayMin + todayMax) / 2) * 10) / 10;

    // Switch Google Weather chart to Precipitation mode and read next-3h chance of rain %
    const rainTab =
      (document.querySelector('#wob_rain') as HTMLElement | null) ??
      (Array.from(document.querySelectorAll('button, [role="tab"], [role="button"]')).find(
        (el) => /^precipitation$/i.test(clean(el.textContent))
      ) as HTMLElement | undefined) ??
      null;
    if (rainTab) {
      rainTab.click();
      await new Promise<void>((r) => window.setTimeout(r, 450));
    }

    const precipNodes = Array.from(document.querySelectorAll('#wob_pg [aria-label*="%"], #wob_pg text, #wob_pg span'))
      .map((el) => clean(el.getAttribute('aria-label') || el.textContent))
      .map((t) => {
        const m = t.match(/(\d{1,3})\s*%/);
        return m ? parseInt(m[1], 10) : NaN;
      })
      .filter((n) => !Number.isNaN(n) && n >= 0 && n <= 100);

    const fallbackPop = parseFloat(clean(document.querySelector('#wob_pp')?.textContent).replace(/[^0-9.]/g, '')) || 0;
    const popNext3h = precipNodes.length ? Math.max(...precipNodes.slice(0, 2)) : fallbackPop;

    const cloudCover = estimateCloudCover(cond);
    const rating100 = compute3HourRating({
      tempNext3h: tempVal,
      todayMin,
      todayMax,
      popNext3h,
      cloudCoverNext3h: cloudCover,
    });
    const rating10 = (rating100 / 10).toFixed(1);

    if (!Number.isNaN(curTemp) || cond) {
      return {
        items: [
          `Current Temp: ${tempVal}°C${cond ? ` (${cond})` : ''}`,
          `Today's Avg: ${avgTemp}°C (${todayMin}–${todayMax}°C)`,
          `Chance of Rain (next 3h): ${popNext3h}%`,
          `Next 3h Rating: ${rating10} / 10`,
        ],
      };
    }
    return { items: [] };
  }

  if (source === 'calendar') {
    const rawChips = Array.from(
      document.querySelectorAll('[data-eventchip], [data-eventid][role="button"]')
    )
      .filter((el) => isRenderedElement(el))
      .map((el) => clean(el.getAttribute('aria-label') || el.textContent))
      .filter(
        (t) =>
          t.length >= 3 &&
          t.length <= 220 &&
          !/google account|google membership|google apps|create|menu|search|today|settings|support/i.test(t)
      );

    const formatted = rawChips
      .map((raw) => {
        // e.g. "7:58pm to 7:59pm, Assignment: PandaPilot Assignment , Calendar: PandaPilot, No location, 1 December 2026..."
        const parts = raw.split(',').map((p) => p.trim()).filter(Boolean);
        // Skip untitled / empty time-block slots (e.g. "9am1 December 2026 at 9am to 2 December 2026 at 4pm")
        if (parts.length < 2 || /\bat\s+\d{1,2}(?::\d{2})?\s*[ap]m\s+to\b/i.test(raw)) return '';
        const timeRange = parts[0] ?? '';
        const timeMatch = timeRange.match(/(\d{1,2}(?::\d{2})?\s*[ap]m)\s*(?:to|–|-)\s*(\d{1,2}(?::\d{2})?\s*[ap]m)/i);
        const singleTime = timeRange.match(/(\d{1,2}(?::\d{2})?\s*[ap]m)/i);
        const startTime = timeMatch?.[1] ?? singleTime?.[1] ?? '';
        const endTime = timeMatch?.[2] ?? startTime;

        const rawTitle = (parts[1] ?? '')
          .replace(/Calendar:.*$/i, '')
          .replace(/\s+/g, ' ')
          .trim();
        const isDeadline = /^assignment:|deadline|due|submit/i.test(rawTitle);
        const cleanTitle = rawTitle.replace(/^assignment:\s*/i, '').trim();
        if (!cleanTitle || /^\d{1,2}(?::\d{2})?\s*[ap]m/i.test(cleanTitle)) return '';

        if (isDeadline && endTime) return `${cleanTitle} — Last by ${endTime}`;
        if (startTime) return `${cleanTitle} — Starts at ${startTime}`;
        return cleanTitle;
      })
      .filter(Boolean);

    return { items: Array.from(new Set(formatted)).slice(0, 8) };
  }

  // classroom
  const rawLinks = Array.from(
    document.querySelectorAll('a[href*="/c/"][href*="/a/"], li[role="listitem"] a')
  ).filter((el) => isRenderedElement(el));

  const dueRe = /(Today|Tomorrow|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|[A-Z][a-z]{2}\s+\d{1,2}),?\s*(\d{1,2}:\d{2}(?:\s*[AP]M)?)/i;
  const formattedDeadlines = rawLinks
    .map((el) => {
      // innerText preserves newlines between Assignment Name, Class Name, and Due Time
      const lines = ((el as HTMLElement).innerText || el.textContent || '')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !/^(assignment|assigned|missing|done|to-do|all classes|no due date|this week|next week|later)$/i.test(l));
      if (!lines.length) return '';

      const joined = lines.join(' ');
      const m = joined.match(dueRe);
      const dueStr = m ? `${m[1]}, ${m[2]}` : '';

      const nonDue = lines.filter((l) => !dueRe.test(l) && !/^(Today|Tomorrow|\d{1,2}:\d{2})$/i.test(l));
      const assignName = nonDue[0] ?? '';
      const className = nonDue[1] ?? '';

      if (!assignName) return '';
      if (className && dueStr) return `${className} - ${assignName} - Last by ${dueStr}`;
      if (dueStr) return `${assignName} - Last by ${dueStr}`;
      return className ? `${className} - ${assignName}` : assignName;
    })
    .filter(Boolean);

  return { items: Array.from(new Set(formattedDeadlines)).slice(0, 8) };
}

const SECTION_HEADING_OR_ACTION_TAGS = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'button',
  'a',
  'label',
  'summary',
]);
const SECTION_HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const INTERACTIVE_ROLES = new Set(['button', 'tab', 'menuitem', 'link']);
const MAX_SECTION_TEXT_CHARS = 240;
const MAX_PAGE_SECTIONS = 140;
const MAX_PAGE_SECTION_TOTAL_CHARS = 22_000;
const MAX_PAGE_LINKS = 100;

function resolveElementHref(el: Element): string | undefined {
  const raw = el instanceof HTMLAnchorElement ? el.getAttribute('href') : null;
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('#') || /^(javascript|mailto|tel|data):/i.test(trimmed)) {
    return undefined;
  }
  try {
    const resolved = new URL(trimmed, window.location.href);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return undefined;
    return resolved.href;
  } catch {
    return undefined;
  }
}

function humanizeUrlSlug(href: string): string {
  try {
    const u = new URL(href);
    const parts = u.pathname.split('/').filter(Boolean);
    const last = parts[parts.length - 1] ?? u.hostname;
    return decodeURIComponent(last)
      .replace(/\.[a-z0-9]{1,5}$/i, '')
      .replace(/[-_]+/g, ' ')
      .trim()
      .slice(0, 80);
  } catch {
    return '';
  }
}

function extractNavigableLinks(): PageLink[] {
  const currentBase = `${window.location.origin}${window.location.pathname}${window.location.search}`;
  const currentOrigin = window.location.origin;

  const anchors = Array.from(document.querySelectorAll('a[href]'));
  const byUrl = new Map<string, PageLink & { sameOrigin: boolean; areaRank: number }>();

  const areaRankMap: Record<PageLink['area'], number> = {
    nav: 0,
    header: 1,
    main: 2,
    sidebar: 3,
    footer: 4,
  };

  for (const el of anchors) {
    if (el.closest('#pandapilot-shadow-root, script, style, noscript, template')) continue;
    const href = resolveElementHref(el);
    if (!href) continue;

    let parsed: URL;
    try {
      parsed = new URL(href);
    } catch {
      continue;
    }

    const normalizedBase = `${parsed.origin}${parsed.pathname}${parsed.search}`;
    if (normalizedBase === currentBase) continue;

    const area: PageLink['area'] = el.closest('nav, [role="navigation"]')
      ? 'nav'
      : el.closest('header')
        ? 'header'
        : el.closest('footer')
          ? 'footer'
          : el.closest('aside, [role="complementary"]')
            ? 'sidebar'
            : 'main';

    const visible = isRenderedElement(el);
    const rawText = normText(
      (el as HTMLElement).innerText ||
        el.textContent ||
        el.getAttribute('aria-label') ||
        el.getAttribute('title')
    );
    const text = (rawText || humanizeUrlSlug(href)).slice(0, 140);
    if (text.length < 2) continue;

    const selector = visible ? buildRobustSelector(el) : '';
    const dedupeKey = `${normalizedBase}${parsed.hash && parsed.hash !== '#' ? parsed.hash : ''}`;
    const existing = byUrl.get(dedupeKey);
    const candidate: PageLink & { sameOrigin: boolean; areaRank: number } = {
      selector,
      text,
      href,
      area,
      visible,
      sameOrigin: parsed.origin === currentOrigin,
      areaRank: areaRankMap[area],
    };

    if (!existing) {
      byUrl.set(dedupeKey, candidate);
    } else if (
      (!existing.visible && candidate.visible) ||
      (existing.visible === candidate.visible && candidate.text.length > existing.text.length)
    ) {
      byUrl.set(dedupeKey, candidate);
    }
  }

  return Array.from(byUrl.values())
    .sort((a, b) => {
      if (a.sameOrigin !== b.sameOrigin) return a.sameOrigin ? -1 : 1;
      if (a.areaRank !== b.areaRank) return a.areaRank - b.areaRank;
      if (a.visible !== b.visible) return a.visible ? -1 : 1;
      return 0;
    })
    .slice(0, MAX_PAGE_LINKS)
    .map(({ selector, text, href, area, visible }) => ({
      selector,
      text,
      href,
      area,
      visible,
    }));
}

function extractPageSections(): {
  url: string;
  title: string;
  sections: PageSection[];
  links: PageLink[];
} {
  const primaryQuery =
    'h1, h2, h3, h4, h5, h6, p, li, tr, dt, dd, blockquote, summary, button, a, label, [role="heading"], [role="button"], [role="tab"], [role="menuitem"], [role="link"]';
  const candidates = Array.from(document.querySelectorAll(primaryQuery));

  interface RawSectionCandidate extends PageSection {
    order: number;
    isPriority: boolean;
  }

  const deduped: RawSectionCandidate[] = [];
  const seenIndexByText = new Map<string, number>();

  const considerElement = (el: Element, isLeafFallback = false) => {
    if (
      el.closest('#pandapilot-shadow-root, script, style, noscript, template, svg, head, [hidden]')
    ) {
      return;
    }
    if (el.getAttribute('aria-hidden') === 'true') return;
    if (!isRenderedElement(el)) return;

    if (
      isLeafFallback &&
      el.querySelector('p, div, ul, ol, table, section, article, h1, h2, h3, h4, h5, h6')
    ) {
      return;
    }

    const rawText = normText(
      (el as HTMLElement).innerText ||
        el.textContent ||
        el.getAttribute('aria-label') ||
        el.getAttribute('title')
    );
    if (!rawText) return;

    const tag = el.tagName.toLowerCase();
    const role = (el.getAttribute('role') ?? '').toLowerCase();
    const isInteractive =
      tag === 'button' ||
      tag === 'a' ||
      tag === 'summary' ||
      INTERACTIVE_ROLES.has(role);
    const isPriority =
      SECTION_HEADING_OR_ACTION_TAGS.has(tag) ||
      role === 'heading' ||
      INTERACTIVE_ROLES.has(role);

    if (isLeafFallback && (rawText.length < 8 || rawText.length > MAX_SECTION_TEXT_CHARS)) {
      return;
    }
    const minLen = isPriority ? 2 : 4;
    if (rawText.length < minLen) return;

    const text =
      rawText.length > MAX_SECTION_TEXT_CHARS
        ? `${rawText.slice(0, MAX_SECTION_TEXT_CHARS - 1).trimEnd()}…`
        : rawText;
    const key = text.toLowerCase();
    const href = resolveElementHref(el);

    const existingIdx = seenIndexByText.get(key);
    if (existingIdx !== undefined) {
      const existing = deduped[existingIdx];
      if (!existing.isPriority && isPriority) {
        deduped[existingIdx] = {
          selector: buildRobustSelector(el),
          tag,
          text,
          ...(href ? { href } : {}),
          ...(isInteractive ? { interactive: true } : {}),
          order: existing.order,
          isPriority,
        };
      }
      return;
    }

    seenIndexByText.set(key, deduped.length);
    deduped.push({
      selector: buildRobustSelector(el),
      tag,
      text,
      ...(href ? { href } : {}),
      ...(isInteractive ? { interactive: true } : {}),
      order: deduped.length,
      isPriority,
    });
  };

  for (const el of candidates) {
    considerElement(el, false);
  }

  // Fallback for React/div-heavy SPAs that render content inside generic spans/divs/cells
  if (deduped.length < 40) {
    const leafCandidates = Array.from(
      document.querySelectorAll('td, th, figcaption, div, span')
    );
    for (const el of leafCandidates) {
      considerElement(el, true);
      if (deduped.length >= MAX_PAGE_SECTIONS) break;
    }
  }

  let selected: RawSectionCandidate[];
  if (deduped.length <= MAX_PAGE_SECTIONS) {
    selected = deduped;
  } else {
    const headingsAndControls = deduped
      .filter((c) => SECTION_HEADING_TAGS.has(c.tag) || c.interactive)
      .slice(0, 50);
    const pickedOrders = new Set(headingsAndControls.map((h) => h.order));
    const remaining = deduped.filter((c) => !pickedOrders.has(c.order));
    const slotsLeft = MAX_PAGE_SECTIONS - headingsAndControls.length;

    const sampled: RawSectionCandidate[] = [];
    if (slotsLeft > 0 && remaining.length > 0) {
      const step = remaining.length / slotsLeft;
      for (let i = 0; i < slotsLeft; i++) {
        const idx = Math.min(remaining.length - 1, Math.floor(i * step));
        sampled.push(remaining[idx]);
      }
    }

    selected = [...headingsAndControls, ...sampled].sort((a, b) => a.order - b.order);
  }

  const sections: PageSection[] = [];
  let totalChars = 0;
  for (const item of selected) {
    if (totalChars + item.text.length > MAX_PAGE_SECTION_TOTAL_CHARS) {
      if (sections.length === 0) {
        sections.push({
          selector: item.selector,
          tag: item.tag,
          text: item.text.slice(0, MAX_PAGE_SECTION_TOTAL_CHARS),
          ...(item.href ? { href: item.href } : {}),
          ...(item.interactive ? { interactive: true } : {}),
        });
      }
      break;
    }
    sections.push({
      selector: item.selector,
      tag: item.tag,
      text: item.text,
      ...(item.href ? { href: item.href } : {}),
      ...(item.interactive ? { interactive: true } : {}),
    });
    totalChars += item.text.length;
  }

  return {
    url: window.location.href,
    title: document.title || window.location.hostname,
    sections,
    links: extractNavigableLinks(),
  };
}

function findElementByQuote(quote: string): Element | null {
  const needle = normText(quote).toLowerCase();
  if (!needle || needle.length < 3) return null;

  const candidates = Array.from(
    document.querySelectorAll(
      'h1, h2, h3, h4, h5, h6, p, li, tr, td, th, dt, dd, blockquote, summary, button, a, label, [role="heading"], [role="button"], [role="tab"], span, div'
    )
  ).filter((el) => !el.closest('#pandapilot-shadow-root') && isRenderedElement(el));

  const exact = candidates
    .filter((el) => normText(el.textContent).toLowerCase() === needle)
    .sort((a, b) => a.querySelectorAll('*').length - b.querySelectorAll('*').length);
  if (exact.length) return exact[0];

  const substringMatches = candidates
    .filter((el) => normText(el.textContent).toLowerCase().includes(needle))
    .sort((a, b) => (a.textContent?.length ?? 0) - (b.textContent?.length ?? 0));
  if (substringMatches.length) return substringMatches[0];

  const tokens = needle.split(/[^a-z0-9]+/i).filter((t) => t.length >= 3);
  if (!tokens.length) return null;

  let bestEl: Element | null = null;
  let bestScore = 0;
  for (const el of candidates) {
    const text = normText(el.textContent).toLowerCase();
    if (!text || text.length > 600) continue;
    const hits = tokens.filter((t) => text.includes(t)).length;
    const ratio = hits / tokens.length;
    if (ratio >= 0.6) {
      const score = ratio * 10 - text.length * 0.005;
      if (score > bestScore) {
        bestScore = score;
        bestEl = el;
      }
    }
  }
  return bestEl;
}

function spotlightByText(payload: {
  quote: string;
  message: string;
  detail?: string;
  matchNumber?: number;
  matchTotal?: number;
}): { ok: boolean; matchedSelector?: string; error?: string } {
  const el = findElementByQuote(payload.quote);
  if (!el) {
    return {
      ok: false,
      error: `Could not locate "${payload.quote.slice(0, 60)}" on this page.`,
    };
  }
  const selector = buildRobustSelector(el);
  return highlightElement({
    selector,
    message: payload.message,
    detail: payload.detail,
    variant: 'spotlight',
    matchNumber: payload.matchNumber,
    matchTotal: payload.matchTotal,
    fallbackText: payload.quote,
  });
}

function clickNavElement(
  selector: string,
  fallbackText?: string
): { ok: boolean; clickedText?: string; error?: string } {
  let el: Element | null = null;
  if (selector) {
    try {
      const candidate = document.querySelector(selector);
      if (candidate && isRenderedElement(candidate)) el = candidate;
    } catch {
      el = null;
    }
  }
  if (!el && fallbackText) {
    el = findElementByQuote(fallbackText);
  }
  if (!el) {
    return { ok: false, error: 'Target button or tab was not found on this page.' };
  }

  if (isFinalSubmitElement(el) || isSensitiveField(el)) {
    return {
      ok: false,
      error: 'Blocked by Safety Gate: will not auto-click submit/payment/sensitive actions.',
    };
  }

  const clickedText = resolveLabelText(el);
  if (el instanceof HTMLElement) {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.focus?.();
    el.click();
    return { ok: true, clickedText };
  }
  return { ok: false, error: 'Target element is not clickable.' };
}

// Lightweight active-tab heartbeat for Surfie's real-time Health tab (~15s while tab is visible)
if (window.top === window) {
  const sendTabHeartbeat = () => {
    if (document.visibilityState === 'visible') {
      void emitTelemetryHeartbeat('tab', window.location.hostname || undefined);
    }
  };
  sendTabHeartbeat();
  window.setInterval(sendTabHeartbeat, HEALTH_THRESHOLDS.heartbeatIntervalMs);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') sendTabHeartbeat();
  });
}
chrome.runtime.onMessage.addListener((message: PandaMessage, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;
  const isTopFrame = window === window.top;

  switch (message.type) {
    case 'PING_PAGE': {
      if (!isTopFrame) return false;
      sendResponse(buildPageContext());
      return false;
    }
    case 'HIGHLIGHT_ELEMENT': {
      if (!isTopFrame) return false;
      const res = highlightElement(message.payload);
      sendResponse(res);
      return false;
    }
    case 'CLEAR_HIGHLIGHTS': {
      if (!isTopFrame) return false;
      clearHighlights();
      sendResponse({ ok: true });
      return false;
    }
    case 'EXTRACT_VISIBLE_DOM': {
      if (!isTopFrame) return false;
      sendResponse({
        elements: extractVisibleInteractiveDom(),
        url: window.location.href,
      });
      return false;
    }
    case 'EXTRACT_PAGE_SECTIONS': {
      sendResponse(extractPageSections());
      return false;
    }
    case 'SPOTLIGHT_BY_TEXT': {
      sendResponse(spotlightByText(message.payload));
      return false;
    }
    case 'CLICK_NAV_ELEMENT': {
      sendResponse(
        clickNavElement(message.payload.selector, message.payload.fallbackText)
      );
      return false;
    }
    case 'CAPTURE_PARKING_CONTEXT': {
      if (!isTopFrame) return false;
      sendResponse(captureParkingContext());
      return false;
    }
    case 'FILL_SAFE_FIELDS': {
      if (!isTopFrame) return false;
      const result = fillSafeFields(message.payload.fields);
      sendResponse(result);
      return false;
    }
    case 'START_RECORDING': {
      const res = startRecording();
      if (isTopFrame) sendResponse(res);
      return false;
    }
    case 'STOP_RECORDING': {
      const res = stopRecording();
      if (isTopFrame) sendResponse(res);
      return false;
    }
    case 'REPLAY_STEP': {
      if (!isTopFrame) {
        // Subframes only answer if they actually own the target element, so they don't shadow the top frame.
        if (!resolveStepElement(message.payload.step)) return false;
      }
      replayStep(
        message.payload.step,
        Boolean(message.payload.confirmed),
        message.payload.expectedLabel
      ).then(sendResponse);
      return true;
    }
    case 'CAPTURE_SNAPSHOT': {
      if (!isTopFrame) return false;
      sendResponse(capturePageSnapshot());
      return false;
    }
    case 'RESTORE_SNAPSHOT': {
      if (!isTopFrame) return false;
      restorePageSnapshot(message.payload.snapshot).then(sendResponse);
      return true;
    }
    case 'SCRAPE_BRIEFING': {
      if (!isTopFrame) return false;
      scrapeBriefing(message.payload.source).then(sendResponse);
      return true;
    }
    default:
      return false;
  }
});
