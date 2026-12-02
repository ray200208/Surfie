import { getSensitiveFieldReason, isOtpInputMetadata } from '../features/forms/focus/fieldSafety';
import { matchOptionByValueOrLabel } from '../features/forms/focus/optionMatch';
import { getLatestSecurityReport } from './surfGuard';
import type {
  FocusFillFieldsRequest,
  FocusFillFieldsResponse,
  FocusFillItem,
} from '../features/forms/focus/fillMessages';
import type { ScannedFieldKind } from '../features/forms/focus/scanMessages';

function isInput(el: Element): el is HTMLInputElement {
  return el.tagName.toLowerCase() === 'input';
}

function isSelect(el: Element): el is HTMLSelectElement {
  return el.tagName.toLowerCase() === 'select';
}

function isTextArea(el: Element): el is HTMLTextAreaElement {
  return el.tagName.toLowerCase() === 'textarea';
}

function isAriaRole(el: Element, role: 'radio' | 'checkbox'): el is HTMLElement {
  return el instanceof HTMLElement && el.getAttribute('role')?.toLowerCase() === role;
}

function isElementHidden(el: Element): boolean {
  try {
    const style = el.ownerDocument.defaultView?.getComputedStyle(el);
    if (style?.display === 'none' || style?.visibility === 'hidden') return true;
  } catch {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width === 0 && rect.height === 0;
}

function activateToggle(el: HTMLElement): void {
  if (isInput(el) && isElementHidden(el)) {
    const root = el.getRootNode();
    if (el.id && (root instanceof Document || root instanceof ShadowRoot)) {
      try {
        const label = root.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (label instanceof HTMLElement && !isElementHidden(label)) {
          label.click();
          return;
        }
      } catch {
        // Fall through to wrapping label or direct click.
      }
    }
    const wrapping = el.closest('label');
    if (wrapping instanceof HTMLElement && !isElementHidden(wrapping)) {
      wrapping.click();
      return;
    }
  }
  el.click();
}

function isToggleChecked(el: Element): boolean {
  if (isInput(el)) return el.checked;
  return el.getAttribute('aria-checked') === 'true';
}

function toggleValue(el: Element): string {
  if (isInput(el)) return el.hasAttribute('value') ? el.value : (labelFor(el) || el.value);
  return el.getAttribute('data-value') ?? el.getAttribute('value') ?? el.textContent?.trim() ?? '';
}

function getRoots(root: Document | ShadowRoot, visited: Set<Document | ShadowRoot> = new Set()): (Document | ShadowRoot)[] {
  if (visited.has(root)) return [];
  visited.add(root);
  const roots: (Document | ShadowRoot)[] = [root];
  for (const node of Array.from(root.querySelectorAll('*'))) {
    if (node.shadowRoot) roots.push(...getRoots(node.shadowRoot, visited));
    if (node.tagName.toLowerCase() === 'iframe') {
      try {
        const frameDocument = (node as HTMLIFrameElement).contentDocument;
        if (frameDocument) roots.push(...getRoots(frameDocument, visited));
      } catch {
        // Cross-origin frames are not accessible from this content script.
      }
    }
  }
  return roots;
}

function queryAcrossRoots(selector: string): Element[] {
  const found: Element[] = [];
  for (const root of getRoots(document)) {
    try {
      found.push(...Array.from(root.querySelectorAll(selector)));
    } catch {
      return [];
    }
  }
  return Array.from(new Set(found));
}

function textFromIds(el: Element, ids: string): string {
  const root = el.getRootNode();
  if (root.nodeType !== Node.DOCUMENT_NODE && root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return '';
  const queryRoot = root as Document | ShadowRoot;
  return ids.split(/\s+/).map((id) => {
    try {
      return queryRoot.querySelector(`#${CSS.escape(id)}`)?.textContent?.trim() ?? '';
    } catch {
      return '';
    }
  }).filter(Boolean).join(' ');
}

function labelFor(el: Element): string {
  if (el.id) {
    try {
      const label = el.getRootNode() instanceof Document || el.getRootNode() instanceof ShadowRoot
        ? (el.getRootNode() as Document | ShadowRoot).querySelector(`label[for="${CSS.escape(el.id)}"]`)
        : null;
      if (label?.textContent?.trim()) return label.textContent.trim();
    } catch {
      // Continue through fallbacks.
    }
  }
  const wrapping = el.closest('label')?.textContent?.trim();
  if (wrapping) return wrapping;
  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy) {
    const text = textFromIds(el, labelledBy);
    if (text) return text;
  }
  return el.getAttribute('aria-label') ?? el.getAttribute('placeholder') ?? '';
}

function getSensitiveReason(el: Element): string | null {
  const input = isInput(el) ? el : null;
  let webkitTextSecurity: string | undefined;
  try {
    const style = el.ownerDocument.defaultView?.getComputedStyle(el) as
      | (CSSStyleDeclaration & { webkitTextSecurity?: string })
      | undefined;
    webkitTextSecurity = style?.webkitTextSecurity;
  } catch {
    return 'could not verify field safety';
  }
  return getSensitiveFieldReason({
    type: input?.getAttribute('type') ?? (isSelect(el) ? 'select' : isTextArea(el) ? 'textarea' : ''),
    autocomplete: el.getAttribute('autocomplete') ?? '',
    name: el.getAttribute('name') ?? '',
    id: el.getAttribute('id') ?? '',
    label: labelFor(el),
    placeholder: el.getAttribute('placeholder') ?? '',
    ariaLabel: el.getAttribute('aria-label') ?? '',
    webkitTextSecurity,
  });
}

function isOtpBox(el: HTMLInputElement): boolean {
  return isOtpInputMetadata(
    el.maxLength,
    el.getAttribute('type') ?? 'text',
    el.getAttribute('inputmode') ?? '',
    el.getAttribute('pattern') ?? ''
  );
}

function isOtpRowMember(el: Element): boolean {
  if (!isInput(el) || !isOtpBox(el) || !el.parentElement) return false;
  const siblings = Array.from(el.parentElement.children).filter(isInput);
  let run: HTMLInputElement[] = [];
  for (const sibling of [...siblings, document.createElement('input')]) {
    if (sibling === el) {
      // Continue evaluating the same contiguous run to learn its full size.
    }
    if (isOtpBox(sibling)) run.push(sibling);
    else {
      if (run.includes(el) && run.length >= 4 && run.length <= 8) return true;
      run = [];
    }
  }
  return run.includes(el) && run.length >= 4 && run.length <= 8;
}

function dispatch(el: Element, eventName: 'input' | 'change' | 'blur' | 'focusout'): void {
  if (eventName === 'blur' || eventName === 'focusout') {
    const FocusCtor = el.ownerDocument.defaultView?.FocusEvent ?? FocusEvent;
    el.dispatchEvent(new FocusCtor(eventName, { bubbles: eventName === 'focusout' }));
    return;
  }
  const EventConstructor = el.ownerDocument.defaultView?.Event ?? Event;
  el.dispatchEvent(new EventConstructor(eventName, { bubbles: true }));
}

const MONTH_SHORT_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

function formatDateForTargetInput(el: HTMLInputElement | HTMLTextAreaElement, rawValue: string): string {
  const isoMatch = rawValue.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!isoMatch) return rawValue;
  const [, yyyy, mm, dd] = isoMatch;

  if (isInput(el) && (el.getAttribute('type') ?? '').toLowerCase() === 'date') {
    return `${yyyy}-${mm}-${dd}`;
  }

  const hintSource = [
    el.getAttribute('data-format') ?? '',
    el.getAttribute('placeholder') ?? '',
    el.getAttribute('pattern') ?? '',
    el.getAttribute('aria-label') ?? '',
    el.getAttribute('title') ?? '',
    labelFor(el),
  ].join(' ');

  const yy = yyyy.slice(-2);
  const monthIndex = Number(mm) - 1;
  const mmm = MONTH_SHORT_NAMES[monthIndex] ?? mm;

  if (/yyyy\s*\/\s*mm\s*\/\s*dd/i.test(hintSource)) return `${yyyy}/${mm}/${dd}`;
  if (/yyyy\s*-\s*mm\s*-\s*dd/i.test(hintSource)) return `${yyyy}-${mm}-${dd}`;
  if (/yyyy\s*\.\s*mm\s*\.\s*dd/i.test(hintSource)) return `${yyyy}.${mm}.${dd}`;
  if (/mm\s*\/\s*dd\s*\/\s*yyyy/i.test(hintSource)) return `${mm}/${dd}/${yyyy}`;
  if (/mm\s*-\s*dd\s*-\s*yyyy/i.test(hintSource)) return `${mm}-${dd}-${yyyy}`;
  if (/mm\s*\.\s*dd\s*\.\s*yyyy/i.test(hintSource)) return `${mm}.${dd}.${yyyy}`;
  if (/dd\s*-\s*mmm\s*-\s*yyyy/i.test(hintSource)) return `${dd}-${mmm}-${yyyy}`;
  if (/dd\s+mmm\s+yyyy/i.test(hintSource)) return `${dd} ${mmm} ${yyyy}`;
  if (/dd\s*-\s*mm\s*-\s*yyyy/i.test(hintSource)) return `${dd}-${mm}-${yyyy}`;
  if (/dd\s*\.\s*mm\s*\.\s*yyyy/i.test(hintSource)) return `${dd}.${mm}.${yyyy}`;
  if (/dd\s*\/\s*mm\s*\/\s*yy\b/i.test(hintSource)) return `${dd}/${mm}/${yy}`;
  if (/dd\s*-\s*mm\s*-\s*yy\b/i.test(hintSource)) return `${dd}-${mm}-${yy}`;
  if (/dd\s*\/\s*mm\s*\/\s*yyyy/i.test(hintSource)) return `${dd}/${mm}/${yyyy}`;

  // Pattern regex hints like \d{2}-\d{2}-\d{4} or \d{4}-\d{2}-\d{2}
  const pattern = el.getAttribute('pattern') ?? '';
  if (/\\d\{4\}-\\d\{2\}-\\d\{2\}/.test(pattern)) return `${yyyy}-${mm}-${dd}`;
  if (/\\d\{2\}-\\d\{2\}-\\d\{4\}/.test(pattern)) return `${dd}-${mm}-${yyyy}`;
  if (/\\d\{2\}\/\\d\{2\}\/\\d\{4\}/.test(pattern)) return `${dd}/${mm}/${yyyy}`;

  // Default for text-based DOB/date inputs without an explicit format hint
  return `${dd}/${mm}/${yyyy}`;
}

function findCustomAriaOption(trigger: HTMLElement, desiredValue: string): HTMLElement | undefined {
  const searchContainers: Element[] = [trigger];
  const ownedIds = (
    trigger.getAttribute('aria-controls') ||
    trigger.getAttribute('aria-owns') ||
    ''
  )
    .split(/\s+/)
    .filter(Boolean);

  const rootNode = trigger.getRootNode();
  const queryRoot =
    rootNode instanceof Document || rootNode instanceof ShadowRoot ? rootNode : document;

  for (const id of ownedIds) {
    try {
      const target = queryRoot.querySelector(`#${CSS.escape(id)}`) ?? document.getElementById(id);
      if (target) searchContainers.push(target);
    } catch {
      // Ignore invalid IDs.
    }
  }

  const collectOptions = (allowGlobalFallback: boolean): { value: string; label: string; el: HTMLElement }[] => {
    const rawOptions: Element[] = [];
    for (const container of searchContainers) {
      rawOptions.push(...Array.from(container.querySelectorAll('[role="option"]')));
    }
    if (allowGlobalFallback && rawOptions.length === 0) {
      rawOptions.push(...queryAcrossRoots('[role="option"]'));
    }
    return Array.from(new Set(rawOptions))
      .filter((opt): opt is HTMLElement => opt instanceof HTMLElement && !isElementHidden(opt))
      .map((opt) => {
        const label = opt.textContent?.trim() ?? '';
        const value = opt.getAttribute('data-value') ?? opt.getAttribute('value') ?? label;
        return { value, label: label || value, el: opt };
      })
      .filter((entry) => entry.label !== '' || entry.value !== '');
  };

  let candidates = collectOptions(false);
  if (candidates.length === 0) {
    trigger.focus();
    trigger.click();
    candidates = collectOptions(true);
  }
  return matchOptionByValueOrLabel(candidates, desiredValue)?.el;
}

function setNativeSelectValue(select: HTMLSelectElement, desiredValues: Set<string>): void {
  select.focus();
  if (!select.multiple && desiredValues.size === 1) {
    const singleValue = Array.from(desiredValues)[0];
    const SelectProto = select.ownerDocument.defaultView?.HTMLSelectElement?.prototype ?? HTMLSelectElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(SelectProto, 'value')?.set;
    if (setter) setter.call(select, singleValue);
    else select.value = singleValue;
  }
  for (const option of Array.from(select.options)) {
    option.selected = desiredValues.has(option.value);
  }
  dispatch(select, 'input');
  dispatch(select, 'change');
  dispatch(select, 'blur');
  dispatch(select, 'focusout');
  select.blur();
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  el.focus();
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
  dispatch(el, 'input');
  dispatch(el, 'change');
  dispatch(el, 'blur');
  dispatch(el, 'focusout');
  el.blur();
}

function normalize(value: string): string {
  return value.trim().toLowerCase();
}

function selectedTargetOption(select: HTMLSelectElement, value: string): HTMLOptionElement | undefined {
  const candidates = Array.from(select.options).map((option) => ({
    value: option.value,
    label: option.textContent?.trim() ?? option.value,
    option,
  }));
  return matchOptionByValueOrLabel(candidates, value)?.option;
}

function splitValues(value: string): string[] {
  return value === '' ? [] : value.split('\n').filter(Boolean);
}

function getOptionControl(item: FocusFillItem, value: string): HTMLElement | undefined {
  const optionSelector = item.optionSelectors?.[value];
  const bySelector = optionSelector
    ? queryAcrossRoots(optionSelector).find((el): el is HTMLElement => isInput(el) || isAriaRole(el, 'radio') || isAriaRole(el, 'checkbox'))
    : undefined;
  if (bySelector) return bySelector;
  const controls = queryAcrossRoots(item.selector)
    .filter((el): el is HTMLElement => isInput(el) || isAriaRole(el, 'radio') || isAriaRole(el, 'checkbox'));
  const mapped = controls.map((el) => ({
    value: toggleValue(el),
    label: labelFor(el) || el.textContent?.trim() || toggleValue(el),
    el,
  }));
  return matchOptionByValueOrLabel(mapped, value)?.el;
}

function isStealthHiddenTextControl(el: Element): boolean {
  if (!isInput(el) && !isTextArea(el)) return false;
  if (isInput(el) && ['checkbox', 'radio', 'hidden'].includes(el.type.toLowerCase())) return false;
  try {
    const style = el.ownerDocument.defaultView?.getComputedStyle(el);
    if (!style) return false;
    if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity || '1') < 0.05) {
      return true;
    }
    if (style.clipPath && /inset\(\s*100%/i.test(style.clipPath)) return true;
    const rect = el.getBoundingClientRect();
    return (rect.width <= 2 && rect.height <= 2) || rect.right < -200;
  } catch {
    return false;
  }
}

function hasInsecureFormDowngrade(el: Element): boolean {
  const form = el.closest('form');
  if (!form) return false;
  const action = (form.getAttribute('action') || '').trim();
  if (!action || action.startsWith('#') || action.startsWith('javascript:')) return false;
  try {
    const target = new URL(action, window.location.href);
    return window.location.protocol === 'https:' && target.protocol === 'http:';
  } catch {
    return false;
  }
}

function fillItem(item: FocusFillItem): string | { selector: string; reason: string } {
  const controls = queryAcrossRoots(item.selector);
  if (controls.length === 0) return { selector: item.selector, reason: 'field was not found' };

  if (controls.some((control) => getSensitiveReason(control) || isOtpRowMember(control))) {
    return { selector: item.selector, reason: 'sensitive field skipped' };
  }
  if (controls.some(isStealthHiddenTextControl)) {
    return { selector: item.selector, reason: 'hidden honeypot input blocked' };
  }
  if (controls.some(hasInsecureFormDowngrade)) {
    return { selector: item.selector, reason: 'form submits insecurely over plain HTTP' };
  }
  if (controls.some((control) => isInput(control) && ['file', 'button', 'submit', 'reset', 'image'].includes(control.type.toLowerCase()))) {
    return { selector: item.selector, reason: 'field type is not supported for filling' };
  }
  if (controls.some((control) =>
    ('disabled' in control && Boolean(control.disabled)) ||
    ('readOnly' in control && Boolean(control.readOnly))
  )) {
    return { selector: item.selector, reason: 'field is disabled or read-only' };
  }

  if (item.kind === 'text' || item.kind === 'textarea') {
    const control = controls[0];
    if (!control || (!isInput(control) && !isTextArea(control))) {
      return { selector: item.selector, reason: 'field type changed since scan' };
    }
    const targetValue = formatDateForTargetInput(control, item.value);
    const currentValue = control.value;
    if (!item.allowOverwrite && currentValue !== '' && currentValue !== targetValue) {
      return { selector: item.selector, reason: 'page already has a value' };
    }
    if (currentValue !== targetValue) setNativeValue(control, targetValue);
    // Read-back verification: ensure frameworks/masks actually kept the value.
    if (
      currentValue !== targetValue &&
      normalize(control.value) !== normalize(targetValue) &&
      (control.value === '' || control.value === currentValue)
    ) {
      return { selector: item.selector, reason: 'value did not stick — please fill manually' };
    }
    return item.selector;
  }

  if (item.kind === 'select' || item.kind === 'multiselect') {
    const control = controls.find(isSelect);
    if (!control) {
      const optionSelector = item.optionSelectors?.[item.value];
      const directCustomOption = optionSelector
        ? queryAcrossRoots(optionSelector).find(
          (el): el is HTMLElement => el instanceof HTMLElement && !isElementHidden(el)
        )
        : undefined;
      if (directCustomOption) {
        directCustomOption.click();
        return item.selector;
      }
      const ariaTrigger = controls.find(
        (el): el is HTMLElement =>
          el instanceof HTMLElement &&
          (el.getAttribute('role')?.toLowerCase() === 'combobox' ||
            el.getAttribute('role')?.toLowerCase() === 'listbox')
      );
      if (ariaTrigger) {
        const targets = item.kind === 'multiselect' ? splitValues(item.value) : [item.value];
        const clickedAny = targets.every((targetVal) => {
          const opt = findCustomAriaOption(ariaTrigger, targetVal);
          if (!opt) return false;
          opt.click();
          dispatch(ariaTrigger, 'input');
          dispatch(ariaTrigger, 'change');
          dispatch(ariaTrigger, 'blur');
          return true;
        });
        if (clickedAny && targets.length > 0) {
          return item.selector;
        }
      }
      return { selector: item.selector, reason: 'custom dropdown — please select manually' };
    }
    const targets = item.kind === 'multiselect' ? splitValues(item.value) : [item.value];
    const targetOptions = targets.map((value) => selectedTargetOption(control, value));
    if (targetOptions.some((option) => option === undefined)) {
      return { selector: item.selector, reason: 'matching option was not found' };
    }
    const desiredValues = new Set(targetOptions.map((option) => option!.value));
    const selectedValues = Array.from(control.selectedOptions)
      .map((option) => option.value)
      .filter((value) => value !== '');
    if (!item.allowOverwrite && selectedValues.length > 0 &&
      (selectedValues.length !== desiredValues.size || selectedValues.some((value) => !desiredValues.has(value)))) {
      return { selector: item.selector, reason: 'page already has a value' };
    }
    setNativeSelectValue(control, desiredValues);

    // Read-back verification
    const actualSelected = new Set(Array.from(control.selectedOptions).map((option) => option.value));
    for (const desired of desiredValues) {
      if (!actualSelected.has(desired)) {
        return { selector: item.selector, reason: 'selection did not stick — please select manually' };
      }
    }
    return item.selector;
  }

  if (item.kind === 'checkbox') {
    const control = controls.find((el): el is HTMLElement =>
      (isInput(el) && el.type.toLowerCase() === 'checkbox') || isAriaRole(el, 'checkbox')
    );
    if (!control) {
      return { selector: item.selector, reason: 'field type changed since scan' };
    }
    const desired = item.value === 'true';
    const checked = isToggleChecked(control);
    if (!item.allowOverwrite && checked && !desired) return { selector: item.selector, reason: 'page already has a value' };
    if (checked !== desired) activateToggle(control);
    if (isToggleChecked(control) !== desired) {
      return { selector: item.selector, reason: 'checkbox did not update — please click manually' };
    }
    return item.selector;
  }

  if (item.kind === 'radio-group') {
    const target = getOptionControl(item, item.value);
    if (!target || !((isInput(target) && target.type.toLowerCase() === 'radio') || isAriaRole(target, 'radio'))) {
      return { selector: item.selector, reason: 'matching radio option was not found' };
    }
    const selected = controls.find((el) =>
      ((isInput(el) && el.type.toLowerCase() === 'radio') || isAriaRole(el, 'radio')) && isToggleChecked(el)
    );
    if (!item.allowOverwrite && selected && selected !== target) return { selector: item.selector, reason: 'page already has a value' };
    if (!isToggleChecked(target)) activateToggle(target);
    if (!isToggleChecked(target)) {
      return { selector: item.selector, reason: 'radio choice did not stick — please select manually' };
    }
    return item.selector;
  }

  if (item.kind === 'checkbox-group') {
    const checkboxControls = controls.filter((el): el is HTMLElement =>
      (isInput(el) && el.type.toLowerCase() === 'checkbox') || isAriaRole(el, 'checkbox')
    );
    const desiredList = splitValues(item.value);
    const chosenTargets = new Set<HTMLElement>();
    for (const value of desiredList) {
      const option = getOptionControl(item, value);
      if (!option || !((isInput(option) && option.type.toLowerCase() === 'checkbox') || isAriaRole(option, 'checkbox'))) {
        return { selector: item.selector, reason: 'matching checkbox option was not found' };
      }
      chosenTargets.add(option);
    }
    const alreadyChecked = checkboxControls.filter(isToggleChecked);
    if (!item.allowOverwrite && alreadyChecked.length > 0 &&
      (alreadyChecked.length !== chosenTargets.size || alreadyChecked.some((el) => !chosenTargets.has(el)))) {
      return { selector: item.selector, reason: 'page already has a value' };
    }
    for (const option of checkboxControls) {
      const shouldBeChecked = chosenTargets.has(option);
      if (isToggleChecked(option) !== shouldBeChecked) activateToggle(option);
    }
    const readBackOk = checkboxControls.every((option) => isToggleChecked(option) === chosenTargets.has(option));
    if (!readBackOk) {
      return { selector: item.selector, reason: 'checkbox selection did not stick — please check manually' };
    }
    return item.selector;
  }

  return { selector: item.selector, reason: 'unsupported field type' };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isKind(value: unknown): value is ScannedFieldKind {
  return value === 'text' || value === 'textarea' || value === 'select' || value === 'multiselect' ||
    value === 'checkbox' || value === 'radio-group' || value === 'checkbox-group';
}

function isFillRequest(message: unknown): message is FocusFillFieldsRequest {
  if (!isRecord(message) || message.type !== 'FOCUS_FILL_FIELDS' || !Array.isArray(message.items)) return false;
  return message.items.every((item) => isRecord(item) && typeof item.selector === 'string' &&
    isKind(item.kind) && typeof item.value === 'string');
}

function fillFields(items: FocusFillItem[]): FocusFillFieldsResponse {
  const filled: string[] = [];
  const skipped: { selector: string; reason: string }[] = [];
  const report = getLatestSecurityReport();
  if (report.autofillBlocked) {
    const reason = `Surfie Guard blocked autofill (${report.autofillBlockReason || 'suspected phishing page'})`;
    for (const item of items) {
      skipped.push({ selector: item.selector, reason });
    }
    return { filled, skipped };
  }
  for (const item of items) {
    try {
      const result = fillItem(item);
      if (typeof result === 'string') filled.push(result);
      else skipped.push(result);
    } catch {
      skipped.push({ selector: item.selector, reason: 'field could not be filled safely' });
    }
  }
  return { filled, skipped };
}

chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
  if (!isFillRequest(message)) return false;
  sendResponse(fillFields(message.items));
  return false;
});
