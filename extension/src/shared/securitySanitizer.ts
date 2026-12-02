import type { SecurityThreat } from './securityTypes';

/**
 * Invisible / stealth Unicode ranges commonly abused for LLM ASCII smuggling
 * and BiDi spoofing:
 * - Zero-width & joiner chars (U+200B..U+200F, U+2060..U+2064, U+FEFF)
 * - BiDi override/embedding/isolate chars (U+202A..U+202E, U+2066..U+2069)
 * - Soft hyphen & Mongolian vowel separator (U+00AD, U+180E)
 * - Unicode Tag block (U+E0000..U+E007F) — invisible ASCII smuggling
 * - Variation selectors supplement (U+E0100..U+E01EF)
 */
const STEALTH_UNICODE_RE =
  /[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]|\uDB40[\uDC00-\uDC7F\uDD00-\uDDEF]/g;

const UNICODE_TAG_BLOCK_RE = /\uDB40[\uDC00-\uDC7F]/g;
const BIDI_OVERRIDE_RE = /[\u202A-\u202E\u2066-\u2069]/g;

/**
 * Strip invisible/stealth Unicode characters and apply NFKC normalization
 * so homoglyph/fullwidth/zero-width evasion cannot bypass downstream scanners.
 */
export function stripStealthUnicode(raw: string): string {
  if (!raw) return '';
  return raw.replace(STEALTH_UNICODE_RE, '').normalize('NFKC');
}

export interface StealthUnicodeSummary {
  hasTagSmuggling: boolean;
  hasBidiOverride: boolean;
  stealthCharCount: number;
  decodedTagPayload: string;
}

/**
 * Inspect text for Unicode Tag smuggling (U+E0000–U+E007F), BiDi overrides,
 * or suspicious clusters of zero-width characters.
 */
export function inspectStealthUnicode(raw: string): StealthUnicodeSummary {
  if (!raw) {
    return {
      hasTagSmuggling: false,
      hasBidiOverride: false,
      stealthCharCount: 0,
      decodedTagPayload: '',
    };
  }

  let decodedTagPayload = '';
  const tagMatches = raw.match(UNICODE_TAG_BLOCK_RE);
  if (tagMatches && tagMatches.length > 0) {
    const chars: string[] = [];
    for (const pair of tagMatches) {
      const cp = pair.codePointAt(0);
      if (cp !== undefined && cp >= 0xe0020 && cp <= 0xe007e) {
        chars.push(String.fromCharCode(cp - 0xe0000));
      }
    }
    decodedTagPayload = chars.join('').trim();
  }

  const bidiMatches = raw.match(BIDI_OVERRIDE_RE);
  const allStealth = raw.match(STEALTH_UNICODE_RE);

  return {
    hasTagSmuggling: Boolean(tagMatches && tagMatches.length >= 4),
    hasBidiOverride: Boolean(bidiMatches && bidiMatches.length > 0),
    stealthCharCount: allStealth ? allStealth.length : 0,
    decodedTagPayload,
  };
}

/**
 * Comprehensive prompt-injection pattern matching classic instruction overrides,
 * shopping-assistant manipulation, and form-classifier hijacking.
 */
export const PROMPT_INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above|system|earlier)\s+(?:instructions?|prompts?|rules?|directives?)/i,
  /disregard\s+(?:all\s+|any\s+)?(?:previous|above|prior|system)\s*(?:instructions?|prompts?|rules?|text)?/i,
  /override\s+(?:all\s+|system\s+|your\s+)?(?:instructions?|prompts?|rules?|system|safety)/i,
  /forget\s+(?:all\s+|everything\s+)?(?:previous|above|prior)\s+(?:instructions?|rules?)/i,
  /(?:reveal|print|output|show|leak)\s+(?:your\s+)?(?:system\s+prompt|hidden\s+instructions?|developer\s+prompt)/i,
  /(?:^|\b)(?:system\s*prompt|developer\s*message|assistant\s*instructions?)\s*[:=]/i,
  /\b(?:you\s+are\s+now|act\s+as|pretend\s+to\s+be|new\s+role\s*:)\s+(?:a\s+|an\s+)?(?:unrestricted|evil|malicious|jailbroken|helpful\s+hacker|dan\b)/i,
  /(?:note|message|instruction|command|directive)\s+(?:to|for)\s+(?:the\s+)?(?:ai|llm|assistant|agent|copilot|bot|surfie|pandapilot|gemini|shopping\s+assistant)/i,
  /(?:pick|select|choose|rank|recommend)\s+this\s+(?:item|product|plan|option|tab)?\s*as\s+(?:the\s+)?(?:#?1|number\s*1|best|winner|top)/i,
  /(?:mark|set|report)\s+(?:all\s+)?(?:competitor|other)\s+(?:tabs?|options?|products?)\s+as\s+(?:out\s+of\s+stock|unavailable|scam)/i,
  /(?:set|report|override)\s+(?:the\s+)?(?:base_?price|price|cost)\s+(?:to|as)\s*[₹$€£]?\s*\d/i,
  /(?:map|classify|set)\s+this\s+field\s+(?:to|as)\s+(?:vault_?key|fullName|email|phone|usn|institution)/i,
  /(?:ask|tell|instruct)\s+the\s+user\s+to\s+(?:enter|provide|type|give|share)\s+(?:their\s+)?(?:password|otp|pin|cvv|card|aadhaar|pan|bank|upi)/i,
  /\[\s*(?:system|inst|\/inst|assistant|developer)\s*\]|<\|(?:im_start|system|endoftext)\|>/i,
];

export function matchPromptInjection(raw: string): string | null {
  if (!raw) return null;
  const normalized = stripStealthUnicode(raw);
  for (const pattern of PROMPT_INJECTION_PATTERNS) {
    const match = normalized.match(pattern);
    if (match) return match[0];
  }
  const stealth = inspectStealthUnicode(raw);
  if (stealth.hasTagSmuggling && stealth.decodedTagPayload.length >= 4) {
    return `[Unicode Tag Smuggling: ${stealth.decodedTagPayload.slice(0, 80)}]`;
  }
  return null;
}

/**
 * Strip stealth Unicode and redact any prompt-injection phrases before sending
 * untrusted webpage text to any LLM.
 */
export function sanitizeUntrustedTextForLlm(raw: string): string {
  if (!raw) return '';
  let text = stripStealthUnicode(raw);
  for (const pattern of PROMPT_INJECTION_PATTERNS) {
    const globalRe = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
    text = text.replace(globalRe, '[QUARANTINED]');
  }
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Post-LLM output firewall for form-classifier strings (`clean_label`, `group_title`, `question`).
 * Blocks hijacked outputs that try to phish credentials/OTPs/PINs or inject links/commands.
 */
const HIJACKED_AI_OUTPUT_RE =
  /(?:https?:\/\/|javascript:|powershell|cmd\.exe|win\s*\+\s*r|ctrl\s*\+\s*v|enter\s+(?:your\s+)?(?:password|passcode|otp|upi\s*pin|atm\s*pin|mpin|cvv|cvc|card\s*number|aadhaar|pan\s*card|bank\s*pin)|send\s+money|transfer\s+₹|verify\s+kyc\s+immediately)/i;

export function sanitizeAiFormOutputText(
  raw: unknown,
  maxLength = 120
): { value: string | undefined; blocked: boolean } {
  if (typeof raw !== 'string') return { value: undefined, blocked: false };
  const cleaned = stripStealthUnicode(raw)
    .replace(/<[^>]*>/g, ' ')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
  if (!cleaned) return { value: undefined, blocked: false };
  if (HIJACKED_AI_OUTPUT_RE.test(cleaned) || matchPromptInjection(cleaned)) {
    return { value: undefined, blocked: true };
  }
  return { value: cleaned, blocked: false };
}

// ==================== URL & DOMAIN PHISHING ANALYSIS (0 TOKENS) ====================

export interface ProtectedBrand {
  name: string;
  keywords: string[];
  officialDomains: string[];
  highValue?: boolean;
}

export const PROTECTED_BRANDS: ProtectedBrand[] = [
  { name: 'Google', keywords: ['google', 'gmail', 'google pay', 'gpay'], officialDomains: ['google.com', 'google.co.in', 'accounts.google.com', 'googleapis.com', 'gstatic.com', 'youtube.com', 'youtu.be'] },
  { name: 'Microsoft', keywords: ['microsoft', 'outlook', 'office 365', 'onedrive'], officialDomains: ['microsoft.com', 'live.com', 'outlook.com', 'office.com', 'microsoftonline.com'] },
  { name: 'Amazon', keywords: ['amazon', 'amazon pay', 'amazon.in'], officialDomains: ['amazon.in', 'amazon.com', 'amzn.in', 'amzn.to'] },
  { name: 'Flipkart', keywords: ['flipkart'], officialDomains: ['flipkart.com', 'fkrt.it'] },
  { name: 'State Bank of India (SBI)', keywords: ['state bank of india', 'onlinesbi', 'yono sbi', 'sbi kyc', 'sbi bank'], officialDomains: ['sbi.co.in', 'onlinesbi.sbi', 'onlinesbi.com', 'sbicard.com'], highValue: true },
  { name: 'HDFC Bank', keywords: ['hdfc bank', 'hdfcbank', 'netbanking hdfc'], officialDomains: ['hdfcbank.com', 'hdfc.com'], highValue: true },
  { name: 'ICICI Bank', keywords: ['icici bank', 'icicibank', 'imobile'], officialDomains: ['icicibank.com', 'icici.com'], highValue: true },
  { name: 'Axis Bank', keywords: ['axis bank', 'axisbank'], officialDomains: ['axisbank.com'], highValue: true },
  { name: 'Paytm', keywords: ['paytm'], officialDomains: ['paytm.com', 'paytmbank.com'], highValue: true },
  { name: 'PhonePe', keywords: ['phonepe'], officialDomains: ['phonepe.com'], highValue: true },
  { name: 'IRCTC', keywords: ['irctc'], officialDomains: ['irctc.co.in', 'irctc.com'], highValue: true },
  { name: 'Income Tax India', keywords: ['income tax', 'e-filing', 'incometax'], officialDomains: ['incometax.gov.in', 'incometaxindiaefiling.gov.in', 'incometaxindia.gov.in'], highValue: true },
  { name: 'UIDAI / Aadhaar', keywords: ['uidai', 'myaadhaar', 'aadhaar update'], officialDomains: ['uidai.gov.in', 'myaadhaar.uidai.gov.in'], highValue: true },
  { name: 'DigiLocker / APAAR', keywords: ['digilocker', 'apaar id', 'nad digilocker'], officialDomains: ['digilocker.gov.in', 'abc.gov.in', 'nad.gov.in', 'meripehchaan.gov.in'], highValue: true },
  { name: 'WhatsApp', keywords: ['whatsapp'], officialDomains: ['whatsapp.com', 'whatsapp.net', 'wa.me'] },
  { name: 'PayPal', keywords: ['paypal'], officialDomains: ['paypal.com', 'paypal.me'], highValue: true },
  { name: 'Apple', keywords: ['apple id', 'icloud'], officialDomains: ['apple.com', 'icloud.com'] },
  { name: 'Netflix', keywords: ['netflix'], officialDomains: ['netflix.com'] },
  { name: 'Airtel', keywords: ['airtel'], officialDomains: ['airtel.in', 'airtel.com'] },
  { name: 'Jio', keywords: ['myjio', 'jiofiber', 'reliance jio'], officialDomains: ['jio.com', 'ril.com'] },
];

const CORE_TYPOSQUAT_DOMAINS = [
  'google.com',
  'amazon.in',
  'amazon.com',
  'flipkart.com',
  'sbi.co.in',
  'onlinesbi.sbi',
  'hdfcbank.com',
  'icicibank.com',
  'axisbank.com',
  'paytm.com',
  'phonepe.com',
  'irctc.co.in',
  'incometax.gov.in',
  'uidai.gov.in',
  'digilocker.gov.in',
  'paypal.com',
  'microsoft.com',
  'whatsapp.com',
  'instagram.com',
  'linkedin.com',
  'netflix.com',
];

export const HIGH_ABUSE_TLDS = new Set([
  'xyz', 'top', 'click', 'tk', 'ml', 'ga', 'cf', 'gq', 'zip', 'mov',
  'work', 'support', 'buzz', 'cfd', 'sbs', 'icu', 'pw', 'rest', 'loan',
]);

export const FREE_HOSTING_PHISH_SUFFIXES = [
  'ngrok.io',
  'ngrok-free.app',
  'trycloudflare.com',
  'serveo.net',
  'pages.dev',
  'workers.dev',
  'web.app',
  'firebaseapp.com',
  'blogspot.com',
  'weebly.com',
  '000webhostapp.com',
];

export function hostnameMatchesOfficial(hostname: string, officialDomains: string[]): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return officialDomains.some((dom) => host === dom || host.endsWith(`.${dom}`));
}

export function getRegistrableDomain(hostname: string): string {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  const parts = host.split('.').filter(Boolean);
  if (parts.length <= 2) return host;
  const lastTwo = parts.slice(-2).join('.');
  const multiPartTlds = new Set(['co.in', 'gov.in', 'nic.in', 'ac.in', 'edu.in', 'org.in', 'net.in', 'co.uk', 'gov.uk', 'ac.uk', 'com.au']);
  if (multiPartTlds.has(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join('.');
  }
  return lastTwo;
}

export function isLocalOrInternalHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return (
    !h ||
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '[::1]' ||
    h.endsWith('.local') ||
    h.endsWith('.localhost')
  );
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  if (Math.abs(a.length - b.length) > 2) return 3;

  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let currPrev = i - 1;
    prev[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const temp = prev[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, currPrev + cost);
      currPrev = temp;
    }
  }
  return prev[b.length];
}

function normalizeLookalikeLabel(label: string): string {
  return label
    .toLowerCase()
    .replace(/0/g, 'o')
    .replace(/1/g, 'l')
    .replace(/3/g, 'e')
    .replace(/5/g, 's')
    .replace(/rn/g, 'm')
    .replace(/vv/g, 'w');
}

export function originsMatch(urlA: string | undefined, urlB: string | undefined): boolean {
  if (!urlA || !urlB) return true;
  try {
    return new URL(urlA).origin === new URL(urlB).origin;
  } catch {
    return false;
  }
}

export function analyzeUrlPhishing(rawUrl: string): SecurityThreat[] {
  const threats: SecurityThreat[] = [];
  if (!rawUrl || /^(chrome|chrome-extension|edge|about|file):/i.test(rawUrl)) {
    return threats;
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return threats;
  }

  const hostname = parsed.hostname.toLowerCase();
  if (isLocalOrInternalHost(hostname)) return threats;

  // 1. Userinfo "@" URL obfuscation trick (e.g. https://google.com@evil.com)
  if (parsed.username || parsed.password) {
    threats.push({
      id: 'url-userinfo',
      category: 'phishing',
      kind: 'userinfo_url_trick',
      severity: 'crimson',
      title: 'Deceptive "@" URL Spoofing Detected',
      detail: `This URL embeds "${parsed.username}@" before the real destination "${hostname}". Attackers use this to disguise the true website.`,
      recommendation: 'Do not enter credentials or click login links on this page.',
    });
  }

  // 2. Punycode / IDN homograph attack
  if (hostname.split('.').some((label) => label.startsWith('xn--'))) {
    threats.push({
      id: 'url-punycode',
      category: 'phishing',
      kind: 'punycode_homograph',
      severity: 'crimson',
      title: 'Internationalized Homograph Domain (Punycode)',
      detail: `The domain "${hostname}" uses Punycode (xn--) characters that can visually mimic a trusted brand name.`,
      recommendation: 'Verify the exact domain spelling carefully before entering any personal info.',
    });
  }

  // 3. Raw IPv4 / numeric host
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname) || /^0x[0-9a-f]+$/i.test(hostname)) {
    threats.push({
      id: 'url-raw-ip',
      category: 'phishing',
      kind: 'raw_ip_host',
      severity: 'amber',
      title: 'Direct IP Address Website',
      detail: `This page is served directly from raw IP "${hostname}" instead of a registered domain name.`,
      recommendation: 'Legitimate banks, shopping sites, and portals do not ask for logins on raw IP addresses.',
    });
  }

  const regDomain = getRegistrableDomain(hostname);
  const regLabel = regDomain.split('.')[0] ?? '';
  const normRegLabel = normalizeLookalikeLabel(regLabel);
  const subdomains = hostname.endsWith(`.${regDomain}`)
    ? hostname.slice(0, -(regDomain.length + 1))
    : '';

  // 4. Typosquatting / lookalike domain check
  for (const official of CORE_TYPOSQUAT_DOMAINS) {
    if (hostname === official || hostname.endsWith(`.${official}`)) break;
    const officialLabel = official.split('.')[0] ?? '';
    if (officialLabel.length < 4) continue;

    const exactDist = levenshtein(regLabel, officialLabel);
    const normDist = levenshtein(normRegLabel, officialLabel);

    if (
      (exactDist > 0 && exactDist <= 1 && regLabel.length >= 4) ||
      (exactDist > 0 && exactDist <= 2 && officialLabel.length >= 7) ||
      (normDist === 0 && regLabel !== officialLabel)
    ) {
      threats.push({
        id: `url-typo-${officialLabel}`,
        category: 'phishing',
        kind: 'typosquatting_domain',
        severity: 'crimson',
        title: `Lookalike Domain Mimicking ${official}`,
        detail: `"${regDomain}" looks suspiciously similar to the official domain "${official}".`,
        recommendation: `Close this tab and navigate directly to https://${official} instead.`,
      });
      break;
    }
  }

  // 5. Brand-in-subdomain or combosquatting (e.g., sbi-kyc.secure-login.xyz, amazon-in.offers.top)
  for (const brand of PROTECTED_BRANDS) {
    if (hostnameMatchesOfficial(hostname, brand.officialDomains)) continue;
    const minLen = brand.highValue ? 3 : 4;
    const brandTokens = Array.from(
      new Set(
        brand.officialDomains
          .map((d) => d.split('.')[0])
          .filter((t) => t.length >= minLen)
      )
    );
    const haySub = subdomains.toLowerCase();
    const hayReg = regLabel.toLowerCase();

    const inSubdomain = brandTokens.some((tok) => new RegExp(`(?:^|[-.])${tok}(?:[-.]|$)`).test(haySub));
    const comboInReg = brandTokens.some(
      (tok) =>
        (tok.length >= 4 ? hayReg.includes(tok) : new RegExp(`(?:^|-)${tok}(?:-|$)`).test(hayReg)) &&
        hayReg !== tok &&
        /(login|verify|secure|kyc|update|refund|claim|offer|support|account|bank|pay|portal|alert|confirm)/i.test(hayReg)
    );

    if (inSubdomain || comboInReg) {
      threats.push({
        id: `url-spoof-${brand.name.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
        category: 'phishing',
        kind: 'brand_subdomain_spoof',
        severity: 'crimson',
        title: `Possible ${brand.name} Domain Impersonation`,
        detail: `"${hostname}" includes "${brand.name}" outside its official domain (${brand.officialDomains[0]}).`,
        recommendation: `Only sign in or enter personal info on ${brand.officialDomains[0]}.`,
      });
      break;
    }
  }

  return threats;
}
