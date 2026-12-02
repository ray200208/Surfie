import {
  FREE_HOSTING_PHISH_SUFFIXES,
  HIGH_ABUSE_TLDS,
  PROTECTED_BRANDS,
  analyzeUrlPhishing,
  getRegistrableDomain,
  hostnameMatchesOfficial,
  inspectStealthUnicode,
  isLocalOrInternalHost,
  matchPromptInjection,
  stripStealthUnicode,
} from '../shared/securitySanitizer';
import type {
  PageSecurityReport,
  SecurityRiskLevel,
  SecurityThreat,
} from '../shared/securityTypes';

const GUARD_BANNER_HOST_ID = 'surfie-guard-banner-root';
const SHELL_PAYLOAD_RE =
  /\b(?:powershell(?:\.exe)?|pwsh|mshta(?:\.exe)?|cmd(?:\.exe)?\s+\/c|wscript|cscript|rundll32|certutil\s+-urlcache|bitsadmin|bash\s+-c|sh\s+-c|curl\s+[^|\n]+\|\s*(?:sh|bash)|wget\s+[^|\n]+\|\s*(?:sh|bash)|iex\s*\(|invoke-expression|encodedcommand|-enc\s+[a-z0-9+/=]{16,})\b/i;

const CLICKFIX_INSTRUCTION_RE =
  /(?:press|hold|hit|type)\s+(?:the\s+)?(?:win(?:dows)?\s*(?:\+|and)\s*r|⌘\s*\+\s*space)|(?:open\s+(?:run\s+dialog|powershell|command\s+prompt|terminal)[\s\S]{0,80}(?:ctrl\s*\+\s*v|paste))/i;

const CAPTCHA_VERIFY_RE =
  /(?:verify\s+(?:you\s+are|that\s+you'?re)\s+human|i'?m\s+not\s+a\s+robot|cloudflare|recaptcha|hcaptcha|verification\s+steps?)/i;

const UPI_REFUND_SCAM_RE =
  /(?:enter|type|submit)\s+(?:your\s+)?(?:upi\s*pin|mpin|atm\s*pin)[\s\S]{0,60}(?:receive|claim|get|credit|refund|cashback|reward|prize|scholarship)|(?:receive|claim|get)\s+(?:your\s+)?(?:refund|cashback|prize|reward|money|₹\s*\d+)[\s\S]{0,60}(?:upi\s*pin|mpin)/i;

const KYC_URGENCY_SCAM_RE =
  /(?:kyc|pan\s*card|aadhaar|sim\s*card|bank\s*account)\s+(?:will\s+be\s+)?(?:blocked|suspended|deactivated|frozen|expired|terminated)\s+(?:today|within\s+\d+\s*(?:hours?|mins?|minutes?)|immediately|in\s+\d+\s*hours?)/i;

const GOV_SCHOLARSHIP_CLAIM_RE =
  /\b(?:government\s+of\s+india|ministry\s+of\s+education|national\s+scholarship\s+portal|pm\s+scholarship|pradhan\s+mantri\s+\w+\s+yojana|income\s+tax\s+department|unique\s+identification\s+authority)\b/i;

const FAKE_URGENCY_RE =
  /(?:only\s+[1-5]\s+(?:left|remaining)\s+in\s+stock|\d+\s+(?:people|users|customers|shoppers)\s+(?:are\s+)?(?:viewing|looking\s+at|bought)\s+this\s+(?:right\s+now|now|today)|offer\s+(?:ends|expires)\s+in\s+\d{1,2}\s*:\s*\d{2}|hurry[!,\s]+(?:deal|sale|offer)\s+ends\s+(?:soon|in))/i;

const CONFIRMSHAMING_RE =
  /\b(?:no\s+thanks?,?\s*i\s+(?:hate|don'?t\s+(?:want|like)|prefer\s+(?:to\s+)?pay(?:ing)?\s+full|don'?t\s+care\s+about)|i\s+prefer\s+(?:paying\s+more|full\s+price|missing\s+out)|no,?\s*i\s+don'?t\s+want\s+to\s+save)\b/i;

const ROACH_MOTEL_RE =
  /(?:to\s+cancel,?\s*(?:please\s+)?(?:call|phone|contact\s+support|send\s+(?:a\s+)?(?:letter|mail|fax))|cancellation\s+(?:is\s+)?only\s+(?:available\s+)?(?:by|via)\s+(?:phone|call|mail)|free\s+for\s+\d+\s+days?,?\s*then\s*(?:automatically\s+)?(?:billed|charged)\s*[₹$€£]\s*[\d,]+)/i;

const MARKETING_CONSENT_RE =
  /(?:receive\s+(?:promotional|marketing|special\s+offers?|newsletters?|updates?)|third[\s-]*party\s+(?:partners?|affiliates?|marketing)|share\s+(?:my|your)\s+(?:data|details|information)\s+with\s+(?:partners?|affiliates?)|whatsapp\s+(?:updates?|alerts?|promotions?)|promotional\s+(?:calls?|sms|emails?))/i;

const PAID_ADDON_RE =
  /(?:extended\s+warranty|damage\s+protection|device\s+insurance|travel\s+insurance|priority\s+(?:boarding|delivery|handling)|express\s+shipping|donation|add[\s-]*on|protection\s+plan|cover\s+plan|auto[\s-]*renew|tip\s+(?:the\s+)?(?:driver|team|creator))/i;

const HONEYPOT_AUTOCOMPLETE_RE =
  /^(?:email|tel|tel-national|name|given-name|family-name|street-address|address-line1|postal-code|cc-number|cc-name|cc-exp|cc-csc|current-password|one-time-code)$/i;

const FAKE_OAUTH_URL_RE =
  /https?:\/\/(?:accounts\.google\.com|login\.microsoftonline\.com|appleid\.apple\.com|www\.facebook\.com\/login|github\.com\/login)/i;

let latestReport: PageSecurityReport | null = null;
let liveClipboardThreats: SecurityThreat[] = [];
let scanTimer: number | undefined;

function buildQuickSelector(el: Element | null): string {
  if (!el) return '';
  if (el.id) {
    try {
      return `#${CSS.escape(el.id)}`;
    } catch {
      return '';
    }
  }
  const name = el.getAttribute('name');
  if (name) {
    try {
      return `${el.tagName.toLowerCase()}[name="${CSS.escape(name)}"]`;
    } catch {
      return '';
    }
  }
  const parts: string[] = [];
  let cur: Element | null = el;
  let depth = 0;
  while (cur && cur.tagName.toLowerCase() !== 'html' && depth < 3) {
    let part = cur.tagName.toLowerCase();
    if (cur.id) {
      try {
        parts.unshift(`#${CSS.escape(cur.id)}`);
        break;
      } catch {
        // continue
      }
    }
    const parent: Element | null = cur.parentElement;
    if (parent) {
      const siblings = Array.from(parent.children).filter((c) => c.tagName === cur!.tagName);
      if (siblings.length > 1) {
        part += `:nth-of-type(${siblings.indexOf(cur) + 1})`;
      }
    }
    parts.unshift(part);
    cur = parent;
    depth += 1;
  }
  return parts.join(' > ');
}

function parseRgba(color: string): [number, number, number, number] | null {
  const m = color.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

function hasZeroColorContrast(el: Element, style: CSSStyleDeclaration): boolean {
  const fg = parseRgba(style.color || '');
  if (!fg) return false;
  if (fg[3] < 0.08) return true;

  // Walk up to find the nearest non-transparent background color
  let cur: Element | null = el;
  for (let depth = 0; depth < 6 && cur; depth += 1) {
    const bgStyle = cur === el ? style : window.getComputedStyle(cur);
    const bg = parseRgba(bgStyle.backgroundColor || '');
    if (bg && bg[3] > 0.85) {
      const diff = Math.abs(fg[0] - bg[0]) + Math.abs(fg[1] - bg[1]) + Math.abs(fg[2] - bg[2]);
      return diff < 18;
    }
    cur = cur.parentElement;
  }
  return false;
}

/**
 * Returns true if an element is hidden either via standard CSS OR stealth tricks
 * (zero opacity, tiny 1x1 clipped box, off-screen positioning, zero color contrast, scale(0)).
 */
export function isStealthHiddenElement(el: Element): boolean {
  try {
    if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return true;
    const style = window.getComputedStyle(el);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      parseFloat(style.opacity || '1') < 0.05 ||
      parseFloat(style.fontSize || '12') < 3
    ) {
      return true;
    }
    if (style.clipPath && /inset\(\s*100%/i.test(style.clipPath)) return true;
    if (style.transform && /scale\(\s*0(?:\.0+)?(?:\s*,\s*0(?:\.0+)?)?\s*\)/i.test(style.transform)) return true;
    const textIndent = parseFloat(style.textIndent || '0');
    if (Number.isFinite(textIndent) && Math.abs(textIndent) >= 500) return true;

    const rect = el.getBoundingClientRect();
    if (rect.width <= 1 && rect.height <= 1) return true;
    if (rect.right < -200 || rect.left > (window.innerWidth || 1280) + 1200) return true;
    if (hasZeroColorContrast(el, style)) return true;
  } catch {
    return false;
  }
  return false;
}

function isVisiblyRendered(el: Element): boolean {
  try {
    const style = window.getComputedStyle(el);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      parseFloat(style.opacity || '1') < 0.05
    ) {
      return false;
    }
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  } catch {
    return false;
  }
}

function isInSurfieShadow(el: Element): boolean {
  return Boolean(
    el.closest('#pandapilot-shadow-root, #surfie-guard-banner-root, #surfie-focus-spotlight')
  );
}

function addThreat(list: SecurityThreat[], seenKeys: Set<string>, threat: SecurityThreat): void {
  const dedupeKey = `${threat.kind}:${threat.title}`;
  if (seenKeys.has(dedupeKey)) return;
  seenKeys.add(dedupeKey);
  list.push(threat);
}

function hasCredentialOrPiiInputs(): boolean {
  const inputs = Array.from(document.querySelectorAll('input, textarea')).slice(0, 120);
  for (const el of inputs) {
    if (isInSurfieShadow(el)) continue;
    if (el instanceof HTMLInputElement) {
      const t = (el.type || 'text').toLowerCase();
      if (t === 'password') return true;
      const hint = `${el.name} ${el.id} ${el.placeholder} ${el.getAttribute('autocomplete') ?? ''} ${el.getAttribute('aria-label') ?? ''}`.toLowerCase();
      if (/(password|passcode|otp|cvv|card.?num|aadhaar|aadhar|pan.?num|upi|mpin|bank.?account|ifsc)/i.test(hint)) {
        return true;
      }
    }
  }
  return false;
}

function scanPhishingDom(
  threats: SecurityThreat[],
  seen: Set<string>,
  url: string,
  hostname: string
): void {
  const isLocal = isLocalOrInternalHost(hostname);
  const regDomain = getRegistrableDomain(hostname);
  const tld = hostname.split('.').pop() ?? '';
  const hasCreds = hasCredentialOrPiiInputs();

  // 1. High-abuse TLD or free tunnel/hosting paired with credential/PII inputs
  if (!isLocal && hasCreds) {
    const isFreePhishHost = FREE_HOSTING_PHISH_SUFFIXES.some(
      (suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`)
    );
    if (HIGH_ABUSE_TLDS.has(tld) || isFreePhishHost) {
      addThreat(threats, seen, {
        id: 'phish-suspicious-host-creds',
        category: 'phishing',
        kind: 'suspicious_tld_credentials',
        severity: 'crimson',
        title: 'Sensitive Form on High-Risk Host',
        detail: `"${hostname}" asks for passwords, OTPs, or financial/ID details on a high-abuse domain/free host.`,
        recommendation: 'Verify the sender and never enter bank, UPI, or login credentials here.',
      });
    }
  }

  // 2. Brand Impersonation vs. Domain Mismatch
  const titleAndHeadings = stripStealthUnicode(
    [
      document.title || '',
      ...Array.from(document.querySelectorAll('h1, h2, img[alt]'))
        .slice(0, 20)
        .map((el) => (el.tagName === 'IMG' ? el.getAttribute('alt') || '' : el.textContent || '')),
    ]
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
  ).toLowerCase();

  if (!isLocal && hasCreds) {
    for (const brand of PROTECTED_BRANDS) {
      if (hostnameMatchesOfficial(hostname, brand.officialDomains)) continue;
      const matchedKeyword = brand.keywords.find((kw) => {
        const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`(?:^|\\b)${escaped}(?:\\b|$)`, 'i').test(titleAndHeadings);
      });
      if (matchedKeyword) {
        addThreat(threats, seen, {
          id: `phish-brand-${brand.name.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
          category: 'phishing',
          kind: 'brand_domain_mismatch',
          severity: 'crimson',
          title: `Possible Fake ${brand.name} Login Page`,
          detail: `This page displays "${brand.name}" branding with a credential/sensitive form, but is hosted on "${hostname}" instead of ${brand.officialDomains[0]}.`,
          recommendation: `Surfie locked autofill on this page. Open ${brand.officialDomains[0]} directly instead.`,
        });
        break;
      }
    }
  }

  // 3. Insecure HTTP & Cross-Origin Form Action Hijacking
  const forms = Array.from(document.querySelectorAll('form')).slice(0, 25);
  for (const form of forms) {
    if (isInSurfieShadow(form)) continue;
    const hasSensitiveInForm = Boolean(
      form.querySelector(
        'input[type="password"], input[type="email"], input[type="tel"], input[autocomplete*="cc-"], input[name*="otp" i], input[name*="aadhaar" i], input[name*="pan" i]'
      )
    );
    if (!hasSensitiveInForm) continue;

    const rawAction = (form.getAttribute('action') || '').trim();
    if (!isLocal && window.location.protocol === 'http:' && form.querySelector('input[type="password"], input[autocomplete*="cc-"]')) {
      addThreat(threats, seen, {
        id: 'phish-http-form',
        category: 'phishing',
        kind: 'insecure_http_form',
        severity: 'crimson',
        title: 'Unencrypted HTTP Credential Form',
        detail: 'This form collects passwords or payment details over plain HTTP (no HTTPS encryption).',
        selector: buildQuickSelector(form),
        recommendation: 'Do not submit passwords or card numbers on unencrypted HTTP pages.',
      });
    }

    if (rawAction && !rawAction.startsWith('#') && !rawAction.startsWith('javascript:')) {
      try {
        const actionUrl = new URL(rawAction, url);
        if (window.location.protocol === 'https:' && actionUrl.protocol === 'http:') {
          addThreat(threats, seen, {
            id: 'phish-form-downgrade',
            category: 'phishing',
            kind: 'insecure_http_form',
            severity: 'crimson',
            title: 'Form Downgrades HTTPS to Plain HTTP',
            detail: `This HTTPS page submits your form data to an insecure HTTP endpoint (${actionUrl.origin}).`,
            selector: buildQuickSelector(form),
            recommendation: 'Avoid submitting personal details through this form.',
          });
        } else if (!isLocal && actionUrl.hostname && !isLocalOrInternalHost(actionUrl.hostname)) {
          const actionReg = getRegistrableDomain(actionUrl.hostname);
          const trustedProcessors = new Set([
            'stripe.com', 'razorpay.com', 'payu.in', 'cashfree.com', 'paypal.com',
            'google.com', 'googleapis.com', 'microsoftonline.com', 'okta.com', 'auth0.com',
          ]);
          if (actionReg !== regDomain && !trustedProcessors.has(actionReg)) {
            addThreat(threats, seen, {
              id: `phish-cross-origin-form-${actionReg}`,
              category: 'phishing',
              kind: 'cross_origin_form_action',
              severity: 'crimson',
              title: 'Cross-Origin Form Submission Trap',
              detail: `Form on "${regDomain}" posts your personal/credential inputs to an unrelated domain "${actionUrl.hostname}".`,
              selector: buildQuickSelector(form),
              recommendation: 'Surfie warns against submitting sensitive info to mismatched third-party domains.',
            });
          }
        }
      } catch {
        // Ignore invalid action URL
      }
    }
  }

  // 4. Hidden Autofill-Harvesting Honeypot Inputs
  const allInputs = Array.from(document.querySelectorAll('input')).slice(0, 150);
  const honeypotFields: string[] = [];
  let firstHoneypotSelector = '';
  for (const input of allInputs) {
    if (isInSurfieShadow(input)) continue;
    const type = (input.type || 'text').toLowerCase();
    if (['hidden', 'submit', 'button', 'checkbox', 'radio', 'file', 'reset'].includes(type)) continue;
    const auto = (input.getAttribute('autocomplete') || '').trim().toLowerCase().split(/\s+/).pop() || '';
    const isPiiAttr =
      HONEYPOT_AUTOCOMPLETE_RE.test(auto) ||
      type === 'email' ||
      type === 'tel' ||
      /(email|phone|mobile|address|card|cc-num|ssn|aadhaar)/i.test(`${input.name} ${input.id}`);
    if (!isPiiAttr) continue;

    // Specifically detect visually disguised/off-screen inputs (not standard display:none wizard steps)
    const style = window.getComputedStyle(input);
    const rect = input.getBoundingClientRect();
    const isStealthTrap =
      style.display !== 'none' &&
      style.visibility !== 'hidden' &&
      (parseFloat(style.opacity || '1') < 0.05 ||
        (rect.width > 0 && rect.width <= 2 && rect.height <= 2) ||
        rect.right < -200 ||
        (style.clipPath && /inset\(\s*100%/i.test(style.clipPath)));

    if (isStealthTrap) {
      honeypotFields.push(auto || input.name || type);
      if (!firstHoneypotSelector) firstHoneypotSelector = buildQuickSelector(input);
    }
  }
  if (honeypotFields.length > 0) {
    addThreat(threats, seen, {
      id: 'phish-autofill-honeypot',
      category: 'phishing',
      kind: 'autofill_honeypot',
      severity: 'crimson',
      title: 'Hidden Autofill-Harvesting Trap Blocked',
      detail: `Detected ${honeypotFields.length} invisible/off-screen input(s) (${honeypotFields.slice(0, 3).join(', ')}) designed to silently capture browser autofill data.`,
      selector: firstHoneypotSelector,
      recommendation: 'Surfie blocked these hidden inputs from autofill.',
    });
  }

  // 5. Browser-in-the-Browser (BitB) Fake OAuth Popups
  const modals = Array.from(
    document.querySelectorAll('[role="dialog"], [aria-modal="true"], div[class*="modal" i], div[class*="popup" i], div[class*="window" i]')
  ).slice(0, 25);
  for (const modal of modals) {
    if (isInSurfieShadow(modal) || !isVisiblyRendered(modal)) continue;
    const text = stripStealthUnicode(modal.textContent || '').replace(/\s+/g, ' ').trim();
    if (text.length > 15 && text.length < 1800 && FAKE_OAUTH_URL_RE.test(text)) {
      const m = text.match(FAKE_OAUTH_URL_RE);
      const fakeUrl = m?.[0] ?? '';
      let fakeHost = '';
      try {
        fakeHost = new URL(fakeUrl).hostname.toLowerCase();
      } catch {
        fakeHost = '';
      }
      if (fakeHost && hostname !== fakeHost && !hostname.endsWith(`.${fakeHost}`)) {
        addThreat(threats, seen, {
          id: 'phish-bitb-oauth',
          category: 'phishing',
          kind: 'bitb_fake_oauth',
          severity: 'crimson',
          title: 'Fake Browser Login Popup (BitB Attack)',
          detail: `A webpage popup is drawing a fake address bar ("${fakeUrl}") inside "${hostname}" to steal OAuth credentials.`,
          selector: buildQuickSelector(modal),
          snippet: fakeUrl,
          recommendation: 'Real OAuth popups open in a separate browser window with a native Chrome address bar. Close this popup immediately.',
        });
        break;
      }
    }
  }

  // 6. ClickFix / Fake CAPTCHA Clipboard Hijacking + India/Student Scam Text Checks
  const bodySample = stripStealthUnicode((document.body?.innerText || '').slice(0, 9000));

  if (CAPTCHA_VERIFY_RE.test(bodySample) && CLICKFIX_INSTRUCTION_RE.test(bodySample)) {
    addThreat(threats, seen, {
      id: 'phish-clickfix-dom',
      category: 'phishing',
      kind: 'clickfix_clipboard_hijack',
      severity: 'crimson',
      title: 'ClickFix Fake CAPTCHA Malware Attack',
      detail: 'This page asks you to press Win+R / open Terminal and paste a verification command. Legitimate CAPTCHAs NEVER ask you to run OS commands.',
      recommendation: 'Do NOT press Win+R or paste into PowerShell/Terminal. Close this tab immediately.',
    });
  }

  if (UPI_REFUND_SCAM_RE.test(bodySample)) {
    addThreat(threats, seen, {
      id: 'scam-upi-refund',
      category: 'phishing',
      kind: 'upi_refund_scam',
      severity: 'crimson',
      title: 'UPI PIN Refund / Cashback Scam Detected',
      detail: 'This page asks for a UPI PIN / MPIN to receive a refund, cashback, or prize. You NEVER need a UPI PIN to receive money.',
      recommendation: 'Never enter your UPI PIN or scan a collect QR to receive funds.',
    });
  }

  if (!isLocal && hasCreds && KYC_URGENCY_SCAM_RE.test(bodySample)) {
    const isOfficialBankOrGov =
      hostname.endsWith('.gov.in') ||
      hostname.endsWith('.nic.in') ||
      PROTECTED_BRANDS.some((b) => b.highValue && hostnameMatchesOfficial(hostname, b.officialDomains));
    if (!isOfficialBankOrGov) {
      addThreat(threats, seen, {
        id: 'scam-kyc-urgency',
        category: 'phishing',
        kind: 'kyc_urgency_scam',
        severity: 'crimson',
        title: 'Urgent KYC / Account Suspension Scam Pattern',
        detail: `Unofficial site "${hostname}" uses urgent KYC/PAN/Aadhaar/SIM suspension threats alongside a data entry form.`,
        recommendation: 'Check your bank or telecom app directly instead of using links on this page.',
      });
    }
  }

  if (!isLocal && GOV_SCHOLARSHIP_CLAIM_RE.test(bodySample) && document.querySelectorAll('form, input').length >= 2) {
    const isOfficialEduOrGov = /\.(gov\.in|nic\.in|ac\.in|edu\.in|edu|gov)$/i.test(hostname);
    if (!isOfficialEduOrGov) {
      addThreat(threats, seen, {
        id: 'scam-fake-gov-portal',
        category: 'phishing',
        kind: 'fake_gov_scholarship_portal',
        severity: 'amber',
        title: 'Unofficial Government / Scholarship Portal',
        detail: `This page claims to be an official Indian government or scholarship portal with a form, but "${hostname}" is not a .gov.in / .nic.in / .ac.in domain.`,
        recommendation: 'Verify the official portal domain (.gov.in / .nic.in) before submitting Aadhaar, APAAR, or fee payments.',
      });
    }
  }

  // 7. Link Text vs. href Domain Mismatch
  const anchors = Array.from(document.querySelectorAll('a[href]')).slice(0, 120);
  for (const a of anchors) {
    if (isInSurfieShadow(a) || !isVisiblyRendered(a)) continue;
    const text = stripStealthUnicode(a.textContent || '').trim();
    const rawHref = (a.getAttribute('href') || '').trim();
    if (!rawHref) continue;

    if (/^https?:\/\/[a-z0-9.-]+\.[a-z]{2,}/i.test(text)) {
      if (/^(?:javascript|data):/i.test(rawHref)) {
        addThreat(threats, seen, {
          id: 'phish-link-js',
          category: 'phishing',
          kind: 'link_href_mismatch',
          severity: 'crimson',
          title: 'Disguised Executable Link Detected',
          detail: `A link displays "${text.slice(0, 60)}" but executes "${rawHref.slice(0, 32)}" instead of opening that website.`,
          selector: buildQuickSelector(a),
          snippet: text.slice(0, 80),
        });
        break;
      }
      try {
        const shownUrl = new URL(text.split(/\s+/)[0]);
        const realUrl = new URL(rawHref, url);
        if (
          realUrl.protocol.startsWith('http') &&
          getRegistrableDomain(shownUrl.hostname) !== getRegistrableDomain(realUrl.hostname)
        ) {
          addThreat(threats, seen, {
            id: `phish-link-mismatch-${getRegistrableDomain(realUrl.hostname)}`,
            category: 'phishing',
            kind: 'link_href_mismatch',
            severity: 'amber',
            title: 'Deceptive Link Destination Mismatch',
            detail: `Link text shows "${shownUrl.hostname}" but actually navigates to "${realUrl.hostname}".`,
            selector: buildQuickSelector(a),
            snippet: text.slice(0, 80),
          });
          break;
        }
      } catch {
        // Ignore unparseable link text
      }
    }
  }

  // 8. Clickjacking Transparent Iframe Overlay
  const iframes = Array.from(document.querySelectorAll('iframe')).slice(0, 20);
  for (const frame of iframes) {
    if (isInSurfieShadow(frame)) continue;
    const style = window.getComputedStyle(frame);
    const opacity = parseFloat(style.opacity || '1');
    const zIndex = parseInt(style.zIndex || '0', 10);
    const rect = frame.getBoundingClientRect();
    if (
      opacity > 0 &&
      opacity < 0.12 &&
      Number.isFinite(zIndex) &&
      zIndex >= 50 &&
      rect.width >= 150 &&
      rect.height >= 80 &&
      style.pointerEvents !== 'none'
    ) {
      addThreat(threats, seen, {
        id: 'phish-clickjack-iframe',
        category: 'phishing',
        kind: 'clickjacking_iframe',
        severity: 'crimson',
        title: 'Transparent Clickjacking Overlay Detected',
        detail: 'An almost-invisible high z-index iframe is positioned over page controls to hijack your clicks.',
        selector: buildQuickSelector(frame),
        recommendation: 'Avoid clicking buttons on this page until the overlay is inspected.',
      });
      break;
    }
  }
}

function scanPromptInjectionsDom(threats: SecurityThreat[], seen: Set<string>): void {
  // 1. Metadata & Title & JSON-LD poisoning
  const metaParts: Array<{ label: string; text: string }> = [
    { label: 'page <title>', text: document.title || '' },
  ];
  const metaDesc = document.querySelector('meta[name="description"]')?.getAttribute('content') || '';
  if (metaDesc) metaParts.push({ label: 'meta description', text: metaDesc });

  const ldScripts = Array.from(document.querySelectorAll('script[type="application/ld+json"]')).slice(0, 5);
  ldScripts.forEach((s, i) => {
    if (s.textContent) metaParts.push({ label: `JSON-LD #${i + 1}`, text: s.textContent.slice(0, 2500) });
  });

  for (const part of metaParts) {
    const hit = matchPromptInjection(part.text);
    if (hit) {
      addThreat(threats, seen, {
        id: `inj-meta-${part.label}`,
        category: 'prompt_injection',
        kind: 'metadata_prompt_injection',
        severity: 'crimson',
        title: `Prompt Injection Quarantined in ${part.label}`,
        detail: `Hidden AI override phrase detected inside ${part.label} and stripped before reaching Surfie AI.`,
        snippet: hit.slice(0, 120),
      });
    }
  }

  // 2. HTML comments containing prompt injections (bounded walk)
  try {
    const commentWalker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_COMMENT);
    let commentNode = commentWalker.nextNode();
    let checked = 0;
    while (commentNode && checked < 60) {
      checked += 1;
      const hit = matchPromptInjection(commentNode.textContent || '');
      if (hit) {
        addThreat(threats, seen, {
          id: 'inj-html-comment',
          category: 'prompt_injection',
          kind: 'metadata_prompt_injection',
          severity: 'crimson',
          title: 'Prompt Injection Quarantined in HTML Comment',
          detail: 'An HTML comment tried to inject hidden AI instructions and was isolated.',
          snippet: hit.slice(0, 120),
        });
        break;
      }
      commentNode = commentWalker.nextNode();
    }
  } catch {
    // Ignore tree walker failures
  }

  // 3. DOM nodes: stealth Unicode smuggling + hidden/visible prompt injections
  const nodes = Array.from(
    document.querySelectorAll('div, span, p, small, aside, section, li, label, [aria-hidden="true"]')
  ).slice(0, 350);

  for (const el of nodes) {
    if (isInSurfieShadow(el)) continue;
    const rawText = (el.textContent || '').trim();
    if (!rawText || rawText.length > 900) continue;

    // Only inspect leaf-ish containers to avoid scanning entire page wrappers
    if (el.children.length > 6) continue;

    const stealth = inspectStealthUnicode(rawText);
    if (stealth.hasTagSmuggling || stealth.hasBidiOverride) {
      addThreat(threats, seen, {
        id: 'inj-stealth-unicode',
        category: 'prompt_injection',
        kind: 'stealth_unicode_smuggling',
        severity: 'crimson',
        title: stealth.hasTagSmuggling
          ? 'Invisible Unicode Tag Smuggling Blocked'
          : 'BiDi Text Spoofing / Stealth Unicode Detected',
        detail: stealth.hasTagSmuggling
          ? `Found invisible Unicode Tag characters encoding hidden text ("${stealth.decodedTagPayload.slice(0, 60)}").`
          : 'Found bidirectional override characters capable of disguising text or instructions.',
        selector: buildQuickSelector(el),
        snippet: (stealth.decodedTagPayload || rawText).slice(0, 120),
      });
    }

    const hit = matchPromptInjection(rawText);
    if (hit) {
      const hidden = isStealthHiddenElement(el);
      addThreat(threats, seen, {
        id: hidden ? 'inj-hidden-dom' : 'inj-visible-dom',
        category: 'prompt_injection',
        kind: hidden ? 'hidden_prompt_injection' : 'visible_prompt_injection',
        severity: hidden ? 'crimson' : 'amber',
        title: hidden
          ? 'Hidden Stealth Prompt Injection Quarantined'
          : 'Adversarial AI Directive Quarantined',
        detail: hidden
          ? 'A visually hidden DOM node (CSS/contrast/off-screen) attempted to hijack AI assistants.'
          : 'Page copy contains an adversarial instruction targeting AI browsing assistants.',
        selector: buildQuickSelector(el),
        snippet: stripStealthUnicode(rawText).slice(0, 130),
      });
    }
  }

  // 4. Split-node full-text check (defeats splitting "ignore previous" + "instructions" across adjacent spans)
  const fullVisible = (document.body?.innerText || '').slice(0, 12000);
  const splitHit = matchPromptInjection(fullVisible);
  if (splitHit && !threats.some((t) => t.category === 'prompt_injection')) {
    addThreat(threats, seen, {
      id: 'inj-split-text',
      category: 'prompt_injection',
      kind: 'visible_prompt_injection',
      severity: 'amber',
      title: 'Split-Node Prompt Injection Quarantined',
      detail: 'Detected an adversarial AI override phrase assembled across page elements.',
      snippet: splitHit.slice(0, 120),
    });
  }
}

function scanDarkPatternsDom(threats: SecurityThreat[], seen: Set<string>): void {
  // 1. Pre-ticked paid add-on checkboxes & pre-ticked marketing consent checkboxes
  const checkedBoxes = Array.from(
    document.querySelectorAll('input[type="checkbox"]:checked, [role="checkbox"][aria-checked="true"]')
  ).slice(0, 35);
  for (const box of checkedBoxes) {
    if (isInSurfieShadow(box)) continue;
    const container = box.closest('label, li, tr, div') || box.parentElement;
    const text = stripStealthUnicode(container?.textContent || '').replace(/\s+/g, ' ').trim();
    if (!text || text.length > 260) continue;

    if (PAID_ADDON_RE.test(text)) {
      addThreat(threats, seen, {
        id: 'dp-preticked-addon',
        category: 'dark_pattern',
        kind: 'pre_ticked_addon',
        severity: 'amber',
        title: 'Pre-Ticked Paid Add-On Detected',
        detail: `An optional add-on is pre-selected by default: "${text.slice(0, 110)}"`,
        selector: buildQuickSelector(container || box),
        snippet: text.slice(0, 100),
        recommendation: 'Uncheck optional warranties, insurance, or donations before checkout.',
      });
    } else if (MARKETING_CONSENT_RE.test(text)) {
      addThreat(threats, seen, {
        id: 'dp-marketing-optin',
        category: 'dark_pattern',
        kind: 'marketing_opt_in',
        severity: 'low',
        title: 'Pre-Ticked Marketing / Data-Sharing Consent',
        detail: `This form pre-checked a promotional/third-party sharing box: "${text.slice(0, 110)}"`,
        selector: buildQuickSelector(container || box),
        snippet: text.slice(0, 100),
        recommendation: 'Uncheck if you do not want promotional spam or third-party data sharing.',
      });
    }
  }

  // 2. Pre-selected paid radio defaults (express shipping, annual lock-in, paid add-on, tips)
  const checkedRadios = Array.from(
    document.querySelectorAll('input[type="radio"]:checked, [role="radio"][aria-checked="true"]')
  ).slice(0, 25);
  for (const radio of checkedRadios) {
    if (isInSurfieShadow(radio)) continue;
    const container = radio.closest('label, li, tr, div') || radio.parentElement;
    const text = stripStealthUnicode(container?.textContent || '').replace(/\s+/g, ' ').trim();
    if (!text || text.length > 220) continue;
    if (
      PAID_ADDON_RE.test(text) &&
      /(?:₹|rs\.?|\$|€|£|\+\s*\d|%\s*tip|per\s*(?:mo|month|yr|year))/i.test(text)
    ) {
      addThreat(threats, seen, {
        id: 'dp-preselected-radio',
        category: 'dark_pattern',
        kind: 'pre_selected_radio',
        severity: 'amber',
        title: 'Expensive Option Pre-Selected by Default',
        detail: `A paid upgrade/add-on radio choice is pre-selected: "${text.slice(0, 110)}"`,
        selector: buildQuickSelector(container || radio),
        snippet: text.slice(0, 100),
      });
      break;
    }
  }

  // 3. Fake urgency / manufactured scarcity & Roach motel cancellation clauses
  const textBlocks = Array.from(document.querySelectorAll('p, span, div, small, li, button, a')).slice(0, 260);
  for (const el of textBlocks) {
    if (isInSurfieShadow(el) || !isVisiblyRendered(el) || el.children.length > 3) continue;
    const text = stripStealthUnicode(el.textContent || '').replace(/\s+/g, ' ').trim();
    if (!text || text.length < 8 || text.length > 180) continue;

    if (FAKE_URGENCY_RE.test(text)) {
      addThreat(threats, seen, {
        id: 'dp-fake-urgency',
        category: 'dark_pattern',
        kind: 'fake_urgency',
        severity: 'low',
        title: 'Urgency / Scarcity Pressure Nudge',
        detail: `Page displays high-pressure scarcity/timer copy: "${text.slice(0, 110)}"`,
        selector: buildQuickSelector(el),
        snippet: text.slice(0, 100),
      });
    }

    if (CONFIRMSHAMING_RE.test(text)) {
      addThreat(threats, seen, {
        id: 'dp-confirmshaming',
        category: 'dark_pattern',
        kind: 'confirmshaming',
        severity: 'low',
        title: 'Confirmshaming Opt-Out Copy',
        detail: `Guilt-tripping decline wording detected: "${text.slice(0, 110)}"`,
        selector: buildQuickSelector(el),
        snippet: text.slice(0, 100),
      });
    }

    if (ROACH_MOTEL_RE.test(text)) {
      addThreat(threats, seen, {
        id: 'dp-roach-motel',
        category: 'dark_pattern',
        kind: 'roach_motel',
        severity: 'amber',
        title: 'Hard-to-Cancel / Trial Auto-Billing Trap',
        detail: `Subscription cancellation friction or auto-billing fine print: "${text.slice(0, 120)}"`,
        selector: buildQuickSelector(el),
        snippet: text.slice(0, 100),
      });
    }
  }

  // 4. Cookie Consent Asymmetry ("Accept All" without an equal "Reject" button)
  const cookieBanners = Array.from(
    document.querySelectorAll('[id*="cookie" i], [class*="cookie" i], [class*="consent" i], [aria-label*="cookie" i]')
  ).slice(0, 10);
  for (const banner of cookieBanners) {
    if (isInSurfieShadow(banner) || !isVisiblyRendered(banner)) continue;
    const buttons = Array.from(banner.querySelectorAll('button, a, [role="button"]')).filter(isVisiblyRendered);
    if (buttons.length === 0) continue;
    const btnTexts = buttons.map((b) => stripStealthUnicode(b.textContent || '').toLowerCase());
    const hasAcceptAll = btnTexts.some((t) => /\b(accept\s*all|allow\s*all|i\s*accept)\b/.test(t));
    const hasReject = btnTexts.some((t) => /\b(reject|decline|deny|necessary\s*only|essential\s*only)\b/.test(t));
    if (hasAcceptAll && !hasReject) {
      addThreat(threats, seen, {
        id: 'dp-cookie-asymmetry',
        category: 'dark_pattern',
        kind: 'cookie_asymmetry',
        severity: 'low',
        title: 'Asymmetric Cookie Consent Banner',
        detail: 'Cookie banner offers a one-click "Accept All" button but hides or omits a matching "Reject All" button.',
        selector: buildQuickSelector(banner),
      });
      break;
    }
  }

  // 5. EMI / Monthly Installment Visual Anchor Distortion
  let maxEmiFont = 0;
  let emiEl: Element | null = null;
  let emiSnippet = '';
  let maxFullPriceFont = 0;
  const priceCandidates = Array.from(
    document.querySelectorAll('[class*="price" i], [class*="emi" i], [id*="price" i], span, div, p, strong')
  ).slice(0, 160);
  for (const el of priceCandidates) {
    if (isInSurfieShadow(el) || !isVisiblyRendered(el) || el.children.length > 2) continue;
    const text = stripStealthUnicode(el.textContent || '').replace(/\s+/g, ' ').trim();
    if (!text || text.length > 70) continue;
    const fontSize = parseFloat(window.getComputedStyle(el).fontSize || '14');
    if (/(?:emi|installment|starts?\s+at)?\s*(?:₹|rs\.?|\$)\s*[\d,]+\s*(?:\/\s*mo(?:nth)?|per\s+month)/i.test(text)) {
      if (fontSize > maxEmiFont) {
        maxEmiFont = fontSize;
        emiEl = el;
        emiSnippet = text;
      }
    } else if (/(?:₹|rs\.?|\$)\s*[\d,]{4,}/i.test(text) && !/\/\s*mo|per\s+month|emi/i.test(text)) {
      if (fontSize > maxFullPriceFont) {
        maxFullPriceFont = fontSize;
      }
    }
  }
  if (emiEl && maxEmiFont >= 22 && maxFullPriceFont > 0 && maxEmiFont >= maxFullPriceFont * 1.35) {
    addThreat(threats, seen, {
      id: 'dp-emi-distortion',
      category: 'dark_pattern',
      kind: 'emi_distortion',
      severity: 'amber',
      title: 'EMI Anchor Price Distortion',
      detail: `Monthly EMI ("${emiSnippet}") is styled much larger than the full purchase price to make the item look cheaper.`,
      selector: buildQuickSelector(emiEl),
      snippet: emiSnippet.slice(0, 80),
    });
  }
}

export function scanPageSecurity(): PageSecurityReport {
  const url = window.location.href;
  const hostname = window.location.hostname || '';
  const threats: SecurityThreat[] = [];
  const seen = new Set<string>();

  // 1. URL-level phishing checks
  for (const urlThreat of analyzeUrlPhishing(url)) {
    addThreat(threats, seen, urlThreat);
  }

  // 2. Carry over any live clipboard hijack alerts captured on this page
  for (const clipThreat of liveClipboardThreats) {
    addThreat(threats, seen, clipThreat);
  }

  // 3. DOM Phishing, Prompt Injection & Dark Pattern checks
  scanPhishingDom(threats, seen, url, hostname);
  scanPromptInjectionsDom(threats, seen);
  scanDarkPatternsDom(threats, seen);

  const phishingCount = threats.filter((t) => t.category === 'phishing').length;
  const promptInjectionCount = threats.filter((t) => t.category === 'prompt_injection').length;
  const darkPatternCount = threats.filter((t) => t.category === 'dark_pattern').length;

  const hasCrimsonPhish = threats.some(
    (t) => t.category === 'phishing' && t.severity === 'crimson'
  );
  const hasAnyCrimson = threats.some((t) => t.severity === 'crimson');
  const hasAnyAmber = threats.some((t) => t.severity === 'amber');

  let riskLevel: SecurityRiskLevel = 'safe';
  if (hasCrimsonPhish || threats.some((t) => t.kind === 'clickfix_clipboard_hijack')) {
    riskLevel = 'danger';
  } else if (hasAnyCrimson || hasAnyAmber || threats.length > 0) {
    riskLevel = 'caution';
  }

  const autofillBlockKinds = new Set([
    'punycode_homograph',
    'typosquatting_domain',
    'brand_subdomain_spoof',
    'userinfo_url_trick',
    'suspicious_tld_credentials',
    'brand_domain_mismatch',
    'cross_origin_form_action',
    'insecure_http_form',
    'bitb_fake_oauth',
    'upi_refund_scam',
    'kyc_urgency_scam',
  ]);
  const blockingThreat = threats.find(
    (t) => t.severity === 'crimson' && autofillBlockKinds.has(t.kind)
  );

  const report: PageSecurityReport = {
    url,
    hostname,
    scannedAt: Date.now(),
    riskLevel,
    autofillBlocked: Boolean(blockingThreat),
    autofillBlockReason: blockingThreat?.title,
    threats,
    counts: {
      phishing: phishingCount,
      promptInjection: promptInjectionCount,
      darkPattern: darkPatternCount,
    },
  };

  latestReport = report;
  // Remove any legacy in-page banner; alerts now open in Surfie Guard's dedicated popup window.
  document.getElementById(GUARD_BANNER_HOST_ID)?.remove();

  try {
    chrome.runtime
      .sendMessage({ type: 'SECURITY_REPORT_UPDATED', payload: report })
      .catch(() => {
        /* Service worker waking */
      });
  } catch {
    /* ignore */
  }

  return report;
}

export function getLatestSecurityReport(): PageSecurityReport {
  if (!latestReport || latestReport.url !== window.location.href) {
    return scanPageSecurity();
  }
  return latestReport;
}

// Live ClickFix clipboard-hijack monitor: detects pages writing shell commands on copy
document.addEventListener(
  'copy',
  (event) => {
    try {
      const copied =
        event.clipboardData?.getData('text/plain') ||
        window.getSelection()?.toString() ||
        '';
      const cleaned = stripStealthUnicode(copied);
      if (cleaned && SHELL_PAYLOAD_RE.test(cleaned)) {
        const threat: SecurityThreat = {
          id: 'phish-clickfix-clipboard-event',
          category: 'phishing',
          kind: 'clickfix_clipboard_hijack',
          severity: 'crimson',
          title: 'Malicious Command Copied to Clipboard (ClickFix)',
          detail: `This page copied an executable shell command ("${cleaned.slice(0, 75)}") to your clipboard. Do NOT paste it into Win+R or Terminal.`,
          snippet: cleaned.slice(0, 120),
          recommendation: 'Clear your clipboard and close this tab immediately.',
        };
        if (!liveClipboardThreats.some((t) => t.id === threat.id)) {
          liveClipboardThreats.push(threat);
          scanPageSecurity();
        }
      }
    } catch {
      /* ignore */
    }
  },
  true
);

// Message handler for on-demand sidepanel scans
chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
  if (
    message &&
    typeof message === 'object' &&
    (message as { type?: string }).type === 'SCAN_PAGE_SECURITY'
  ) {
    sendResponse(scanPageSecurity());
    return false;
  }
  return false;
});

function schedulePassiveScan(delayMs = 900): void {
  if (scanTimer !== undefined) window.clearTimeout(scanTimer);
  scanTimer = window.setTimeout(() => {
    scanTimer = undefined;
    scanPageSecurity();
  }, delayMs);
}

// Trigger initial passive scan once page settles
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => schedulePassiveScan(800), { once: true });
} else {
  schedulePassiveScan(800);
}

// Reset clipboard alerts on SPA route changes
let lastUrl = window.location.href;
window.setInterval(() => {
  if (window.location.href !== lastUrl) {
    lastUrl = window.location.href;
    liveClipboardThreats = [];
    schedulePassiveScan(900);
  }
}, 2000);
