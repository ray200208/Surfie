import type {
  BackendHealth,
  ClarifyingQuestion,
  CompareCategory,
  ComparePriority,
  CompareSessionState,
  DynamicWeights,
  FieldSource,
  RawTabExtraction,
  RecommendedDecision,
  ScoreBreakdown,
  SiteCandidate,
  SourcedField,
  WhiteboardOption,
} from './compareTypes';
import { buildLocalClarifyPlan } from './sitePlanner';
import {
  buildLocalOptionsFromExtractions,
  computeRecommendedDecision,
  deriveLocalDynamicWeights,
  normalizePriority,
  recalculateOptionCost,
} from './trueCostEngine';

export const COMPARE_SESSION_STORAGE_KEY = 'pandapilot_compare_session_v1';
export const COMPARE_HISTORY_STORAGE_KEY = 'pandapilot_compare_history_v1';
export const COMPARE_CONFIG_STORAGE_KEY = 'pandapilot_compare_config_v1';
export const DEFAULT_BACKEND_URL = 'http://127.0.0.1:8000';

export async function getBackendUrl(): Promise<string> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    return new Promise((resolve) => {
      chrome.storage.local.get([COMPARE_CONFIG_STORAGE_KEY], (res) => {
        const cfg = res[COMPARE_CONFIG_STORAGE_KEY] as { backendUrl?: string } | undefined;
        resolve(cfg?.backendUrl || DEFAULT_BACKEND_URL);
      });
    });
  }
  return localStorage.getItem(COMPARE_CONFIG_STORAGE_KEY) || DEFAULT_BACKEND_URL;
}

export async function saveBackendUrl(url: string): Promise<string> {
  const cleaned = url.trim().replace(/\/+$/, '') || DEFAULT_BACKEND_URL;
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [COMPARE_CONFIG_STORAGE_KEY]: { backendUrl: cleaned } });
  } else {
    localStorage.setItem(COMPARE_CONFIG_STORAGE_KEY, cleaned);
  }
  return cleaned;
}

export async function saveCompareSession(session: CompareSessionState): Promise<void> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [COMPARE_SESSION_STORAGE_KEY]: session });
  } else {
    localStorage.setItem(COMPARE_SESSION_STORAGE_KEY, JSON.stringify(session));
  }
}

function normalizeLoadedSession(session: CompareSessionState): CompareSessionState {
  if (!session) return session;
  return {
    ...session,
    priority: normalizePriority(session.priority as string | undefined),
  };
}

export async function loadCompareSession(): Promise<CompareSessionState | null> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    return new Promise((resolve) => {
      chrome.storage.local.get([COMPARE_SESSION_STORAGE_KEY], (res) => {
        const saved = (res[COMPARE_SESSION_STORAGE_KEY] as CompareSessionState | undefined) ?? null;
        resolve(saved ? normalizeLoadedSession(saved) : null);
      });
    });
  }
  const raw = localStorage.getItem(COMPARE_SESSION_STORAGE_KEY);
  if (!raw) return null;
  try {
    return normalizeLoadedSession(JSON.parse(raw) as CompareSessionState);
  } catch {
    return null;
  }
}

export async function loadCompareHistory(): Promise<CompareSessionState[]> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    return new Promise((resolve) => {
      chrome.storage.local.get([COMPARE_HISTORY_STORAGE_KEY], (res) => {
        const list = res[COMPARE_HISTORY_STORAGE_KEY];
        resolve(Array.isArray(list) ? (list as CompareSessionState[]).map(normalizeLoadedSession) : []);
      });
    });
  }
  const raw = localStorage.getItem(COMPARE_HISTORY_STORAGE_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as CompareSessionState[]).map(normalizeLoadedSession) : [];
  } catch {
    return [];
  }
}

async function writeCompareHistory(items: CompareSessionState[]): Promise<void> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [COMPARE_HISTORY_STORAGE_KEY]: items });
  } else {
    localStorage.setItem(COMPARE_HISTORY_STORAGE_KEY, JSON.stringify(items));
  }
}

export async function saveCompareToHistory(
  session: CompareSessionState
): Promise<CompareSessionState[]> {
  const existing = await loadCompareHistory();
  const next = [session, ...existing.filter((item) => item.id !== session.id)].slice(0, 20);
  await writeCompareHistory(next);
  return next;
}

export async function deleteCompareHistoryItem(id: string): Promise<CompareSessionState[]> {
  const existing = await loadCompareHistory();
  const next = existing.filter((item) => item.id !== id);
  await writeCompareHistory(next);
  return next;
}

export async function clearCompareHistory(): Promise<void> {
  await writeCompareHistory([]);
}

export async function checkBackendHealth(baseUrl: string): Promise<BackendHealth> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 2500);
  try {
    const res = await fetch(`${baseUrl}/health`, { signal: controller.signal });
    if (!res.ok) return { online: false, geminiConfigured: false };
    const data = (await res.json()) as {
      status?: string;
      geminiConfigured?: boolean;
      serperConfigured?: boolean;
      fastModel?: string;
      fallbackModels?: string[];
    };
    return {
      online: data.status === 'ok',
      geminiConfigured: Boolean(data.geminiConfigured),
      serperConfigured: Boolean(data.serperConfigured),
      fastModel: data.fastModel,
      fallbackModels: data.fallbackModels,
    };
  } catch {
    return { online: false, geminiConfigured: false };
  } finally {
    window.clearTimeout(timer);
  }
}

export async function probeBackendGemini(baseUrl: string): Promise<BackendHealth> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 25000);
  try {
    const res = await fetch(`${baseUrl}/health?probe=true`, { signal: controller.signal });
    if (!res.ok) {
      return { online: false, geminiConfigured: false, liveOk: false, error: `HTTP ${res.status}` };
    }
    const data = (await res.json()) as {
      status?: string;
      geminiConfigured?: boolean;
      serperConfigured?: boolean;
      fastModel?: string;
      fallbackModels?: string[];
      liveOk?: boolean;
      activeModel?: string;
      latencyMs?: number;
      error?: string;
    };
    return {
      online: data.status === 'ok',
      geminiConfigured: Boolean(data.geminiConfigured),
      serperConfigured: Boolean(data.serperConfigured),
      fastModel: data.fastModel,
      fallbackModels: data.fallbackModels,
      liveOk: data.liveOk,
      activeModel: data.activeModel,
      latencyMs: data.latencyMs,
      error: data.error,
    };
  } catch (err) {
    return {
      online: false,
      geminiConfigured: false,
      liveOk: false,
      error: err instanceof Error ? err.message : 'Probe failed',
    };
  } finally {
    window.clearTimeout(timer);
  }
}

export interface ClarifyPlanResult {
  category: CompareCategory;
  normalizedGoal: string;
  questions: ClarifyingQuestion[];
  suggestedSites: SiteCandidate[];
  poweredBy: string;
  fallbackReason?: string;
}

export async function requestClarify(
  prompt: string,
  openTabTitles: string[],
  baseUrl: string
): Promise<ClarifyPlanResult> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 60000);
  try {
    const res = await fetch(`${baseUrl}/api/compare/clarify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, open_tab_titles: openTabTitles }),
      signal: controller.signal,
    });
    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const errBody = (await res.json()) as { detail?: string };
        if (errBody?.detail) detail = errBody.detail;
      } catch {
        // ignore JSON parse failure
      }
      throw new Error(detail);
    }
    const raw = (await res.json()) as {
      category: CompareCategory;
      normalized_goal: string;
      questions: ClarifyingQuestion[];
      suggested_sites: Array<{
        id: string;
        name: string;
        domain: string;
        url: string;
        reason: string;
        default_selected: boolean;
      }>;
      powered_by: string;
    };
    return {
      category: raw.category,
      normalizedGoal: raw.normalized_goal,
      questions: raw.questions,
      suggestedSites: raw.suggested_sites.map((s) => ({
        id: s.id,
        name: s.name,
        domain: s.domain,
        url: s.url,
        reason: s.reason,
        defaultSelected: s.default_selected,
      })),
      poweredBy: raw.powered_by || 'FastAPI + Gemini Flash',
    };
  } catch (err) {
    const reason =
      err instanceof Error && err.name === 'AbortError'
        ? 'Gemini clarify timed out after 60s — using local fallback.'
        : err instanceof Error
          ? `Backend fallback: ${err.message}`
          : 'Backend unreachable — using local fallback.';
    return { ...buildLocalClarifyPlan(prompt), fallbackReason: reason };
  } finally {
    window.clearTimeout(timer);
  }
}

export interface DiscoverPlanResult {
  normalizedGoal: string;
  products: SiteCandidate[];
  weights: DynamicWeights;
  maxBudget: number | null;
  searchProvider: string;
  poweredBy: string;
  fallbackReason?: string;
}

export async function requestDiscover(
  prompt: string,
  category: CompareCategory,
  answers: Record<string, string>,
  baseUrl: string
): Promise<DiscoverPlanResult> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 60000);
  try {
    const res = await fetch(`${baseUrl}/api/compare/discover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, category, answers }),
      signal: controller.signal,
    });
    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const errBody = (await res.json()) as { detail?: string };
        if (errBody?.detail) detail = errBody.detail;
      } catch {
        // ignore
      }
      throw new Error(detail);
    }
    const raw = (await res.json()) as {
      normalized_goal: string;
      products: Array<{
        id: string;
        name: string;
        brand?: string;
        reason: string;
        estimated_price?: number | null;
        currency?: string;
        domain: string;
        url: string;
        fallback_urls?: string[];
        default_selected: boolean;
      }>;
      weights: DynamicWeights;
      max_budget?: number | null;
      search_provider?: string;
      powered_by?: string;
    };
    return {
      normalizedGoal: raw.normalized_goal || prompt,
      products: raw.products.map((p) => ({
        id: p.id,
        name: p.name,
        brand: p.brand,
        reason: p.reason,
        estimatedPrice: p.estimated_price ?? null,
        currency: p.currency || 'INR',
        domain: p.domain,
        url: p.url,
        fallbackUrls: p.fallback_urls || [],
        defaultSelected: p.default_selected,
        kind: 'product',
      })),
      weights: raw.weights,
      maxBudget: raw.max_budget ?? null,
      searchProvider: raw.search_provider || 'Gemini Search Grounding',
      poweredBy: raw.powered_by || 'FastAPI + Gemini Flash',
    };
  } catch (err) {
    const fallbackReason =
      err instanceof Error && err.name === 'AbortError'
        ? 'Product discovery timed out — using site search fallback.'
        : err instanceof Error
          ? `Discovery fallback: ${err.message}`
          : 'Backend unreachable — using site search fallback.';
    const local = buildLocalClarifyPlan(prompt);
    return {
      normalizedGoal: local.normalizedGoal,
      products: local.suggestedSites.map((s) => ({ ...s, kind: 'site' as const })),
      weights: deriveLocalDynamicWeights(prompt, answers),
      maxBudget: null,
      searchProvider: 'Local Fallback',
      poweredBy: local.poweredBy,
      fallbackReason,
    };
  } finally {
    window.clearTimeout(timer);
  }
}

export interface AnalyzeResult {
  normalizedGoal: string;
  options: WhiteboardOption[];
  recommendation: RecommendedDecision;
  priorityUsed: ComparePriority;
  criteriaKeys: string[];
  dynamicWeights?: DynamicWeights;
  poweredBy: string;
  executionLayer: 'LAYER_A_STRUCTURED' | 'LAYER_C_DOM';
  fallbackReason?: string;
}

function findNumberSnippetInText(amount: number, text: string): string | null {
  if (!text || !Number.isFinite(amount) || amount <= 0) return null;
  const numRegex = /(?:₹|Rs\.?|INR|\$|USD|€|£)?\s*([\d,]+(?:\.\d{1,2})?)/gi;
  for (const match of text.matchAll(numRegex)) {
    const parsed = Number(match[1].replace(/,/g, ''));
    if (Number.isFinite(parsed) && Math.abs(parsed - amount) <= 1) {
      const idx = match.index ?? 0;
      const start = Math.max(0, idx - 22);
      const end = Math.min(text.length, idx + match[0].length + 28);
      return text.slice(start, end).replace(/\s+/g, ' ').trim().slice(0, 120);
    }
  }
  return null;
}

function verifyAiNumber(
  amount: number | null | undefined,
  ext: RawTabExtraction | undefined,
  existingSource: FieldSource | undefined,
  resolvedUrl: string
): FieldSource | undefined {
  if (amount === null || amount === undefined || !Number.isFinite(amount) || amount <= 0) {
    return existingSource;
  }

  if (existingSource) {
    const existingDigits = existingSource.snippet.match(/([\d,]+(?:\.\d{1,2})?)/);
    if (existingDigits) {
      const existingNum = Number(existingDigits[1].replace(/,/g, ''));
      if (Number.isFinite(existingNum) && Math.abs(existingNum - amount) <= 1) {
        return { ...existingSource, url: resolvedUrl || existingSource.url };
      }
    }
  }

  if (!ext) {
    return {
      url: resolvedUrl,
      selector: '',
      snippet: `${amount} (unverified AI estimate)`,
      method: 'ai-unverified',
    };
  }

  const combinedText = `${ext.visibleText || ''} ${ext.jsonLdSummary || ''}`;
  const snippet = findNumberSnippetInText(amount, combinedText);
  if (snippet) {
    return {
      url: resolvedUrl,
      selector: existingSource?.selector || '',
      snippet,
      method: 'ai-verified',
    };
  }

  if (ext.numericPrices.some((p) => Math.abs(p - amount) <= 1)) {
    return {
      url: resolvedUrl,
      selector: ext.priceSelector || '',
      snippet: `${ext.currency === 'USD' ? '$' : '₹'}${amount}`,
      method: 'ai-verified',
    };
  }

  return {
    url: resolvedUrl,
    selector: '',
    snippet: `${amount} (not found on page)`,
    method: 'ai-unverified',
  };
}

function findVerbatimSnippet(value: string, text: string): string | null {
  const cleanVal = (value || '').replace(/\s+/g, ' ').trim();
  if (!cleanVal || !text) return null;
  const textLower = text.toLowerCase();
  const valLower = cleanVal.toLowerCase();

  const sliceWindow = (idx: number, len: number): string => {
    const start = Math.max(0, idx - 20);
    const end = Math.min(text.length, idx + len + 45);
    return text.slice(start, end).replace(/\s+/g, ' ').trim().slice(0, 100);
  };

  const directIdx = textLower.indexOf(valLower);
  if (directIdx !== -1) {
    return sliceWindow(directIdx, cleanVal.length);
  }

  const stop = new Set(['with', 'from', 'that', 'this', 'have', 'only', 'year', 'years', 'days', 'hours']);
  const numUnitMatches = Array.from(
    cleanVal.matchAll(/\b\d+(?:\.\d+)?(?:\s*[a-z%]{1,8})?\b/gi)
  ).map((m) => m[0].toLowerCase());
  const wordTokens = valLower
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4 && !stop.has(w))
    .sort((a, b) => b.length - a.length);

  for (const probe of [...numUnitMatches, ...wordTokens]) {
    if (probe.length < 2) continue;
    const idx = textLower.indexOf(probe);
    if (idx !== -1) {
      return sliceWindow(idx, probe.length);
    }
  }
  return null;
}

function resolveVerifiedUrl(aiUrl: string, ext: RawTabExtraction | undefined): string {
  if (!ext) return aiUrl;
  const candidate = (aiUrl || '').trim();
  const listingUrls = (ext.listings || []).map((l) => l.url).filter(Boolean);
  if (candidate && (candidate === ext.productUrl || candidate === ext.url || listingUrls.includes(candidate))) {
    return candidate;
  }
  return ext.productUrl || ext.url || candidate;
}

export async function requestAnalyze(
  prompt: string,
  category: CompareCategory,
  answers: Record<string, string>,
  extractions: RawTabExtraction[],
  baseUrl: string,
  dynamicWeights?: DynamicWeights | null
): Promise<AnalyzeResult> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 60000);
  try {
    const payload = {
      prompt,
      category,
      answers,
      dynamic_weights: dynamicWeights ?? undefined,
      tabs: extractions.map((ext) => ({
        tab_id: ext.tabId,
        url: ext.url,
        domain: ext.domain,
        title: ext.title,
        json_ld_summary: ext.jsonLdSummary,
        visible_text: ext.visibleText,
        detected_prices: ext.detectedPrices,
        dark_patterns: ext.darkPatterns,
        quarantined_injections: ext.quarantinedInjections.length,
        price_selector: ext.priceSelector,
      })),
    };

    const res = await fetch(`${baseUrl}/api/compare/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const errBody = (await res.json()) as { detail?: string };
        if (errBody?.detail) detail = errBody.detail;
      } catch {
        // ignore JSON parse failure
      }
      throw new Error(detail);
    }

    const raw = (await res.json()) as {
      normalized_goal: string;
      powered_by: string;
      execution_layer: 'LAYER_A_STRUCTURED' | 'LAYER_C_DOM';
      priority_used?: ComparePriority;
      criteria_keys?: string[];
      options: Array<{
        id: string;
        tab_id: number | null;
        name: string;
        domain: string;
        url: string;
        category: CompareCategory;
        currency: string;
        base_price: number | null;
        billing_cycle: 'one_time' | 'monthly' | 'quarterly' | 'annual';
        setup_fee: number;
        addon_label: string | null;
        addon_cost: number;
        addon_recurring: boolean;
        addon_pre_ticked: boolean;
        late_or_shipping_fee: number;
        tax_percent: number;
        effective_monthly: number | null;
        total_cost: number | null;
        total_without_addons: number | null;
        savings_if_addons_removed: number;
        specs: Record<string, string | null>;
        rating: string | null;
        contract_or_policy: string | null;
        pros: string[];
        cons: string[];
        dark_patterns: RawTabExtraction['darkPatterns'];
        source_selector: string;
        badge: string;
        scores?: ScoreBreakdown;
        verdict_note?: string;
        dealbreaker_flags?: string[];
      }>;
      recommendation: {
        winner_id: string;
        runner_up_id: string | null;
        winner_name: string;
        headline: string;
        rationale: string[];
        savings_summary: string;
      };
    };

    const mappedOptions: WhiteboardOption[] = raw.options.map((o, idx) => {
      const ext =
        extractions.find((e) => o.tab_id !== null && e.tabId === o.tab_id) ||
        extractions.find((e) => e.url === o.url) ||
        extractions[idx];
      const resolvedUrl = resolveVerifiedUrl(o.url, ext);
      const extSources = ext?.sources || {};
      const sources: Partial<Record<SourcedField, FieldSource>> = { ...extSources };

      const basePriceSrc = verifyAiNumber(o.base_price, ext, extSources.basePrice, resolvedUrl);
      if (basePriceSrc) sources.basePrice = basePriceSrc;

      const setupSrc = verifyAiNumber(o.setup_fee, ext, extSources.setupFee, resolvedUrl);
      if (setupSrc) sources.setupFee = setupSrc;

      const shipSrc = verifyAiNumber(
        o.late_or_shipping_fee,
        ext,
        extSources.shippingFee,
        resolvedUrl
      );
      if (shipSrc) sources.shippingFee = shipSrc;

      const addonSrc = verifyAiNumber(o.addon_cost, ext, extSources.addon, resolvedUrl);
      if (addonSrc) sources.addon = addonSrc;

      const taxSrc = verifyAiNumber(o.tax_percent, ext, extSources.tax, resolvedUrl);
      if (taxSrc) sources.tax = taxSrc;

      const combinedText = `${ext?.visibleText || ''} ${ext?.jsonLdSummary || ''}`;

      let verifiedRating: string | null = ext?.rating ?? null;
      if (o.rating) {
        if (sources.rating) {
          verifiedRating = o.rating;
        } else if (ext) {
          const ratingSnippet =
            findNumberSnippetInText(parseFloat(o.rating), combinedText) ||
            findVerbatimSnippet(o.rating, combinedText);
          if (ratingSnippet) {
            sources.rating = {
              url: resolvedUrl,
              selector: '',
              snippet: ratingSnippet,
              method: 'ai-verified',
            };
            verifiedRating = o.rating;
          } else {
            verifiedRating = null;
          }
        }
      }

      let verifiedPolicy: string | null = ext?.contractOrPolicy ?? null;
      if (o.contract_or_policy) {
        if (sources.policy) {
          verifiedPolicy = o.contract_or_policy;
        } else if (ext) {
          const policySnippet = findVerbatimSnippet(o.contract_or_policy, combinedText);
          if (policySnippet) {
            sources.policy = {
              url: resolvedUrl,
              selector: '',
              snippet: policySnippet,
              method: 'ai-verified',
            };
            verifiedPolicy = o.contract_or_policy;
          } else {
            verifiedPolicy = null;
          }
        }
      }

      const verifiedSpecs: Record<string, string | null> = {};
      for (const [k, v] of Object.entries(o.specs || {})) {
        if (!v) continue;
        const specKey = `spec:${k}` as SourcedField;
        if (sources[specKey]) {
          verifiedSpecs[k] = v;
        } else if (ext) {
          const specSnippet = findVerbatimSnippet(v, combinedText);
          if (specSnippet) {
            sources[specKey] = {
              url: resolvedUrl,
              selector: '',
              snippet: specSnippet,
              method: 'ai-verified',
            };
            verifiedSpecs[k] = v;
          }
        }
      }
      if (ext?.specs) {
        for (const [k, v] of Object.entries(ext.specs)) {
          if (!v || k in verifiedSpecs) continue;
          const specKey = `spec:${k}` as SourcedField;
          if (sources[specKey]) {
            verifiedSpecs[k] = v;
          }
        }
      }

      const rawOpt: WhiteboardOption = {
        id: o.id,
        tabId: o.tab_id,
        name: o.name,
        domain: o.domain,
        url: resolvedUrl,
        productUrl: ext?.productUrl || resolvedUrl,
        scanStatus: ext?.scanStatus,
        category: o.category,
        currency: o.currency,
        basePrice: o.base_price,
        billingCycle: o.billing_cycle,
        setupFee: o.setup_fee,
        addonLabel: o.addon_label,
        addonCost: o.addon_cost,
        addonRecurring: o.addon_recurring,
        addonPreTicked: o.addon_pre_ticked,
        addonEnabled: o.addon_pre_ticked,
        lateOrShippingFee: o.late_or_shipping_fee,
        taxPercent: o.tax_percent,
        effectiveMonthly: o.effective_monthly,
        totalCost: o.total_cost,
        totalWithoutAddons: o.total_without_addons,
        savingsIfAddonsRemoved: o.savings_if_addons_removed,
        specs: verifiedSpecs,
        rating: verifiedRating,
        contractOrPolicy: verifiedPolicy,
        pros: o.pros,
        cons: o.cons,
        darkPatterns: o.dark_patterns,
        sourceSelector: o.source_selector,
        sources,
        badge: o.badge,
        scores: o.scores,
        verdictNote: o.verdict_note,
        dealbreakerFlags: o.dealbreaker_flags,
        specScore: o.scores?.specs,
        fitScore: o.scores?.fit,
        policyScore: o.scores?.trust,
      };
      return recalculateOptionCost(rawOpt, rawOpt.addonEnabled);
    });

    const priority = normalizePriority(raw.priority_used as string | undefined);
    const activeWeights = dynamicWeights ?? undefined;
    const ranked = computeRecommendedDecision(mappedOptions, answers, priority, activeWeights);

    return {
      normalizedGoal: raw.normalized_goal,
      poweredBy: raw.powered_by,
      executionLayer: raw.execution_layer || 'LAYER_C_DOM',
      priorityUsed: ranked.priorityUsed,
      criteriaKeys: raw.criteria_keys || [],
      dynamicWeights: activeWeights,
      options: ranked.options,
      recommendation: ranked.recommendation,
    };
  } catch (err) {
    const fallbackReason =
      err instanceof Error && err.name === 'AbortError'
        ? 'Gemini analysis timed out after 60s — using local fallback.'
        : err instanceof Error
          ? `Backend fallback: ${err.message}`
          : 'Backend unreachable — using local fallback.';
    const local = buildLocalOptionsFromExtractions(extractions, category, answers);
    const activeWeights = dynamicWeights ?? undefined;
    const reRanked = activeWeights
      ? computeRecommendedDecision(local.options, answers, local.priorityUsed, activeWeights)
      : null;
    return {
      normalizedGoal: prompt,
      options: reRanked ? reRanked.options : local.options,
      recommendation: reRanked ? reRanked.recommendation : local.recommendation,
      priorityUsed: reRanked ? reRanked.priorityUsed : local.priorityUsed,
      criteriaKeys: local.criteriaKeys,
      dynamicWeights: activeWeights,
      poweredBy: 'Local Deterministic Engine',
      executionLayer: extractions.some((e) => e.jsonLdSummary) ? 'LAYER_A_STRUCTURED' : 'LAYER_C_DOM',
      fallbackReason,
    };
  } finally {
    window.clearTimeout(timer);
  }
}
