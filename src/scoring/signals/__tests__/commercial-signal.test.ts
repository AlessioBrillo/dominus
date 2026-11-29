// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi, assert } from 'vitest';
import { computeCommercialScore } from '../commercial-signal.js';
import type { KeywordProvider } from '../../../providers/keyword/keyword-provider.js';

function mockProvider(volume: number, cpc: number): KeywordProvider {
  return {
    getMetrics: vi
      .fn()
      .mockResolvedValue({ term: 'test', monthlySearchVolume: volume, cpc, competition: 0 }),
  };
}

describe('CommercialSignal', () => {
  it('returns 0 when no keyword data', async () => {
    const result = await computeCommercialScore(
      { domain: 'nova.com', tld: '.com', sld: 'nova', isCloseout: false },
      mockProvider(0, 0),
      1,
    );
    expect(result.score).toBe(0);
  });

  it('high volume + high CPC scores close to 1', async () => {
    const result = await computeCommercialScore(
      { domain: 'loans.com', tld: '.com', sld: 'loans', isCloseout: false },
      mockProvider(1_000_000, 50),
      1,
    );
    expect(result.score).toBeGreaterThan(0.9);
  });

  it('uses canonical sld for multi-part TLDs', async () => {
    const provider = mockProvider(50000, 5);
    const result = await computeCommercialScore(
      { domain: 'nike.co.uk', tld: '.co.uk', sld: 'nike', isCloseout: false },
      provider,
      1,
    );
    assert(provider.getMetrics !== undefined);
    expect(provider.getMetrics).toHaveBeenCalledWith('nike', undefined);
    expect(result.score).toBeGreaterThan(0);
  });

  it('reports full coverage for curated measurements', async () => {
    const provider: KeywordProvider = {
      getMetrics: vi.fn().mockResolvedValue({
        term: 'saas',
        monthlySearchVolume: 10000,
        cpc: 5,
        competition: 0.3,
        covered: true,
        source: 'manual',
      }),
    };
    const result = await computeCommercialScore(
      { domain: 'saas.com', tld: '.com', sld: 'saas', isCloseout: false },
      provider,
      1,
    );
    expect(result.details.coverage).toBe(1);
    expect(result.details.source).toBe('manual');
  });

  it('reports partial coverage for an estimated fallback', async () => {
    const provider: KeywordProvider = {
      getMetrics: vi.fn().mockResolvedValue({
        term: 'unknown',
        monthlySearchVolume: 120,
        cpc: 1,
        competition: 0.2,
        source: 'fallback',
      }),
    };
    const result = await computeCommercialScore(
      { domain: 'unknown.com', tld: '.com', sld: 'unknown', isCloseout: false },
      provider,
      1,
    );
    expect(result.details.coverage).toBe(0.5);
    expect(result.details.source).toBe('fallback');
  });

  it('reports zero coverage when the provider has no data', async () => {
    const provider: KeywordProvider = {
      getMetrics: vi.fn().mockResolvedValue({
        term: 'none',
        monthlySearchVolume: 0,
        cpc: 0,
        competition: 0,
        covered: false,
      }),
    };
    const result = await computeCommercialScore(
      { domain: 'none.com', tld: '.com', sld: 'none', isCloseout: false },
      provider,
      1,
    );
    expect(result.details.coverage).toBe(0);
  });

  it('scores real retail-sales evidence without relabelling it as search volume', async () => {
    const provider: KeywordProvider = {
      getMetrics: vi.fn().mockResolvedValue({
        term: 'cloud',
        monthlySearchVolume: 0,
        cpc: 0,
        competition: 0.5,
        covered: true,
        source: 'namebio-retailstats',
        monthlySalesCount: 150,
        averageSalePriceEur: 5000,
        maxSalePriceEur: 42500,
      }),
    };
    const result = await computeCommercialScore(
      { domain: 'cloud-hosting.com', tld: '.com', sld: 'cloud-hosting', isCloseout: false },
      provider,
      1,
    );
    expect(result.dataAvailable).toBe(true);
    expect(result.details['signalBasis']).toBe('retail-sales');
    expect(result.details['monthlySalesCount']).toBe(150);
    expect(result.details['coverage']).toBe(1);
    expect(result.score).toBeGreaterThan(0);
  });

  it('score is clamped between 0 and 1', async () => {
    const result = await computeCommercialScore(
      { domain: 'example.com', tld: '.com', sld: 'example', isCloseout: false },
      mockProvider(5_000_000, 200),
      1,
    );
    expect(result.score).toBeLessThanOrEqual(1);
    expect(result.score).toBeGreaterThanOrEqual(0);
  });
});
