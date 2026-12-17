// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi } from 'vitest';
import { ScoringEngine } from '../scoring-engine.js';
import type { KeywordProvider } from '../../providers/keyword/keyword-provider.js';
import type { CompsProvider } from '../../providers/comps/comps-provider.js';

function makeProviders(
  volume = 0,
  cpc = 0,
  compPrices: number[] = [],
  saleDate?: string,
): {
  keyword: KeywordProvider;
  comps: CompsProvider;
} {
  const date = saleDate ?? '2024-01-01';
  return {
    keyword: {
      getMetrics: vi
        .fn()
        .mockResolvedValue({ term: 'test', monthlySearchVolume: volume, cpc, competition: 0 }),
    },
    comps: {
      getSales: vi.fn().mockResolvedValue(
        compPrices.map((p) => ({
          domain: 'comp.com',
          salePrice: p,
          saleDate: date,
          venue: 'namebio',
          currency: 'EUR',
        })),
      ),
    },
  };
}

describe('ScoringEngine', () => {
  it('suggestedBuyMax is always ≤ expectedValue × 0.5', async () => {
    const { keyword, comps } = makeProviders(50_000, 5, [2000, 3000]);
    const engine = new ScoringEngine(keyword, comps);
    const result = await engine.score({
      domain: 'nova.com',
      tld: '.com',
      sld: 'nova',
      isCloseout: false,
    });
    expect(result.suggestedBuyMax).toBeLessThanOrEqual(result.expectedValue * 0.5 + 0.01);
  });

  it('suggestedListPrice is greater than expectedValue', async () => {
    const { keyword, comps } = makeProviders(50_000, 5, [2000]);
    const engine = new ScoringEngine(keyword, comps);
    const result = await engine.score({
      domain: 'nova.com',
      tld: '.com',
      sld: 'nova',
      isCloseout: false,
    });
    expect(result.suggestedListPrice).toBeGreaterThan(result.expectedValue);
  });

  it('truly poor domain with no keyword or comps data is not recommended', async () => {
    const { keyword, comps } = makeProviders(0, 0, []);
    const engine = new ScoringEngine(keyword, comps);
    const result = await engine.score({
      domain: 'x-7-9-zzzzzzzzzz.com',
      tld: '.com',
      sld: 'x-7-9-zzzzzzzzzz',
      isCloseout: false,
    });
    // intrinsic score is near-zero (long, hyphens, digits, unpronounceable)
    // so even with full weight redistribution, weightedScore stays below threshold
    expect(result.weightedScore).toBeLessThan(0.2);
    expect(result.recommended).toBe(false);
  });

  it('confidence is between 0 and 1', async () => {
    const { keyword, comps } = makeProviders(100_000, 10, [5000]);
    const engine = new ScoringEngine(keyword, comps);
    const result = await engine.score({
      domain: 'saas.com',
      tld: '.com',
      sld: 'saas',
      isCloseout: false,
    });
    expect(result.confidence).toBeGreaterThanOrEqual(0);
    expect(result.confidence).toBeLessThanOrEqual(1);
  });

  it('intrinsic-only domain gets no quality boost (conservatism)', async () => {
    const { keyword, comps } = makeProviders(0, 0, []);
    const engine = new ScoringEngine(keyword, comps);
    const result = await engine.score({
      domain: 'example.com',
      tld: '.com',
      sld: 'example',
      isCloseout: false,
    });
    // With no external signal data, qualityBoost must be 0
    // Confidence must be exactly confidenceBase (0.2)
    expect(result.confidence).toBe(0.2);
  });

  it('expiry signal data increases confidence for closeout domains', async () => {
    const { keyword, comps } = makeProviders(0, 0, []);
    const engine = new ScoringEngine(keyword, comps);
    const withoutExpiry = await engine.score({
      domain: 'boring.com',
      tld: '.com',
      sld: 'boring',
      isCloseout: false,
    });
    const withExpiry = await engine.score({
      domain: 'boring.com',
      tld: '.com',
      sld: 'boring',
      isCloseout: true,
      domainAge: 15,
      backlinks: 500,
      waybackSnapshots: 200,
    });
    expect(withExpiry.confidence).toBeGreaterThan(withoutExpiry.confidence);
  });

  it('never recommends on intrinsic + expiry evidence without comparable sales', async () => {
    const { keyword, comps } = makeProviders(0, 0, []);
    const engine = new ScoringEngine(keyword, comps);
    const result = await engine.score({
      domain: 'aged.com',
      tld: '.com',
      sld: 'aged',
      isCloseout: true,
      domainAge: 15,
      backlinks: 500,
      waybackSnapshots: 200,
    });

    expect(result.weightedScore).toBeGreaterThanOrEqual(0.4);
    expect(result.effectiveWeights.commercial).toBe(0);
    expect(result.effectiveWeights.market).toBe(0);
    // A redistributed score can be high, but without a comps-backed range
    // there is no monetary evidence to justify spending money (ADR-0119).
    expect(result.valueRange!.basis).toBe('unavailable');
    expect(result.recommended).toBe(false);
    expect(result.missingEvidence).toContain('at least 3 comparable sales');
  });

  it('recommends a strong closeout once comparable sales back the range', async () => {
    const { keyword, comps } = makeProviders(50_000, 5, [1000, 2000, 3000, 4000]);
    const engine = new ScoringEngine(keyword, comps);
    const result = await engine.score({
      domain: 'aged.com',
      tld: '.com',
      sld: 'aged',
      isCloseout: true,
      domainAge: 15,
      backlinks: 500,
      waybackSnapshots: 200,
    });

    expect(result.valueRange!.basis).toBe('comps');
    expect(result.recommended).toBe(true);
    expect(result.suggestedBuyMax).toBeLessThanOrEqual(result.valueRange!.lowEur);
  });

  it('respects BUY_MAX_ABSOLUTE_CAP when expectedValue suggests a higher buy max', async () => {
    const { keyword, comps } = makeProviders(1_000_000, 50, [200_000]);
    const engine = new ScoringEngine(keyword, comps, undefined, 250);
    const result = await engine.score({
      domain: 'premium.ai',
      tld: '.ai',
      sld: 'premium',
      isCloseout: false,
    });
    expect(result.suggestedBuyMax).toBeLessThanOrEqual(250);
    expect(result.suggestedBuyMax).toBeGreaterThan(0);
  });

  it('BUY_MAX_ABSOLUTE_CAP of 0 leaves buy max evidence-derived (ADR-0055)', async () => {
    const { keyword, comps } = makeProviders(1_000_000, 50, [200_000]);
    const engine = new ScoringEngine(keyword, comps, undefined, 0);
    const result = await engine.score({
      domain: 'premium.ai',
      tld: '.ai',
      sld: 'premium',
      isCloseout: false,
    });
    expect(result.suggestedBuyMax).toBeGreaterThan(0);
    expect(result.suggestedBuyMax).toBeLessThanOrEqual(result.expectedValue * 0.5 + 0.01);
  });

  it('anchors expectedValue to the market median when market data exists (ADR-0055)', async () => {
    const { keyword, comps } = makeProviders(1_000_000, 50, [200_000]);
    const engine = new ScoringEngine(keyword, comps);
    const result = await engine.score({
      domain: 'premium.ai',
      tld: '.ai',
      sld: 'premium',
      isCloseout: false,
    });
    expect(result.expectedValue).toBeGreaterThan(500);
    expect(result.expectedValue).toBeLessThanOrEqual(200_000 + 0.01);
    expect(result.suggestedListPrice).toBeGreaterThan(result.expectedValue);
  });

  it('keeps the €500 base anchor when no market data exists (ADR-0055)', async () => {
    const { keyword, comps } = makeProviders(500_000, 25, []);
    const engine = new ScoringEngine(keyword, comps);
    const result = await engine.score({
      domain: 'strong-word.com',
      tld: '.com',
      sld: 'strongword',
      isCloseout: false,
    });
    expect(result.expectedValue).toBeLessThanOrEqual(500 + 0.01);
    expect(result.suggestedBuyMax).toBeLessThanOrEqual(250 + 0.01);
  });

  it('modulates market anchor by dataDensity — sparse sales do not pull anchor to median (ADR-0002)', async () => {
    // 2 old sales → low dataDensity (~0.1), median = 50,000
    // Before fix: anchor = 50,000 → expectedValue ~ 25,000
    // After fix: anchor ≈ 500 + (50,000 - 500) * 0.3 ≈ 15,350, but market weight is also ~10%
    // so expectedValue stays close to base
    const oldDate = '2020-01-01';
    const { keyword, comps } = makeProviders(100_000, 10, [50_000, 50_000], oldDate);
    const engine = new ScoringEngine(keyword, comps);
    const result = await engine.score({
      domain: 'sparse-sales.com',
      tld: '.com',
      sld: 'sparse-sales',
      isCloseout: false,
    });
    // With 2 old sales, dataDensity is low (~0.1) → anchorWeight = min(1, 0.1*3) = 0.3
    // anchor ≈ 500 + 49500 * 0.3 ≈ 15,350
    // market weight is scaled to ~10% (0.25 * 0.1 = 0.025)
    // weightedScore dominated by intrinsic + commercial
    // ExpectedValue must be well below the old median of 50,000
    expect(result.expectedValue).toBeLessThan(10_000);
    expect(result.signalStatus.find((s) => s.name === 'market')?.dataDensity).toBeLessThan(0.2);
  });

  it('exposes commercial coverage in signalStatus', async () => {
    const { keyword, comps } = makeProviders(10000, 5);
    const provider = keyword as { getMetrics: ReturnType<typeof vi.fn> };
    provider.getMetrics.mockResolvedValue({
      term: 'test',
      monthlySearchVolume: 10000,
      cpc: 5,
      competition: 0.2,
      source: 'fallback',
    });
    const engine = new ScoringEngine(keyword, comps);
    const result = await engine.score({
      domain: 'covered.com',
      tld: '.com',
      sld: 'covered',
      isCloseout: false,
    });
    expect(result.signalStatus.find((s) => s.name === 'commercial')?.coverage).toBe(0.5);
  });

  it('labels the heuristic intrinsic signal as estimated and the expiry signal by its provenance', async () => {
    const { keyword, comps } = makeProviders(10000, 5);
    const engine = new ScoringEngine(keyword, comps);
    const result = await engine.score({
      domain: 'labels.com',
      tld: '.com',
      sld: 'labels',
      isCloseout: false,
      domainAge: 8,
      backlinks: 40,
    });

    const intrinsic = result.signalStatus.find((s) => s.name === 'intrinsic');
    const expiry = result.signalStatus.find((s) => s.name === 'expiry');

    expect(intrinsic?.quality).toBe('estimated');
    expect(intrinsic?.source).toBe('heuristic-domain');
    expect(expiry?.available).toBe(true);
    expect(expiry?.quality).toBe('estimated');
  });

  it('distinguishes an unanswered comparable provider from an empty market', async () => {
    const { keyword, comps } = makeProviders(10000, 0);
    const compsProvider = comps as { lastError: string };
    compsProvider.lastError = 'provider timed out';
    const engine = new ScoringEngine(keyword, comps);
    const result = await engine.score({
      domain: 'failure.com',
      tld: '.com',
      sld: 'failure',
      isCloseout: false,
    });

    const market = result.signalStatus.find((s) => s.name === 'market');
    expect(market?.available).toBe(false);
    expect(market?.quality).toBe('unavailable');
    expect(market?.error).toContain('timed out');
    expect(market?.unavailableReason).toBe('source-unavailable');
  });

  it('applies full market anchor with dense recent sales (ADR-0055)', async () => {
    // 50 recent sales → dataDensity ≈ 1.0 → full anchor
    const recent = new Date();
    recent.setMonth(recent.getMonth() - 3);
    const prices = Array.from({ length: 50 }, () => 50_000);
    const { keyword, comps } = makeProviders(100_000, 10, prices, recent.toISOString());
    const engine = new ScoringEngine(keyword, comps);
    const result = await engine.score({
      domain: 'dense-sales.com',
      tld: '.com',
      sld: 'dense-sales',
      isCloseout: true,
      domainAge: 5,
    });
    // With full density, anchor = median = 50,000
    // expectedValue should be close to 50,000 * weightedScore (≈ 0.6-0.8)
    expect(result.expectedValue).toBeGreaterThan(20_000);
    expect(result.expectedValue).toBeLessThanOrEqual(50_000 + 0.01);
  });

  it('renewal cost penalty reduces suggestedBuyMax', async () => {
    const { keyword, comps } = makeProviders(50_000, 5, [2000, 3000]);
    const engine = new ScoringEngine(keyword, comps);
    const withoutRenewal = await engine.score({
      domain: 'nova.com',
      tld: '.com',
      sld: 'nova',
      isCloseout: false,
    });
    const withRenewal = await engine.score({
      domain: 'nova.com',
      tld: '.com',
      sld: 'nova',
      isCloseout: false,
      renewalCost: 12,
    });
    // Default holdingYears is 3, so renewalCost * 3 = 36 should be subtracted
    expect(withRenewal.suggestedBuyMax).toBeLessThan(withoutRenewal.suggestedBuyMax);
    expect(withRenewal.suggestedBuyMax).toBeLessThanOrEqual(
      withoutRenewal.suggestedBuyMax - 36 + 0.01,
    );
  });

  it('high renewal cost can reduce suggestedBuyMax to zero', async () => {
    const { keyword, comps } = makeProviders(50_000, 5, [2000, 3000]);
    const engine = new ScoringEngine(keyword, comps);
    const result = await engine.score({
      domain: 'nova.com',
      tld: '.com',
      sld: 'nova',
      isCloseout: false,
      renewalCost: 9999,
    });
    // Raw buyMax = expectedValue * 0.5 - 9999 * 3 < 0, so clamped to 0
    expect(result.suggestedBuyMax).toBe(0);
  });

  it('recommended is false when confidence is below threshold (no signals)', async () => {
    const { keyword, comps } = makeProviders(0, 0, []);
    const engine = new ScoringEngine(keyword, comps);
    const result = await engine.score({
      domain: 'x-7-9-zzzzzzzzzz.com',
      tld: '.com',
      sld: 'x-7-9-zzzzzzzzzz',
      isCloseout: false,
    });
    expect(result.confidence).toBeLessThan(0.3);
    expect(result.recommended).toBe(false);
  });

  it('returns structured ScoreBreakdown with all four signals', async () => {
    const { keyword, comps } = makeProviders();
    const engine = new ScoringEngine(keyword, comps);
    const result = await engine.score({
      domain: 'nova.com',
      tld: '.com',
      sld: 'nova',
      isCloseout: false,
    });
    expect(result.breakdown).toHaveProperty('intrinsic');
    expect(result.breakdown).toHaveProperty('commercial');
    expect(result.breakdown).toHaveProperty('market');
    expect(result.breakdown).toHaveProperty('expiry');
  });

  it('exposes a 0-1 weightedScore derived from effectiveWeights', async () => {
    const { keyword, comps } = makeProviders(50_000, 5, [2000, 3000]);
    const engine = new ScoringEngine(keyword, comps);
    const result = await engine.score({
      domain: 'nova.com',
      tld: '.com',
      sld: 'nova',
      isCloseout: false,
    });

    // weightedScore must equal the dot product of breakdown scores
    // and effectiveWeights (which include data-density adjustment).
    const { intrinsic, commercial, market, expiry } = result.breakdown;
    const ew = result.effectiveWeights;
    const expected =
      Math.round(
        (intrinsic.score * ew.intrinsic +
          commercial.score * ew.commercial +
          market.score * ew.market +
          expiry.score * ew.expiry) *
          1000,
      ) / 1000;

    expect(result.weightedScore).toBe(expected);
    expect(result.weightedScore).toBeGreaterThanOrEqual(0);
    expect(result.weightedScore).toBeLessThanOrEqual(1);
    // With only 2 sales, market weight is scaled down by dataDensity
    // and the surplus is redistributed to intrinsic.
    expect(ew.intrinsic).toBeGreaterThan(0.3);
    expect(ew.market).toBeLessThan(0.25);
    expect(ew.commercial).toBe(0.35);
    expect(ew.expiry).toBe(0.1);
    expect(ew.intrinsic + ew.commercial + ew.market + ew.expiry).toBeCloseTo(1, 5);
  });

  it('approaches confidenceBase when intrinsic quality is near zero', async () => {
    const { keyword, comps } = makeProviders(0, 0, []);
    const engine = new ScoringEngine(keyword, comps, {
      intrinsic: 1,
      commercial: 0,
      market: 0,
      expiry: 0,
    });
    const result = await engine.score({
      domain: '00000000000000000000.com',
      tld: '.com',
      sld: '00000000000000000000',
      isCloseout: false,
    });
    expect(result.confidence).toBeGreaterThanOrEqual(0.2);
    expect(result.confidence).toBeLessThan(0.25);
  });

  it('redistributes weights when only intrinsic data is available', async () => {
    const { keyword, comps } = makeProviders(0, 0, []);
    const engine = new ScoringEngine(keyword, comps);
    const result = await engine.score({
      domain: 'goodname.com',
      tld: '.com',
      sld: 'goodname',
      isCloseout: false,
    });
    expect(result.effectiveWeights.intrinsic).toBeGreaterThan(0.5);
    expect(result.effectiveWeights.commercial).toBe(0);
    expect(result.effectiveWeights.market).toBe(0);
    expect(result.effectiveWeights.expiry).toBe(0);
  });

  it('partially redistributes weights when expiry is also available', async () => {
    const { keyword, comps } = makeProviders(0, 0, []);
    const engine = new ScoringEngine(keyword, comps);
    const result = await engine.score({
      domain: 'aged-good.com',
      tld: '.com',
      sld: 'aged-good',
      isCloseout: true,
      domainAge: 10,
      backlinks: 200,
    });
    expect(result.effectiveWeights.intrinsic).toBeGreaterThan(0);
    expect(result.effectiveWeights.commercial).toBe(0);
    expect(result.effectiveWeights.market).toBe(0);
    expect(result.effectiveWeights.expiry).toBeGreaterThan(0);
    expect(
      Math.abs(result.effectiveWeights.intrinsic + result.effectiveWeights.expiry - 1),
    ).toBeLessThan(0.01);
  });

  it('uses default weights unchanged when all signals have data', async () => {
    // 50 recent sales triggers full dataDensity so market weight is not scaled down.
    const recent = new Date();
    recent.setMonth(recent.getMonth() - 3);
    const prices = Array.from({ length: 50 }, () => 5000);
    const { keyword, comps } = makeProviders(100_000, 10, prices, recent.toISOString());
    const engine = new ScoringEngine(keyword, comps);
    const result = await engine.score({
      domain: 'saas.com',
      tld: '.com',
      sld: 'saas',
      isCloseout: true,
      domainAge: 5,
    });
    expect(result.effectiveWeights.intrinsic).toBe(0.3);
    expect(result.effectiveWeights.commercial).toBe(0.35);
    expect(result.effectiveWeights.market).toBe(0.25);
    expect(result.effectiveWeights.expiry).toBe(0.1);
  });

  it('exposes effectiveRecommendThreshold lower than default when data is sparse', async () => {
    const { keyword, comps } = makeProviders(0, 0, []);
    const engine = new ScoringEngine(keyword, comps);
    const result = await engine.score({
      domain: 'sparse.com',
      tld: '.com',
      sld: 'sparse',
      isCloseout: false,
    });
    // Only intrinsic available with weight 0.3
    // effectiveRecommendThreshold = 0.20 + (0.40-0.20) * (0.30/0.70)
    // = 0.20 + 0.20 * 0.429 = 0.286
    expect(result.effectiveRecommendThreshold).toBeLessThan(0.4);
    expect(result.effectiveRecommendThreshold).toBeGreaterThan(0.2);
  });

  it('exposes effectiveConfidenceThreshold lower than default when data is sparse', async () => {
    const { keyword, comps } = makeProviders(0, 0, []);
    const engine = new ScoringEngine(keyword, comps);
    const result = await engine.score({
      domain: 'sparse.com',
      tld: '.com',
      sld: 'sparse',
      isCloseout: false,
    });
    expect(result.effectiveConfidenceThreshold).toBeLessThan(0.3);
    expect(result.effectiveConfidenceThreshold).toBeGreaterThan(0.15);
  });

  it('good intrinsic domain without external data is NOT recommended (conservatism)', async () => {
    const { keyword, comps } = makeProviders(0, 0, []);
    const engine = new ScoringEngine(keyword, comps);
    const result = await engine.score({
      domain: 'bright.com',
      tld: '.com',
      sld: 'bright',
      isCloseout: false,
    });
    // 'bright' has no hyphens/digits, length 6, good pronounceability
    // weightedScore passes effectiveRecommendThreshold via redistribution
    // BUT confidence stays at base (0.2) because no external signal has data,
    // and confidence (0.2) < effectiveConfidenceThreshold (~0.23)
    // Per ADR-0002 conservatism principle: no recommendation without evidence
    expect(result.weightedScore).toBeGreaterThan(0.3);
    expect(result.recommended).toBe(false);
    expect(result.breakdown.commercial.score).toBe(0);
    expect(result.breakdown.market.score).toBe(0);
    expect(result.confidence).toBe(0.2);
  });

  it('uses provided expiry data (domainAge, waybackSnapshots) in scoring input', async () => {
    const { keyword, comps } = makeProviders(100, 2, [1500]);
    const engine = new ScoringEngine(keyword, comps, undefined, 500);
    const result = await engine.score({
      domain: 'old-domain.com',
      tld: '.com',
      sld: 'old-domain',
      isCloseout: false,
      domainAge: 8.5,
      waybackSnapshots: 42,
    });
    expect(result.breakdown.expiry.score).toBeGreaterThan(0);
    expect((result.breakdown.expiry.details as Record<string, unknown>).domainAge).toBe(8.5);
  });

  it('gracefully handles missing expiry data — expiry signal degrades to zero', async () => {
    const { keyword, comps } = makeProviders(100, 2, [1500]);
    const engine = new ScoringEngine(keyword, comps, undefined, 500);
    const result = await engine.score({
      domain: 'no-expiry-data.com',
      tld: '.com',
      sld: 'no-expiry-data',
      isCloseout: false,
    });
    expect(result.recommended).toBeDefined();
    expect(result.breakdown.expiry.score).toBe(0);
  });

  it('confidence is invariant under weight overrides (ADR-0020 contract)', async () => {
    const { keyword, comps } = makeProviders(50_000, 5, [3000]);
    const domain = 'invariant-test.com';
    const sld = 'invariant-test';
    const input = {
      domain,
      tld: '.com',
      sld,
      isCloseout: true,
      domainAge: 5,
    };

    const engineDefault = new ScoringEngine(keyword, comps);
    const resultDefault = await engineDefault.score(input);

    const engineOverride = new ScoringEngine(keyword, comps, {
      intrinsic: 0.1,
      commercial: 0.5,
      market: 0.3,
      expiry: 0.1,
    });
    const resultOverride = await engineOverride.score(input);

    expect(resultOverride.confidence).toBe(resultDefault.confidence);
  });

  it('confidence uses DEFAULT_WEIGHTS coveredWeight, not overridden weights', async () => {
    const { keyword: kw1, comps: cp1 } = makeProviders(0, 0, []);
    const { keyword: kw2, comps: cp2 } = makeProviders(0, 0, []);

    const engineDefault = new ScoringEngine(kw1, cp1);
    const resultDefault = await engineDefault.score({
      domain: 'seven-letter.com',
      tld: '.com',
      sld: 'seven-letter',
      isCloseout: false,
    });

    const engineOverride = new ScoringEngine(kw2, cp2, {
      intrinsic: 0.5,
      commercial: 0.2,
      market: 0.2,
      expiry: 0.1,
    });
    const resultOverride = await engineOverride.score({
      domain: 'seven-letter.com',
      tld: '.com',
      sld: 'seven-letter',
      isCloseout: false,
    });

    expect(resultOverride.confidence).toBe(resultDefault.confidence);
  });

  it('labels a synthetic comparable fixture as synthetic, not measured', async () => {
    const { keyword, comps } = makeProviders(50_000, 5, [2000, 3000]);
    Object.defineProperty(comps, 'source', { value: 'synthetic-sample' });
    const engine = new ScoringEngine(keyword, comps);
    const result = await engine.score({
      domain: 'nova.com',
      tld: '.com',
      sld: 'nova',
      isCloseout: false,
    });
    expect(result.signalStatus.find((s) => s.name === 'market')?.quality).toBe('synthetic');
    expect(result.signalStatus.find((s) => s.name === 'market')?.source).toBe('synthetic-sample');
  });

  it('treats any declared synthetic tag as synthetic, not just the legacy filename', async () => {
    for (const source of ['demo', 'fixture', 'synthetic', 'examples/renamed.csv']) {
      const { keyword, comps } = makeProviders(50_000, 5, [2000, 3000]);
      Object.defineProperty(comps, 'source', { value: source });
      const result = await new ScoringEngine(keyword, comps).score({
        domain: 'nova.com',
        tld: '.com',
        sld: 'nova',
        isCloseout: false,
      });
      expect(result.signalStatus.find((s) => s.name === 'market')?.quality).toBe('synthetic');
    }
  });

  it('classifies a public report as estimated unless the operator declares measured', async () => {
    const scoreWith = async (
      provenance: string,
    ): Promise<Awaited<ReturnType<ScoringEngine['score']>>> => {
      const { keyword, comps } = makeProviders(50_000, 5, [2000, 3000]);
      Object.defineProperty(comps, 'source', { value: 'public-report' });
      Object.defineProperty(comps, 'provenance', { value: provenance });
      Object.defineProperty(comps, 'attribution', { value: 'Public daily sales report' });
      Object.defineProperty(comps, 'sourceUrl', { value: 'https://example.org/report' });
      return new ScoringEngine(keyword, comps).score({
        domain: 'nova.com',
        tld: '.com',
        sld: 'nova',
        isCloseout: false,
      });
    };

    const estimated = await scoreWith('public-report');
    const market = estimated.signalStatus.find((s) => s.name === 'market');
    expect(market?.quality).toBe('estimated');
    expect(market?.provenance).toBe('public-report');
    expect(estimated.breakdown.market.details['attribution']).toBe('Public daily sales report');
    expect(estimated.breakdown.market.details['sourceUrl']).toBe('https://example.org/report');

    const measured = await scoreWith('measured');
    expect(measured.signalStatus.find((s) => s.name === 'market')?.quality).toBe('measured');
  });

  it('labels Google-Suggest-derived commercial data as estimated', async () => {
    const { comps } = makeProviders(50_000, 5, [2000]);
    const keyword: KeywordProvider = {
      getMetrics: vi.fn().mockResolvedValue({
        term: 'nova',
        monthlySearchVolume: 1500,
        cpc: 2,
        competition: 0.4,
        source: 'google-suggest',
      }),
    };
    const engine = new ScoringEngine(keyword, comps);
    const result = await engine.score({
      domain: 'nova.com',
      tld: '.com',
      sld: 'nova',
      isCloseout: false,
    });
    expect(result.signalStatus.find((s) => s.name === 'commercial')?.quality).toBe('estimated');
  });
});
