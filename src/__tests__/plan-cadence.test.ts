// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteProvider } from '../db/provider/sqlite-adapter.js';
import { PortfolioRepository } from '../db/repositories/portfolio-repository.js';
import { cadenceAllows } from '../scheduler/scheduler-service.js';

// ADR-0122: the plans differ in cadence and capacity, never in features.
describe('plan cadence', () => {
  const firstMonday = new Date('2027-03-01T09:00:00Z'); // day 1
  const laterMonday = new Date('2027-03-15T09:00:00Z');

  it('runs every base job at the configured cadence where plans are not enforced', () => {
    expect(cadenceAllows('renewal-digest', undefined, laterMonday)).toBe(true);
    expect(cadenceAllows('portfolio-rescore', undefined, laterMonday)).toBe(true);
    expect(cadenceAllows('renewal-digest-pro', undefined, laterMonday)).toBe(false);
  });

  it('gives free a monthly rescore and the base digest', () => {
    expect(cadenceAllows('portfolio-rescore', 'free', firstMonday)).toBe(true);
    expect(cadenceAllows('portfolio-rescore', 'free', laterMonday)).toBe(false);
    expect(cadenceAllows('renewal-digest', 'free', firstMonday)).toBe(true);
    expect(cadenceAllows('renewal-digest-pro', 'free', laterMonday)).toBe(false);
    expect(cadenceAllows('renewal-check', 'free', laterMonday)).toBe(true);
  });

  it('moves a paid plan to the pro jobs only, so nothing is sent twice', () => {
    expect(cadenceAllows('renewal-digest', 'pro', firstMonday)).toBe(false);
    expect(cadenceAllows('portfolio-rescore', 'pro', firstMonday)).toBe(false);
    expect(cadenceAllows('renewal-digest-pro', 'pro', laterMonday)).toBe(true);
    expect(cadenceAllows('portfolio-rescore-pro', 'team', laterMonday)).toBe(true);
  });
});

describe('monitored domains after a downgrade', () => {
  let db: SqliteProvider;
  let repo: PortfolioRepository;

  beforeEach(async () => {
    db = SqliteProvider.openInMemory();
    await db.runMigrations();
    repo = new PortfolioRepository(db);
    for (const [domain, renewalDate] of [
      ['late.com', '2028-01-01'],
      ['soon.com', '2027-01-10'],
      ['middle.com', '2027-06-01'],
    ] as const) {
      await repo.insert({
        domain,
        tld: '.com',
        acquiredAt: '2025-01-01',
        renewalDate,
        acquisitionCost: 10,
        renewalCost: 12,
        registrar: 'manual',
      });
    }
  });

  afterEach(async () => {
    await db.close();
  });

  it('watches every domain without a plan limit', async () => {
    expect(await repo.findMonitored()).toHaveLength(3);
  });

  it('watches only the allowance, renewing first, and keeps every row', async () => {
    repo.setMonitoredLimit(() => Promise.resolve(2));
    const monitored = (await repo.findMonitored()).map((e) => e.domain);
    expect(monitored).toEqual(['soon.com', 'middle.com']);
    expect(await repo.findAll()).toHaveLength(3);
  });
});
