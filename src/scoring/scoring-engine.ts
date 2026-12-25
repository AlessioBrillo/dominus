// SPDX-License-Identifier: AGPL-3.0-only
import type { KeywordProvider } from '../providers/keyword/keyword-provider.js';
import type { CompsProvider } from '../providers/comps/comps-provider.js';
import type {
  ScoreResult,
  ScoringInput,
  SignalStatusItem,
  SignalAvailability,
} from '../types/score.js';
import { buildValueRange } from './decision-contract.js';
import { computeIntrinsicScore } from './signals/intrinsic-signal.js';
import { computeCommercialScore } from './signals/commercial-signal.js';
import { computeMarketScore } from './signals/market-signal.js';
import { computeExpiryScore } from './signals/expiry-signal.js';
import { parseDomain } from '../utils/domain.js';
import { DEFAULT_WEIGHTS, DEFAULT_TLD_BONUS, type ScoringWeights } from './weights.js';
import type { ScoringConfig } from './scoring-config.js';
import { DEFAULT_SCORING_CONFIG } from './scoring-config.js';
import { resolveEffectiveWeights, computeEffectiveThresholds } from './weights-loader.js';
import type { MetricsCollector } from '../app/metrics-collector.js';
import { classifyEvidenceSource, qualityForProvenance } from '../providers/provenance.js';
import type { FxRateProvider } from '../providers/fx/ecb-fx-rate-provider.js';

/**
 * Turns provider provenance into a plain-language evidence class. A synthetic
 * fixture is never "measured", and a suggestion-count estimate is never
 * presented as a Keyword Planner measurement.
 */
function signalQuality(
  available: boolean,
  details: Record<string, unknown>,
  source: string | undefined,
  coverage: number | undefined,
): SignalStatusItem['quality'] {
  if (!available) return 'unavailable';
  const declared = details['provenance'];
  const provenance = typeof declared === 'string' ? declared : undefined;
  const quality = qualityForProvenance(provenance) ?? classifyEvidenceSource(source);
  if (quality === 'synthetic') return 'synthetic';
  if (quality === 'estimated') return 'estimated';
  if (source === 'google-suggest' || source === 'fallback') return 'estimated';
  if (coverage !== undefined && coverage < 1) return 'estimated';
  // Unknown provenance is not proof of measurement.
  if (source === undefined && provenance === undefined) return 'estimated';
  return 'measured';
}

function providerSource(details: Record<string, unknown>): string | undefined {
  const source = details['source'];
  return typeof source === 'string' ? source : undefined;
}

export class ScoringEngine {
  #weights: ScoringWeights;
  #tldBonuses: Record<string, number>;

  constructor(
    private readonly keywordProvider: KeywordProvider,
    private readonly compsProvider: CompsProvider,
    weights: ScoringWeights = DEFAULT_WEIGHTS,
    private readonly buyMaxAbsoluteCap: number = 0,
    private readonly scoringConfig: ScoringConfig = DEFAULT_SCORING_CONFIG,
    tldBonuses: Record<string, number> = DEFAULT_TLD_BONUS,
    private readonly metrics?: MetricsCollector,
    private readonly fxProvider?: FxRateProvider,
  ) {
    this.#weights = weights;
    this.#tldBonuses = tldBonuses;
  }

  /** Hot-reload: swap weights at runtime without restarting the engine. */
  updateWeights(weights: ScoringWeights): void {
    this.#weights = weights;
  }

  /** Hot-reload: swap TLD bonuses at runtime. */
  updateTldBonuses(bonuses: Record<string, number>): void {
    this.#tldBonuses = bonuses;
  }

  get currentWeights(): ScoringWeights {
    return this.#weights;
  }

  async score(input: ScoringInput, signal?: AbortSignal): Promise<ScoreResult> {
    // Always derive SLD and TLD from the authoritative domain parser.
    // The input fields are accepted for backward compatibility
    // but internal computation is the canonical path (principle:
    // one source of truth for domain parsing across all consumers).
    const parsed = parseDomain(input.domain);
    const sld = input.sld ?? parsed.sld;
    const tld = input.tld ?? parsed.tld;
    const inputWithSld: ScoringInput = { ...input, sld, tld };

    const intrinsic = computeIntrinsicScore(
      inputWithSld,
      this.#weights.intrinsic,
      this.scoringConfig.intrinsic,
      this.#tldBonuses,
    );
    const expiry = computeExpiryScore(
      inputWithSld,
      this.#weights.expiry,
      this.scoringConfig.expiry,
    );
    const [commercial, market] = await Promise.all([
      computeCommercialScore(
        inputWithSld,
        this.keywordProvider,
        this.#weights.commercial,
        this.scoringConfig.commercial,
        signal,
        this.metrics,
      ),
      computeMarketScore(
        inputWithSld,
        this.compsProvider,
        this.#weights.market,
        this.scoringConfig.market,
        signal,
        this.fxProvider,
      ),
    ]);

    const hasCommercialData = commercial.dataAvailable === true;
    const hasMarketData = market.details.comparables !== 0;
    const expiryHasData = expiry.dataAvailable === true;

    const availability: SignalAvailability = {
      intrinsic: true,
      commercial: hasCommercialData,
      market: hasMarketData,
      expiry: expiryHasData,
    };

    const effectiveWeights = resolveEffectiveWeights(availability, this.#weights);
    const { effectiveRecommendThreshold, effectiveConfidenceThreshold } =
      computeEffectiveThresholds(availability, this.#weights);

    // When the market signal has sparse data (few comparable sales), scale
    // its effective weight proportionally to data density and redistribute
    // the remainder to intrinsic (always available) so the recommendation
    // threshold remains achievable. A domain with 2 old sales gets ~10% of
    // the market weight; one with 50 recent sales gets the full weight.
    const rawMarketDensity = market.dataDensity;
    const marketDensity =
      typeof rawMarketDensity === 'number' && Number.isFinite(rawMarketDensity)
        ? rawMarketDensity
        : hasMarketData
          ? 1
          : 0;
    const densityAdjustedWeights = { ...effectiveWeights };
    if (hasMarketData && marketDensity < 1) {
      const marketScale = marketDensity;
      const surplus = densityAdjustedWeights.market * (1 - marketScale);
      densityAdjustedWeights.market *= marketScale;
      densityAdjustedWeights.intrinsic += surplus;
    }

    const weightedScore =
      intrinsic.score * densityAdjustedWeights.intrinsic +
      commercial.score * densityAdjustedWeights.commercial +
      market.score * densityAdjustedWeights.market +
      expiry.score * densityAdjustedWeights.expiry;

    const commercialSource = providerSource(commercial.details);
    const commercialCoverage =
      typeof commercial.details.coverage === 'number' ? commercial.details.coverage : undefined;
    const marketSource = providerSource(market.details);
    const commercialQuality = signalQuality(
      hasCommercialData,
      commercial.details,
      commercialSource,
      commercialCoverage,
    );
    const marketQuality = signalQuality(hasMarketData, market.details, marketSource, undefined);
    const expiryQuality = signalQuality(
      expiryHasData,
      expiry.details,
      providerSource(expiry.details),
      undefined,
    );
    const compsAreSynthetic = marketQuality === 'synthetic';

    const signalStatus: SignalStatusItem[] = [
      {
        name: 'intrinsic',
        available: true,
        // Derived from the name itself by a heuristic: it is never a
        // measurement of real market demand (ADR-0115).
        source: 'heuristic-domain',
        quality: 'estimated',
      },
      {
        name: 'commercial',
        available: hasCommercialData,
        ...(commercial.providerError ? { error: commercial.providerError } : {}),
        ...(commercial.pending ? { pending: true as const } : {}),
        ...(typeof commercial.details.coverage === 'number'
          ? { coverage: commercial.details.coverage }
          : {}),
        ...(commercialSource !== undefined ? { source: commercialSource } : {}),
        ...(typeof commercial.details.provenance === 'string'
          ? { provenance: commercial.details.provenance }
          : {}),
        quality: commercialQuality,
      },
      {
        name: 'market',
        available: hasMarketData,
        ...(market.providerError ? { error: market.providerError } : {}),
        ...(market.details['sourceUnavailable'] === true
          ? { unavailableReason: 'source-unavailable' as const }
          : {}),
        ...(hasMarketData ? { dataDensity: market.dataDensity } : {}),
        ...(marketSource !== undefined ? { source: marketSource } : {}),
        ...(typeof market.details.provenance === 'string'
          ? { provenance: market.details.provenance }
          : {}),
        quality: marketQuality,
      },
      {
        name: 'expiry',
        available: expiryHasData,
        ...(expiry.providerError ? { error: expiry.providerError } : {}),
        ...(providerSource(expiry.details) !== undefined
          ? { source: providerSource(expiry.details) }
          : {}),
        // Age/backlinks come from an operator CSV or the Wayback API, never
        // from an independent backlink index. `signalQuality` labels them
        // estimated unless a provider explicitly declares measured provenance.
        quality: expiryQuality,
      },
    ];

    const coveredWeight =
      DEFAULT_WEIGHTS.intrinsic +
      (hasCommercialData ? DEFAULT_WEIGHTS.commercial : 0) +
      (hasMarketData ? DEFAULT_WEIGHTS.market : 0) +
      (expiryHasData ? DEFAULT_WEIGHTS.expiry : 0);

    const {
      baseMarketValueEur,
      buyMaxRatio,
      listPriceMultiplier,
      confidenceBase,
      confidenceCap,
      intrinsicQualityInfluence,
    } = this.scoringConfig.constants;

    const minCovered = DEFAULT_WEIGHTS.intrinsic;
    const variableRange = 1 - minCovered;
    const extraCovered = Math.max(0, coveredWeight - minCovered);

    const signalConfidence =
      (extraCovered / variableRange) *
      (confidenceCap - confidenceBase) *
      (1 - intrinsicQualityInfluence);
    const qualityBoost =
      extraCovered > 0
        ? intrinsic.score * intrinsicQualityInfluence * (confidenceCap - confidenceBase)
        : 0;
    const confidence = Math.min(confidenceCap, confidenceBase + signalConfidence + qualityBoost);

    // The value scale is anchored to the market evidence when it exists:
    // a domain whose comparables trade at €50k must not be valued on the
    // same €500 base as one with no sales history. Without market data
    // the anchor stays at baseMarketValueEur (fail-conservative).
    // With sparse market data the anchor is modulated by dataDensity so
    // a single comparable sale cannot pull the valuation to its price level.
    // See ADR-0002 (conservatism) and ADR-0055.
    const valueAnchorEur = hasMarketData
      ? baseMarketValueEur +
        (Math.max(baseMarketValueEur, market.medianSalePrice) - baseMarketValueEur) *
          Math.min(1, marketDensity * 3)
      : baseMarketValueEur;
    const expectedValue = weightedScore * valueAnchorEur;

    const valueRange = buildValueRange(market.comparableEvidence.map((comp) => comp.priceEur));

    let buyMax = expectedValue * buyMaxRatio;
    if (input.renewalCost !== undefined) {
      buyMax = Math.max(0, buyMax - input.renewalCost * this.scoringConfig.constants.holdingYears);
    }
    // Absolute operator cap: 0 = no ceiling (value derives from evidence and
    // the buyMaxRatio). A fixed positive cap flattens every above-cap domain
    // to the same recommendation (see ADR-0055 for the rationale).
    let suggestedBuyMax =
      this.buyMaxAbsoluteCap > 0 ? Math.min(buyMax, this.buyMaxAbsoluteCap) : buyMax;
    if (valueRange.basis === 'comps') {
      // Never advise paying above the cheapest credible comparable sale.
      suggestedBuyMax = Math.min(suggestedBuyMax, valueRange.lowEur);
    }
    const suggestedListPrice = expectedValue * listPriceMultiplier;

    const aggressive = suggestedBuyMax;
    // Conservative bid is a confidence-weighted fraction of aggressive,
    // always strictly less than aggressive (confidence max is 0.8 < 1).
    const conservative = Math.round(aggressive * confidence * 100) / 100;

    // A buy recommendation is evidence-backed: without a real, comps-derived
    // range the engine may describe a name as attractive, but it must never
    // advise spending money on it (ADR-0002, ADR-0118).
    const hasEvidenceRange = valueRange.basis === 'comps' && !compsAreSynthetic;
    const recommended =
      hasEvidenceRange &&
      confidence >= effectiveConfidenceThreshold &&
      weightedScore >= effectiveRecommendThreshold;

    const missingEvidence: string[] = [];
    if (!hasCommercialData) missingEvidence.push('commercial demand (no measured source)');
    if (commercialQuality === 'synthetic' || commercialQuality === 'estimated') {
      missingEvidence.push('measured keyword volume and CPC');
    }
    if (valueRange.basis !== 'comps') missingEvidence.push('at least 3 comparable sales');
    if (compsAreSynthetic)
      missingEvidence.push('real comparable sales (current comps are synthetic)');
    if (!expiryHasData) missingEvidence.push('expiry history (age, backlinks, snapshots)');

    const rationale =
      valueRange.basis === 'comps'
        ? `Range from ${String(valueRange.compsCount)} comparable sales; buy ceiling stays below the low end.`
        : 'No sufficient comparable sales: a monetary range is not calculable, so no buy recommendation is supported by market evidence.';

    return {
      domain: input.domain,
      expectedValue: Math.round(expectedValue * 100) / 100,
      confidence: Math.round(confidence * 1000) / 1000,
      suggestedBuyMax: Math.round(suggestedBuyMax * 100) / 100,
      suggestedListPrice: Math.round(suggestedListPrice * 100) / 100,
      bidRange: {
        conservative: Math.round(conservative * 100) / 100,
        aggressive: Math.round(aggressive * 100) / 100,
      },
      weightedScore: Math.round(weightedScore * 1000) / 1000,
      breakdown: { intrinsic, commercial, market, expiry },
      recommended,
      scoredAt: new Date().toISOString(),
      signalStatus,
      effectiveWeights: {
        intrinsic: Math.round(densityAdjustedWeights.intrinsic * 100) / 100,
        commercial: Math.round(densityAdjustedWeights.commercial * 100) / 100,
        market: Math.round(densityAdjustedWeights.market * 100) / 100,
        expiry: Math.round(densityAdjustedWeights.expiry * 100) / 100,
      },
      effectiveRecommendThreshold: Math.round(effectiveRecommendThreshold * 100) / 100,
      effectiveConfidenceThreshold: Math.round(effectiveConfidenceThreshold * 100) / 100,
      valueRange,
      comps: market.comparableEvidence,
      missingEvidence,
      rationale,
    };
  }
}
