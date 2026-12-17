// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi } from 'vitest';
import { RenewalSavingsService } from '../renewal-savings-service.js';
import type { PortfolioEntry } from '../../types/portfolio.js';
import type { Outcome } from '../../types/outcome.js';

function entry(domain: string, renewalDate: string, renewalCost: number): PortfolioEntry {
  return {
    domain,
    tld: domain.split('.').pop() ?? 'com',
    acquiredAt: '2026-01-01T00:00:00Z',
    renewalDate,
    acquisitionCost: 10,
    renewalCost,
    registrar: 'manual',
    verdict: 'drop',
  } as PortfolioEntry;
}

function outcome(
  domain: string,
  type: Outcome['type'],
  occurredAt: string,
  totalRenewalCostEur?: number,
): Outcome {
  return {
    id: 1,
    domain,
    type,
    occurredAt,
    totalRenewalCostEur,
    createdAt: occurredAt,
  } as Outcome;
}

function service(entries: PortfolioEntry[], outcomes: Outcome[]): RenewalSavingsService {
  const outcomeRepo = { findAll: vi.fn(async () => outcomes) };
  const portfolioRepo = {
    findByDomain: vi.fn(async (domain: string) => entries.find((e) => e.domain === domain) ?? null),
  };
  return new RenewalSavingsService(
    outcomeRepo as unknown as ConstructorParameters<typeof RenewalSavingsService>[0],
    portfolioRepo as unknown as ConstructorParameters<typeof RenewalSavingsService>[1],
  );
}

describe('RenewalSavingsService', () => {
  it('counts only drops made before the renewal date', async () => {
    const sut = service(
      [
        entry('kept-until-renewal.com', '2026-06-01', 12),
        entry('dropped-in-time.com', '2027-01-01', 18),
      ],
      [
        outcome('kept-until-renewal.com', 'dropped', '2026-07-01'),
        outcome('dropped-in-time.com', 'dropped', '2026-05-01'),
      ],
    );

    const result = await sut.getRealised();
    expect(result.realisedAvoidedRenewalEur).toBe(18);
    expect(result.count).toBe(1);
    expect(result.events[0]?.domain).toBe('dropped-in-time.com');
  });

  it('does not count a drop that was reversed by a later renewal', async () => {
    const sut = service(
      [entry('renewed-anyway.com', '2027-01-01', 24)],
      [
        outcome('renewed-anyway.com', 'dropped', '2026-05-01'),
        outcome('renewed-anyway.com', 'renewed', '2026-06-01'),
      ],
    );

    const result = await sut.getRealised();
    expect(result.realisedAvoidedRenewalEur).toBe(0);
    expect(result.count).toBe(0);
  });

  it('excludes hard-deleted domains and zero-cost entries', async () => {
    const sut = service(
      [entry('zero-cost.com', '2027-01-01', 0)],
      [
        outcome('hard-deleted.com', 'dropped', '2026-05-01'),
        outcome('zero-cost.com', 'dropped', '2026-05-01'),
      ],
    );

    const result = await sut.getRealised();
    expect(result.realisedAvoidedRenewalEur).toBe(0);
    expect(result.count).toBe(0);
  });

  it('uses the cost recorded at drop time and counts one renewal cycle once', async () => {
    const sut = service(
      [entry('historic.com', '2027-01-01', 99)],
      [
        outcome('historic.com', 'dropped', '2026-05-01', 12),
        outcome('historic.com', 'dropped', '2026-05-02', 12),
      ],
    );

    const result = await sut.getRealised();
    expect(result.realisedAvoidedRenewalEur).toBe(12);
    expect(result.count).toBe(1);
  });

  it('ignores non-drop outcomes', async () => {
    const sut = service(
      [entry('sold.com', '2027-01-01', 15)],
      [outcome('sold.com', 'sold', '2026-05-01')],
    );

    expect((await sut.getRealised()).count).toBe(0);
  });

  it('excludes non-EUR renewals from the euro total even with a recorded cost', async () => {
    const usdEntry = {
      ...entry('dollar.com', '2027-01-01', 20),
      renewalCurrency: 'USD',
    };
    const sut = service([usdEntry], [outcome('dollar.com', 'dropped', '2026-05-01', 20)]);

    const result = await sut.getRealised();

    expect(result.realisedAvoidedRenewalEur).toBe(0);
    expect(result.count).toBe(0);
  });
});
