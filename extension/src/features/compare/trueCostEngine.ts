import type {
  CompareCategory,
  ComparePriority,
  RawTabExtraction,
  RecommendedDecision,
  ScoreBreakdown,
  WhiteboardOption,
} from './compareTypes';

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

  const taxMultiplier = 1 + Math.max(0, option.taxPercent) / 100;
  const setup = Math.max(0, option.setupFee);
  const extraFee = Math.max(0, option.lateOrShippingFee);
  const addon = Math.max(0, option.addonCost);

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
  const joined = Object.values(answers).join(' ');
  const match = joined.match(/(?:₹|rs\.?|inr|\$)?\s*([\d,]{3,7})/i);
  if (!match) return null;
  const parsed = Number(match[1].replace(/,/g, ''));
  return Number.isFinite(parsed) ? parsed : null;
}

const PRIORITY_WEIGHTS: Record<ComparePriority, [number, number, number, number]> = {
  balanced: [0.3, 0.3, 0.25, 0.15],
  best_specs: [0.15, 0.45, 0.3, 0.1],
  lowest_cost: [0.55, 0.15, 0.15, 0.15],
  fewest_traps: [0.2, 0.2, 0.15, 0.45],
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
  if (joined.includes('trap') || joined.includes('hidden') || joined.includes('safe')) {
    return 'fewest_traps';
  }
  if (
    joined.includes('spec') ||
    joined.includes('quality') ||
    joined.includes('comfort') ||
    joined.includes('speed') ||
    joined.includes('feature') ||
    joined.includes('rating')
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

export function computeRecommendedDecision(
  options: WhiteboardOption[],
  answers: Record<string, string>,
  priorityOverride?: ComparePriority
): { options: WhiteboardOption[]; recommendation: RecommendedDecision; priorityUsed: ComparePriority } {
  const priority = priorityOverride ?? parsePriority(answers);
  if (options.length === 0) {
    return {
      options: [],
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
  const weights = PRIORITY_WEIGHTS[priority] ?? PRIORITY_WEIGHTS.balanced;
  const priced = options.filter((o) => o.totalCost !== null);
  const minCost = priced.length ? Math.min(...priced.map((o) => o.totalCost as number)) : 0;
  const maxCost = priced.length ? Math.max(...priced.map((o) => o.totalCost as number)) : minCost;

  const scoredOptions = options.map((opt) => {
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
    const trustScore = clampScore(basePolicyScore - amberCount * 18 - crimsonCount * 30);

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

    return {
      ...opt,
      dealbreakerFlags,
      scores,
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
  const winnerScores = winner.scores!;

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
    `Top overall match (${winnerScores.overall}/100) for ${priority.replace('_', ' ')} criteria.`,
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

  if (winner.totalCost !== null) {
    if (winner.totalCost === minCost) {
      rationale.push(`Lowest normalized true cost at ${formatMoney(winner.totalCost, winner.currency)}.`);
    } else {
      rationale.push(
        `Normalized true cost: ${formatMoney(winner.totalCost, winner.currency)} (beats cheaper low-fit/trap options on overall score).`
      );
    }
  } else {
    rationale.push('Selected on specs, fit & trust (exact price not stated on page).');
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

  let savingsSummary = `Match ${winnerScores.overall}/100`;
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
