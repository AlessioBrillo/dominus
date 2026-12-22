// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi } from 'vitest';
import type { FxRateProvider } from '../../providers/fx/ecb-fx-rate-provider.js';
import type { PortfolioEntry } from '../../types/portfolio.js';
import type { Outcome } from '../../types/outcome.js';
import { Verdict } from '../../types/portfolio.js';
import { computeDropVerdict, DEFAULT_DROP_VERDICT_CONFIG } from '../drop-verdict-engine.js';
import { computeCarryCostVerdict } from '../carry-cost-verdict.js';
import { PnlService } from '../pnl-service.js';
import { describeConversion, dropReceipt, euroOnly, loadRenewalToEur } from '../renewal-cost.js';
import {
  RenewalSavingsService,
  type RenewalSavingsSummary,
} from '../../services/renewal-savings-service.js';

// 1 EUR = 1.25 USD; every other currency has no published rate.
const fx: FxRateProvider = {
  getRate: vi.fn(async (currency: string) =>
    currency === 'USD' ? { currency, rate: 1.25, date: '2026-12-19' } : undefined,
  ),
};

function entry(overrides: Partial<PortfolioEntry>): PortfolioEntry {
  return {
    domain: 'example.com',
    tld: 'com',
    acquiredAt: '2025-01-01',
    renewalDate: new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10),
    acquisitionCost: 0,
    renewalCost: 10,
    renewalCurrency: 'EUR',
    registrar: 'test',
    verdict: Verdict.Keep,
    ...overrides,
  } as PortfolioEntry;
}

const usd = entry({ domain: 'usd.com', renewalCost: 12.5, renewalCurrency: 'USD' });
const xau = entry({ domain: 'xau.com', renewalCost: 9, renewalCurrency: 'XAU' });

describe('renewal cost in euro', () => {
  it('converts with a dated rate and never assumes one', async () => {
    const toEur = await loadRenewalToEur([usd, xau], fx);
    expect(toEur(usd)).toEqual({
      eur: 10,
      native: 12.5,
      currency: 'USD',
      rate: 1.25,
      rateDate: '2026-12-19',
    });
    expect(describeConversion(toEur(usd)!)).toBe('USD 12.50 ≈ €10.00, ECB 2026-12-19');
    expect(toEur(xau)).toBeUndefined();
    expect(euroOnly(usd)).toBeUndefined();
    expect(euroOnly(entry({}))?.eur).toBe(10);
  });

  it('does not ask for rates when the portfolio is in euro', async () => {
    const getRate = vi.fn();
    await loadRenewalToEur([entry({}), entry({ renewalCurrency: undefined })], { getRate });
    expect(getRate).not.toHaveBeenCalled();
  });

  it('sums a mixed portfolio and counts what it cannot convert', async () => {
    const repo = { findAll: async (): Promise<PortfolioEntry[]> => [entry({}), usd, xau] };
    const { summary, perDomain } = await new PnlService(repo as never, [], fx).generate();
    expect(summary.holdingCostsEur).toBe(20);
    expect(summary.unconvertedRenewals).toBe(1);
    expect(perDomain.find((d) => d.domain === 'xau.com')?.renewalCostsPaidEur).toBeNull();
  });

  it('cites the billed amount in an NPV verdict and refuses to judge without a rate', async () => {
    const toEur = await loadRenewalToEur([usd, xau], fx);
    const config = { ...DEFAULT_DROP_VERDICT_CONFIG, method: 'npv' as const };
    const priced = { currentScore: 10, suggestedListPrice: 5 };

    const dropped = computeDropVerdict({ ...usd, ...priced }, config, toEur);
    expect(dropped.verdict).toBe(Verdict.Drop);
    expect(dropped.reason).toContain('USD 12.50 ≈ €10.00, ECB 2026-12-19');

    const unknown = computeDropVerdict({ ...xau, ...priced }, config, toEur);
    expect(unknown.verdict).toBe(Verdict.Reprice);
    expect(unknown.reason).toContain('no exchange rate');
  });

  it('does not drop on the threshold when the break-even cannot be checked', () => {
    const result = computeDropVerdict(
      { ...xau, currentScore: 5, acquisitionCost: 50 },
      DEFAULT_DROP_VERDICT_CONFIG,
      euroOnly,
    );
    expect(result.verdict).toBe(Verdict.Reprice);
    expect(result.reason).toContain('no exchange rate');
  });

  it('does not judge the carry cost without a rate', () => {
    const result = computeCarryCostVerdict({
      domain: 'xau.com',
      revenueEur: 100,
      daysMonetized: 90,
      renewalCostEur: null,
    });
    expect(result.verdict).toBe('insufficient_data');
    expect(result.netAnnualEur).toBeNull();
  });
});

describe('savings of a drop billed in another currency', () => {
  const summaryOf = (
    portfolio: PortfolioEntry,
    outcome: Partial<Outcome>,
  ): Promise<RenewalSavingsSummary> =>
    new RenewalSavingsService(
      {
        findAll: async () => [
          {
            domain: portfolio.domain,
            type: 'dropped',
            occurredAt: new Date().toISOString(),
            ...outcome,
          },
        ],
      } as never,
      { findByDomain: async () => portfolio } as never,
    ).getRealised();

  it('counts the euro value fixed when the drop was recorded', async () => {
    const receipt = dropReceipt(usd, await loadRenewalToEur([usd], fx));
    // The entry is edited afterwards: the recorded saving must not move.
    const result = await summaryOf({ ...usd, renewalCost: 99 }, receipt);
    expect(result.realisedAvoidedRenewalEur).toBe(10);
    expect(result.events[0]?.native).toEqual({
      amount: 12.5,
      currency: 'USD',
      rate: 1.25,
      rateDate: '2026-12-19',
    });
    expect(result.unconvertedCount).toBe(0);
  });

  it('leaves out, and counts, a drop with no recorded rate', async () => {
    // An old receipt: a dollar amount under the euro name, no currency.
    const old = await summaryOf(usd, { totalRenewalCostEur: 12.5 });
    expect(old).toMatchObject({ realisedAvoidedRenewalEur: 0, count: 0, unconvertedCount: 1 });

    const noRate = await summaryOf(xau, dropReceipt(xau, euroOnly));
    expect(noRate).toMatchObject({ realisedAvoidedRenewalEur: 0, unconvertedCount: 1 });
  });
});
