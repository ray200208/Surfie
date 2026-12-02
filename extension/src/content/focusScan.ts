import type {
  ExcludedScannedField,
  FocusScanPageRequest,
  FocusScanPageResponse,
  FocusScanStats,
  ScannedField,
  ScannedFieldKind,
  ScannedOption,
} from '../features/forms/focus/scanMessages';
import {
  getSensitiveFieldReason,
  isHashedOrOpaqueIdentifier,
  isOtpInputMetadata,
} from '../features/forms/focus/fieldSafety';
import { sanitizeUntrustedTextForLlm } from '../shared/securitySanitizer';

const MAX_FIELDS = 500;
export const SURFIE_ID_ATTR = 'data-surfie-field-id';
let globalNextTagId = 0;

type ControlElement = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLElement;

interface ScanContext {
  elements: ScannedField[];
  excluded: ExcludedScannedField[];
  stats: FocusScanStats;
  visitedRoots: Set<Document | ShadowRoot>;
  scannedControls: number;
  nextId: number;
  pageTitle: string;
}

interface Candidate {
  element: ControlElement;
  root: Document | ShadowRoot;
  selector: string;
  label: string;
  placeholder: string;
  name: string;
  type: string;
  autocomplete: string;
  required: boolean;
  disabled: boolean;
  readOnly: boolean;
  hasValue: boolean;
  groupHint: string;
  kind: ScannedFieldKind;
  inputType: string;
  options: ScannedOption[];
  nearbyText: string;
  customWidget?: boolean;
  ariaGroupKey?: string;
  ariaGroupLabel?: string;
}

function isInput(el: Element): el is HTMLInputElement {
  return el.tagName.toLowerCase() === 'input';
}

function isTextArea(el: Element): el is HTMLTextAreaElement {
  return el.tagName.toLowerCase() === 'textarea';
}

function isSelect(el: Element): el is HTMLSelectElement {
  return el.tagName.toLowerCase() === 'select';
}

function isAriaToggle(el: Element): boolean {
  const role = el.getAttribute('role')?.toLowerCase();
  return (role === 'radio' || role === 'checkbox') && el instanceof HTMLElement;
}

function isAriaSelect(el: Element): boolean {
  const role = el.getAttribute('role')?.toLowerCase();
  return (role === 'combobox' || role === 'listbox') && el instanceof HTMLElement;
}

function rootQuery(root: Document | ShadowRoot, selector: string): Element[] {
  try {
    return Array.from(root.querySelectorAll(selector));
  } catch {
    return [];
  }
}

function escapeCss(value: string): string {
  if (typeof CSS !== 'undefined' && CSS.escape) return CSS.escape(value);
  return value.replace(/[^a-zA-Z0-9_-]/g, (character) => `\\${character}`);
}

function selectorMatches(root: Document | ShadowRoot, selector: string): number {
  try {
    return root.querySelectorAll(selector).length;
  } catch {
    return 0;
  }
}

function tagElement(element: Element): string {
  const existing = element.getAttribute(SURFIE_ID_ATTR);
  if (existing) return existing;
  const tagId = `sf-${globalNextTagId++}`;
  element.setAttribute(SURFIE_ID_ATTR, tagId);
  return tagId;
}

function buildUniqueSelector(element: Element, root: Document | ShadowRoot): string {
  const surfieId = element.getAttribute(SURFIE_ID_ATTR);
  if (surfieId) {
    const bySurfieId = `[${SURFIE_ID_ATTR}="${escapeCss(surfieId)}"]`;
    if (selectorMatches(root, bySurfieId) === 1) return bySurfieId;
  }

  if (element.id) {
    const byId = `#${escapeCss(element.id)}`;
    if (selectorMatches(root, byId) === 1) return byId;
  }

  const tag = element.tagName.toLowerCase();
  const name = element.getAttribute('name');
  if (name) {
    const byName = `${tag}[name="${escapeCss(name)}"]`;
    if (selectorMatches(root, byName) === 1) return byName;
  }

  const parts: string[] = [];
  let current: Element | null = element;
  while (current && current.getRootNode() === root) {
    const currentTag = current.tagName.toLowerCase();
    const parentElement: Element | null = current.parentElement;
    if (!parentElement) {
      parts.unshift(currentTag);
      break;
    }
    const siblings: Element[] = Array.from(parentElement.children).filter(
      (child: Element) => child.tagName === currentTag.toUpperCase()
    );
    const currentIndex = siblings.indexOf(current);
    parts.unshift(`${currentTag}:nth-of-type(${currentIndex + 1})`);
    const path = parts.join(' > ');
    if (selectorMatches(root, path) === 1) return path;
    current = parentElement;
  }
  return parts.join(' > ') || tag;
}

function textFromIds(root: Document | ShadowRoot, ids: string): string {
  return ids
    .split(/\s+/)
    .map((id) => {
      try {
        return root.querySelector(`#${escapeCss(id)}`)?.textContent?.trim() ?? '';
      } catch {
        return '';
      }
    })
    .filter(Boolean)
    .join(' ');
}

function formatAutocompleteHint(autocomplete: string): string {
  const token = autocomplete
    .trim()
    .split(/\s+/)
    .filter((part) => part && part !== 'on' && part !== 'off' && !part.startsWith('section-'))
    .pop();
  if (!token) return '';
  const cleaned = token.replace(/[-_]+/g, ' ').trim();
  return cleaned ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1) : '';
}

function cleanLabelText(raw: string | null | undefined): string {
  return sanitizeUntrustedTextForLlm(raw ?? '').slice(0, 120);
}

function isStealthHoneypotInput(el: ControlElement): boolean {
  if (!isInput(el) && !isTextArea(el)) return false;
  if (isInput(el)) {
    const t = (el.getAttribute('type') ?? 'text').toLowerCase();
    if (['hidden', 'checkbox', 'radio', 'file', 'submit', 'button', 'reset', 'image'].includes(t)) {
      return false;
    }
  }
  try {
    const style = el.ownerDocument.defaultView?.getComputedStyle(el);
    if (!style || style.display === 'none' || style.visibility === 'hidden') return false;
    const rect = el.getBoundingClientRect();
    const zeroOpacity = parseFloat(style.opacity || '1') < 0.05;
    const tinyClipped = rect.width > 0 && rect.width <= 2 && rect.height <= 2;
    const offscreen = rect.right < -200 || rect.left > (window.innerWidth || 1280) + 1200;
    const clipHidden = Boolean(style.clipPath && /inset\(\s*100%/i.test(style.clipPath));
    return zeroOpacity || tinyClipped || offscreen || clipHidden;
  } catch {
    return false;
  }
}

function wrapperLabelFallback(el: Element): string {
  let wrapper = el.parentElement;
  for (let depth = 0; depth < 3 && wrapper; depth += 1) {
    const controlsInWrapper = wrapper.querySelectorAll('input, select, textarea, [role="radio"], [role="checkbox"]');
    if (controlsInWrapper.length > 1) break;

    let prev = wrapper.previousElementSibling;
    while (prev) {
      if (!prev.querySelector('input, select, textarea, [role="radio"], [role="checkbox"]')) {
        const text = cleanLabelText(prev.textContent);
        if (text) return text;
      }
      prev = prev.previousElementSibling;
    }

    for (const child of Array.from(wrapper.children)) {
      if (child === el || child.contains(el)) continue;
      if (child.querySelector('input, select, textarea, [role="radio"], [role="checkbox"]')) continue;
      const text = cleanLabelText(child.textContent);
      if (text) return text;
    }
    wrapper = wrapper.parentElement;
  }
  return '';
}

function geometricLabelFallback(el: Element): string {
  const container = el.parentElement?.parentElement ?? el.parentElement;
  if (!container) return '';
  const targetRect = el.getBoundingClientRect();
  if (targetRect.width === 0 && targetRect.height === 0) return '';

  let bestText = '';
  let bestDistance = 64;
  const candidates = container.querySelectorAll('label, span, p, div, legend, h1, h2, h3, h4, h5, h6');
  for (const node of Array.from(candidates)) {
    if (node === el || node.contains(el) || el.contains(node)) continue;
    if (node.querySelector('input, select, textarea, [role="radio"], [role="checkbox"]')) continue;
    const text = cleanLabelText(node.textContent);
    if (!text) continue;
    const rect = node.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;

    const isAbove = rect.bottom <= targetRect.top + 4 && targetRect.top - rect.bottom <= bestDistance &&
      Math.abs(rect.left - targetRect.left) <= 120;
    const isLeft = rect.right <= targetRect.left + 4 && targetRect.left - rect.right <= bestDistance &&
      Math.abs(rect.top - targetRect.top) <= 24;

    if (isAbove || isLeft) {
      const distance = isAbove ? targetRect.top - rect.bottom : targetRect.left - rect.right;
      if (distance < bestDistance) {
        bestDistance = distance;
        bestText = text;
      }
    }
  }
  return bestText;
}

function resolveLabel(el: Element, root: Document | ShadowRoot): string {
  if (el.id) {
    try {
      const label = root.querySelector(`label[for="${escapeCss(el.id)}"]`);
      if (label?.textContent?.trim()) return cleanLabelText(label.textContent);
    } catch {
      // Continue through the label fallbacks.
    }
  }

  const wrapping = cleanLabelText(el.closest('label')?.textContent);
  if (wrapping) return wrapping;

  const ariaLabelledBy = el.getAttribute('aria-labelledby');
  if (ariaLabelledBy) {
    const labelledText = cleanLabelText(textFromIds(root, ariaLabelledBy));
    if (labelledText) return labelledText;
  }

  const ariaLabel = cleanLabelText(el.getAttribute('aria-label'));
  if (ariaLabel) return ariaLabel;

  if (isAriaToggle(el)) {
    const ownText = cleanLabelText(el.textContent);
    if (ownText) return ownText;
  }

  const placeholder = cleanLabelText(el.getAttribute('placeholder'));
  if (placeholder) return placeholder;

  const ariaDescribedBy = el.getAttribute('aria-describedby');
  if (ariaDescribedBy) {
    const describedText = cleanLabelText(textFromIds(root, ariaDescribedBy));
    if (describedText) return describedText;
  }

  const title = cleanLabelText(el.getAttribute('title'));
  if (title) return title;

  let sibling = el.previousElementSibling;
  while (sibling) {
    const text = cleanLabelText(sibling.textContent);
    if (text) return text;
    sibling = sibling.previousElementSibling;
  }

  const wrapperText = wrapperLabelFallback(el);
  if (wrapperText) return wrapperText;

  const nearbyText = geometricLabelFallback(el);
  if (nearbyText) return nearbyText;

  const rawName = el.getAttribute('name')?.trim() ?? '';
  if (rawName && !isHashedOrOpaqueIdentifier(rawName)) return rawName;

  const autocompleteHint = formatAutocompleteHint(el.getAttribute('autocomplete') ?? '');
  if (autocompleteHint) return autocompleteHint;

  const fieldsetLegend = cleanLabelText(el.closest('fieldset')?.querySelector(':scope > legend')?.textContent);
  if (fieldsetLegend) return fieldsetLegend;

  return !isHashedOrOpaqueIdentifier(rawName) ? rawName || 'Form field' : 'Form field';
}

function precedingHeading(el: Element): string {
  let current: Element | null = el;
  while (current) {
    let sibling = current.previousElementSibling;
    while (sibling) {
      if (/^H[1-6]$/.test(sibling.tagName)) {
        const text = sibling.textContent?.trim();
        if (text) return text;
      }
      const nested = sibling.querySelector('h1, h2, h3, h4, h5, h6');
      if (nested?.textContent?.trim()) return nested.textContent.trim();
      sibling = sibling.previousElementSibling;
    }
    current = current.parentElement;
  }
  return '';
}

function groupHintFor(el: Element): string {
  const fieldsetLegend = el.closest('fieldset')?.querySelector(':scope > legend')?.textContent?.trim();
  if (fieldsetLegend) return fieldsetLegend;
  return (
    precedingHeading(el) ||
    el.closest('section[aria-label], [role="group"][aria-label], [aria-label]')?.getAttribute('aria-label')?.trim() ||
    ''
  );
}

function hasHiddenAncestor(el: Element): boolean {
  let current: Element | null = el;
  while (current) {
    if (current.hasAttribute('hidden')) return true;
    try {
      const style = current.ownerDocument.defaultView?.getComputedStyle(current);
      if (style?.display === 'none' || style?.visibility === 'hidden') return true;
    } catch {
      return true;
    }
    if (current.parentElement) {
      current = current.parentElement;
      continue;
    }
    const root = current.getRootNode();
    current = root.nodeType === Node.DOCUMENT_FRAGMENT_NODE && 'host' in root
      ? (root as ShadowRoot).host
      : null;
  }
  return false;
}

function hasVisibleAssociatedLabel(el: Element, root: Document | ShadowRoot): boolean {
  if (el.id) {
    try {
      const explicitLabel = root.querySelector(`label[for="${escapeCss(el.id)}"]`);
      if (explicitLabel && !hasHiddenAncestor(explicitLabel)) return true;
    } catch {
      // Ignore invalid selector.
    }
  }
  const wrappingLabel = el.closest('label');
  return Boolean(wrappingLabel && !hasHiddenAncestor(wrappingLabel));
}

function sensitiveReason(
  el: ControlElement,
  label: string
): string | null {
  const style = el.ownerDocument.defaultView?.getComputedStyle(el) as
    | (CSSStyleDeclaration & { webkitTextSecurity?: string })
    | undefined;
  try {
    return getSensitiveFieldReason({
      type: isInput(el) ? (el.getAttribute('type') ?? 'text') : '',
      autocomplete: el.getAttribute('autocomplete') ?? '',
      name: el.getAttribute('name') ?? '',
      id: el.getAttribute('id') ?? '',
      label,
      placeholder: el.getAttribute('placeholder') ?? '',
      ariaLabel: el.getAttribute('aria-label') ?? '',
      webkitTextSecurity: style?.webkitTextSecurity,
    });
  } catch {
    return 'could not verify field safety';
  }
}

function isOtpBox(el: HTMLInputElement): boolean {
  return isOtpInputMetadata(
    el.maxLength,
    el.getAttribute('type') ?? 'text',
    el.getAttribute('inputmode') ?? '',
    el.getAttribute('pattern') ?? ''
  );
}

function findOtpRows(root: Document | ShadowRoot): Set<HTMLInputElement> {
  const result = new Set<HTMLInputElement>();
  const allInputs = rootQuery(root, 'input').filter(isInput);
  const byParent = new Map<Element, HTMLInputElement[]>();
  allInputs.forEach((input) => {
    const parent = input.parentElement;
    if (!parent) return;
    const container =
      parent.querySelectorAll('input').length === 1 && parent.parentElement
        ? parent.parentElement
        : parent;
    const siblings = byParent.get(container) ?? [];
    siblings.push(input);
    byParent.set(container, siblings);
  });

  for (const siblings of byParent.values()) {
    let run: HTMLInputElement[] = [];
    const flush = () => {
      if (run.length >= 4 && run.length <= 8) run.forEach((input) => result.add(input));
      run = [];
    };
    for (const input of siblings) {
      if (isOtpBox(input) && !hasHiddenAncestor(input)) run.push(input);
      else flush();
    }
    flush();
  }
  return result;
}

function nextInlineLabelText(el: Element): string {
  // 1. Immediate text node right after `<input type="radio"> Male`
  let node: ChildNode | null = el.nextSibling;
  while (node) {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = cleanLabelText(node.textContent);
      if (text) return text;
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const siblingEl = node as Element;
      const tag = siblingEl.tagName.toLowerCase();
      if (tag === 'input' || tag === 'select' || tag === 'textarea' || tag === 'br') break;
      if (siblingEl.querySelector('input, select, textarea, [role="radio"], [role="checkbox"]')) break;
      const text = cleanLabelText(siblingEl.textContent);
      if (text) return text;
      break;
    }
    node = node.nextSibling;
  }
  return '';
}

function optionLabelFor(el: Element, root: Document | ShadowRoot): string {
  if (el.id) {
    try {
      const explicit = root.querySelector(`label[for="${escapeCss(el.id)}"]`);
      const text = cleanLabelText(explicit?.textContent);
      if (text) return text;
    } catch {
      // Continue through fallbacks.
    }
  }

  const wrapping = cleanLabelText(el.closest('label')?.textContent);
  if (wrapping) return wrapping;

  const ariaLabelledBy = el.getAttribute('aria-labelledby');
  if (ariaLabelledBy) {
    const text = cleanLabelText(textFromIds(root, ariaLabelledBy));
    if (text) return text;
  }

  const ariaLabel = cleanLabelText(el.getAttribute('aria-label'));
  if (ariaLabel) return ariaLabel;

  if (isAriaToggle(el)) {
    const ownText = cleanLabelText(el.textContent);
    if (ownText) return ownText;
  }

  // Radio/checkbox option text almost always sits immediately AFTER the control!
  const afterText = nextInlineLabelText(el);
  if (afterText) return afterText;

  // Fall back to meaningful input value (e.g. value="Male", value="Transgender") before checking previous text
  if (isInput(el)) {
    const rawVal = cleanLabelText(el.getAttribute('value'));
    if (rawVal && !/^(on|off|true|false|yes|no|\d+)$/i.test(rawVal)) {
      return rawVal;
    }
  }

  // Only check direct previous sibling if it does not contain another control
  let prev = el.previousElementSibling;
  if (prev && !prev.querySelector('input, select, textarea, [role="radio"], [role="checkbox"]')) {
    const text = cleanLabelText(prev.textContent);
    if (text) return text;
  }

  if (isInput(el) && el.value.trim()) return el.value.trim();
  return 'Option';
}

function resolveGroupPromptLabel(firstEl: Element, root: Document | ShadowRoot): string {
  const legend = cleanLabelText(firstEl.closest('fieldset')?.querySelector(':scope > legend')?.textContent);
  if (legend) return legend;

  const ariaGroup = firstEl.closest('[role="radiogroup"], [role="group"]');
  if (ariaGroup) {
    const labelledBy = ariaGroup.getAttribute('aria-labelledby');
    const text =
      (labelledBy ? cleanLabelText(textFromIds(root, labelledBy)) : '') ||
      cleanLabelText(ariaGroup.getAttribute('aria-label'));
    if (text) return text;
  }

  // Walk up to the container holding the group's choices and look for a leading label/heading
  let container: Element | null = firstEl.parentElement;
  for (let depth = 0; depth < 3 && container; depth += 1) {
    const firstChild = container.firstElementChild;
    if (
      firstChild &&
      !firstChild.contains(firstEl) &&
      !firstChild.querySelector('input, select, textarea, [role="radio"], [role="checkbox"]')
    ) {
      const text = cleanLabelText(firstChild.textContent);
      if (text) return text;
    }
    const prev = container.previousElementSibling;
    if (
      prev &&
      !prev.querySelector('input, select, textarea, [role="radio"], [role="checkbox"]')
    ) {
      const text = cleanLabelText(prev.textContent);
      if (text) return text;
    }
    container = container.parentElement;
  }
  return '';
}

const SELECT_PLACEHOLDER_PATTERN = /^[-–—\s]*(select|choose|please\s+select|pick\s+an?\s+option|--)/i;

function visibleOptions(el: HTMLSelectElement, root: Document | ShadowRoot): ScannedOption[] {
  return Array.from(el.options)
    .filter((option, index) => {
      const text = option.textContent?.trim() ?? '';
      if (!text || option.disabled) return false;
      if (option.value.trim() === '') return false;
      if (index === 0 && SELECT_PLACEHOLDER_PATTERN.test(text)) return false;
      return true;
    })
    .map((option) => ({
      value: option.value,
      label: option.textContent?.trim() ?? option.value,
      selector: buildUniqueSelector(option, root),
    }));
}

function ariaGroupInfo(el: Element, root: Document | ShadowRoot): { key?: string; label?: string } {
  const radioGroup = el.closest('[role="radiogroup"], [role="group"]');
  if (!radioGroup) return {};
  const labelledBy = radioGroup.getAttribute('aria-labelledby');
  const groupLabel =
    (labelledBy ? cleanLabelText(textFromIds(root, labelledBy)) : '') ||
    cleanLabelText(radioGroup.getAttribute('aria-label')) ||
    precedingHeading(radioGroup);
  const groupId = radioGroup.id || radioGroup.getAttribute(SURFIE_ID_ATTR) || groupLabel;
  return {
    key: groupId || undefined,
    label: groupLabel || undefined,
  };
}

function collectSafeText(node: Element, excludeControl: Element): string {
  const parts: string[] = [];
  const walker = node.ownerDocument.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  let current = walker.nextNode();
  while (current) {
    const parent = current.parentElement;
    if (
      parent &&
      !excludeControl.contains(parent) &&
      !parent.closest('input, textarea, select, script, style, noscript, [hidden]')
    ) {
      const text = current.textContent?.replace(/\s+/g, ' ').trim();
      if (text) parts.push(text);
    }
    if (parts.join(' ').length >= 240) break;
    current = walker.nextNode();
  }
  return sanitizeUntrustedTextForLlm(parts.join(' ')).slice(0, 240).trim();
}

function nearbyTextFor(el: Element): string {
  let wrapper = el.parentElement;
  let best = '';
  for (let depth = 0; depth < 3 && wrapper; depth += 1) {
    const controlCount = wrapper.querySelectorAll(
      'input, select, textarea, [role="radio"], [role="checkbox"], [role="combobox"], [role="listbox"]'
    ).length;
    if (controlCount > 2) break;
    const text = collectSafeText(wrapper, el);
    if (text.length > best.length) best = text;
    if (best.length >= 40) break;
    wrapper = wrapper.parentElement;
  }
  return best;
}

function ariaSelectOptions(el: Element, root: Document | ShadowRoot): ScannedOption[] {
  const ownedIds = (el.getAttribute('aria-controls') || el.getAttribute('aria-owns') || '')
    .split(/\s+/)
    .filter(Boolean);
  const containers: Element[] = [el];
  for (const id of ownedIds) {
    try {
      const controlled =
        root.querySelector(`#${escapeCss(id)}`) ??
        el.ownerDocument.getElementById(id);
      if (controlled) containers.push(controlled);
    } catch {
      // Ignore invalid selector.
    }
  }
  const seen = new Set<string>();
  const options: ScannedOption[] = [];
  for (const container of containers) {
    for (const opt of Array.from(container.querySelectorAll('[role="option"]'))) {
      const label = cleanLabelText(opt.textContent);
      const value = opt.getAttribute('data-value') ?? opt.getAttribute('value') ?? label;
      if (!label || seen.has(value)) continue;
      seen.add(value);
      options.push({ value, label, selector: buildUniqueSelector(opt, root) });
    }
  }
  return options;
}

function createCandidate(
  el: ControlElement,
  root: Document | ShadowRoot,
  label: string
): Candidate | null {
  const selector = buildUniqueSelector(el, root);
  const placeholder = el.getAttribute('placeholder') ?? '';
  const name = el.getAttribute('name') ?? '';
  const groupHint = groupHintFor(el);
  const nearbyText = nearbyTextFor(el);

  if (isAriaSelect(el) && !isInput(el) && !isSelect(el) && !isTextArea(el)) {
    const options = ariaSelectOptions(el, root);
    const isMulti = el.getAttribute('aria-multiselectable') === 'true';
    return {
      element: el,
      root,
      selector,
      label,
      placeholder,
      name,
      type: isMulti ? 'select-multiple' : 'select',
      autocomplete: '',
      required: el.getAttribute('aria-required') === 'true',
      disabled: el.getAttribute('aria-disabled') === 'true',
      readOnly: el.getAttribute('aria-readonly') === 'true',
      hasValue: false,
      groupHint,
      kind: isMulti ? 'multiselect' : 'select',
      inputType: isMulti ? 'multiselect' : 'select',
      options,
      nearbyText,
      customWidget: options.length === 0,
    };
  }

  if (isAriaToggle(el) && !isInput(el) && !isSelect(el) && !isTextArea(el)) {
    const role = el.getAttribute('role')?.toLowerCase() === 'radio' ? 'radio' : 'checkbox';
    const optLabel = optionLabelFor(el, root);
    const optionValue = el.getAttribute('data-value') ?? el.getAttribute('value') ?? optLabel;
    const group = ariaGroupInfo(el, root);
    return {
      element: el,
      root,
      selector,
      label: optLabel,
      placeholder,
      name,
      type: role,
      autocomplete: '',
      required: el.getAttribute('aria-required') === 'true',
      disabled: el.getAttribute('aria-disabled') === 'true',
      readOnly: el.getAttribute('aria-readonly') === 'true',
      hasValue: el.getAttribute('aria-checked') === 'true',
      groupHint,
      kind: role === 'radio' ? 'radio-group' : 'checkbox',
      inputType: role,
      options: [{ value: optionValue, label: optLabel, selector }],
      nearbyText,
      ariaGroupKey: group.key,
      ariaGroupLabel: group.label,
    };
  }

  const type = isInput(el) ? (el.getAttribute('type') ?? 'text').toLowerCase() :
    isSelect(el) ? (el.multiple ? 'select-multiple' : 'select') : 'textarea';
  const required = el.hasAttribute('required') || el.getAttribute('aria-required') === 'true';
  const disabled = 'disabled' in el && Boolean(el.disabled);
  const readOnly = 'readOnly' in el && Boolean(el.readOnly);
  const options = isSelect(el)
    ? visibleOptions(el, root)
    : isInput(el) && (type === 'checkbox' || type === 'radio')
      ? [
          {
            value: el.hasAttribute('value') ? el.value : optionLabelFor(el, root),
            label: optionLabelFor(el, root),
            selector,
          },
        ]
      : [];

  if (isSelect(el)) {
    return {
      element: el,
      root,
      selector,
      label,
      placeholder,
      name,
      type,
      autocomplete: el.getAttribute('autocomplete') ?? '',
      required,
      disabled,
      readOnly,
      hasValue: el.multiple ? Array.from(el.selectedOptions).some((option) => option.value !== '') : el.value !== '',
      groupHint,
      kind: el.multiple ? 'multiselect' : 'select',
      inputType: el.multiple ? 'multiselect' : 'select',
      options,
      nearbyText,
    };
  }
  if (isTextArea(el)) {
    return {
      element: el,
      root,
      selector,
      label,
      placeholder,
      name,
      type,
      autocomplete: el.getAttribute('autocomplete') ?? '',
      required,
      disabled,
      readOnly,
      hasValue: el.value !== '',
      groupHint,
      kind: 'textarea',
      inputType: 'textarea',
      options,
      nearbyText,
    };
  }

  const inputEl = el as HTMLInputElement;
  const kind: ScannedFieldKind = type === 'checkbox' ? 'checkbox' : type === 'radio' ? 'radio-group' : 'text';
  return {
    element: inputEl,
    root,
    selector,
    label,
    placeholder,
    name,
    type,
    autocomplete: inputEl.getAttribute('autocomplete') ?? '',
    required,
    disabled,
    readOnly,
    hasValue: type === 'checkbox' || type === 'radio' ? inputEl.checked : inputEl.value !== '',
    groupHint,
    kind,
    inputType: ['email', 'tel', 'number', 'date'].includes(type) ? type : 'text',
    options,
    nearbyText,
  };
}

const DROPDOWN_WIDGET_SELECTOR =
  '.select2-container, .select2, .choices, .ant-select, .MuiAutocomplete-root, .react-select, .vs__dropdown-toggle, .bootstrap-select, .chosen-container, .ts-wrapper, [role="listbox"]';

const EXPLICIT_OTHER_TEXT = /\b(other|specify|custom|manual)\b|अन्य|மற்றவை/i;

function isDropdownCompanionInput(el: HTMLInputElement): boolean {
  const type = (el.getAttribute('type') ?? 'text').toLowerCase();
  if (type !== 'text' && type !== 'search' && type !== '') return false;

  const role = (el.getAttribute('role') ?? '').toLowerCase();
  if (role === 'searchbox') return true;

  const ariaAuto = (el.getAttribute('aria-autocomplete') ?? '').toLowerCase();
  const className = el.className || '';
  if (
    /select2-search|choices__input|vs__search|chosen-search|ts-control|ant-select-selection-search-input/i.test(
      className
    )
  ) {
    return true;
  }

  // Inside a known searchable dropdown library widget
  const widgetContainer = el.closest(DROPDOWN_WIDGET_SELECTOR);
  if (widgetContainer) {
    if (widgetContainer.querySelector('select') || ariaAuto === 'list' || ariaAuto === 'both') {
      return true;
    }
  }

  // Same tight field wrapper already has a <select> and this <input> doesn't explicitly ask "other/specify"
  let wrapper = el.parentElement;
  for (let depth = 0; depth < 2 && wrapper; depth += 1) {
    const selects = wrapper.querySelectorAll('select');
    const textInputs = wrapper.querySelectorAll('input[type="text"], input:not([type]), input[type="search"]');
    if (selects.length === 1 && textInputs.length === 1) {
      const ownHint = `${el.getAttribute('placeholder') ?? ''} ${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('name') ?? ''} ${el.id}`;
      if (!EXPLICIT_OTHER_TEXT.test(ownHint)) {
        return true;
      }
    }
    wrapper = wrapper.parentElement;
  }
  return false;
}

function isSkippedControl(el: ControlElement, root: Document | ShadowRoot): boolean {
  if (isInput(el) && (el.getAttribute('type') ?? '').toLowerCase() === 'hidden') return false;
  if (isInput(el)) {
    const type = (el.getAttribute('type') ?? 'text').toLowerCase();
    if (['submit', 'button', 'reset', 'image'].includes(type)) return true;
    if ((type === 'radio' || type === 'checkbox') && hasHiddenAncestor(el)) {
      return !hasVisibleAssociatedLabel(el, root);
    }
    if (isDropdownCompanionInput(el)) return true;
  }
  if (isAriaToggle(el) && !isInput(el) && el.querySelector('input[type="radio"], input[type="checkbox"]')) {
    return true;
  }
  if (isAriaSelect(el) && !isInput(el) && !isSelect(el) && el.querySelector('input, select, textarea')) {
    return true;
  }
  if (hasHiddenAncestor(el)) return true;
  return false;
}

function appendExcluded(context: ScanContext, label: string, reason: string): void {
  context.excluded.push({ label: label || 'Sensitive field', reason });
}

function groupCandidates(candidates: Candidate[], context: ScanContext): void {
  const grouped = new Map<string, Candidate[]>();
  const emitted = new Set<Candidate>();

  candidates.forEach((candidate) => {
    const type = candidate.type;
    if (type !== 'radio' && type !== 'checkbox') return;
    const groupKey = candidate.name || candidate.ariaGroupKey;
    if (!groupKey) return;
    const key = `${candidate.root === document ? 'document' : 'root'}|${type}|${groupKey}`;
    const group = grouped.get(key) ?? [];
    group.push(candidate);
    grouped.set(key, group);
  });

  const orderedEntries: { element: Element; field: ScannedField }[] = [];

  for (const group of grouped.values()) {
    const first = group[0];
    if (!first || group.length < 2) continue;
    const optionType = first.type;
    const kind: ScannedFieldKind = optionType === 'radio' ? 'radio-group' : 'checkbox-group';
    const selector = group.map((candidate) => candidate.selector).join(', ');
    const options = group.flatMap((candidate) => candidate.options);
    const groupPrompt = resolveGroupPromptLabel(first.element, first.root);
    const safeName = first.name && !isHashedOrOpaqueIdentifier(first.name) ? first.name : '';
    const firstTagId = first.element.getAttribute(SURFIE_ID_ATTR) || `focus-scan-${context.nextId++}`;
    orderedEntries.push({
      element: first.element,
      field: {
        id: `grp-${firstTagId}`,
        selector,
        kind,
        inputType: optionType,
        label: groupPrompt || first.ariaGroupLabel || safeName || first.groupHint || first.label,
        placeholder: '',
        name: first.name,
        required: group.some((candidate) => candidate.required),
        disabled: group.every((candidate) => candidate.disabled),
        readOnly: false,
        hasValue: group.some((candidate) => candidate.hasValue),
        groupHint: first.groupHint,
        autocomplete: first.autocomplete,
        options,
        nearbyText: first.nearbyText,
      },
    });
    group.forEach((candidate) => emitted.add(candidate));
  }

  for (const candidate of candidates) {
    if (emitted.has(candidate)) continue;
    const stableId = candidate.element.getAttribute(SURFIE_ID_ATTR) || `focus-scan-${context.nextId++}`;
    orderedEntries.push({
      element: candidate.element,
      field: {
        id: stableId,
        selector: candidate.selector,
        kind: candidate.kind,
        inputType: candidate.inputType,
        label: candidate.label,
        placeholder: candidate.placeholder,
        name: candidate.name,
        required: candidate.required,
        disabled: candidate.disabled,
        readOnly: candidate.readOnly,
        hasValue: candidate.hasValue,
        groupHint: candidate.groupHint,
        autocomplete: candidate.autocomplete,
        options: candidate.options,
        nearbyText: candidate.nearbyText,
        ...(candidate.customWidget ? { customWidget: true } : {}),
      },
    });
  }

  // Keep fields in true DOM document order (even when radio/checkbox groups were collected first)
  orderedEntries.sort((a, b) => {
    if (a.element === b.element) return 0;
    const pos = a.element.compareDocumentPosition(b.element);
    if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
    if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
    return 0;
  });

  // Detect visual/DOM section boundaries (fieldset/section changes, heading changes, or >56px vertical gaps)
  let sectionIdx = 0;
  let prevBottom: number | null = null;
  let prevSectionNode: Element | null = null;
  let prevHint = '';

  for (const entry of orderedEntries) {
    const sectionNode = entry.element.closest('fieldset, section');
    const rect = entry.element.getBoundingClientRect();
    const hasRect = rect.width > 0 || rect.height > 0;
    const verticalGap = prevBottom !== null && hasRect ? rect.top - prevBottom : 0;
    const hintChanged = Boolean(entry.field.groupHint) && entry.field.groupHint !== prevHint;
    const sectionChanged = sectionNode !== prevSectionNode && (sectionNode !== null || prevSectionNode !== null);

    if (prevBottom !== null && (sectionChanged || hintChanged || verticalGap > 56)) {
      sectionIdx += 1;
    }

    context.elements.push({
      ...entry.field,
      visualSectionIndex: sectionIdx,
    });

    if (hasRect) prevBottom = rect.bottom;
    prevSectionNode = sectionNode;
    if (entry.field.groupHint) prevHint = entry.field.groupHint;
  }
}

function scanRoot(root: Document | ShadowRoot, context: ScanContext): void {
  if (context.visitedRoots.has(root) || context.stats.capped) return;
  context.visitedRoots.add(root);
  const candidates: Candidate[] = [];
  const controls = rootQuery(
    root,
    'input, select, textarea, [role="radio"], [role="checkbox"], [role="combobox"], [role="listbox"]'
  );
  const otpBoxes = findOtpRows(root);

  for (const node of controls) {
    if (context.scannedControls >= MAX_FIELDS) {
      context.stats.capped = true;
      break;
    }
    if (!isInput(node) && !isSelect(node) && !isTextArea(node) && !isAriaToggle(node) && !isAriaSelect(node)) {
      continue;
    }
    const controlNode = node as ControlElement;
    if (isSkippedControl(controlNode, root)) continue;
    context.scannedControls += 1;

    const label = resolveLabel(controlNode, root);
    const reason = sensitiveReason(controlNode, label);
    if (reason) {
      appendExcluded(context, label, reason);
      continue;
    }
    if (isInput(controlNode) && otpBoxes.has(controlNode)) {
      appendExcluded(context, label || 'One-time code', 'one-time code entry');
      continue;
    }
    if (isInput(controlNode) && (controlNode.getAttribute('type') ?? '').toLowerCase() === 'file') {
      appendExcluded(context, label, 'file upload, you choose the file');
      continue;
    }
    if (isStealthHoneypotInput(controlNode)) {
      appendExcluded(context, label || 'Hidden input', 'hidden autofill honeypot blocked');
      continue;
    }

    tagElement(controlNode);
    const candidate = createCandidate(controlNode, root, label);
    if (candidate) candidates.push(candidate);
  }
  groupCandidates(candidates, context);

  for (const node of rootQuery(root, '*')) {
    if (
      node.id === 'pandapilot-shadow-root' ||
      node.id === 'surfie-guard-banner-root' ||
      node.id === 'surfie-focus-spotlight'
    ) {
      continue;
    }
    if (node.shadowRoot) {
      context.stats.shadowRoots += 1;
      scanRoot(node.shadowRoot, context);
    }
    if (node.tagName.toLowerCase() === 'iframe') {
      context.stats.frames += 1;
      try {
        const frameDocument = (node as HTMLIFrameElement).contentDocument;
        if (!frameDocument) {
          context.stats.skippedFrames += 1;
          continue;
        }
        scanRoot(frameDocument, context);
      } catch {
        context.stats.skippedFrames += 1;
      }
    }
    if (context.stats.capped) return;
  }
}

export function scanPage(): FocusScanPageResponse {
  const context: ScanContext = {
    elements: [],
    excluded: [],
    stats: { frames: 0, skippedFrames: 0, shadowRoots: 0, capped: false },
    visitedRoots: new Set(),
    scannedControls: 0,
    nextId: 0,
    pageTitle: sanitizeUntrustedTextForLlm(document.title || window.location.hostname).slice(0, 120),
  };
  scanRoot(document, context);
  return {
    ok: true,
    elements: context.elements.slice(0, MAX_FIELDS),
    excluded: context.excluded,
    stats: context.stats,
    pageTitle: context.pageTitle,
    pageUrl: `${window.location.origin}${window.location.pathname}`,
  };
}

function isScanRequest(message: unknown): message is FocusScanPageRequest {
  return typeof message === 'object' && message !== null &&
    'type' in message && message.type === 'FOCUS_SCAN_PAGE';
}

chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
  if (!isScanRequest(message)) return false;
  try {
    sendResponse(scanPage());
  } catch {
    sendResponse({
      ok: false,
      elements: [],
      excluded: [],
      stats: { frames: 0, skippedFrames: 0, shadowRoots: 0, capped: false },
      pageTitle: document.title || '',
      reason: 'The page could not be scanned safely. Please try again.',
    } satisfies FocusScanPageResponse);
  }
  return false;
});
