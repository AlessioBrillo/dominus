// SPDX-License-Identifier: AGPL-3.0-only
export type SignalName = 'intrinsic' | 'commercial' | 'market' | 'expiry';

export const SIGNAL_NAMES: readonly SignalName[] = [
  'intrinsic',
  'commercial',
  'market',
  'expiry',
] as const;

export type SignalAvailability = Record<SignalName, boolean>;

export interface SignalStatusItem {
  name: string;
  available: boolean;
  error?: string | undefined;
  /** The lookup is still queued: a later score of the same name will have it. */
  pending?: true | undefined;
  /** 0-1 measure of signal data density (market only). */
  dataDensity?: number | undefined;
  /**
   * 0-1 measure of commercial data coverage: 1 for curated measurements,
   * 0.5 for an estimated fallback, 0 when nothing answered. Present only on
   * the commercial signal, so the redistribution of its weight is explicit
   * rather than silent.
   */
  coverage?: number | undefined;
  /**
   * What the evidence actually is. A synthetic demo fixture must never be
   * presented as a measured market signal (ADR-0115).
   */
  quality?: 'measured' | 'estimated' | 'synthetic' | 'unavailable' | undefined;
  /** Distinguishes a provider that failed from a source that had no data. */
  unavailableReason?: 'source-unavailable' | 'no-data' | undefined;
  /** Provider provenance, when the provider declares it. */
  source?: string | undefined;
  /**
   * Structured provenance ('synthetic', 'estimated', 'operator-file',
   * 'public-report' or 'measured'). Unlike `source`, this is a classification
   * the provider declares rather than a label a reader has to interpret.
   */
  provenance?: string | undefined;
}

export interface SignalOutput {
  score: number;
  weight: number;
  details: Record<string, unknown>;
  /**
   * When true, the signal was computed from real provider data.
   * When false, the signal fell back to default (zero) because
   * the provider was unavailable, returned no data, or the
   * input had no relevant data for this signal type.
   */
  dataAvailable?: boolean | undefined;
  /**
   * When set, the provider call failed and the signal was computed
   * with fallback values. The error message is captured for
   * observability but never blocks scoring.
   */
  providerError?: string | undefined;
  /** The provider had not answered when the caller stopped waiting. */
  pending?: true | undefined;
}

/**
 * A comparable sale as shown to the decision maker. Reasons explain why this
 * sale was considered similar; a reader must be able to reject one they
 * disagree with instead of trusting an anonymous median.
 */
export interface ComparableEvidence {
  domain: string;
  /** EUR value used in the range; converted from the native price when needed. */
  priceEur: number;
  /** Native sale price as reported by the source. */
  priceOriginal?: number | undefined;
  /** ISO 4217 code of `priceOriginal` (new receipts always carry it). */
  currency?: string | undefined;
  /** ECB reference rate: units of `currency` per 1 EUR, and its date. */
  fxRate?: number | undefined;
  fxRateDate?: string | undefined;
  saleDate: string;
  venue: string;
  reasons: string[];
  source: string;
  /** Attribution required by the source's terms, when applicable. */
  attribution?: string | undefined;
  /** Optional link to the public report the sale was read from. */
  sourceUrl?: string | undefined;
}

/**
 * The evidence-backed value range. It is derived from comparable sales, not
 * from multipliers on an expected value. With fewer than three comparables
 * the basis is 'unavailable' and the numbers are zero: the UI must say
 * "not calculable" rather than print a made-up figure.
 */
export interface ValueRange {
  basis: 'comps' | 'unavailable';
  compsCount: number;
  lowEur: number;
  likelyEur: number;
  highEur: number;
}

export interface ScoreBreakdown {
  intrinsic: SignalOutput;
  commercial: SignalOutput;
  market: SignalOutput;
  expiry: SignalOutput;
}

export interface EffectiveWeights {
  intrinsic: number;
  commercial: number;
  market: number;
  expiry: number;
}

export interface ScoreResult {
  candidateId?: number | undefined;
  domain: string;
  expectedValue: number;
  confidence: number;
  suggestedBuyMax: number;
  suggestedListPrice: number;
  /**
   * Bid range advises a conservative floor and an aggressive ceiling
   * for aftermarket negotiation. Both values are REALISTIC bids, not
   * aspirational — they derive from the evidence-anchored expectedValue
   * (ADR-0055) and are bounded only when the operator sets
   * BUY_MAX_ABSOLUTE_CAP > 0.
   *
   * - `conservative`: the price at which the deal is an unambiguous
   *   bargain (≈ buyMax at 50% confidence).
   * - `aggressive`: the maximum justifiable bid (≈ buyMax at full
   *   confidence).
   *
   * With an operator cap set, both are clamped to [0, buyMaxAbsoluteCap]:
   * when the cap is hit, aggressive equals the cap and conservative
   * trails proportionally to confidence/cap ratio.
   */
  bidRange: {
    conservative: number;
    aggressive: number;
  };
  /**
   * Weighted average of all four signal scores, clamped to [0, 1].
   * This is the engine's "raw" verdict before EUR scaling. The portfolio
   * layer projects it onto a 0-100 calibrated scale
   * (`currentScore = round(weightedScore * 100)`) so verdicts and the
   * drop threshold can talk the same units.
   */
  weightedScore: number;
  breakdown: ScoreBreakdown;
  recommended: boolean;
  scoredAt: string;
  signalStatus: SignalStatusItem[];
  /**
   * The actual weights used for the weightedScore computation.
   * When some signals lack data, weights from unavailable signals
   * are redistributed to available ones so the recommendation
   * threshold remains achievable even with partial data.
   * Always available in the breakdown for transparency.
   */
  effectiveWeights: EffectiveWeights;
  /**
   * The dynamically adjusted recommendation threshold based on
   * signal availability. Lower when data is sparse, equal to
   * WEIGHT_RECOMMEND_THRESHOLD when all signals are available.
   */
  effectiveRecommendThreshold: number;
  /**
   * The dynamically adjusted confidence threshold based on
   * signal availability.
   */
  effectiveConfidenceThreshold: number;
  /**
   * Evidence-backed value range (First Receipts). Optional for backward
   * compatibility with older persisted scores; the engine always populates
   * it for newly computed decisions.
   */
  valueRange?: ValueRange | undefined;
  /** The comparable sales behind valueRange, with human-readable reasons. */
  comps?: ComparableEvidence[] | undefined;
  /** Missing signals; empty when the decision is fully supported. */
  missingEvidence?: string[] | undefined;
  /** One-line explanation of why the verdict is buy or pass. */
  rationale?: string | undefined;
}

export interface ScoringInput {
  domain: string;
  /**
   * Top-level label including the leading dot (e.g. `.com`, `.co.uk`).
   * When absent, the scoring engine computes it internally via the
   * authoritative PSL-based domain parser. All internal callers
   * should omit this and let the engine derive both tld and sld
   * from `domain` — this guarantees consistency across all consumers.
   */
  tld?: string | undefined;
  /**
   * Canonical second-level label. When provided, the scoring engine
   * uses it directly. When absent (undefined), the engine computes it
   * internally via `parseDomain(domain).sld` — this is the preferred
   * path because it guarantees the SLD is always derived from the
   * authoritative domain parser (PSL-based).
   *
   * The field is kept for backward compatibility with any external
   * caller that pre-computes the SLD, but all internal callers
   * should omit it and let the engine derive it.
   */
  sld?: string | undefined;
  isCloseout: boolean;
  domainAge?: number | undefined;
  backlinks?: number | undefined;
  waybackSnapshots?: number | undefined;
  registrar?: string | undefined;
  /**
   * Annual renewal cost in EUR. When provided, the scoring engine
   * subtracts `renewalCost × holdingYears` from the raw buy-max
   * before applying the absolute cap. This prevents recommending
   * domains whose renewal costs erode the expected profit.
   * Default: no penalty (undefined).
   */
  renewalCost?: number | undefined;
  /**
   * Wait for the demand lookup however long its queue is. Only for background
   * work: a request that waits is a request that times out.
   */
  waitForDemand?: boolean | undefined;
}
