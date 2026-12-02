import type { HighlightTarget } from '../shared/types';

const SHADOW_HOST_ID = 'pandapilot-shadow-root';

let activeTargetEl: Element | null = null;
let repositionHandler: (() => void) | null = null;
let repositionTimers: number[] = [];

function notifySpotlightStep(direction: 'prev' | 'next' | 'close'): void {
  try {
    chrome.runtime.sendMessage(
      { type: 'NAVIGATE_SPOTLIGHT_STEP', payload: { direction } },
      () => {
        void chrome.runtime.lastError;
      }
    );
  } catch {
    // Ignore when extension context is unavailable
  }
}

function getVariantColors(variant: HighlightTarget['variant']) {
  if (variant === 'warning') {
    return {
      ring: '#D97706',
      glow: 'rgba(217, 119, 6, 0.35)',
      badgeBg: '#D97706',
      tint: 'rgba(217, 119, 6, 0.08)',
    };
  }
  if (variant === 'success') {
    return {
      ring: '#059669',
      glow: 'rgba(5, 150, 105, 0.35)',
      badgeBg: '#059669',
      tint: 'rgba(5, 150, 105, 0.08)',
    };
  }
  return {
    ring: '#0EA5E9',
    glow: 'rgba(14, 165, 233, 0.4)',
    badgeBg: 'linear-gradient(135deg, #2563EB 0%, #0EA5E9 100%)',
    tint: 'rgba(14, 165, 233, 0.08)',
  };
}

function getOrCreateShadowRoot(): ShadowRoot {
  let host = document.getElementById(SHADOW_HOST_ID);
  if (!host) {
    host = document.createElement('div');
    host.id = SHADOW_HOST_ID;
    host.style.position = 'fixed';
    host.style.inset = '0';
    host.style.zIndex = '2147483647';
    host.style.pointerEvents = 'none';
    document.documentElement.appendChild(host);
  }
  return host.shadowRoot ?? host.attachShadow({ mode: 'open' });
}

export function clearHighlights(): void {
  for (const timer of repositionTimers) {
    window.clearTimeout(timer);
  }
  repositionTimers = [];

  if (repositionHandler) {
    window.removeEventListener('scroll', repositionHandler, true);
    window.removeEventListener('resize', repositionHandler);
    repositionHandler = null;
  }
  activeTargetEl = null;

  const host = document.getElementById(SHADOW_HOST_ID);
  if (host) {
    host.remove();
  }
}

function findVisibleElement(selector: string): { el: Element; matchedSelector: string } | null {
  const trimmed = selector.trim();
  if (!trimmed) return null;

  // Try complete selector first so commas inside attribute values (e.g. [aria-label="A, B"]) stay intact.
  try {
    const direct = document.querySelector(trimmed);
    if (direct) {
      const rect = direct.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        return { el: direct, matchedSelector: trimmed };
      }
    }
  } catch {
    // Fall back to comma-separated selector list
  }

  const parts = trimmed
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  for (const sel of parts) {
    try {
      const candidate = document.querySelector(sel);
      if (candidate) {
        const rect = candidate.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          return { el: candidate, matchedSelector: sel };
        }
      }
    } catch {
      // Ignore invalid CSS selector fragments
    }
  }

  return null;
}

function findVisibleElementByFallbackText(
  fallbackText: string
): { el: Element; matchedSelector: string } | null {
  const needle = fallbackText.replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 80);
  if (needle.length < 3) return null;

  const candidates = Array.from(
    document.querySelectorAll(
      'h1, h2, h3, h4, h5, h6, p, li, tr, td, button, a, label, summary, [role="button"], [role="tab"], [role="link"], span, div'
    )
  ).filter((el) => !el.closest(`#${SHADOW_HOST_ID}`));

  let best: Element | null = null;
  let bestLen = Infinity;
  for (const el of candidates) {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!text || !text.includes(needle)) continue;
    if (text.length < bestLen) {
      best = el;
      bestLen = text.length;
    }
  }

  if (!best) return null;
  const tag = best.tagName.toLowerCase();
  return { el: best, matchedSelector: best.id ? `#${best.id}` : tag };
}

export function highlightElement(target: HighlightTarget): {
  ok: boolean;
  matchedSelector?: string;
  error?: string;
} {
  clearHighlights();

  const fallback = target.fallbackText || target.textFallback;
  const found =
    findVisibleElement(target.selector) ??
    (fallback ? findVisibleElementByFallbackText(fallback) : null);
  if (!found) {
    return {
      ok: false,
      error: `No visible element matched selector "${target.selector}".`,
    };
  }

  const matchedEl = found.el;
  const matchedSelector = found.matchedSelector;

  activeTargetEl = matchedEl;
  matchedEl.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });

  const shadow = getOrCreateShadowRoot();
  const colors = getVariantColors(target.variant);
  const hasCounter =
    typeof target.matchNumber === 'number' &&
    typeof target.matchTotal === 'number' &&
    target.matchTotal > 0;
  const showNav = hasCounter && (target.matchTotal ?? 0) > 1;
  const trimmedDetail = (target.detail ?? '').trim();
  const hasDetail =
    trimmedDetail.length > 0 && trimmedDetail.toLowerCase() !== target.message.trim().toLowerCase();

  shadow.innerHTML = `
    <style>
      @keyframes ppPulse {
        0% { box-shadow: 0 0 0 0 ${colors.glow}; }
        70% { box-shadow: 0 0 0 12px rgba(0, 0, 0, 0); }
        100% { box-shadow: 0 0 0 0 rgba(0, 0, 0, 0); }
      }
      .pp-ring {
        position: fixed;
        border: 3px solid ${colors.ring};
        border-radius: 10px;
        background: ${colors.tint};
        animation: ppPulse 1.8s infinite;
        transition: all 140ms ease;
        pointer-events: none;
        box-sizing: border-box;
      }
      .pp-badge {
        position: fixed;
        width: max-content;
        max-width: 340px;
        background: ${colors.badgeBg};
        color: #FFFFFF;
        font-family: Inter, system-ui, -apple-system, sans-serif;
        font-size: 12px;
        font-weight: 600;
        line-height: 1.35;
        padding: 8px 11px;
        border-radius: 10px;
        box-shadow: 0 10px 25px rgba(15, 23, 42, 0.22);
        pointer-events: auto;
        display: flex;
        flex-direction: column;
        gap: 4px;
        box-sizing: border-box;
      }
      .pp-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .pp-header-main {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
        flex: 1;
      }
      .pp-pill {
        background: rgba(255, 255, 255, 0.22);
        color: #FFFFFF;
        border-radius: 999px;
        padding: 2px 7px;
        font-size: 10px;
        font-weight: 700;
        letter-spacing: 0.02em;
        white-space: nowrap;
        flex-shrink: 0;
      }
      .pp-controls {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        flex-shrink: 0;
      }
      .pp-nav-btn,
      .pp-close {
        background: rgba(255, 255, 255, 0.2);
        border: none;
        color: #FFFFFF;
        border-radius: 6px;
        height: 20px;
        cursor: pointer;
        font-size: 12px;
        font-weight: 700;
        line-height: 1;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        padding: 0 6px;
      }
      .pp-close {
        width: 20px;
        padding: 0;
      }
      .pp-nav-btn:hover,
      .pp-close:hover {
        background: rgba(255, 255, 255, 0.35);
      }
      .pp-msg {
        word-break: break-word;
      }
      .pp-detail {
        font-size: 11px;
        font-weight: 400;
        color: rgba(255, 255, 255, 0.9);
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
        word-break: break-word;
      }
    </style>
    <div class="pp-ring" id="pp-ring"></div>
    <div class="pp-badge" id="pp-badge">
      <div class="pp-header">
        <div class="pp-header-main">
          ${hasCounter ? '<span class="pp-pill" id="pp-pill"></span>' : ''}
          <span class="pp-msg" id="pp-msg"></span>
        </div>
        <div class="pp-controls">
          ${showNav ? '<button class="pp-nav-btn" id="pp-prev" title="Previous match" aria-label="Previous match">&#8249;</button><button class="pp-nav-btn" id="pp-next" title="Next match" aria-label="Next match">&#8250;</button>' : ''}
          <button class="pp-close" id="pp-close" title="Dismiss highlight" aria-label="Dismiss highlight">&times;</button>
        </div>
      </div>
      ${hasDetail ? '<div class="pp-detail" id="pp-detail"></div>' : ''}
    </div>
  `;

  const ringEl = shadow.getElementById('pp-ring') as HTMLDivElement | null;
  const badgeEl = shadow.getElementById('pp-badge') as HTMLDivElement | null;
  const pillEl = shadow.getElementById('pp-pill') as HTMLSpanElement | null;
  const msgEl = shadow.getElementById('pp-msg') as HTMLSpanElement | null;
  const detailEl = shadow.getElementById('pp-detail') as HTMLDivElement | null;
  const prevBtn = shadow.getElementById('pp-prev') as HTMLButtonElement | null;
  const nextBtn = shadow.getElementById('pp-next') as HTMLButtonElement | null;
  const closeBtn = shadow.getElementById('pp-close') as HTMLButtonElement | null;

  if (pillEl && hasCounter) {
    pillEl.textContent = `${target.matchNumber} of ${target.matchTotal}`;
  }
  if (msgEl) {
    msgEl.textContent = target.message;
  }
  if (detailEl && hasDetail) {
    detailEl.textContent = trimmedDetail;
  }

  prevBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    notifySpotlightStep('prev');
  });
  nextBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    notifySpotlightStep('next');
  });
  closeBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    clearHighlights();
    notifySpotlightStep('close');
  });

  const updatePosition = () => {
    if (!activeTargetEl || !ringEl || !badgeEl) return;
    const rect = activeTargetEl.getBoundingClientRect();
    const pad = 6;
    ringEl.style.top = `${rect.top - pad}px`;
    ringEl.style.left = `${rect.left - pad}px`;
    ringEl.style.width = `${rect.width + pad * 2}px`;
    ringEl.style.height = `${rect.height + pad * 2}px`;

    const badgeHeight = badgeEl.offsetHeight || 44;
    const badgeWidth = Math.min(340, badgeEl.offsetWidth || 280);
    const maxTop = Math.max(8, window.innerHeight - badgeHeight - 8);
    const preferredAbove = rect.top - badgeHeight - 10;
    const preferredBelow = rect.bottom + 10;
    let badgeTop: number;
    if (preferredAbove >= 8) {
      badgeTop = preferredAbove;
    } else if (preferredBelow <= maxTop) {
      badgeTop = preferredBelow;
    } else {
      badgeTop = Math.max(8, Math.min(maxTop, rect.top + 8));
    }

    const maxLeft = Math.max(8, window.innerWidth - badgeWidth - 8);
    const badgeLeft = Math.max(8, Math.min(maxLeft, rect.left));

    badgeEl.style.top = `${badgeTop}px`;
    badgeEl.style.left = `${badgeLeft}px`;
  };

  repositionHandler = updatePosition;
  window.addEventListener('scroll', updatePosition, true);
  window.addEventListener('resize', updatePosition);

  // Position immediately and again as smooth scroll settles
  updatePosition();
  repositionTimers.push(window.setTimeout(updatePosition, 150));
  repositionTimers.push(window.setTimeout(updatePosition, 450));
  repositionTimers.push(window.setTimeout(updatePosition, 850));

  return { ok: true, matchedSelector };
}
