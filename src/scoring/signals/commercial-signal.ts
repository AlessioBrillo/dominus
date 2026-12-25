// SPDX-License-Identifier: AGPL-3.0-only
import type { KeywordProvider } from '../../providers/keyword/keyword-provider.js';
import type { SignalOutput, ScoringInput } from '../../types/score.js';
import type { CommercialSignalConfig } from '../scoring-config.js';
import { DEFAULT_COMMERCIAL_CONFIG } from '../scoring-config.js';
import { getLogger } from '../../logger.js';
import type { MetricsCollector } from '../../app/metrics-collector.js';
import { classifyEvidenceSource, qualityForProvenance } from '../../providers/provenance.js';

const logger = getLogger();
let commercialSignalProviderWarned = false;

/** The free demand source answers four lookups a minute; a page does not wait for that. */
const DEMAND_WAIT_MS = 2_000;

/** `undefined` when time runs out. The lookup goes on and fills the cache. */
async function withinDemandWait<T>(lookup: Promise<T>): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), DEMAND_WAIT_MS);
  });
  try {
    return await Promise.race([lookup, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

export async function computeCommercialScore(
  input: ScoringInput,
  provider: KeywordProvider,
  weight: number,
  config: CommercialSignalConfig = DEFAULT_COMMERCIAL_CONFIG,
  signal?: AbortSignal,
  metrics?: MetricsCollector,
): Promise<SignalOutput> {
  // Engine always sets sld before calling signal functions;
  // non-null assertion is safe here (see ScoringEngine.score()).
  const sld = input.sld!;
  let metricsData: {
    monthlySearchVolume: number;
    cpc: number;
    covered?: boolean | undefined;
    source?: string | undefined;
    monthlySalesCount?: number | undefined;
    averageSalePriceEur?: number | undefined;
    maxSalePriceEur?: number | undefined;
    provenance?: string | undefined;
  };
  let providerError: string | undefined;
  let pending = false;

  try {
    const lookup = provider.getMetrics(sld, signal);
    const answer = input.waitForDemand === true ? await lookup : await withinDemandWait(lookup);
    pending = answer === undefined;
    metricsData = answer ?? { monthlySearchVolume: 0, cpc: 0, covered: false };
  } catch (err) {
    providerError = err instanceof Error ? err.message : String(err);
    metricsData = { monthlySearchVolume: 0, cpc: 0, covered: false };
  }

  // Coverage is about provenance, not magnitude: curated measurements are
  // full coverage, keyword-suggest estimates are partial, a missing answer
  // is none. It is carried into signalStatus so a redistributed weight is
  // visible to the reader instead of being inferred from a zero score.
  const declaredQuality =
    qualityForProvenance(metricsData.provenance) ?? classifyEvidenceSource(metricsData.source);
  const estimatedSource = declaredQuality === 'estimated' || declaredQuality === 'synthetic';
  const coverage =
    metricsData.covered === false || providerError !== undefined
      ? 0
      : estimatedSource
        ? 0.5
        : metricsData.monthlySearchVolume > 0 ||
            metricsData.cpc > 0 ||
            (metricsData.monthlySalesCount ?? 0) > 0
          ? 1
          : 0;

  // Warn once per process when the commercial signal has no measured data.
  // The weight is redistributed to intrinsic, so both the log and the
  // score's signalStatus now say that the number is weakly supported.
  if (
    !commercialSignalProviderWarned &&
    !pending &&
    metricsData.monthlySearchVolume === 0 &&
    metricsData.cpc === 0 &&
    (metricsData.monthlySalesCount ?? 0) === 0
  ) {
    commercialSignalProviderWarned = true;
    logger.warn(
      {
        provider: provider.constructor.name,
        keywordProvider: process.env.KEYWORD_PROVIDER ?? 'composite',
        coverage,
      },
      'Commercial signal: no measured demand - commercial weight will be redistributed to intrinsic. ' +
        'Provide a real Keyword Planner export in KEYWORD_DATA_PATH; otherwise the composite provider uses NameBio RetailStats.',
    );
  }

  const retailSales = metricsData.monthlySalesCount;
  const hasRetailData = retailSales !== undefined;
  const volumeScore = hasRetailData
    ? Math.min(1, retailSales / (config.maxRetailSalesCount ?? 300))
    : Math.min(1, metricsData.monthlySearchVolume / config.maxVolume);
  const cpcScore = hasRetailData
    ? Math.min(
        1,
        (metricsData.averageSalePriceEur ?? 0) / (config.maxAverageSalePriceEur ?? 10_000),
      )
    : Math.min(1, metricsData.cpc / config.maxCpc);

  const score = Math.min(1, Math.max(0, volumeScore * 0.6 + cpcScore * 0.4));
  const dataAvailable =
    metricsData.monthlySearchVolume > 0 || metricsData.cpc > 0 || (retailSales ?? 0) > 0;

  // Emit metric for commercial signal data availability (for observability)
  if (metrics !== undefined) {
    metrics.recordCommercialSignal?.({
      dataAvailable,
      provider: provider.constructor.name,
    });
  }

  // The basis is a claim about what was measured. Never call a synthetic
  // fixture or a suggestion-count estimate a Keyword Planner measurement.
  const signalBasis = hasRetailData
    ? 'retail-sales'
    : declaredQuality === 'synthetic'
      ? 'synthetic'
      : declaredQuality === 'estimated'
        ? 'estimated'
        : 'keyword-planner';

  const provenance =
    metricsData.provenance ??
    (declaredQuality === 'synthetic'
      ? 'synthetic'
      : declaredQuality === 'estimated'
        ? 'estimated'
        : metricsData.source !== undefined
          ? 'operator-file'
          : undefined);

  return {
    score,
    weight,
    dataAvailable,
    providerError,
    ...(pending ? { pending: true as const } : {}),
    details: {
      term: sld,
      monthlySearchVolume: metricsData.monthlySearchVolume,
      cpc: metricsData.cpc,
      coverage,
      ...(metricsData.source ? { source: metricsData.source } : {}),
      ...(provenance !== undefined ? { provenance } : {}),
      signalBasis,
      ...(retailSales !== undefined ? { monthlySalesCount: retailSales } : {}),
      ...(metricsData.averageSalePriceEur !== undefined
        ? { averageSalePriceEur: metricsData.averageSalePriceEur }
        : {}),
      ...(metricsData.maxSalePriceEur !== undefined
        ? { maxSalePriceEur: metricsData.maxSalePriceEur }
        : {}),
      volumeScore,
      cpcScore,
    },
  };
}
