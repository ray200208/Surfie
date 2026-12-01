import type {
  CompareCategory,
  ComparePriority,
  DynamicWeights,
  FieldSource,
  RawTabExtraction,
  RecommendedDecision,
  ScoreBreakdown,
  ScoreTier,
  SourcedField,
  WhiteboardOption,
} from './compareTypes';

export interface CostBreakdownLine {
  key: SourcedField | 'total';
  label: string;
  amount: number | null;
  displayValue: string;
  source?: FieldSource;
  excluded?: boolean;
}

export function toTier(score: number): ScoreTier {
  if (score >= 70) return 'high';
  if (score >= 40) return 'med';
  return 'low';
}

export function tierLabel(tier: ScoreTier): string {
  return tier === 'high' ? 'High' : tier === 'med' ? 'Med' : 'Low';
}

export function normalizePriority(priority?: string): ComparePriority {
  if (priority === 'fewest_traps' || priority === 'best_rated') return 'best_rated';
  if (priority === 'best_specs' || priority === 'lowest_cost' || priority === 'balanced') {
    return priority;
  }
  return 'balanced';
}

export function formatMoney(amount: number | null, currency = 'INR'): string {
  if (amount === null || Number.isNaN(amount)) return 'Not stated';
  const symbol =
    currency === 'USD'
      ? '$'
      : currency === 'EUR'
        ? '€'
        : currency === 'GBP'
          ? '£'
          : '₹';
  return `${symbol}${Math.round(amount).toLocaleString(currency === 'INR' ? 'en-IN' : 'en-US')}`;
}

export function recalculateOptionCost(
  option: WhiteboardOption,
  includeAddons: boolean
): WhiteboardOption {
  if (option.basePrice === null) {
    return {
      ...option,
      addonEnabled: includeAddons,
      effectiveMonthly: null,
      totalCost: null,
      totalWithoutAddons: null,
      savingsIfAddonsRemoved: 0,
    };
  }

  const taxPct = option.sources?.tax?.method === 'ai-unverified' ? 0 : Math.max(0, option.taxPercent);
  const taxMultiplier = 1 + taxPct / 100;
  const setup = option.sources?.setupFee?.method === 'ai-unverified' ? 0 : Math.max(0, option.setupFee);
  const extraFee =
    option.sources?.shippingFee?.method === 'ai-unverified' ? 0 : Math.max(0, option.lateOrShippingFee);
  const addon = option.sources?.addon?.method === 'ai-unverified' ? 0 : Math.max(0, option.addonCost);

  if (option.category === 'service') {
    const annualBase =
      option.billingCycle === 'monthly'
        ? option.basePrice * 12
        : option.billingCycle === 'quarterly'
          ? option.basePrice * 4
          : option.basePrice;

    const annualAddon = option.addonRecurring ? addon * 12 : addon;
    const subtotalWith = annualBase + setup + extraFee + (includeAddons ? annualAddon : 0);
    const subtotalWithout = annualBase + setup + extraFee;
    const maxWithAddon = Math.round((annualBase + setup + extraFee + annualAddon) * taxMultiplier);

    const totalCost = Math.round(subtotalWith * taxMultiplier);
    const totalWithoutAddons = Math.round(subtotalWithout * taxMultiplier);
    const effectiveMonthly = Math.round(totalCost / 12);

    return {
      ...option,
      addonEnabled: includeAddons,
      totalCost,
      totalWithoutAddons,
      effectiveMonthly,
      savingsIfAddonsRemoved: Math.max(0, maxWithAddon - totalWithoutAddons),
    };
  }

  const subtotalWith = option.basePrice + setup + extraFee + (includeAddons ? addon : 0);
  const subtotalWithout = option.basePrice + setup + extraFee;
  const maxWithAddon = Math.round((option.basePrice + setup + extraFee + addon) * taxMultiplier);

  const totalCost = Math.round(subtotalWith * taxMultiplier);
  const totalWithoutAddons = Math.round(subtotalWithout * taxMultiplier);

  return {
    ...option,
    addonEnabled: includeAddons,
    totalCost,
    totalWithoutAddons,
    effectiveMonthly: null,
    savingsIfAddonsRemoved: Math.max(0, maxWithAddon - totalWithoutAddons),
  };
}

function parseBudget(answers: Record<string, string>): number | null {
  const joined = `${answers.budget || ''} ${Object.values(answers).join(' ')}`;
  const rangeMatch = joined.match(
    /(?:₹|rs\.?|inr|\$)?\s*(\d[\d,]*(?:\.\d+)?)\s*(k|lakh|lac|lakhs|lacs)?\s*(?:-|–|—|to)\s*(?:₹|rs\.?|inr|\$)?\s*(\d[\d,]*(?:\.\d+)?)\s*(k|lakh|lac|lakhs|lacs)?/i
  );
  const pick = (numStr: string, unit?: string) => {
    const val = Number(numStr.replace(/,/g, ''));
    if (!Number.isFinite(val) || val <= 0) return null;
    const u = (unit || '').toLowerCase();
    if (u === 'k') return val * 1000;
    if (u.startsWith('lac') || u.startsWith('lakh')) return val * 100000;
    return val;
  };
  if (rangeMatch) {
    const high = pick(rangeMatch[3], rangeMatch[4]);
    if (high) return high;
  }
  const match = joined.match(/(?:₹|rs\.?|inr|\$)?\s*(\d[\d,]*(?:\.\d+)?)\s*(k|lakh|lac|lakhs|lacs)?/i);
  if (!match) return null;
  const val = pick(match[1], match[2]);
  return val && val >= 100 ? val : null;
}

export function costBreakdownLines(option: WhiteboardOption): CostBreakdownLine[] {
  const cur = option.currency;
  const sources = option.sources || {};
  const lines: CostBreakdownLine[] = [
    {
      key: 'basePrice',
      label: `Base Price (${option.billingCycle.replace('_', ' ')})`,
      amount: option.basePrice,
      displayValue: formatMoney(option.basePrice, cur),
      source: sources.basePrice,
      excluded: option.basePrice !== null && sources.basePrice?.method === 'ai-unverified',
    },
    {
      key: 'setupFee',
      label: 'Setup / Installation Fee',
      amount: option.setupFee,
      displayValue: formatMoney(option.setupFee, cur),
      source: sources.setupFee,
      excluded: option.setupFee > 0 && sources.setupFee?.method === 'ai-unverified',
    },
    {
      key: 'shippingFee',
      label: 'Shipping / Convenience Fee',
      amount: option.lateOrShippingFee,
      displayValue: formatMoney(option.lateOrShippingFee, cur),
      source: sources.shippingFee,
      excluded: option.lateOrShippingFee > 0 && sources.shippingFee?.method === 'ai-unverified',
    },
    {
      key: 'addon',
      label: option.addonLabel ? `Optional Add-on (${option.addonLabel.slice(0, 26)})` : 'Optional Add-on',
      amount: option.addonEnabled ? option.addonCost : 0,
      displayValue: option.addonEnabled
        ? formatMoney(option.addonCost, cur)
        : `Excluded (${formatMoney(0, cur)})`,
      source: sources.addon,
      excluded: option.addonEnabled && option.addonCost > 0 && sources.addon?.method === 'ai-unverified',
    },
    {
      key: 'tax',
      label: 'Tax / GST',
      amount: option.taxPercent,
      displayValue: `${option.taxPercent}%`,
      source: sources.tax,
      excluded: option.taxPercent > 0 && sources.tax?.method === 'ai-unverified',
    },
  ];

  const parts: string[] = [];
  if (option.basePrice !== null) parts.push(`Base ${formatMoney(option.basePrice, cur)}`);
  if (option.setupFee > 0 && sources.setupFee?.method !== 'ai-unverified') {
    parts.push(`Setup ${formatMoney(option.setupFee, cur)}`);
  }
  if (option.lateOrShippingFee > 0 && sources.shippingFee?.method !== 'ai-unverified') {
    parts.push(`Shipping ${formatMoney(option.lateOrShippingFee, cur)}`);
  }
  if (option.addonEnabled && option.addonCost > 0 && sources.addon?.method !== 'ai-unverified') {
    parts.push(`Add-on ${formatMoney(option.addonCost, cur)}`);
  }
  if (option.taxPercent > 0 && sources.tax?.method !== 'ai-unverified') {
    parts.push(`Tax ${option.taxPercent}%`);
  }

  lines.push({
    key: 'total',
    label: 'Normalized True Total',
    amount: option.totalCost,
    displayValue: formatMoney(option.totalCost, cur),
    source: {
      url: option.productUrl || option.url,
      selector: '',
      snippet: parts.length ? `${parts.join(' + ')} = ${formatMoney(option.totalCost, cur)}` : 'No verified pricing',
      method: 'computed',
    },
  });

  return lines;
}

export interface ExtraCostItem {
  key: SourcedField;
  label: string;
  displayValue: string;
  source?: FieldSource;
  unverified?: boolean;
}

export function extraCostItems(option: WhiteboardOption): ExtraCostItem[] {
  const cur = option.currency;
  const sources = option.sources || {};
  const items: ExtraCostItem[] = [];

  if (option.setupFee > 0) {
    items.push({
      key: 'setupFee',
      label: 'Setup / Installation',
      displayValue: `+${formatMoney(option.setupFee, cur)}`,
      source: sources.setupFee,
      unverified: sources.setupFee?.method === 'ai-unverified',
    });
  }
  if (option.lateOrShippingFee > 0) {
    items.push({
      key: 'shippingFee',
      label: 'Shipping / Handling',
      displayValue: `+${formatMoney(option.lateOrShippingFee, cur)}`,
      source: sources.shippingFee,
      unverified: sources.shippingFee?.method === 'ai-unverified',
    });
  }
  if (option.addonCost > 0) {
    items.push({
      key: 'addon',
      label: option.addonLabel ? option.addonLabel.slice(0, 26) : 'Optional Add-on',
      displayValue: `+${formatMoney(option.addonCost, cur)}`,
      source: sources.addon,
      unverified: sources.addon?.method === 'ai-unverified',
    });
  }
  if (option.taxPercent > 0) {
    items.push({
      key: 'tax',
      label: 'Tax / GST',
      displayValue: `+${option.taxPercent}%`,
      source: sources.tax,
      unverified: sources.tax?.method === 'ai-unverified',
    });
  }

  return items;
}

const PRIORITY_WEIGHTS: Record<ComparePriority, [number, number, number, number]> = {
  balanced: [0.3, 0.3, 0.25, 0.15],
  best_specs: [0.15, 0.45, 0.3, 0.1],
  lowest_cost: [0.55, 0.15, 0.15, 0.15],
  best_rated: [0.2, 0.2, 0.15, 0.45],
};

function clampScore(value: number, low = 5, high = 100): number {
  return Math.max(low, Math.min(high, Math.round(value)));
}

function parseNumericRating(rating: string | null): number | null {
  if (!rating) return null;
  const match = String(rating).match(/(\d+(?:\.\d+)?)/);
  if (!match) return null;
  const val = Number(match[1]);
  if (!Number.isFinite(val) || val <= 0) return null;
  if (val <= 5) return (val / 5) * 100;
  if (val <= 10) return val * 10;
  if (val <= 100) return val;
  return null;
}

function extractNegativeTerms(answers: Record<string, string>): string[] {
  const sources = [answers.dealbreakers || '', Object.values(answers).join(' ')];
  const terms: string[] = [];
  const seen = new Set<string>();
  const stopWords = new Set(['and', 'or', 'for', 'with', 'the', 'a', 'an', 'that', 'which', 'because', 'my', 'is', 'are', 'it']);
  const pattern = /\b(?:no|avoid|without|not|don'?t\s+want|exclude)\s+([a-z0-9][a-z0-9\s-]{1,28})/gi;

  for (const src of sources) {
    if (!src) continue;
    for (const match of src.matchAll(pattern)) {
      let phrase = match[1].trim().toLowerCase();
      phrase = phrase.split(/[,.;/()]|\b(?:because|since|as|if|for)\b/)[0].trim();
      const words = phrase.split(/\s+/).filter((w) => !stopWords.has(w));
      if (!words.length) continue;
      const cleaned = words.slice(0, 3).join(' ');
      if (cleaned.length >= 3 && !seen.has(cleaned)) {
        seen.add(cleaned);
        terms.push(cleaned);
      }
    }
  }
  return terms;
}

function detectDealbreakers(opt: WhiteboardOption, answers: Record<string, string>): string[] {
  const existing = (opt.dealbreakerFlags ?? []).filter((f) => f.trim().length > 0);
  const terms = extractNegativeTerms(answers);
  if (!terms.length) return existing;

  const specsText = Object.entries(opt.specs || {})
    .filter(([, v]) => Boolean(v))
    .map(([k, v]) => `${k} ${v}`)
    .join(' ');
  const haystack = [opt.name, specsText, opt.pros.join(' '), opt.verdictNote || ''].join(' ').toLowerCase();

  const merged = [...existing];
  for (const term of terms) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\b${escaped}\\b`, 'i').test(haystack)) {
      if (!merged.some((f) => f.toLowerCase().includes(term))) {
        merged.push(`Conflicts with preference: avoid '${term}'`);
      }
    }
  }
  return merged;
}

function parsePriority(answers: Record<string, string>): ComparePriority {
  const joined = Object.values(answers).join(' ').toLowerCase();
  if (
    joined.includes('rating') ||
    joined.includes('rated') ||
    joined.includes('reviews') ||
    joined.includes('trap') ||
    joined.includes('hidden') ||
    joined.includes('safe')
  ) {
    return 'best_rated';
  }
  if (
    joined.includes('spec') ||
    joined.includes('quality') ||
    joined.includes('comfort') ||
    joined.includes('speed') ||
    joined.includes('feature')
  ) {
    return 'best_specs';
  }
  if (
    joined.includes('cheap') ||
    joined.includes('lowest') ||
    joined.includes('budget') ||
    joined.includes('cost') ||
    joined.includes('price')
  ) {
    return 'lowest_cost';
  }
  return 'balanced';
}

export function extractCriteriaKeys(options: WhiteboardOption[]): string[] {
  const keys: string[] = [];
  for (const opt of options) {
    for (const k of Object.keys(opt.specs || {})) {
      if (!keys.includes(k)) keys.push(k);
      if (keys.length >= 5) return keys;
    }
  }
  return keys;
}

export function deriveLocalDynamicWeights(
  prompt: string,
  answers: Record<string, string>
): DynamicWeights {
  const joined = `${prompt} ${Object.values(answers).join(' ')}`.toLowerCase();
  let v = 0.3;
  let s = 0.3;
  let f = 0.25;
  let t = 0.15;
  const reasons: string[] = [];

  if (/\b(cheap|budget|under|below|lowest|affordable|cost)\b/.test(joined)) {
    v += 0.2;
    reasons.push('budget/price cap');
  }
  if (/\b(spec|battery|ram|gpu|speed|ergonomic|lumbar|warranty|feature)\b/.test(joined)) {
    s += 0.18;
    reasons.push('spec requirements');
  }
  if (/\b(rating|rated|review|reliable|trusted|best)\b/.test(joined)) {
    t += 0.16;
    reasons.push('rating reliability');
  }
  if (/\b(comfort|coding|travel|gaming|avoid|without)\b|\bno\s+[a-z]/.test(joined)) {
    f += 0.16;
    reasons.push('use-case & constraints');
  }

  const sum = v + s + f + t;
  const rv = Number((v / sum).toFixed(3));
  const rs = Number((s / sum).toFixed(3));
  const rf = Number((f / sum).toFixed(3));
  const rt = Number(Math.max(0.05, 1 - rv - rs - rf).toFixed(3));
  return {
    value: rv,
    specs: rs,
    fit: rf,
    trust: rt,
    reason: `Tailored from prompt (${reasons.length ? reasons.join(', ') : 'balanced criteria'}).`,
  };
}

export function computeRecommendedDecision(
  options: WhiteboardOption[],
  answers: Record<string, string>,
  priorityOverride?: ComparePriority,
  dynamicWeights?: DynamicWeights
): { options: WhiteboardOption[]; recommendation: RecommendedDecision; priorityUsed: ComparePriority } {
  const priority = normalizePriority(priorityOverride ?? parsePriority(answers));
  const rankable = options.filter(
    (o) => o.scanStatus !== 'blocked_popup' && o.scanStatus !== 'error'
  );
  if (rankable.length === 0) {
    return {
      options: rankable,
      priorityUsed: priority,
      recommendation: {
        winnerId: '',
        runnerUpId: null,
        winnerName: 'No Options',
        headline: 'No comparable pages scanned yet',
        rationale: ['Run a guided comparison or select open browser tabs.'],
        savingsSummary: '₹0',
      },
    };
  }

  const maxBudget = parseBudget(answers);
  let weights: [number, number, number, number] =
    PRIORITY_WEIGHTS[priority] ?? PRIORITY_WEIGHTS.balanced;
  let dynamicReason = '';
  if (priority === 'balanced' && dynamicWeights) {
    const dv = Math.max(0.05, dynamicWeights.value || 0.3);
    const ds = Math.max(0.05, dynamicWeights.specs || 0.3);
    const df = Math.max(0.05, dynamicWeights.fit || 0.25);
    const dt = Math.max(0.05, dynamicWeights.trust || 0.15);
    const totalW = dv + ds + df + dt;
    weights = [dv / totalW, ds / totalW, df / totalW, dt / totalW];
    dynamicReason = (dynamicWeights.reason || '').trim();
  }
  const priced = rankable.filter((o) => o.totalCost !== null);
  const minCost = priced.length ? Math.min(...priced.map((o) => o.totalCost as number)) : 0;
  const maxCost = priced.length ? Math.max(...priced.map((o) => o.totalCost as number)) : minCost;
  const sortedCosts = [...priced].map((o) => o.totalCost as number).sort((a, b) => a - b);

  const scoredOptions = rankable.map((opt) => {
    const total = opt.totalCost;
    let valueRaw = 50;
    if (total !== null) {
      if (priced.length === 1 || maxCost === minCost) {
        valueRaw = 85;
      } else {
        const ratio = (total - minCost) / Math.max(1, maxCost - minCost);
        valueRaw = 95 - ratio * 50;
      }
      if (maxBudget !== null) {
        if (total <= maxBudget) {
          valueRaw += 5;
        } else {
          const overshoot = (total - maxBudget) / Math.max(1, maxBudget);
          valueRaw -= Math.min(35, overshoot * 60);
        }
      }
    }
    const valueScore = clampScore(valueRaw);

    const baseSpecScore = opt.specScore ?? opt.scores?.specs ?? 65;
    const ratingScore = parseNumericRating(opt.rating);
    const nonNullSpecs = Object.values(opt.specs || {}).filter(Boolean).length;
    let specsRaw = ratingScore !== null ? 0.6 * baseSpecScore + 0.4 * ratingScore : baseSpecScore;
    if (nonNullSpecs >= 3) specsRaw += 5;
    const specsScore = clampScore(specsRaw);

    const dealbreakerFlags = detectDealbreakers(opt, answers);
    const baseFitScore = opt.fitScore ?? opt.scores?.fit ?? 65;
    const fitScore = clampScore(baseFitScore - 25 * dealbreakerFlags.length);

    const basePolicyScore = opt.policyScore ?? opt.scores?.trust ?? 85;
    const amberCount = opt.darkPatterns.filter((d) => d.severity !== 'crimson').length;
    const crimsonCount = opt.darkPatterns.filter((d) => d.severity === 'crimson').length;
    const trapPenalty = amberCount * 8 + crimsonCount * 14;
    const reviewMatch = String(opt.rating || '').match(/\(([\d,]+)\s*reviews?\)/i);
    const reviewCount = reviewMatch ? Number(reviewMatch[1].replace(/,/g, '')) : 0;
    const reviewBonus = reviewCount > 0 ? Math.min(10, Math.pow(reviewCount, 0.25) * 2) : 0;
    const trustRaw =
      ratingScore !== null
        ? ratingScore * 0.85 + reviewBonus + 8 - trapPenalty
        : basePolicyScore * 0.55 + 10 - trapPenalty;
    const trustScore = clampScore(trustRaw);

    const [wVal, wSpec, wFit, wTrust] = weights;
    const overall = clampScore(
      valueScore * wVal + specsScore * wSpec + fitScore * wFit + trustScore * wTrust
    );

    const scores: ScoreBreakdown = {
      overall,
      value: valueScore,
      specs: specsScore,
      fit: fitScore,
      trust: trustScore,
    };

    const costRank = total !== null ? sortedCosts.indexOf(total) + 1 : 0;
    const rankDesc =
      total === null
        ? ''
        : priced.length > 1
          ? costRank === 1
            ? `, lowest of ${priced.length}`
            : `, #${costRank} cheapest of ${priced.length}`
          : '';
    const budgetDesc =
      total !== null && maxBudget !== null
        ? total <= maxBudget
          ? ' (under budget)'
          : ' (over budget)'
        : '';

    const specKeys = Object.entries(opt.specs || {}).filter(([, v]) => Boolean(v));
    const warrantyEntry = specKeys.find(([k]) => /warranty/i.test(k));
    const scoreReasons: Record<'value' | 'specs' | 'fit' | 'trust', string> = {
      value:
        opt.basePrice !== null
          ? `${formatMoney(opt.basePrice, opt.currency)} base${rankDesc}${budgetDesc}`
          : total !== null
            ? `${formatMoney(total, opt.currency)} base${rankDesc}${budgetDesc}`
            : 'Price not clearly stated on page',
      specs:
        nonNullSpecs > 0
          ? `${nonNullSpecs} spec${nonNullSpecs === 1 ? '' : 's'} verified${warrantyEntry ? ` (${warrantyEntry[1]})` : ''}`
          : 'Key specs not stated on page',
      fit:
        dealbreakerFlags.length > 0
          ? dealbreakerFlags[0]
          : opt.verdictNote?.trim()
            ? opt.verdictNote.trim().slice(0, 72)
            : 'Matches criteria with zero conflicts',
      trust: opt.rating
        ? `Rated ${opt.rating}${opt.darkPatterns.length ? `, ${opt.darkPatterns.length} warning(s)` : ', clean checkout'}`
        : opt.darkPatterns.length > 0
          ? `No rating shown, ${opt.darkPatterns.length} fee/policy warning(s)`
          : 'Rating not listed, no fee traps found',
    };

    return {
      ...opt,
      dealbreakerFlags,
      scores,
      scoreReasons,
    };
  });

  const sorted = [...scoredOptions].sort((a, b) => {
    const sa = a.scores!;
    const sb = b.scores!;
    if (sb.overall !== sa.overall) return sb.overall - sa.overall;
    if (sb.fit !== sa.fit) return sb.fit - sa.fit;
    if (sb.specs !== sa.specs) return sb.specs - sa.specs;
    const ca = a.totalCost ?? 1_000_000_000;
    const cb = b.totalCost ?? 1_000_000_000;
    return ca - cb;
  });

  const winner = sorted[0];
  const runnerUp = sorted[1] ?? null;

  const updatedOptions = scoredOptions.map((opt) => {
    let badge = 'Candidate';
    if (opt.id === winner.id) {
      badge = 'Recommended Winner';
    } else if ((opt.dealbreakerFlags?.length ?? 0) > 0) {
      badge = 'Preference Conflict';
    } else if (opt.darkPatterns.length > 0) {
      badge = 'Fee Trap';
    } else if (runnerUp && opt.id === runnerUp.id) {
      badge = 'Balanced Pick';
    }
    return { ...opt, badge };
  });

  const rationale: string[] = [
    dynamicReason || `Top overall match for ${priority.replace('_', ' ')} criteria.`,
  ];

  if (winner.verdictNote?.trim()) {
    rationale.push(winner.verdictNote.trim());
  } else {
    const specBits = Object.entries(winner.specs || {})
      .filter(([, v]) => Boolean(v))
      .slice(0, 2)
      .map(([k, v]) => `${k}: ${v}`);
    const highlight = [winner.rating ? `Rated ${winner.rating}` : null, ...specBits]
      .filter(Boolean)
      .join(' • ');
    if (highlight) rationale.push(`Standout profile: ${highlight}.`);
  }

  if (winner.dealbreakerFlags?.length) {
    rationale.push(`Note: ${winner.dealbreakerFlags[0]}.`);
  } else if (answers.dealbreakers?.trim()) {
    rationale.push('Matches your personal preferences & dealbreakers with zero conflicts.');
  }

  if (winner.basePrice !== null) {
    if (winner.totalCost === minCost) {
      rationale.push(`Lowest base price at ${formatMoney(winner.basePrice, winner.currency)}.`);
    } else {
      rationale.push(
        `Base price: ${formatMoney(winner.basePrice, winner.currency)} (ranked ahead on ${priority.replace('_', ' ')}).`
      );
    }
  } else {
    rationale.push('Selected on specs, fit & rating (exact price not stated on page).');
  }

  if (maxBudget !== null && winner.totalCost !== null) {
    rationale.push(
      winner.totalCost <= maxBudget
        ? `Stays inside your ${formatMoney(maxBudget, winner.currency)} budget cap.`
        : `Closest high-fit option to your ${formatMoney(maxBudget, winner.currency)} target budget.`
    );
  }

  if (winner.darkPatterns.length === 0) {
    rationale.push('Zero pre-ticked add-ons or hidden checkout traps detected.');
  } else {
    rationale.push(
      `Flagged ${winner.darkPatterns.length} fee/policy warning(s) — verify add-ons before checkout.`
    );
  }

  let savingsSummary = 'Best overall match';
  if (
    winner.totalCost !== null &&
    runnerUp?.totalCost !== null &&
    runnerUp &&
    (runnerUp.totalCost as number) > winner.totalCost
  ) {
    const diff = (runnerUp.totalCost as number) - winner.totalCost;
    savingsSummary = `Saves ${formatMoney(diff, winner.currency)} vs. ${runnerUp.name}`;
  } else if (winner.savingsIfAddonsRemoved > 0) {
    savingsSummary = `Save ${formatMoney(winner.savingsIfAddonsRemoved, winner.currency)} by unchecking add-ons`;
  }

  return {
    options: updatedOptions,
    priorityUsed: priority,
    recommendation: {
      winnerId: winner.id,
      runnerUpId: runnerUp?.id ?? null,
      winnerName: winner.name,
      headline: `Recommended: ${winner.name}`,
      rationale: rationale.slice(0, 5),
      savingsSummary,
    },
  };
}

export function buildLocalOptionsFromExtractions(
  extractions: RawTabExtraction[],
  category: CompareCategory,
  answers: Record<string, string>
): {
  options: WhiteboardOption[];
  recommendation: RecommendedDecision;
  priorityUsed: ComparePriority;
  criteriaKeys: string[];
} {
  const initial: WhiteboardOption[] = extractions.map((ext, idx) => {
    const basePrice = ext.numericPrices.length > 0 ? ext.numericPrices[0] : null;
    const rawOpt: WhiteboardOption = {
      id: `opt-${idx + 1}`,
      tabId: ext.tabId,
      name: ext.title.split('|')[0].split(' - ')[0].trim().slice(0, 44) || ext.domain,
      domain: ext.domain,
      url: ext.url,
      category,
      currency: ext.currency || 'INR',
      basePrice,
      billingCycle: ext.billingCycle,
      setupFee: ext.setupFee,
      addonLabel: ext.addonLabel,
      addonCost: ext.addonCost,
      addonRecurring: ext.billingCycle === 'monthly' && ext.addonCost > 0,
      addonPreTicked: ext.addonPreTicked,
      addonEnabled: ext.addonPreTicked,
      lateOrShippingFee: ext.lateOrShippingFee,
      taxPercent: ext.taxPercent,
      effectiveMonthly: null,
      totalCost: null,
      totalWithoutAddons: null,
      savingsIfAddonsRemoved: 0,
      specs: ext.specs,
      rating: ext.rating,
      contractOrPolicy: ext.contractOrPolicy,
      pros: [
        ext.rating ? `Rated ${ext.rating}` : `Live source from ${ext.domain}`,
        ext.darkPatterns.length === 0 ? 'Clean checkout signals' : 'Price anchor verified on page',
      ],
      cons:
        ext.darkPatterns.length > 0
          ? ext.darkPatterns.slice(0, 2).map((d) => d.label)
          : basePrice === null
            ? ['Exact numeric price not detected on page']
            : ['Verify final cart delivery/tax at checkout'],
      darkPatterns: ext.darkPatterns,
      sourceSelector: ext.priceSelector,
      badge: 'Candidate',
      productUrl: ext.productUrl,
      scanStatus: ext.scanStatus,
      sources: ext.sources,
      specScore: ext.rating ? 74 : 62,
      fitScore: 68,
      policyScore: ext.darkPatterns.length === 0 ? 88 : 65,
      verdictNote: ext.rating
        ? `Rated ${ext.rating} on ${ext.domain}`
        : `Extracted live from ${ext.domain}`,
    };

    return recalculateOptionCost(rawOpt, rawOpt.addonEnabled);
  });

  const decision = computeRecommendedDecision(initial, answers);
  return {
    ...decision,
    criteriaKeys: extractCriteriaKeys(decision.options),
  };
}
