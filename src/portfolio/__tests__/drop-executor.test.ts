// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi } from 'vitest';
import { DropExecutor } from '../drop-executor.js';
import type { PortfolioEntry } from '../../types/portfolio.js';
import type { Outcome } from '../../types/outcome.js';
import { Verdict } from '../../types/portfolio.js';

function entry(domain: string): PortfolioEntry {
  return {
    domain,
    tld: '.com',
    acquiredAt: '2025-01-01T00:00:00Z',
    renewalDate: '2027-01-01T00:00:00Z',
    acquisitionCost: 10,
    renewalCost: 12,
    registrar: 'manual',
    verdict: Verdict.Drop,
  } as PortfolioEntry;
}

function harness(
  entries: PortfolioEntry[],
  outcomes: Outcome[] = [],
): {
  inserted: Array<Record<string, unknown>>;
  portfolioRepo: {
    findAll: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
    updateVerdict: ReturnType<typeof vi.fn>;
  };
  outcomeRepo: { findByDomain: ReturnType<typeof vi.fn>; insert: ReturnType<typeof vi.fn> };
  notifier: { send: ReturnType<typeof vi.fn> };
  make: (dryRun: boolean) => DropExecutor;
} {
  const inserted: Array<Record<string, unknown>> = [];
  const portfolioRepo = {
    findAll: vi.fn(async () => entries),
    delete: vi.fn(async () => undefined),
    updateVerdict: vi.fn(async () => undefined),
  };
  const outcomeRepo = {
    findByDomain: vi.fn(async () => outcomes.filter((o) => o.domain === entries[0]?.domain)),
    insert: vi.fn(async (input: Record<string, unknown>) => {
      inserted.push(input);
      return input as unknown as Outcome;
    }),
  };
  const notifier = { send: vi.fn(async () => undefined) };
  return {
    inserted,
    portfolioRepo,
    outcomeRepo,
    notifier,
    make: (dryRun: boolean): DropExecutor =>
      new DropExecutor(
        portfolioRepo as unknown as ConstructorParameters<typeof DropExecutor>[0],
        outcomeRepo as unknown as ConstructorParameters<typeof DropExecutor>[1],
        [notifier as unknown as ConstructorParameters<typeof DropExecutor>[2][number]],
        { dryRun, cooldownDays: 30, hardDelete: false },
      ),
  };
}

describe('DropExecutor', () => {
  it('records an outcome and keeps the audit row when applied', async () => {
    const h = harness([entry('alpha.com')]);
    const result = await h.make(false).executeAll();

    expect(result.executed).toEqual(['alpha.com']);
    expect(h.inserted).toHaveLength(1);
    expect(h.inserted[0]?.['totalRenewalCostEur']).toBe(12);
    expect(h.portfolioRepo.updateVerdict).toHaveBeenCalled();
    expect(h.portfolioRepo.delete).not.toHaveBeenCalled();
  });

  it('never records a non-EUR renewal cost as euros', async () => {
    const usdEntry = { ...entry('dollar.com'), renewalCurrency: 'USD', renewalCost: 20 };
    const h = harness([usdEntry]);
    const result = await h.make(false).executeAll();

    expect(result.executed).toEqual(['dollar.com']);
    expect(h.inserted).toHaveLength(1);
    expect(h.inserted[0]).not.toHaveProperty('totalRenewalCostEur');
  });

  it('executes nothing in dry-run, even when the default is to apply', async () => {
    const h = harness([entry('alpha.com')]);
    const result = await h.make(false).executeAll({ dryRun: true });

    expect(result.executed).toEqual([]);
    expect(result.skipped[0]?.reason).toBe('dry-run');
    expect(h.inserted).toHaveLength(0);
  });

  it('refuses to repeat a drop inside the cooldown window', async () => {
    const h = harness(
      [entry('alpha.com')],
      [
        {
          id: 1,
          domain: 'alpha.com',
          type: 'dropped',
          occurredAt: new Date().toISOString(),
          createdAt: new Date().toISOString(),
        } as Outcome,
      ],
    );
    const result = await h.make(false).executeAll();
    expect(result.executed).toEqual([]);
    expect(result.skipped[0]?.reason).toMatch(/cooldown/);
  });
});
