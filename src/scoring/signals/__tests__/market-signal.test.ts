// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi, assert } from 'vitest';
import { computeMarketScore } from '../market-signal.js';
import type { CompsProvider } from '../../../providers/comps/comps-provider.js';

function mockComps(prices: number[]): CompsProvider {
  return {
    getSales: vi.fn().mockResolvedValue(
      prices.map((p, i) => ({
        domain: `comparable${i}.com`,
        salePrice: p,
        saleDate: '2024-01-01',
        venue: 'namebio',
        currency: 'EUR',
      })),
    ),
  };
}

describe('MarketSignal', () => {
  it('returns 0 score when no comparables', async () => {
    const result = await computeMarketScore(
      { domain: 'nova.com', tld: '.com', sld: 'nova', isCloseout: false },
      mockComps([]),
      1,
    );
    expect(result.score).toBe(0);
    expect(result.medianSalePrice).toBe(0);
  });

  it('high comparable prices produce high score', async () => {
    const result = await computeMarketScore(
      { domain: 'loans.com', tld: '.com', sld: 'loans', isCloseout: false },
      mockComps([8000, 9000, 10000]),
      1,
    );
    expect(result.score).toBeGreaterThan(0.7);
  });

  it('uses canonical sld for multi-part TLDs', async () => {
    const provider = mockComps([1500, 2000]);
    const result = await computeMarketScore(
      { domain: 'nike.co.uk', tld: '.co.uk', sld: 'nike', isCloseout: false },
      provider,
      1,
    );
    assert(provider.getSales !== undefined);
    expect(provider.getSales).toHaveBeenCalledWith('nike', undefined);
    expect(result.score).toBeGreaterThan(0);
  });

  it('median is correctly computed for even list', async () => {
    const result = await computeMarketScore(
      { domain: 'test.com', tld: '.com', sld: 'test', isCloseout: false },
      mockComps([1000, 2000]),
      1,
    );
    expect(result.medianSalePrice).toBe(1500);
  });

  it('median is correct for odd list', async () => {
    const result = await computeMarketScore(
      { domain: 'test.com', tld: '.com', sld: 'test', isCloseout: false },
      mockComps([1000, 2000, 3000]),
      1,
    );
    expect(result.medianSalePrice).toBe(2000);
  });

  it('score is capped at 1 for very high comps', async () => {
    const result = await computeMarketScore(
      { domain: 'premium.com', tld: '.com', sld: 'premium', isCloseout: false },
      mockComps([50000]),
      1,
    );
    expect(result.score).toBe(1);
  });

  it('low-priced comparables produce low score', async () => {
    const result = await computeMarketScore(
      { domain: 'cheap.com', tld: '.com', sld: 'cheap', isCloseout: false },
      mockComps([600]),
      1,
    );
    expect(result.score).toBeLessThanOrEqual(0.5);
  });

  it('recencyFactor uses date-sorted sales, not price-sorted', async () => {
    const recentDate = new Date();
    recentDate.setFullYear(recentDate.getFullYear() - 1);
    const oldDate = new Date(0).toISOString();

    const recentResult = await computeMarketScore(
      { domain: 'recent.com', tld: '.com', sld: 'recent', isCloseout: false },
      {
        getSales: vi.fn().mockResolvedValue([
          {
            domain: 'a.com',
            salePrice: 2000,
            saleDate: recentDate.toISOString().split('T')[0]!,
            venue: 'namebio',
            currency: 'EUR',
          },
          {
            domain: 'b.com',
            salePrice: 2000,
            saleDate: recentDate.toISOString().split('T')[0]!,
            venue: 'namebio',
            currency: 'EUR',
          },
        ]),
      },
      1,
    );

    const oldResult = await computeMarketScore(
      { domain: 'old.com', tld: '.com', sld: 'old', isCloseout: false },
      {
        getSales: vi.fn().mockResolvedValue([
          {
            domain: 'a.com',
            salePrice: 2000,
            saleDate: oldDate,
            venue: 'namebio',
            currency: 'EUR',
          },
          {
            domain: 'b.com',
            salePrice: 2000,
            saleDate: oldDate,
            venue: 'namebio',
            currency: 'EUR',
          },
        ]),
      },
      1,
    );

    expect(recentResult.dataDensity).toBeGreaterThan(oldResult.dataDensity);
  });

  describe('currency conversion (ADR-0123)', () => {
    const input = { domain: 'cloud.com', tld: '.com', sld: 'cloud', isCloseout: false };

    function usdProvider(sales: Array<Record<string, unknown>>): CompsProvider {
      return {
        getSales: vi.fn().mockResolvedValue(sales),
        source: 'namebio',
      } as unknown as CompsProvider;
    }

    it('converts USD to EUR with the dated ECB rate and keeps native evidence', async () => {
      const fxProvider = {
        getRate: vi.fn().mockResolvedValue({ currency: 'USD', rate: 1.1745, date: '2026-12-16' }),
      };

      const result = await computeMarketScore(
        input,
        usdProvider([
          {
            domain: 'a.com',
            salePrice: 117.45,
            saleDate: '2026-01-01',
            venue: 'namebio',
            currency: 'USD',
          },
        ]),
        1,
        undefined,
        undefined,
        fxProvider,
      );

      expect(result.dataAvailable).toBe(true);
      expect(result.medianSalePrice).toBe(100);
      expect(fxProvider.getRate).toHaveBeenCalledWith('USD', undefined);
      expect(result.comparableEvidence[0]).toMatchObject({
        domain: 'a.com',
        priceEur: 100,
        priceOriginal: 117.45,
        currency: 'USD',
        fxRate: 1.1745,
        fxRateDate: '2026-12-16',
      });
    });

    it('fetches the rate once for several sales in the same currency', async () => {
      const fxProvider = {
        getRate: vi.fn().mockResolvedValue({ currency: 'USD', rate: 2, date: '2026-12-16' }),
      };

      const result = await computeMarketScore(
        input,
        usdProvider([
          {
            domain: 'a.com',
            salePrice: 200,
            saleDate: '2026-01-01',
            venue: 'namebio',
            currency: 'USD',
          },
          {
            domain: 'b.com',
            salePrice: 400,
            saleDate: '2026-01-01',
            venue: 'namebio',
            currency: 'usd',
          },
        ]),
        1,
        undefined,
        undefined,
        fxProvider,
      );

      expect(result.dataAvailable).toBe(true);
      expect(fxProvider.getRate).toHaveBeenCalledTimes(1);
      expect(result.comparableEvidence.map((c) => c.priceEur)).toEqual([100, 200]);
    });

    it('fails closed when a sale declares no currency', async () => {
      const fxProvider = { getRate: vi.fn() };
      const result = await computeMarketScore(
        input,
        usdProvider([
          { domain: 'a.com', salePrice: 2000, saleDate: '2026-01-01', venue: 'namebio' },
        ]),
        1,
        undefined,
        undefined,
        fxProvider,
      );

      expect(result.dataAvailable).toBe(false);
      expect(result.providerError).toContain('currency');
      expect(result.details.sourceUnavailable).toBe(true);
      expect(result.medianSalePrice).toBe(0);
      expect(result.comparableEvidence).toEqual([]);
      expect(fxProvider.getRate).not.toHaveBeenCalled();
    });

    it('fails closed when a non-EUR sale has no exchange-rate source', async () => {
      const result = await computeMarketScore(
        input,
        usdProvider([
          {
            domain: 'a.com',
            salePrice: 2000,
            saleDate: '2026-01-01',
            venue: 'namebio',
            currency: 'USD',
          },
        ]),
        1,
      );

      expect(result.dataAvailable).toBe(false);
      expect(result.providerError).toContain('exchange-rate');
      expect(result.details.sourceUnavailable).toBe(true);
    });

    it('fails closed when the ECB publishes no rate for the currency', async () => {
      const fxProvider = { getRate: vi.fn().mockResolvedValue(undefined) };
      const result = await computeMarketScore(
        input,
        usdProvider([
          {
            domain: 'a.com',
            salePrice: 2000,
            saleDate: '2026-01-01',
            venue: 'namebio',
            currency: 'XYZ',
          },
        ]),
        1,
        undefined,
        undefined,
        fxProvider,
      );

      expect(result.dataAvailable).toBe(false);
      expect(result.providerError).toContain('XYZ');
      expect(result.medianSalePrice).toBe(0);
    });

    it('fails closed when the rate lookup throws', async () => {
      const fxProvider = { getRate: vi.fn().mockRejectedValue(new Error('timeout')) };
      const result = await computeMarketScore(
        input,
        usdProvider([
          {
            domain: 'a.com',
            salePrice: 2000,
            saleDate: '2026-01-01',
            venue: 'namebio',
            currency: 'USD',
          },
        ]),
        1,
        undefined,
        undefined,
        fxProvider,
      );

      expect(result.dataAvailable).toBe(false);
      expect(result.providerError).toContain('timeout');
    });

    it('keeps EUR sales unconverted even when an FX provider is present', async () => {
      const fxProvider = { getRate: vi.fn() };
      const result = await computeMarketScore(
        input,
        mockComps([1000]),
        1,
        undefined,
        undefined,
        fxProvider,
      );

      expect(result.medianSalePrice).toBe(1000);
      expect(fxProvider.getRate).not.toHaveBeenCalled();
      expect(result.comparableEvidence[0]).toMatchObject({
        currency: 'EUR',
        priceOriginal: 1000,
        priceEur: 1000,
      });
      expect(result.comparableEvidence[0]?.fxRate).toBeUndefined();
    });
  });
});
