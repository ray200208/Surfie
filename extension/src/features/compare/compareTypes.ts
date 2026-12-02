export type CompareCategory = 'product' | 'service' | 'travel' | 'general';

export type BillingCycle = 'one_time' | 'monthly' | 'quarterly' | 'annual';

export type ComparePriority = 'balanced' | 'best_specs' | 'lowest_cost' | 'best_rated';

export type ScoreTier = 'high' | 'med' | 'low';

export type CompareFlowStep = 'input' | 'clarify' | 'sites' | 'scanning' | 'whiteboard';

export type CompareEntryMode = 'ask' | 'tabs' | 'history';

export type SourcedField =
  | 'basePrice'
  | 'setupFee'
  | 'shippingFee'
  | 'tax'
  | 'addon'
  | 'rating'
  | 'policy'
  | 'name'
  | `spec:${string}`;

export interface FieldSource {
  url: string;
  selector: string;
  snippet: string;
  method: 'json-ld' | 'meta' | 'dom' | 'ai-verified' | 'ai-unverified' | 'computed';
}

export interface ProductListing {
  title: string;
  price: number;
  priceText: string;
  url: string;
  rating?: string;
}

export interface SkippedSite {
  domain: string;
  url: string;
  tabId: number | null;
  reason: string;
}

export interface ScoreBreakdown {
  overall: number;
  value: number;
  specs: number;
  fit: number;
  trust: number;
}

export interface ClarifyingQuestion {
  id: string;
  question: string;
  chips: string[];
  placeholder: string;
}

export interface DynamicWeights {
  value: number;
  specs: number;
  fit: number;
  trust: number;
  reason: string;
}

export interface SiteCandidate {
  id: string;
  name: string;
  domain: string;
  url: string;
  reason: string;
  defaultSelected: boolean;
  brand?: string;
  estimatedPrice?: number | null;
  currency?: string;
  fallbackUrls?: string[];
  kind?: 'product' | 'site';
}

export interface DarkPatternFlag {
  id: string;
  kind:
    | 'pre_ticked_addon'
    | 'pre_selected_radio'
    | 'hidden_fee'
    | 'auto_renew'
    | 'non_refundable'
    | 'fake_urgency'
    | 'confirmshaming'
    | 'emi_distortion'
    | 'roach_motel'
    | 'marketing_opt_in';
  label: string;
  severity: 'amber' | 'crimson';
  selector: string;
  detail: string;
}

export interface QuarantinedInjection {
  id: string;
  tabId: number | null;
  domain: string;
  selector: string;
  snippet: string;
  reason: string;
}

export interface RawTabExtraction {
  tabId: number | null;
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
  scanStatus: 'ok' | 'limited' | 'error' | 'blocked_popup' | 'search_only';
  scanNote?: string;
  productUrl?: string;
  listings?: ProductListing[];
  sources?: Partial<Record<SourcedField, FieldSource>>;
}

export interface WhiteboardOption {
  id: string;
  tabId: number | null;
  name: string;
  domain: string;
  url: string;
  category: CompareCategory;
  currency: string;
  basePrice: number | null;
  billingCycle: BillingCycle;
  setupFee: number;
  addonLabel: string | null;
  addonCost: number;
  addonRecurring: boolean;
  addonPreTicked: boolean;
  addonEnabled: boolean;
  lateOrShippingFee: number;
  taxPercent: number;
  effectiveMonthly: number | null;
  totalCost: number | null;
  totalWithoutAddons: number | null;
  savingsIfAddonsRemoved: number;
  specs: Record<string, string | null>;
  rating: string | null;
  contractOrPolicy: string | null;
  pros: string[];
  cons: string[];
  darkPatterns: DarkPatternFlag[];
  sourceSelector: string;
  badge: string;
  productUrl?: string;
  scanStatus?: RawTabExtraction['scanStatus'];
  sources?: Partial<Record<SourcedField, FieldSource>>;
  scores?: ScoreBreakdown;
  scoreReasons?: Record<'value' | 'specs' | 'fit' | 'trust', string>;
  verdictNote?: string;
  dealbreakerFlags?: string[];
  specScore?: number;
  fitScore?: number;
  policyScore?: number;
}

export interface RecommendedDecision {
  winnerId: string;
  runnerUpId: string | null;
  winnerName: string;
  headline: string;
  rationale: string[];
  savingsSummary: string;
}

export interface CompareSessionState {
  id: string;
  prompt: string;
  normalizedGoal: string;
  category: CompareCategory;
  answers: Record<string, string>;
  options: WhiteboardOption[];
  recommendation: RecommendedDecision;
  priority?: ComparePriority;
  dynamicWeights?: DynamicWeights;
  searchProvider?: string;
  criteriaKeys?: string[];
  quarantinedInjections: QuarantinedInjection[];
  skipped?: SkippedSite[];
  openedTabIds: number[];
  poweredBy: string;
  executionLayer: 'LAYER_A_STRUCTURED' | 'LAYER_C_DOM';
  updatedAt: string;
}

export interface BackendHealth {
  online: boolean;
  geminiConfigured: boolean;
  serperConfigured?: boolean;
  fastModel?: string;
  fallbackModels?: string[];
  liveOk?: boolean;
  activeModel?: string;
  latencyMs?: number;
  error?: string;
}
