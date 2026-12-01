// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest';
import { buildValueRange, formatDecisionText, hasMonetaryEvidence } from '../decision-contract.js';
import type { ScoreResult } from '../../types/score.js';

const BASE: ScoreResult = {
  domain: 'example.com',
  expectedValue: 376.92,
  confidence: 0.2,
  suggestedBuyMax: 188.46,
  suggestedListPrice: 942.31,
  bidRange: { conservative: 37.69, aggressive: 188.46 },
  weightedScore: 0.75,
  breakdown: {
    intrinsic: { score: 0.8, weight: 0.3, details: {} },
    commercial: { score: 0, weight: 0.35, details: {} },
    market: { score: 0, weight: 0.25, details: {} },
    expiry: { score: 0, weight: 0.1, details: {} },
  },
  recommended: false,
  scoredAt: '2026-01-01T00:00:00.000Z',
  signalStatus: [],
  effectiveWeights: { intrinsic: 0.3, commercial: 0.35, market: 0.25, expiry: 0.1 },
  effectiveRecommendThreshold: 0.4,
  effectiveConfidenceThreshold: 0.3,
  valueRange: { basis: 'comps', compsCount: 3, lowEur: 100, likelyEur: 200, highEur: 300 },
};

describe('decision contract', () => {
  it('does not invent a value range from fewer than three comparable sales', () => {
    const range = buildValueRange([1000, 9000]);

    expect(range.basis).toBe('unavailable');
    expect(range.compsCount).toBe(2);
    expect(range.likelyEur).toBe(0);
  });

  it('derives low, likely and high from the distribution of real comparables', () => {
    const range = buildValueRange([100, 200, 300, 400, 500, 600, 700, 800, 900, 1000]);

    expect(range.basis).toBe('comps');
    expect(range.lowEur).toBeLessThanOrEqual(range.likelyEur);
    expect(range.likelyEur).toBeLessThanOrEqual(range.highEur);
    expect(range.lowEur).toBe(190);
    expect(range.likelyEur).toBe(550);
    expect(range.highEur).toBe(910);
  });

  it('puts the verdict and the evidence before the heuristic estimate', () => {
    const text = formatDecisionText(BASE, { verdict: 'clear', sources: ['USPTO'] });
    const verdictAt = text.indexOf('Verdict:');
    const estimateAt = text.indexOf('Expected value:');

    expect(verdictAt).toBeGreaterThanOrEqual(0);
    expect(estimateAt).toBeGreaterThan(verdictAt);
    expect(text).toContain('Range:');
    expect(text).toContain('Rationale:');
  });

  it('prints the source and attribution of each comparable sale', () => {
    const withComps: ScoreResult = {
      ...BASE,
      valueRange: { basis: 'comps', compsCount: 3, lowEur: 100, likelyEur: 200, highEur: 300 },
      comps: [
        {
          domain: 'cloud.com',
          priceEur: 200,
          saleDate: '2026-01-10',
          venue: 'Dan',
          reasons: ['Same .com extension'],
          source: 'public-reports',
          attribution: 'Public daily sales report',
          sourceUrl: 'https://example.org/report',
        },
      ],
      signalStatus: [{ name: 'market', available: true, quality: 'synthetic' }],
    };

    const text = formatDecisionText(withComps, { verdict: 'clear', sources: ['USPTO'] });

    expect(text).toContain('provider: public-reports');
    expect(text).toContain('attribution: Public daily sales report');
    expect(text).toContain('market=synthetic');
  });

  it('never recommends a domain whose trademark source did not answer', () => {
    const promising: ScoreResult = { ...BASE, recommended: true, valueRange: buildValueRange([]) };

    const text = formatDecisionText(promising, { verdict: 'unverified', sources: [] });

    expect(text).toContain('PASS (TM unverified)');
    expect(text).not.toContain('BUY (TM unverified)');
  });

  it('requires a comps-backed range of at least three sales before showing money', () => {
    expect(hasMonetaryEvidence(BASE)).toBe(true);
    expect(hasMonetaryEvidence({ ...BASE, valueRange: undefined })).toBe(false);
    expect(
      hasMonetaryEvidence({
        ...BASE,
        valueRange: { basis: 'unavailable', compsCount: 2, lowEur: 0, likelyEur: 0, highEur: 0 },
      }),
    ).toBe(false);
    expect(
      hasMonetaryEvidence({
        ...BASE,
        valueRange: { basis: 'comps', compsCount: 2, lowEur: 10, likelyEur: 20, highEur: 30 },
      }),
    ).toBe(false);
  });

  it('replaces all monetary lines with the not-calculable line when evidence is missing', () => {
    const noEvidence: ScoreResult = { ...BASE, valueRange: buildValueRange([]) };

    const text = formatDecisionText(noEvidence, { verdict: 'clear', sources: ['USPTO'] });

    expect(text).toContain('  monetary figures: not calculable (no comparable-sales range)');
    expect(text).not.toContain('Expected value:');
    expect(text).not.toContain('Suggested buy max:');
    expect(text).not.toContain('List price:');
    expect(text).not.toContain('€376.92');
  });

  it('never presents a partial trademark verdict as clear', () => {
    const promising: ScoreResult = { ...BASE, recommended: true };

    const text = formatDecisionText(promising, {
      verdict: 'clear',
      sources: ['USPTO'],
      partial: true,
    });

    expect(text).toContain('    (partial - US/EU coverage only; not clear, buy not authorized)');
    expect(text).toContain('PASS (TM not-clear (partial))');
    expect(text).not.toContain('BUY (TM clear)');
    expect(text).not.toContain('Verdict:   clear');
  });
});
