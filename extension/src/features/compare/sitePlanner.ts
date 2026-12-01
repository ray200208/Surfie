import type {
  ClarifyingQuestion,
  CompareCategory,
  ProductListing,
  RawTabExtraction,
  SiteCandidate,
  SkippedSite,
} from './compareTypes';
import { extractFromTab } from './tabExtractor';

export function detectCategory(prompt: string): CompareCategory {
  const lower = prompt.toLowerCase();
  if (
    /\b(flight|hotel|trip|travel|goa|bali|kerala|stay|resort|booking|vacation|train|bus|itinerary)\b/.test(
      lower
    )
  ) {
    return 'travel';
  }
  if (
    /\b(broadband|fiber|wifi|internet|plan|subscription|saas|hosting|mobile|recharge|sim|ott|insurance|vpn)\b/.test(
      lower
    )
  ) {
    return 'service';
  }
  if (
    /\b(buy|headphone|headphones|earbuds|laptop|phone|mobile|monitor|keyboard|watch|camera|shoes|tv|ac|fridge|chair|desk)\b/.test(
      lower
    )
  ) {
    return 'product';
  }
  return 'general';
}

export function buildLocalClarifyPlan(prompt: string): {
  category: CompareCategory;
  normalizedGoal: string;
  questions: ClarifyingQuestion[];
  suggestedSites: SiteCandidate[];
  poweredBy: string;
} {
  const category = detectCategory(prompt);
  const encodedQuery = encodeURIComponent(prompt.trim());
  const normalizedGoal = prompt.trim().slice(0, 64) || 'Compare Top Options';

  if (category === 'travel') {
    return {
      category,
      normalizedGoal,
      questions: [
        {
          id: 'budget',
          question: 'What is your total trip budget per person?',
          chips: ['Under ₹10,000', 'Under ₹20,000', 'Under ₹40,000', 'Flexible'],
          placeholder: 'e.g., ₹18,000 all-in',
        },
        {
          id: 'priority',
          question: 'What matters most for this trip?',
          chips: ['Lowest All-In Cost', 'Fewest Hidden Traps', 'Best Ratings & Comfort'],
          placeholder: 'e.g., Direct flight + refundable hotel',
        },
        {
          id: 'context',
          question: 'Dates / duration & traveler preference?',
          chips: ['Weekend (2 Nights)', '4–5 Days', 'Solo / Couple', 'Family Group'],
          placeholder: 'e.g., Next Friday–Sunday, carry-on only',
        },
      ],
      suggestedSites: [
        {
          id: 'mmt',
          name: 'MakeMyTrip',
          domain: 'makemytrip.com',
          url: `https://www.google.com/search?q=site:makemytrip.com+${encodedQuery}`,
          reason: 'Checks Indian flight + hotel combo fares and convenience fees',
          defaultSelected: true,
        },
        {
          id: 'skyscanner',
          name: 'Skyscanner',
          domain: 'skyscanner.co.in',
          url: `https://www.google.com/search?q=site:skyscanner.co.in+${encodedQuery}`,
          reason: 'Cross-checks base airline fares across OTAs',
          defaultSelected: true,
        },
        {
          id: 'booking',
          name: 'Booking.com',
          domain: 'booking.com',
          url: `https://www.booking.com/searchresults.html?ss=${encodedQuery}`,
          reason: 'Verifies stay taxes, cancellation rules, and guest ratings',
          defaultSelected: true,
        },
        {
          id: 'goibibo',
          name: 'Goibibo',
          domain: 'goibibo.com',
          url: `https://www.google.com/search?q=site:goibibo.com+${encodedQuery}`,
          reason: 'Extra OTA check for coupon vs. convenience fee math',
          defaultSelected: false,
        },
        {
          id: 'agoda',
          name: 'Agoda',
          domain: 'agoda.com',
          url: `https://www.google.com/search?q=site:agoda.com+${encodedQuery}`,
          reason: 'Useful for checking pre-tax vs. post-tax hotel pricing',
          defaultSelected: false,
        },
      ],
      poweredBy: 'Local Deterministic Engine',
    };
  }

  if (category === 'service') {
    const isBroadband = /\b(broadband|fiber|wifi|internet|isp)\b/i.test(prompt);
    return {
      category,
      normalizedGoal,
      questions: [
        {
          id: 'budget',
          question: 'What is your comfortable monthly or annual budget?',
          chips: ['Under ₹800/mo', 'Under ₹1,200/mo', 'Under ₹12,000/yr', 'Flexible'],
          placeholder: 'e.g., ₹1,000/mo incl. GST',
        },
        {
          id: 'priority',
          question: 'What should PandaPilot optimize for?',
          chips: ['Lowest True 1-Yr Cost', 'Fewest Hidden Traps', 'Best Speed & Specs'],
          placeholder: 'e.g., No installation trap or lock-in',
        },
        {
          id: 'context',
          question: 'Expected usage / commitment length?',
          chips: ['12+ Months', '3–6 Months', 'Work / Coding Heavy', 'Light Browsing'],
          placeholder: 'e.g., 1 year in Chennai apartment',
        },
      ],
      suggestedSites: isBroadband
        ? [
            {
              id: 'airtel',
              name: 'Airtel Xstream Fiber',
              domain: 'airtel.in',
              url: `https://www.airtel.in/broadband/`,
              reason: 'Official fiber plan pricing, installation & router terms',
              defaultSelected: true,
            },
            {
              id: 'jiofiber',
              name: 'JioFiber Plans',
              domain: 'jio.com',
              url: `https://www.jio.com/fiber`,
              reason: 'Checks quarterly/annual plans + OTT bundles & GST',
              defaultSelected: true,
            },
            {
              id: 'act',
              name: 'ACT Fibernet',
              domain: 'actcorp.in',
              url: `https://www.actcorp.in/`,
              reason: 'Popular metro fiber plans & router add-on checks',
              defaultSelected: true,
            },
            {
              id: 'tataplay',
              name: 'Tata Play Fiber',
              domain: 'tataplayfiber.com',
              url: `https://www.google.com/search?q=site:tataplayfiber.com+${encodedQuery}`,
              reason: 'Alternative ISP pricing comparison',
              defaultSelected: false,
            },
            {
              id: 'broadband-search',
              name: 'Plan Reviews & Terms',
              domain: 'google.com',
              url: `https://www.google.com/search?q=${encodedQuery}+installation+fee+gst`,
              reason: 'Catches hidden installation & cancellation charges',
              defaultSelected: false,
            },
          ]
        : [
            {
              id: 'g2',
              name: 'G2 Comparisons',
              domain: 'g2.com',
              url: `https://www.google.com/search?q=site:g2.com+${encodedQuery}`,
              reason: 'Verified user ratings & tier breakdowns',
              defaultSelected: true,
            },
            {
              id: 'capterra',
              name: 'Capterra Pricing',
              domain: 'capterra.com',
              url: `https://www.google.com/search?q=site:capterra.com+${encodedQuery}`,
              reason: 'Per-seat monthly vs. annual pricing comparison',
              defaultSelected: true,
            },
            {
              id: 'official-pricing',
              name: 'Official Pricing Search',
              domain: 'google.com',
              url: `https://www.google.com/search?q=${encodedQuery}+pricing+plans`,
              reason: 'Finds official plan pages & auto-renew terms',
              defaultSelected: true,
            },
            {
              id: 'alternativeto',
              name: 'AlternativeTo',
              domain: 'alternativeto.net',
              url: `https://alternativeto.net/browse/search/?q=${encodedQuery}`,
              reason: 'Surfaces open-source or lower-cost alternatives',
              defaultSelected: false,
            },
            {
              id: 'trustpilot',
              name: 'Trustpilot Reviews',
              domain: 'trustpilot.com',
              url: `https://www.google.com/search?q=site:trustpilot.com+${encodedQuery}`,
              reason: 'Checks cancellation & billing trap complaints',
              defaultSelected: false,
            },
          ],
      poweredBy: 'Local Deterministic Engine',
    };
  }

  return {
    category,
    normalizedGoal,
    questions: [
      {
        id: 'budget',
        question: 'What is your maximum all-in budget?',
        chips: ['Under ₹5,000', 'Under ₹15,000', 'Under ₹50,000', 'Flexible'],
        placeholder: 'e.g., ₹15,000 including shipping',
      },
      {
        id: 'priority',
        question: 'Which factor matters most to you?',
        chips: ['Lowest All-In Price', 'Best Specs & Rating', 'Fewest Hidden Traps'],
        placeholder: 'e.g., Long battery + clean warranty',
      },
      {
        id: 'context',
        question: 'Primary use case or must-have feature?',
        chips: ['Daily Coding / Study', 'Travel & Commute', 'Gaming / Heavy Use', 'Value Gift'],
        placeholder: 'e.g., Comfortable for 6h+ coding',
      },
    ],
    suggestedSites: [
      {
        id: 'amazon',
        name: 'Amazon India',
        domain: 'amazon.in',
        url: `https://www.amazon.in/s?k=${encodedQuery}`,
        reason: 'Live product listings, ratings, and extended warranty add-ons',
        defaultSelected: true,
      },
      {
        id: 'flipkart',
        name: 'Flipkart',
        domain: 'flipkart.com',
        url: `https://www.flipkart.com/search?q=${encodedQuery}`,
        reason: 'Checks competing prices, platform fees, and bank offers',
        defaultSelected: true,
      },
      {
        id: 'croma',
        name: 'Croma',
        domain: 'croma.com',
        url: `https://www.croma.com/searchB?q=${encodedQuery}%3Arelevance`,
        reason: 'Official retail pricing & warranty terms',
        defaultSelected: true,
      },
      {
        id: 'reliancedigital',
        name: 'Reliance Digital',
        domain: 'reliancedigital.in',
        url: `https://www.google.com/search?q=site:reliancedigital.in+${encodedQuery}`,
        reason: 'Additional retail price benchmark',
        defaultSelected: false,
      },
      {
        id: 'smartprix',
        name: 'Smartprix / Specs',
        domain: 'smartprix.com',
        url: `https://www.google.com/search?q=site:smartprix.com+${encodedQuery}`,
        reason: 'Side-by-side spec sheet verification',
        defaultSelected: false,
      },
    ],
    poweredBy: 'Local Deterministic Engine',
  };
}

export function ensureSearchUrl(url: string, domain: string, query?: string): string {
  const cleanedQuery = (query || '').trim();
  if (!cleanedQuery) return url;

  const nonIndia = /\b(usa|u\.s\.a\.?|united states|usd|uk|britain|gbp|europe|eur|canada|australia)\b|\$/i.test(
    cleanedQuery
  );
  const encoded = encodeURIComponent(cleanedQuery);
  let raw = (url || '').trim();
  if (raw && !/^https?:\/\//i.test(raw)) {
    raw = `https://${raw}`;
  }

  let host = (domain || '').toLowerCase().replace(/^www\./, '');
  let path = '';
  let hasQuery = false;
  try {
    const parsed = new URL(raw);
    host = parsed.hostname.toLowerCase().replace(/^www\./, '') || host;
    path = parsed.pathname.replace(/^\/+|\/+$/g, '').toLowerCase();
    hasQuery = Boolean(parsed.search);
  } catch {
    // fallback to domain-based search URL
  }

  if (!nonIndia && host === 'amazon.com') {
    return `https://www.amazon.in/s?k=${encoded}`;
  }

  const isBareHomepage =
    !raw ||
    (!hasQuery && (path === '' || path === 'home' || path === 'index.html' || path === 'in' || path === 'en'));

  if (!isBareHomepage) return raw;

  if (host.includes('amazon.in')) return `https://www.amazon.in/s?k=${encoded}`;
  if (host.includes('amazon.')) return `https://www.${host}/s?k=${encoded}`;
  if (host.includes('flipkart.com')) return `https://www.flipkart.com/search?q=${encoded}`;
  if (host.includes('croma.com')) return `https://www.croma.com/searchB?q=${encoded}%3Arelevance`;
  if (host.includes('reliancedigital.in')) return `https://www.reliancedigital.in/search?q=${encoded}`;
  if (host.includes('vijaysales.com')) return `https://www.vijaysales.com/search/${encoded}`;
  if (host.includes('myntra.com')) return `https://www.myntra.com/${cleanedQuery.toLowerCase().replace(/\s+/g, '-')}`;
  if (host.includes('smartprix.com')) return `https://www.google.com/search?q=site:smartprix.com+${encoded}`;
  if (host.includes('booking.com')) return `https://www.booking.com/searchresults.html?ss=${encoded}`;
  if (host) return `https://www.google.com/search?q=site:${host}+${encoded}`;
  return `https://www.google.com/search?q=${encoded}`;
}

function waitForTabComplete(tabId: number, timeoutMs = 9000): Promise<void> {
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
        // Give SPA frameworks enough time to hydrate & paint product cards
        window.setTimeout(finish, 1400);
      }
    };

    const timer = window.setTimeout(finish, timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
  });
}

export function extractMaxBudget(prompt: string, answers?: Record<string, string>): number | null {
  const sources = [answers?.budget || '', prompt || '', ...Object.values(answers || {})];
  for (const src of sources) {
    if (!src) continue;
    const capMatch = src.match(
      /(?:under|below|max|upto|up to|within|<=|budget[^\d]{0,12})\s*(?:₹|rs\.?|inr|\$)?\s*([\d,]{3,7})/i
    );
    if (capMatch) {
      const val = Number(capMatch[1].replace(/,/g, ''));
      if (Number.isFinite(val) && val > 0) return val;
    }
  }
  if (answers?.budget) {
    const plain = answers.budget.match(/(?:₹|rs\.?|inr|\$)?\s*([\d,]{3,7})/i);
    if (plain) {
      const val = Number(plain[1].replace(/,/g, ''));
      if (Number.isFinite(val) && val > 0) return val;
    }
  }
  return null;
}

function pickBestListing(
  listings: ProductListing[] | undefined,
  searchQuery?: string,
  maxBudget?: number | null
): ProductListing | null {
  if (!listings || listings.length === 0) return null;
  const stop = new Set(['under', 'below', 'above', 'with', 'from', 'best', 'compare', 'price', 'india']);
  const tokens = (searchQuery || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !stop.has(t));

  let best: ProductListing | null = null;
  let bestScore = -Infinity;
  for (let i = 0; i < listings.length; i++) {
    const item = listings[i];
    if (!item.url || !/^https?:\/\//i.test(item.url) || item.url.includes('/sspa/click')) continue;
    if (/\b(sponsored|promoted)\b/i.test(item.title)) continue;
    if (!Number.isFinite(item.price) || item.price <= 0) continue;
    const titleLower = item.title.toLowerCase();
    let score = Math.max(0, listings.length - i) * 0.1;
    for (const tok of tokens) {
      if (titleLower.includes(tok)) score += 3;
    }
    if (item.rating) score += 0.5;
    if (maxBudget && maxBudget > 0) {
      if (item.price <= maxBudget) {
        score += 20;
      } else if (item.price > maxBudget * 1.1) {
        score -= 25;
      } else {
        score -= 10;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return best;
}

function looksLikeSearchUrl(url: string): boolean {
  return /\/s\?|\/search\b|\/searchresults|\/searchB|google\.com\/search/i.test(url);
}

export async function openAndScanSites(
  sites: SiteCandidate[],
  onProgress: (status: { siteId: string; step: string; done: boolean }) => void,
  searchQuery?: string,
  fallbackSites: SiteCandidate[] = [],
  maxBudget?: number | null
): Promise<{ extractions: RawTabExtraction[]; openedTabIds: number[]; skipped: SkippedSite[] }> {
  const openedTabIds: number[] = [];
  const extractions: RawTabExtraction[] = [];
  const skipped: SkippedSite[] = [];
  const usedIds = new Set(sites.map((s) => s.id));
  const fallbackPool = fallbackSites.filter((s) => !usedIds.has(s.id));
  let substitutions = 0;

  const scanUrlForCandidate = async (
    site: SiteCandidate,
    candidateUrl: string,
    candidateDomain: string
  ): Promise<{ snap: RawTabExtraction | null; targetUrl: string; tabId: number | null }> => {
    const matchQuery = site.kind === 'product' ? site.name : searchQuery;
    const targetUrl =
      site.kind === 'product' && candidateUrl.startsWith('http')
        ? candidateUrl
        : ensureSearchUrl(candidateUrl, candidateDomain, matchQuery);
    onProgress({ siteId: site.id, step: `Opening ${candidateDomain}...`, done: false });
    const created = await chrome.tabs.create({ url: targetUrl, active: false });
    const tabId = created.id ?? null;
    if (tabId === null) {
      return { snap: null, targetUrl, tabId: null };
    }
    openedTabIds.push(tabId);
    onProgress({ siteId: site.id, step: `Waiting for ${candidateDomain} to load...`, done: false });
    await waitForTabComplete(tabId);
    onProgress({ siteId: site.id, step: `Extracting ${candidateDomain}...`, done: false });
    let snap = await extractFromTab(tabId, site.name, targetUrl);

    if (snap.scanStatus !== 'blocked_popup' && snap.scanStatus !== 'error') {
      const bestListing = pickBestListing(snap.listings, matchQuery, maxBudget);
      if (bestListing?.url && looksLikeSearchUrl(snap.url || targetUrl)) {
        onProgress({
          siteId: site.id,
          step: `Opening product page on ${candidateDomain}...`,
          done: false,
        });
        await chrome.tabs.update(tabId, { url: bestListing.url });
        await waitForTabComplete(tabId);
        onProgress({
          siteId: site.id,
          step: `Extracting product specs & sources on ${candidateDomain}...`,
          done: false,
        });
        snap = await extractFromTab(tabId, bestListing.title || site.name, bestListing.url);
        if (snap.scanStatus === 'ok') {
          snap.productUrl = snap.url || bestListing.url;
        }
      } else if (looksLikeSearchUrl(snap.url || targetUrl)) {
        snap.scanStatus = 'search_only';
        snap.scanNote = 'Search results only — open to pick a product';
      } else {
        snap.productUrl = snap.url || targetUrl;
      }
    }

    return { snap, targetUrl, tabId };
  };

  const scanSite = async (
    site: SiteCandidate
  ): Promise<{ snap: RawTabExtraction | null; targetUrl: string; tabId: number | null }> => {
    let result = await scanUrlForCandidate(site, site.url, site.domain);
    if (
      (!result.snap ||
        result.snap.scanStatus === 'blocked_popup' ||
        result.snap.scanStatus === 'error') &&
      site.fallbackUrls?.length
    ) {
      for (const altUrl of site.fallbackUrls) {
        let altDomain = site.domain;
        try {
          altDomain = new URL(altUrl).hostname.replace(/^www\./, '') || site.domain;
        } catch {
          // ignore
        }
        onProgress({
          siteId: site.id,
          step: `Trying alternate store (${altDomain}) for ${site.name.slice(0, 24)}...`,
          done: false,
        });
        const altRes = await scanUrlForCandidate(site, altUrl, altDomain);
        if (
          altRes.snap &&
          altRes.snap.scanStatus !== 'blocked_popup' &&
          altRes.snap.scanStatus !== 'error'
        ) {
          return altRes;
        }
        result = altRes;
      }
    }
    return result;
  };

  for (const site of sites) {
    const { snap, targetUrl, tabId } = await scanSite(site);
    if (!snap || snap.scanStatus === 'blocked_popup' || snap.scanStatus === 'error') {
      const reason = snap?.scanNote || 'Blocked by popup or unable to load';
      skipped.push({
        domain: site.domain,
        url: snap?.url || targetUrl,
        tabId,
        reason,
      });

      if (substitutions < 2 && fallbackPool.length > 0) {
        const replacement = fallbackPool.shift()!;
        usedIds.add(replacement.id);
        substitutions += 1;
        onProgress({
          siteId: site.id,
          step: `Replaced ${site.domain} (popup) with ${replacement.domain}`,
          done: false,
        });
        const subResult = await scanSite(replacement);
        if (
          subResult.snap &&
          subResult.snap.scanStatus !== 'blocked_popup' &&
          subResult.snap.scanStatus !== 'error'
        ) {
          extractions.push(subResult.snap);
        } else {
          skipped.push({
            domain: replacement.domain,
            url: subResult.snap?.url || subResult.targetUrl,
            tabId: subResult.tabId,
            reason: subResult.snap?.scanNote || 'Blocked by popup or unable to load',
          });
        }
        onProgress({ siteId: site.id, step: `Replaced ${site.domain} with ${replacement.domain}`, done: true });
        continue;
      }
    } else {
      extractions.push(snap);
    }
    onProgress({ siteId: site.id, step: `Scanned ${site.domain}`, done: true });
  }

  // Group opened tabs tidily when Chrome supports tabGroups
  if (openedTabIds.length > 1 && typeof chrome.tabs.group === 'function') {
    try {
      const groupId = await chrome.tabs.group({
        tabIds: openedTabIds as [number, ...number[]],
      });
      if (chrome.tabGroups?.update) {
        await chrome.tabGroups.update(groupId, { title: 'PandaPilot Compare', color: 'purple' });
      }
    } catch {
      // Tab grouping is optional visual polish
    }
  }

  return { extractions, openedTabIds, skipped };
}

export async function closeScannedTabs(tabIds: number[]): Promise<void> {
  if (!tabIds.length || typeof chrome === 'undefined' || !chrome.tabs?.remove) return;
  try {
    await chrome.tabs.remove(tabIds);
  } catch {
    // Some tabs may already have been closed manually by user
  }
}
