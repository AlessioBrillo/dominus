// SPDX-License-Identifier: AGPL-3.0-only
export interface ScoreResult {
  domain: string;
  /** Absent when the server stripped monetary figures for lack of comps. */
  expectedValue?: number;
  confidence: number;
  /** Absent when there are no comps or the trademark gate did not clear. */
  suggestedBuyMax?: number;
  /** Absent when the server stripped monetary figures for lack of comps. */
  suggestedListPrice?: number;
  bidRange?: {
    conservative: number;
    aggressive: number;
  };
  weightedScore: number;
  recommended: boolean;
  scoredAt: string;
  /** ADR-0115: which signals actually had data for this estimate. */
  signalStatus?: Array<{
    name: string;
    available: boolean;
    coverage?: number;
    dataDensity?: number;
    error?: string;
    /** The lookup is still queued: a later score will have it. */
    pending?: boolean;
    quality?: 'measured' | 'estimated' | 'synthetic' | 'unavailable';
    source?: string;
  }>;
  /** Evidence-backed range: derived from comparable sales, never a multiplier. */
  valueRange?: {
    basis: 'comps' | 'unavailable';
    compsCount: number;
    lowEur: number;
    likelyEur: number;
    highEur: number;
  };
  comps?: Array<{
    domain: string;
    priceEur: number;
    priceOriginal?: number;
    currency?: string;
    fxRate?: number;
    fxRateDate?: string;
    saleDate: string;
    venue: string;
    reasons: string[];
    source: string;
    attribution?: string;
    sourceUrl?: string;
  }>;
  missingEvidence?: string[];
  rationale?: string;
  breakdown: {
    intrinsic: { score: number; weight: number };
    commercial: { score: number; weight: number };
    market: { score: number; weight: number };
    expiry: { score: number; weight: number };
  };
}

export interface Candidate {
  id: number;
  domain: string;
  tld: string;
  source: string;
  status: string;
  pipelineRunId?: string;
  scoreResult?: ScoreResult | null;
  createdAt: string;
}

export interface PortfolioEntry {
  id: number;
  domain: string;
  tld: string;
  acquiredAt: string;
  renewalDate: string;
  acquisitionCost: number;
  renewalCost: number;
  /** ISO 4217 code the registrar billed in (default EUR). */
  renewalCurrency?: string;
  /** The renewal in euro; absent when no exchange rate is published. */
  renewalEur?: { eur: number; rate?: number; rateDate?: string };
  registrar: string;
  currentScore?: number;
  suggestedListPrice?: number;
  /** False when neither sales nor measured demand back the score. */
  hasMarketEvidence?: boolean;
  askingPriceEur?: number | null;
  /** The latest expiry the registry shows; may be ahead of `renewalDate`. */
  lastWhoisRenewalDate?: string;
  verdict: string;
  verdictReason?: string;
  /** What the person decided for this renewal; `verdict` is the engine's opinion. */
  decision?: string;
  decisionReason?: string;
  /** Set when the domain was dropped, sold or expired: archived, not monitored. */
  closedAt?: string;
  closedAs?: 'dropped' | 'sold' | 'expired';
  notes?: string;
}

export interface Outcome {
  id: number;
  domain: string;
  type: 'sold' | 'dropped' | 'expired' | 'renewed';
  occurredAt: string;
  salePriceEur?: number;
  listingPriceEur?: number;
  daysListed?: number;
  venue?: string;
  commissionPct?: number;
  notes?: string;
}

export interface PipelineRunDegradation {
  stageName: string;
  reason: 'timeout' | 'error' | 'trademark-source-unavailable';
  processedCount: number;
  expectedCount: number;
  message?: string;
}

export interface PipelineRunResultsSummary {
  candidatesEvaluated: number;
  recommended: number;
  trademarkBlocked: number;
  trademarkPending?: number;
  unscored: number;
  errors: number;
  degraded?: boolean;
  degradedReasons?: PipelineRunDegradation[];
}

export interface PipelineRun {
  runId: string;
  startedAt: string;
  finishedAt?: string;
  totalDurationMs?: number;
  stageSummary: Record<string, { passed: number; filtered: number; durationMs: number }>;
  resultsSummary: PipelineRunResultsSummary;
}

export interface Alert {
  id: number;
  domain: string;
  alertType: string;
  severity: string;
  message: string;
  acknowledgedAt?: string;
  createdAt: string;
}

export interface Bid {
  id?: number;
  domain: string;
  venue: string;
  bidAmountEur: number;
  maxBidEur?: number;
  status: string;
  wonPriceEur?: number;
  expectedValueAtBid?: number;
  confidenceAtBid?: number;
  suggestedBuyMaxAtBid?: number;
  trademarkClearAtBid?: boolean;
  bidPlacedAt: string;
  auctionEndsAt?: string;
  resolvedAt?: string;
  notes?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface ProviderStatus {
  name: string;
  configured: boolean;
  note: string;
}

export interface HealthResponse {
  status: string;
  uptime: number;
  version: string;
  timestamp: string;
}

export interface PnlSummary {
  totalInvestmentEur: number;
  totalReturnsEur: number;
  netPnlEur: number;
  roiPct: number;
  holdingCostsEur: number;
  /** Domains whose renewal has no exchange rate and is not in the totals. */
  unconvertedRenewals?: number;
  soldCount: number;
  totalCount: number;
}

export interface PnlPerDomain {
  domain: string;
  tld: string;
  acquisitionCostEur: number;
  renewalCostsPaidEur: number | null;
  totalCostEur: number;
  salePriceEur?: number;
  netPnlEur: number;
  holdingDays: number;
  verdict: string;
}

export interface PnlMonthlyTrend {
  period: string;
  investmentEur: number;
  returnsEur: number;
  netFlowEur: number;
}

export interface PnlReport {
  generatedAt: string;
  summary: PnlSummary;
  perDomain: PnlPerDomain[];
  monthlyTrend: PnlMonthlyTrend[];
}

export interface AccuracyMetrics {
  mape: number;
  medianApe: number;
  mae: number;
  rmse: number;
  bias: number;
  biasPct: number;
  sampleSize: number;
}

export interface ConfusionMatrix {
  truePositives: number;
  falsePositives: number;
  trueNegatives: number;
  falseNegatives: number;
  precision: number;
  recall: number;
  f1: number;
}

export interface CalibrationBucketStat {
  n: number;
  meanAbsError: number;
  meanRealised: number;
  meanPredicted: number;
}

export interface AccuracyReport {
  generatedAt: string;
  sampleSize: number;
  overall: AccuracyMetrics;
  confusionMatrix: ConfusionMatrix;
  calibration: Record<string, CalibrationBucketStat>;
  warnings: string[];
}

export type ListingStatus =
  'draft' | 'listed' | 'offer_received' | 'sold' | 'expired' | 'unlisted' | 'pending' | 'paused';

export type MarketplaceName = 'dan' | 'afternic' | 'sedo' | 'godaddy' | 'manual';

export interface Listing {
  id: number;
  domain: string;
  marketplace: MarketplaceName;
  listingUrl: string | null;
  priceEur: number;
  status: ListingStatus;
  scoringSnapshotJson: string | null;
  listedAt: string | null;
  expiresAt: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ListingOffer {
  id: number;
  listingId: number;
  amountEur: number;
  buyer: string;
  status: string;
  receivedAt: string;
  respondedAt: string | null;
  notes: string | null;
}
