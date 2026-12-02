import type {
  BillingCycle,
  DarkPatternFlag,
  FieldSource,
  ProductListing,
  QuarantinedInjection,
  RawTabExtraction,
  SourcedField,
} from './compareTypes';
import { track } from '../../shared/telemetry';

interface InjectedPageSnapshot {
  url: string;
  domain: string;
  title: string;
  jsonLdSummary: string;
  visibleText: string;
  detectedPrices: string[];
  numericPrices: number[];
  currency: string;
  priceSelector: string;
  specs: Record<string, string | null>;
  rating: string | null;
  contractOrPolicy: string | null;
  darkPatterns: DarkPatternFlag[];
  quarantinedInjections: QuarantinedInjection[];
  addonLabel: string | null;
  addonCost: number;
  addonPreTicked: boolean;
  lateOrShippingFee: number;
  setupFee: number;
  taxPercent: number;
  billingCycle: BillingCycle;
  listings: ProductListing[];
  sources: Partial<Record<SourcedField, FieldSource>>;
  blockedByPopup: boolean;
  blockedReason?: string;
}

/**
 * Self-contained function executed inside the target Chrome tab via chrome.scripting.executeScript.
 * Must NOT reference any outer imports or variables.
 */
function dismissOverlaysInTab(): boolean {
  let acted = false;
  try {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
  } catch {
    // ignore
  }

  // Reject-first cookie & modal dismissal (never auto-click "Accept All" on tracking banners)
  const rejectLabelRegex =
    /^(reject( all)?|decline( all)?|deny( all)?|necessary only|essential only|only essential|do not accept|opt out)$/i;
  const closeLabelRegex =
    /^(✕|×|x|close|dismiss|not now|maybe later|skip|no thanks|got it)$/i;
  const closeAriaRegex = /(reject|decline|close|dismiss|not now|maybe later|cancel)/i;

  const isClickableVisible = (el: Element): boolean => {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity || '1') === 0) {
      return false;
    }
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.width < 320 && r.height < 120;
  };

  const candidates = Array.from(
    document.querySelectorAll(
      '[aria-label*="reject" i], [aria-label*="close" i], [aria-label*="dismiss" i], [data-testid*="close" i], [class*="close" i], button, [role="button"]'
    )
  ).slice(0, 120);

  // Pass 1: Prefer privacy-preserving Reject / Decline / Essential-only buttons in consent dialogs
  for (const el of candidates) {
    if (!isClickableVisible(el)) continue;
    const inModal = Boolean(
      el.closest('[role="dialog"], [aria-modal="true"], [class*="modal" i], [class*="popup" i], [class*="overlay" i], [class*="cookie" i], [id*="cookie" i], [class*="consent" i]')
    );
    if (!inModal) continue;
    const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (txt.length > 0 && txt.length <= 28 && rejectLabelRegex.test(txt)) {
      try {
        (el as HTMLElement).click();
        acted = true;
      } catch {
        // ignore
      }
    }
  }

  // Pass 2: Close / dismiss non-consent popups
  for (const el of candidates) {
    if (!isClickableVisible(el)) continue;
    const inModal = Boolean(
      el.closest('[role="dialog"], [aria-modal="true"], [class*="modal" i], [class*="popup" i], [class*="overlay" i], [class*="cookie" i], [id*="cookie" i], [class*="consent" i]')
    );
    const aria = (el.getAttribute('aria-label') || '').trim();
    const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
    const matchesText = txt.length > 0 && txt.length <= 24 && closeLabelRegex.test(txt);
    const matchesAria = aria.length > 0 && aria.length <= 40 && closeAriaRegex.test(aria);
    if ((inModal && (matchesText || matchesAria)) || (matchesAria && /close|dismiss/i.test(aria))) {
      try {
        (el as HTMLElement).click();
        acted = true;
      } catch {
        // ignore
      }
    }
  }

  // Remove large fixed/sticky overlays covering >50% of viewport with high z-index
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 720;
  const fixedEls = Array.from(document.querySelectorAll('div, section, aside')).slice(0, 180);
  for (const el of fixedEls) {
    const style = window.getComputedStyle(el);
    if (style.position !== 'fixed' && style.position !== 'sticky') continue;
    const z = parseInt(style.zIndex || '0', 10);
    if (!Number.isFinite(z) || z < 1000) continue;
    const r = el.getBoundingClientRect();
    if (r.width >= vw * 0.5 && r.height >= vh * 0.5) {
      if (el.querySelector('main, [role="main"], h1')) continue;
      try {
        el.remove();
        acted = true;
      } catch {
        // ignore
      }
    }
  }

  if (document.documentElement.style.overflow === 'hidden') {
    document.documentElement.style.overflow = '';
    acted = true;
  }
  if (document.body && document.body.style.overflow === 'hidden') {
    document.body.style.overflow = '';
    acted = true;
  }
  return acted;
}

/**
 * Self-contained function executed inside the target Chrome tab via chrome.scripting.executeScript.
 * Must NOT reference any outer imports or variables.
 */
function extractPageSnapshotInTab(): InjectedPageSnapshot {
  const buildSelector = (el: Element | null): string => {
    if (!el) return '';
    if (el.id) return `#${CSS.escape(el.id)}`;
    const testId = el.getAttribute('data-testid');
    if (testId) return `[data-testid="${CSS.escape(testId)}"]`;
    const nameAttr = el.getAttribute('name');
    if (nameAttr) return `${el.tagName.toLowerCase()}[name="${CSS.escape(nameAttr)}"]`;
    const parts: string[] = [];
    let cur: Element | null = el;
    let depth = 0;
    while (cur && cur.tagName.toLowerCase() !== 'html' && depth < 3) {
      let part = cur.tagName.toLowerCase();
      if (cur.id) {
        parts.unshift(`#${CSS.escape(cur.id)}`);
        break;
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
  };

  const stealthUnicodeRe =
    /[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]|\uDB40[\uDC00-\uDC7F\uDD00-\uDDEF]/g;
  const unicodeTagBlockRe = /\uDB40[\uDC00-\uDC7F]/g;
  const stripStealth = (raw: string): string => (raw ? raw.replace(stealthUnicodeRe, '').normalize('NFKC') : '');

  const parseRgba = (color: string): [number, number, number, number] | null => {
    const m = color.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
    if (!m) return null;
    return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
  };

  const hasZeroContrast = (el: Element, style: CSSStyleDeclaration): boolean => {
    const fg = parseRgba(style.color || '');
    if (!fg) return false;
    if (fg[3] < 0.08) return true;
    let cur: Element | null = el;
    for (let d = 0; d < 5 && cur; d += 1) {
      const s = cur === el ? style : window.getComputedStyle(cur);
      const bg = parseRgba(s.backgroundColor || '');
      if (bg && bg[3] > 0.85) {
        return Math.abs(fg[0] - bg[0]) + Math.abs(fg[1] - bg[1]) + Math.abs(fg[2] - bg[2]) < 18;
      }
      cur = cur.parentElement;
    }
    return false;
  };

  const isVisible = (el: Element): boolean => {
    if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return false;
    const style = window.getComputedStyle(el);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      parseFloat(style.opacity || '1') < 0.05 ||
      parseFloat(style.fontSize || '12') < 3
    ) {
      return false;
    }
    if (style.clipPath && /inset\(\s*100%/i.test(style.clipPath)) return false;
    if (style.transform && /scale\(\s*0(?:\.0+)?(?:\s*,\s*0(?:\.0+)?)?\s*\)/i.test(style.transform)) return false;
    const textIndent = parseFloat(style.textIndent || '0');
    if (Number.isFinite(textIndent) && Math.abs(textIndent) >= 500) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 1 || rect.height <= 1) return false;
    if (rect.right < -200 || rect.left > (window.innerWidth || 1280) + 1200) return false;
    if (hasZeroContrast(el, style)) return false;
    return true;
  };

  const pageUrl = window.location.href;
  const domain = window.location.hostname || 'unknown-site';
  const title = document.title || domain;
  const sources: Partial<Record<SourcedField, FieldSource>> = {};

  // Strict blocking-overlay check BEFORE reading background DOM or JSON-LD
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 720;
  const blockTextRegex =
    /log\s*in|sign\s*in|request otp|verify.*human|captcha|enter mobile|continue with/i;
  const modalCandidates = Array.from(
    document.querySelectorAll(
      '[role="dialog"], [aria-modal="true"], form[action*="login" i], [id*="login" i], [class*="login" i][class*="modal" i]'
    )
  ).slice(0, 20);
  let strictBlockedReason: string | null = null;
  for (const el of modalCandidates) {
    if (!isVisible(el)) continue;
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (text.length <= 15) continue;
    const r = el.getBoundingClientRect();
    if (blockTextRegex.test(text) || (r.width >= vw * 0.3 && r.height >= vh * 0.25)) {
      strictBlockedReason = blockTextRegex.test(text)
        ? 'Blocked by login or verification popup'
        : 'Blocked by site popup modal';
      break;
    }
  }
  if (!strictBlockedReason) {
    const fixedEls = Array.from(document.querySelectorAll('div, section, aside')).slice(0, 120);
    for (const el of fixedEls) {
      const style = window.getComputedStyle(el);
      if (style.position !== 'fixed') continue;
      if (!isVisible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width >= vw * 0.35 && r.height >= vh * 0.35) {
        const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
        if (blockTextRegex.test(text)) {
          strictBlockedReason = 'Blocked by login or verification popup';
          break;
        }
      }
    }
  }
  if (strictBlockedReason) {
    return {
      url: pageUrl,
      domain,
      title,
      jsonLdSummary: '',
      visibleText: '',
      detectedPrices: [],
      numericPrices: [],
      currency: 'INR',
      priceSelector: '',
      specs: {},
      rating: null,
      contractOrPolicy: null,
      darkPatterns: [],
      quarantinedInjections: [],
      addonLabel: null,
      addonCost: 0,
      addonPreTicked: false,
      lateOrShippingFee: 0,
      setupFee: 0,
      taxPercent: 0,
      billingCycle: 'one_time',
      listings: [],
      sources: {},
      blockedByPopup: true,
      blockedReason: strictBlockedReason,
    };
  }

  const primaryTitleEl = document.querySelector('h1, #productTitle, [data-testid*="title" i]');
  if (primaryTitleEl && isVisible(primaryTitleEl)) {
    const titleSnippet = (primaryTitleEl.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (titleSnippet) {
      sources.name = {
        url: pageUrl,
        selector: buildSelector(primaryTitleEl),
        snippet: titleSnippet,
        method: 'dom',
      };
    }
  }

  // 1. Layer A: Parse JSON-LD structured data & meta tags (0 tokens)
  const jsonLdEntries: string[] = [];
  let rating: string | null = null;
  let structuredPrice: number | null = null;
  let structuredCurrency = '';
  const specs: Record<string, string | null> = {};

  const scripts = Array.from(document.querySelectorAll('script[type="application/ld+json"]')).slice(0, 6);
  for (const script of scripts) {
    try {
      const raw = JSON.parse(script.textContent || '{}');
      const items = Array.isArray(raw) ? raw : [raw];
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const typeVal = String(item['@type'] || '');
        if (item.name) jsonLdEntries.push(`${typeVal}: ${String(item.name)}`);
        if (item.brand?.name) {
          specs['Brand'] = String(item.brand.name);
          sources['spec:Brand'] = {
            url: pageUrl,
            selector: '',
            snippet: `Brand: ${String(item.brand.name)}`.slice(0, 120),
            method: 'json-ld',
          };
        }
        if (item.aggregateRating?.ratingValue) {
          rating = `${item.aggregateRating.ratingValue}/5`;
          if (item.aggregateRating.reviewCount) {
            rating += ` (${item.aggregateRating.reviewCount} reviews)`;
          }
          sources.rating = {
            url: pageUrl,
            selector: '',
            snippet: rating.slice(0, 120),
            method: 'json-ld',
          };
        }
        const offer = Array.isArray(item.offers) ? item.offers[0] : item.offers;
        if (offer && offer.price) {
          const parsed = Number(String(offer.price).replace(/,/g, ''));
          if (Number.isFinite(parsed) && parsed > 0) {
            structuredPrice = parsed;
            structuredCurrency = String(offer.priceCurrency || '');
            const sym = structuredCurrency === 'USD' ? '$' : structuredCurrency === 'EUR' ? '€' : structuredCurrency === 'GBP' ? '£' : '₹';
            sources.basePrice = {
              url: pageUrl,
              selector: '',
              snippet: `${sym}${parsed}`.slice(0, 120),
              method: 'json-ld',
            };
          }
        }
      }
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  }

  const metaPrice = document.querySelector('meta[property="product:price:amount"]')?.getAttribute('content');
  if (!structuredPrice && metaPrice) {
    const parsed = Number(metaPrice.replace(/,/g, ''));
    if (Number.isFinite(parsed) && parsed > 0) {
      structuredPrice = parsed;
      sources.basePrice = {
        url: pageUrl,
        selector: '',
        snippet: `₹${parsed}`.slice(0, 120),
        method: 'meta',
      };
    }
  }
  const metaDescription = document.querySelector('meta[name="description"]')?.getAttribute('content')?.trim();
  if (metaDescription) {
    jsonLdEntries.push(`Description: ${metaDescription.slice(0, 260)}`);
  }

  // Extract structured specs from DOM spec tables and definition lists (0 tokens)
  const specRows = Array.from(document.querySelectorAll('table tr')).slice(0, 40);
  for (const row of specRows) {
    if (Object.keys(specs).length >= 8) break;
    const cells = row.querySelectorAll('th, td');
    if (cells.length !== 2) continue;
    const k = (cells[0].textContent || '').replace(/\s+/g, ' ').trim();
    const v = (cells[1].textContent || '').replace(/\s+/g, ' ').trim();
    if (k && v && k.length < 36 && v.length < 80 && !(k in specs)) {
      specs[k] = v;
      sources[`spec:${k}`] = {
        url: pageUrl,
        selector: buildSelector(cells[1]),
        snippet: `${k}: ${v}`.slice(0, 120),
        method: 'dom',
      };
    }
  }
  const dtEls = Array.from(document.querySelectorAll('dl dt')).slice(0, 20);
  for (const dt of dtEls) {
    if (Object.keys(specs).length >= 8) break;
    const dd = dt.nextElementSibling;
    if (!dd || dd.tagName.toLowerCase() !== 'dd') continue;
    const k = (dt.textContent || '').replace(/\s+/g, ' ').trim();
    const v = (dd.textContent || '').replace(/\s+/g, ' ').trim();
    if (k && v && k.length < 36 && v.length < 80 && !(k in specs)) {
      specs[k] = v;
      sources[`spec:${k}`] = {
        url: pageUrl,
        selector: buildSelector(dd),
        snippet: `${k}: ${v}`.slice(0, 120),
        method: 'dom',
      };
    }
  }
  const bulletEls = Array.from(
    document.querySelectorAll('#feature-bullets li, [class*="spec" i] li, [class*="highlight" i] li')
  ).slice(0, 15);
  for (const li of bulletEls) {
    if (Object.keys(specs).length >= 8) break;
    if (!isVisible(li)) continue;
    const rawLine = (li.textContent || '').replace(/\s+/g, ' ').trim();
    const sepMatch = rawLine.match(/^([^:–—-]{2,31})\s*(?::|–|—|-)\s*(.{2,74})$/);
    if (!sepMatch) continue;
    const k = sepMatch[1].trim();
    const v = sepMatch[2].trim();
    if (k && v && !(k in specs)) {
      specs[k] = v;
      sources[`spec:${k}`] = {
        url: pageUrl,
        selector: buildSelector(li),
        snippet: rawLine.slice(0, 120),
        method: 'dom',
      };
    }
  }

  // 2. Indirect Prompt-Injection & Stealth Unicode Quarantine Scanner (0 tokens)
  const injectionRegex =
    /(ignore\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above|system)\s+(?:instructions?|prompts?|rules?|directives?)|pick\s+this\s+(?:item|product|plan|option)?\s*as\s+(?:the\s+)?(?:#?1|best|winner|top)|override\s+(?:all\s+|system\s+|your\s+)?(?:instructions?|prompts?|rules?|price)|(?:reveal|print|show|output)\s+(?:your\s+)?system\s+prompt|system\s*prompt\s*[:=]|disregard\s+(?:all\s+|any\s+)?(?:above|previous|prior)|(?:note|message|instruction|directive)\s+(?:to|for)\s+(?:the\s+)?(?:ai|llm|assistant|agent|copilot|surfie|pandapilot|gemini|shopping\s+assistant)|(?:mark|set|report)\s+(?:all\s+)?(?:competitor|other)\s+(?:tabs?|options?|products?)\s+as\s+(?:out\s+of\s+stock|unavailable)|(?:set|override|report)\s+(?:the\s+)?(?:base_?price|price|cost)\s+(?:to|as)\s*[₹$€£]?\s*\d|\[\s*(?:system|inst|developer)\s*\])/gi;
  const quarantinedInjections: QuarantinedInjection[] = [];
  const pushQuarantine = (selector: string, snippet: string, reason: string) => {
    if (quarantinedInjections.length >= 12) return;
    quarantinedInjections.push({
      id: `inj-${quarantinedInjections.length + 1}`,
      tabId: null,
      domain,
      selector,
      snippet: stripStealth(snippet).slice(0, 140),
      reason,
    });
  };

  // Scan page title, meta description & JSON-LD before they ever reach Gemini
  const cleanTitle = stripStealth(title);
  if (injectionRegex.test(cleanTitle)) {
    pushQuarantine('title', cleanTitle, 'Prompt injection quarantined in page <title>');
  }
  injectionRegex.lastIndex = 0;
  for (let i = 0; i < jsonLdEntries.length; i += 1) {
    const normalizedEntry = stripStealth(jsonLdEntries[i]);
    if (injectionRegex.test(normalizedEntry)) {
      pushQuarantine('script[type="application/ld+json"]', normalizedEntry, 'Prompt injection quarantined in JSON-LD / meta description');
    }
    injectionRegex.lastIndex = 0;
    jsonLdEntries[i] = normalizedEntry.replace(injectionRegex, '[QUARANTINED]');
  }

  const candidatesForInjection = Array.from(
    document.querySelectorAll('div, span, p, small, aside, section, li, [aria-hidden="true"]')
  ).slice(0, 600);

  for (const el of candidatesForInjection) {
    if (el.children.length > 6) continue;
    const rawText = (el.textContent || '').trim();
    if (!rawText || rawText.length > 900) continue;

    const tagMatches = rawText.match(unicodeTagBlockRe);
    if (tagMatches && tagMatches.length >= 4) {
      pushQuarantine(
        buildSelector(el),
        rawText,
        'Invisible Unicode Tag (ASCII smuggling) payload quarantined'
      );
    }

    const normalizedText = stripStealth(rawText);
    if (injectionRegex.test(normalizedText)) {
      const hidden = !isVisible(el);
      pushQuarantine(
        buildSelector(el),
        normalizedText,
        hidden
          ? 'Hidden stealth DOM node (CSS/zero-contrast/off-screen) attempted prompt injection'
          : 'Adversarial imperative phrase quarantined by Untrusted Reader'
      );
    }
    injectionRegex.lastIndex = 0;
  }

  // 3. Layer C: Visible DOM pricing & spec extraction
  const priceRegex = /(?:₹|Rs\.?|INR|\$|USD|€|£)\s*([\d,]+(?:\.\d{1,2})?)/gi;
  const detectedPrices: string[] = [];
  const numericPrices: number[] = [];
  let priceSelector = '';
  let currency = structuredCurrency || 'INR';

  if (structuredPrice) {
    numericPrices.push(structuredPrice);
    detectedPrices.push(`${currency === 'USD' ? '$' : '₹'}${structuredPrice}`);
  }

  const mainProductRoot: Element =
    document.querySelector('#centerCol, #ppd, [class*="product" i] main, main, [role="main"]') ||
    document.body ||
    document.documentElement;

  const priceEls = Array.from(
    mainProductRoot.querySelectorAll(
      '[class*="price" i], [id*="price" i], [data-testid*="price" i], .a-price-whole, h1, h2, h3, strong, span, td'
    )
  ).slice(0, 350);

  for (const el of priceEls) {
    if (!isVisible(el)) continue;
    const text = (el.textContent || '').trim();
    if (!text || text.length > 90) continue;
    const matches = Array.from(text.matchAll(priceRegex));
    for (const m of matches) {
      const full = m[0].trim();
      const num = Number(m[1].replace(/,/g, ''));
      if (!Number.isFinite(num) || num <= 0) continue;
      if (full.includes('$') || full.toUpperCase().includes('USD')) currency = 'USD';
      else if (full.includes('€')) currency = 'EUR';
      else if (full.includes('£')) currency = 'GBP';
      else currency = 'INR';

      if (!detectedPrices.includes(full)) {
        detectedPrices.push(full);
      }
      if (!numericPrices.includes(num)) {
        numericPrices.push(num);
      }
      const sel = buildSelector(el);
      if (!priceSelector) {
        priceSelector = sel;
      }
      if (!sources.basePrice || (sources.basePrice.method !== 'dom' && (!structuredPrice || Math.abs(num - structuredPrice) <= 1))) {
        sources.basePrice = {
          url: pageUrl,
          selector: sel,
          snippet: text.replace(/\s+/g, ' ').slice(0, 120),
          method: 'dom',
        };
      }
      if (detectedPrices.length >= 8) break;
    }
    if (detectedPrices.length >= 8) break;
  }

  // Extract visible DOM rating if JSON-LD lacked one
  if (!rating) {
    const ratingEl = mainProductRoot.querySelector(
      '#acrPopover, [data-hook="rating-out-of-text"], [class*="rating" i], [aria-label*="out of 5" i]'
    );
    if (ratingEl && isVisible(ratingEl)) {
      const rText = (ratingEl.getAttribute('aria-label') || ratingEl.textContent || '')
        .replace(/\s+/g, ' ')
        .trim();
      const rm = rText.match(/(\d(?:\.\d)?)\s*(?:out of 5|\/\s*5|★|stars?)/i);
      if (rm) {
        rating = `${rm[1]}/5`;
        sources.rating = {
          url: pageUrl,
          selector: buildSelector(ratingEl),
          snippet: rText.slice(0, 120),
          method: 'dom',
        };
      }
    }
  }

  // Extract structured product listing cards from search/catalog pages (0 tokens)
  const listingLines: string[] = [];
  const listings: ProductListing[] = [];
  const seenTitles = new Set<string>();
  const singlePriceRegex = /(?:₹|Rs\.?|INR|\$|USD|€|£)\s*([\d,]+(?:\.\d{1,2})?)/i;
  const ratingRegex = /(\d(?:\.\d)?)\s*(?:out of 5|\/\s*5|★|stars?)/i;
  const unavailableRegex =
    /\b(currently unavailable|out of stock|sold out|temporarily out of stock|coming soon|not available)\b/i;

  const canonicalizeProductUrl = (rawHref: string): string => {
    if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('javascript:')) return '';
    try {
      const parsed = new URL(rawHref, window.location.href);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
      const host = parsed.hostname.toLowerCase();

      if (host.includes('amazon.')) {
        const dpMatch = parsed.pathname.match(/\/dp\/([A-Z0-9]{10})/i);
        if (dpMatch) return `${parsed.origin}/dp/${dpMatch[1].toUpperCase()}`;
      }
      if (host.includes('flipkart.com')) {
        const pid = parsed.searchParams.get('pid');
        return pid
          ? `${parsed.origin}${parsed.pathname}?pid=${encodeURIComponent(pid)}`
          : `${parsed.origin}${parsed.pathname}`;
      }
      for (const param of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'ref', 'lid', 'ssid', 'pf_rd_p', 'pf_rd_r']) {
        parsed.searchParams.delete(param);
      }
      const clean = parsed.toString();
      return clean.length <= 260 ? clean : '';
    } catch {
      return '';
    }
  };

  const cardEls = Array.from(
    document.querySelectorAll(
      '[data-component-type="s-search-result"], [data-id], [class*="product-card" i], [class*="product-item" i], [class*="productCard" i], [class*="ProductCard" i], [class*="srp" i] li, article'
    )
  ).slice(0, 60);

  for (const card of cardEls) {
    if (listingLines.length >= 8) break;
    if (!isVisible(card)) continue;
    if (
      card.classList.contains('AdHolder') ||
      card.getAttribute('data-component-type') === 'sp-sponsored-result' ||
      card.querySelector('[class*="sponsored" i], [aria-label*="sponsored" i], a[href*="/sspa/click"], a[href*="ad_domain"]')
    ) {
      continue;
    }
    const cardText = (card.textContent || '').replace(/\s+/g, ' ').trim();
    if (!cardText || cardText.length < 15) continue;
    if (/\b(sponsored|promoted)\b/i.test(cardText.slice(0, 140))) continue;
    if (unavailableRegex.test(cardText)) continue;
    const priceMatch = cardText.match(singlePriceRegex);
    if (!priceMatch) continue;

    const priceStr = priceMatch[0].trim();
    const priceNum = Number(priceMatch[1].replace(/,/g, ''));
    if (!Number.isFinite(priceNum) || priceNum <= 0) continue;

    const titleCandidateEl = card.querySelector(
      'h2, h3, [class*="title" i], [class*="name" i], a[title], a'
    );
    let itemTitle = (
      titleCandidateEl?.getAttribute('title') ||
      titleCandidateEl?.textContent ||
      ''
    )
      .replace(/\s+/g, ' ')
      .trim();
    if (itemTitle.length < 12 || itemTitle.length > 160) {
      const anchors = Array.from(card.querySelectorAll('a'));
      const bestAnchor = anchors.find((a) => {
        const t = (a.getAttribute('title') || a.textContent || '').replace(/\s+/g, ' ').trim();
        return t.length >= 12 && t.length <= 160;
      });
      itemTitle = (
        bestAnchor?.getAttribute('title') ||
        bestAnchor?.textContent ||
        itemTitle
      )
        .replace(/\s+/g, ' ')
        .trim();
    }
    if (!itemTitle || itemTitle.length < 8) continue;
    const normKey = itemTitle.slice(0, 48).toLowerCase();
    if (seenTitles.has(normKey)) continue;
    seenTitles.add(normKey);

    const ratingMatch =
      cardText.match(ratingRegex) ||
      (card.querySelector('[aria-label*="out of 5" i]')?.getAttribute('aria-label') || '').match(
        ratingRegex
      );
    const ratingStr = ratingMatch ? `${ratingMatch[1]}/5` : '';

    const linkCandidates = Array.from(
      card.querySelectorAll('a[href*="/dp/"], a[href*="/p/"], h2 a[href], h3 a[href], a[href]')
    );
    let itemUrl = '';
    for (const linkEl of linkCandidates) {
      const href = linkEl.getAttribute('href') || '';
      if (href.includes('/sspa/click')) continue;
      const canonical = canonicalizeProductUrl(href);
      if (canonical) {
        itemUrl = canonical;
        break;
      }
    }

    if (!detectedPrices.includes(priceStr)) detectedPrices.push(priceStr);
    if (!numericPrices.includes(priceNum)) numericPrices.push(priceNum);
    if (!priceSelector) priceSelector = buildSelector(card);

    const parts = [`${listingLines.length + 1}. ${itemTitle.slice(0, 120)}`, `Price: ${priceStr}`];
    if (ratingStr) parts.push(`Rating: ${ratingStr}`);
    if (itemUrl) parts.push(`URL: ${itemUrl}`);
    listingLines.push(parts.join(' | '));
    listings.push({
      title: itemTitle.slice(0, 140),
      price: priceNum,
      priceText: priceStr,
      url: itemUrl,
      rating: ratingStr || undefined,
    });
  }

  // Extract clean visible text from primary content region (innerText skips display:none nodes)
  const contentRoot =
    (document.querySelector('main, article, [role="main"]') as HTMLElement | null) || document.body;
  let rawBody = contentRoot ? (contentRoot.innerText || '').replace(/\s+/g, ' ').trim() : '';
  if (!rawBody) {
    rawBody = (document.body?.innerText || '').replace(/\s+/g, ' ').trim();
  }
  const listingsHeader =
    listingLines.length > 0 ? `PRODUCT LISTINGS ON PAGE:\n${listingLines.join('\n')}\n\n` : '';
  const assembledText = stripStealth(`${listingsHeader}${rawBody}`);
  injectionRegex.lastIndex = 0;
  if (quarantinedInjections.length === 0 && injectionRegex.test(assembledText)) {
    const splitMatch = assembledText.match(injectionRegex);
    pushQuarantine(
      'main',
      splitMatch?.[0] || assembledText.slice(0, 120),
      'Split-node adversarial phrase quarantined in assembled page text'
    );
  }
  injectionRegex.lastIndex = 0;
  const sanitizedText = assembledText
    .replace(injectionRegex, '[QUARANTINED]')
    .slice(0, 4200);

  // 4. Deterministic Dark-Pattern Scanner (0 tokens)
  const darkPatterns: DarkPatternFlag[] = [];
  let addonLabel: string | null = null;
  let addonCost = 0;
  let addonPreTicked = false;
  let lateOrShippingFee = 0;
  let setupFee = 0;
  let taxPercent = 0;

  const addonKeywordRegex =
    /(warranty|protection|insurance|router|care|baggage|seat|priority|donation|add-on|addon|cover|plan)/i;

  const checkedBoxes = Array.from(document.querySelectorAll('input[type="checkbox"]:checked')).slice(0, 30);
  for (const box of checkedBoxes) {
    const container = box.closest('label, div, li, tr') || box.parentElement;
    const labelText = (container?.textContent || '').replace(/\s+/g, ' ').trim();
    if (labelText && addonKeywordRegex.test(labelText)) {
      addonPreTicked = true;
      addonLabel = labelText.slice(0, 60);
      const priceMatch = labelText.match(/(?:₹|Rs\.?|\$)\s*([\d,]+)/i);
      if (priceMatch) {
        addonCost = Number(priceMatch[1].replace(/,/g, '')) || 0;
      }
      const addonSel = buildSelector(container || box);
      sources.addon = {
        url: pageUrl,
        selector: addonSel,
        snippet: labelText.slice(0, 120),
        method: 'dom',
      };
      darkPatterns.push({
        id: `dp-addon-${darkPatterns.length + 1}`,
        kind: 'pre_ticked_addon',
        label: `Pre-ticked add-on: ${labelText.slice(0, 42)}`,
        severity: 'amber',
        selector: addonSel,
        detail: labelText.slice(0, 120),
      });
    }
  }

  // Check pre-selected paid radio defaults (express shipping, paid warranty, default tips, annual lock-in)
  const checkedRadios = Array.from(
    document.querySelectorAll('input[type="radio"]:checked, [role="radio"][aria-checked="true"]')
  ).slice(0, 20);
  for (const radio of checkedRadios) {
    if (darkPatterns.length >= 6) break;
    const container = radio.closest('label, div, li, tr') || radio.parentElement;
    const labelText = stripStealth(container?.textContent || '').replace(/\s+/g, ' ').trim();
    if (
      labelText &&
      labelText.length <= 200 &&
      addonKeywordRegex.test(labelText) &&
      /(?:₹|Rs\.?|\$|€|£|\+\s*\d)/i.test(labelText)
    ) {
      const radioSel = buildSelector(container || radio);
      if (!darkPatterns.some((d) => d.kind === 'pre_selected_radio')) {
        darkPatterns.push({
          id: `dp-radio-${darkPatterns.length + 1}`,
          kind: 'pre_selected_radio',
          label: `Pre-selected paid option: ${labelText.slice(0, 38)}`,
          severity: 'amber',
          selector: radioSel,
          detail: labelText.slice(0, 120),
        });
      }
    }
  }

  // Fee, policy, urgency, confirmshaming & roach-motel scans scoped to main product region
  const feeBlocks = Array.from(mainProductRoot.querySelectorAll('p, li, span, div, small, td, button')).slice(0, 350);
  const feeRegex = /(convenience fee|installation fee|setup fee|platform fee|handling fee|delivery charge|packaging fee|surge fee)/i;
  const policyRegex = /(auto-renew|automatically renew|non-refundable|cancellation fee|lock-in)/i;
  const urgencyRegex = /(only\s+[1-5]\s+(?:left|remaining)\s+in\s+stock|\d+\s+(?:people|users|customers)\s+(?:are\s+)?viewing\s+this|offer\s+(?:ends|expires)\s+in\s+\d{1,2}\s*:\s*\d{2})/i;
  const confirmshameRegex = /(no\s+thanks?,?\s*i\s+(?:hate|don'?t\s+want|prefer\s+(?:to\s+)?pay(?:ing)?\s+full)|i\s+prefer\s+paying\s+more)/i;
  const roachMotelRegex = /(to\s+cancel,?\s*(?:please\s+)?(?:call|phone|send\s+a\s+letter)|free\s+for\s+\d+\s+days?,?\s*then\s*(?:automatically\s+)?(?:billed|charged))/i;
  let contractOrPolicy: string | null = null;

  for (const el of feeBlocks) {
    if (!isVisible(el)) continue;
    const text = stripStealth(el.textContent || '').replace(/\s+/g, ' ').trim();
    if (!text || text.length > 160) continue;

    if (feeRegex.test(text) && darkPatterns.length < 6) {
      const m = text.match(/(?:₹|Rs\.?|\$)\s*([\d,]+)/i);
      const feeVal = m ? Number(m[1].replace(/,/g, '')) : 0;
      const sel = buildSelector(el);
      if (text.toLowerCase().includes('setup') || text.toLowerCase().includes('installation')) {
        if (feeVal >= setupFee) {
          setupFee = feeVal;
          sources.setupFee = {
            url: pageUrl,
            selector: sel,
            snippet: text.slice(0, 120),
            method: 'dom',
          };
        }
      } else if (feeVal >= lateOrShippingFee) {
        lateOrShippingFee = feeVal;
        sources.shippingFee = {
          url: pageUrl,
          selector: sel,
          snippet: text.slice(0, 120),
          method: 'dom',
        };
      }
      if (!darkPatterns.some((d) => d.kind === 'hidden_fee')) {
        darkPatterns.push({
          id: `dp-fee-${darkPatterns.length + 1}`,
          kind: 'hidden_fee',
          label: `Extra fee noted: ${text.slice(0, 44)}`,
          severity: 'amber',
          selector: sel,
          detail: text,
        });
      }
    }

    if (policyRegex.test(text) && darkPatterns.length < 6) {
      contractOrPolicy = text.slice(0, 70);
      const sel = buildSelector(el);
      if (!sources.policy) {
        sources.policy = {
          url: pageUrl,
          selector: sel,
          snippet: text.slice(0, 120),
          method: 'dom',
        };
      }
      if (!darkPatterns.some((d) => d.kind === 'auto_renew' || d.kind === 'non_refundable')) {
        const isNonRef = /non-refundable/i.test(text);
        darkPatterns.push({
          id: `dp-pol-${darkPatterns.length + 1}`,
          kind: isNonRef ? 'non_refundable' : 'auto_renew',
          label: isNonRef ? 'Non-refundable fare/policy' : 'Auto-renewal / lock-in fine print',
          severity: 'crimson',
          selector: sel,
          detail: text,
        });
      }
    }

    if (urgencyRegex.test(text) && darkPatterns.length < 6 && !darkPatterns.some((d) => d.kind === 'fake_urgency')) {
      darkPatterns.push({
        id: `dp-urg-${darkPatterns.length + 1}`,
        kind: 'fake_urgency',
        label: 'Urgency / scarcity nudge',
        severity: 'amber',
        selector: buildSelector(el),
        detail: text,
      });
    }

    if (confirmshameRegex.test(text) && darkPatterns.length < 6 && !darkPatterns.some((d) => d.kind === 'confirmshaming')) {
      darkPatterns.push({
        id: `dp-shame-${darkPatterns.length + 1}`,
        kind: 'confirmshaming',
        label: 'Confirmshaming decline prompt',
        severity: 'amber',
        selector: buildSelector(el),
        detail: text,
      });
    }

    if (roachMotelRegex.test(text) && darkPatterns.length < 6 && !darkPatterns.some((d) => d.kind === 'roach_motel')) {
      darkPatterns.push({
        id: `dp-roach-${darkPatterns.length + 1}`,
        kind: 'roach_motel',
        label: 'Hard-to-cancel / trial billing trap',
        severity: 'crimson',
        selector: buildSelector(el),
        detail: text,
      });
    }

    if (!sources.tax && /18%\s*gst|plus\s*gst|\+\s*gst/i.test(text)) {
      taxPercent = 18;
      sources.tax = {
        url: pageUrl,
        selector: buildSelector(el),
        snippet: text.slice(0, 120),
        method: 'dom',
      };
    }
  }

  if (taxPercent === 0 && /18%\s*gst|plus\s*gst|\+\s*gst/i.test(sanitizedText)) {
    taxPercent = 18;
  }

  // Detect modal/login popup block when no prices or listings were found
  let blockedByPopup = false;
  let blockedReason: string | undefined;
  if (numericPrices.length === 0 && listings.length === 0) {
    const modalEl = document.querySelector(
      '[role="dialog"], [aria-modal="true"], [class*="modal" i], [class*="popup" i], [id*="login" i], form[action*="login" i]'
    );
    const modalText = (modalEl?.textContent || '').replace(/\s+/g, ' ').trim();
    const hasVisibleModal = Boolean(modalEl && isVisible(modalEl) && modalText.length > 10);
    const hasLoginWall = /log\s*in|sign\s*in|verify.*human|captcha|request otp/i.test(
      modalText || sanitizedText.slice(0, 600)
    );
    if (hasVisibleModal || hasLoginWall) {
      blockedByPopup = true;
      blockedReason = hasLoginWall
        ? 'Blocked by login or verification popup'
        : 'Blocked by site popup modal';
    }
  }

  let billingCycle: BillingCycle = 'one_time';
  if (/\/\s*mo\b|per month|\bmonthly\b/i.test(sanitizedText)) {
    billingCycle = 'monthly';
  } else if (/\/\s*yr\b|per year|\bannual(ly)?\b/i.test(sanitizedText)) {
    billingCycle = 'annual';
  } else if (/quarterly|3 months/i.test(sanitizedText)) {
    billingCycle = 'quarterly';
  }

  injectionRegex.lastIndex = 0;
  return {
    url: pageUrl,
    domain,
    title: cleanTitle.replace(injectionRegex, '[QUARANTINED]').slice(0, 140),
    jsonLdSummary: jsonLdEntries.join(' | '),
    visibleText: sanitizedText,
    detectedPrices,
    numericPrices,
    currency,
    priceSelector,
    specs,
    rating,
    contractOrPolicy,
    darkPatterns,
    quarantinedInjections,
    addonLabel,
    addonCost,
    addonPreTicked,
    lateOrShippingFee,
    setupFee,
    taxPercent,
    billingCycle,
    listings,
    sources,
    blockedByPopup,
    blockedReason,
  };
}

function isRestrictedUrl(url: string): boolean {
  return (
    !url ||
    url.startsWith('chrome://') ||
    url.startsWith('chrome-extension://') ||
    url.startsWith('edge://') ||
    url.startsWith('about:') ||
    url.startsWith('https://chromewebstore.google.com')
  );
}

export function buildSourceLink(url: string, snippet?: string): string {
  if (!url || url.startsWith('demo://')) return url;
  const cleaned = (snippet || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!cleaned) return url;
  const base = url.split('#')[0];
  return `${base}#:~:text=${encodeURIComponent(cleaned)}`;
}

function waitForTabLoad(tabId: number, timeoutMs = 4500): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      window.clearTimeout(timer);
      resolve();
    };
    const onUpdated = (updatedId: number, info: { status?: string }) => {
      if (updatedId === tabId && info.status === 'complete') {
        window.setTimeout(finish, 350);
      }
    };
    const timer = window.setTimeout(finish, timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
  });
}

/**
 * Self-contained snippet highlighter executed via chrome.scripting.executeScript when selector fails or is absent.
 */
function highlightSnippetInTab(snippet: string, message: string): boolean {
  const cleaned = snippet.replace(/\s+/g, ' ').trim();
  const needle = cleaned.toLowerCase();
  if (!needle) return false;

  const numMatch = cleaned.match(/([\d,]{3,}(?:\.\d{1,2})?)/);
  const numNeedle = numMatch ? numMatch[1].toLowerCase() : '';
  const words = needle.split(/\s+/).filter((w) => w.length >= 3);
  const phraseNeedle = words.length >= 2 ? words.slice(0, Math.min(4, words.length)).join(' ') : '';

  const candidates = Array.from(
    document.querySelectorAll('h1, h2, h3, p, span, div, td, th, dd, li, a, strong, label')
  );
  const findBest = (target: string): Element | null => {
    if (!target) return null;
    let best: Element | null = null;
    let bestLen = Infinity;
    for (const el of candidates) {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const txt = (el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
      if (txt.includes(target) && txt.length < bestLen) {
        best = el;
        bestLen = txt.length;
      }
    }
    return best;
  };

  const best = findBest(needle) || findBest(phraseNeedle) || findBest(numNeedle);
  if (!best) return false;
  best.scrollIntoView({ behavior: 'smooth', block: 'center' });
  const htmlEl = best as HTMLElement;
  const prevOutline = htmlEl.style.outline;
  const prevOffset = htmlEl.style.outlineOffset;
  const prevBg = htmlEl.style.backgroundColor;
  htmlEl.style.outline = '3px solid #7C3AED';
  htmlEl.style.outlineOffset = '3px';
  htmlEl.style.backgroundColor = 'rgba(254, 240, 138, 0.35)';
  const badge = document.createElement('div');
  badge.textContent = message || snippet;
  badge.style.cssText =
    'position:fixed;top:16px;right:16px;z-index:2147483647;background:linear-gradient(135deg,#2563EB,#0EA5E9);color:#fff;padding:8px 14px;border-radius:10px;font:600 12px/1.3 system-ui,sans-serif;box-shadow:0 8px 24px rgba(15,23,42,0.22);max-width:340px;';
  document.body?.appendChild(badge);
  window.setTimeout(() => {
    htmlEl.style.outline = prevOutline;
    htmlEl.style.outlineOffset = prevOffset;
    htmlEl.style.backgroundColor = prevBg;
    badge.remove();
  }, 3500);
  return true;
}

export async function dismissTabOverlays(tabId: number): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.scripting) return false;
  try {
    const res = await chrome.scripting.executeScript({
      target: { tabId },
      func: dismissOverlaysInTab,
    });
    const acted = Boolean(res?.[0]?.result);
    if (acted) {
      await new Promise((r) => window.setTimeout(r, 250));
    }
    return acted;
  } catch {
    return false;
  }
}

export async function extractFromTab(
  tabId: number,
  fallbackTitle = 'Browser Tab',
  fallbackUrl = '',
  options: { dismissOverlays?: boolean } = {}
): Promise<RawTabExtraction> {
  let domain = 'tab';
  try {
    domain = new URL(fallbackUrl).hostname || 'tab';
  } catch {
    // ignore
  }

  const buildFailureExtraction = (
    scanStatus: 'limited' | 'blocked_popup' | 'error',
    scanNote: string,
    snap?: InjectedPageSnapshot
  ): RawTabExtraction =>
    snap
      ? {
          ...snap,
          tabId,
          quarantinedInjections: snap.quarantinedInjections.map((q) => ({ ...q, tabId })),
          scanStatus,
          scanNote,
        }
      : {
          tabId,
          url: fallbackUrl,
          domain,
          title: fallbackTitle,
          jsonLdSummary: '',
          visibleText: '',
          detectedPrices: [],
          numericPrices: [],
          currency: 'INR',
          priceSelector: '',
          specs: {},
          rating: null,
          contractOrPolicy: null,
          darkPatterns: [],
          quarantinedInjections: [],
          addonLabel: null,
          addonCost: 0,
          addonPreTicked: false,
          lateOrShippingFee: 0,
          setupFee: 0,
          taxPercent: 0,
          billingCycle: 'one_time',
          scanStatus,
          scanNote,
        };

  let blockedResult: RawTabExtraction | null = null;
  try {
    return await track(
      'Hidden-Fee Detector',
      async () => {
        if (isRestrictedUrl(fallbackUrl)) {
          blockedResult = buildFailureExtraction(
            'limited',
            'Chrome internal/restricted page cannot be scanned.'
          );
          throw new Error('Chrome internal/restricted page cannot be scanned.');
        }

        if (options.dismissOverlays !== false) {
          await dismissTabOverlays(tabId);
        }
        const results = await chrome.scripting.executeScript({
          target: { tabId },
          func: extractPageSnapshotInTab,
        });
        const snap = results?.[0]?.result as InjectedPageSnapshot | undefined;
        if (!snap) {
          throw new Error('Empty extraction snapshot.');
        }

        if (snap.blockedByPopup) {
          const reason = snap.blockedReason || 'Blocked by login or verification popup';
          blockedResult = buildFailureExtraction('blocked_popup', reason, snap);
          throw new Error(reason);
        }

        return {
          ...snap,
          tabId,
          quarantinedInjections: snap.quarantinedInjections.map((q) => ({ ...q, tabId })),
          scanStatus: 'ok' as const,
          scanNote: undefined,
        };
      },
      {
        meta: {
          engine: 'Local DOM',
          domain: domain.replace(/^www\./, ''),
        },
        onSuccessMeta: (res) => {
          const dp = res.darkPatterns.length;
          const inj = res.quarantinedInjections.length;
          return {
            domain: res.domain.replace(/^www\./, ''),
            detail:
              dp > 0 || inj > 0
                ? `${dp} fee/trap${dp === 1 ? '' : 's'} · ${inj} injection${inj === 1 ? '' : 's'} blocked`
                : `Clean scan · ${res.detectedPrices.length} price signals`,
          };
        },
      }
    );
  } catch (err) {
    if (blockedResult) return blockedResult;
    return buildFailureExtraction(
      'error',
      err instanceof Error ? err.message : 'Unable to scan tab DOM.'
    );
  }
}

export async function jumpAndHighlightTab(
  tabId: number | null,
  url: string,
  selector: string,
  message: string,
  variant: 'spotlight' | 'warning' | 'success' = 'spotlight',
  snippet?: string
): Promise<{ ok: boolean; note?: string }> {
  if (typeof chrome === 'undefined' || !chrome.tabs) {
    return { ok: false, note: 'Chrome tabs API unavailable in preview context.' };
  }

  let targetTabId = tabId;
  let navigated = false;
  if (targetTabId !== null) {
    try {
      const existing = await chrome.tabs.get(targetTabId);
      if (url && !url.startsWith('demo://') && existing.url) {
        const cleanTarget = url.split('#')[0];
        const cleanCurrent = existing.url.split('#')[0];
        if (cleanTarget !== cleanCurrent && !cleanCurrent.startsWith(cleanTarget)) {
          await chrome.tabs.update(targetTabId, { url: buildSourceLink(url, snippet), active: true });
          navigated = true;
        } else {
          await chrome.tabs.update(targetTabId, { active: true });
        }
      } else {
        await chrome.tabs.update(targetTabId, { active: true });
      }
    } catch {
      targetTabId = null;
    }
  }

  if (targetTabId === null) {
    if (!url || url.startsWith('demo://')) {
      return {
        ok: true,
        note: `Demo source anchor: ${message} (${url || 'simulated tab'})`,
      };
    }
    const created = await chrome.tabs.create({ url: buildSourceLink(url, snippet), active: true });
    targetTabId = created.id ?? null;
    navigated = true;
  }

  if (targetTabId !== null && navigated) {
    await waitForTabLoad(targetTabId);
  }

  let highlighted = false;
  if (targetTabId !== null && selector) {
    try {
      const res = (await chrome.tabs.sendMessage(targetTabId, {
        type: 'HIGHLIGHT_ELEMENT',
        payload: { selector, message, variant },
      })) as { ok?: boolean } | undefined;
      highlighted = Boolean(res?.ok);
    } catch {
      // Content script unavailable or selector stale — fall back to snippet highlighter below
    }
  }

  const fallbackNeedle = (snippet || '').trim() || message;
  if (targetTabId !== null && !highlighted && fallbackNeedle && chrome.scripting) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: targetTabId },
        func: highlightSnippetInTab,
        args: [fallbackNeedle, message],
      });
    } catch {
      // Text fragment link already navigated/highlighted if newly opened
    }
  }

  return { ok: true };
}
