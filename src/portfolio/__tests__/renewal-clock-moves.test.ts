// SPDX-License-Identifier: AGPL-3.0-only
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../../db/migrator.js';
import { SqliteProvider } from '../../db/provider/sqlite-adapter.js';
import { PortfolioRepository } from '../../db/repositories/portfolio-repository.js';
import { OutcomeRepository } from '../../db/repositories/outcome-repository.js';
import { PortfolioManager, type ImportRow } from '../portfolio-manager.js';
import { PortfolioRdapService } from '../portfolio-rdap-service.js';
import { Verdict } from '../../types/portfolio.js';
import type { PipelineUsageEnforcer } from '../../services/pipeline-usage-enforcer.js';

const day = (offset: number): string =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

const row = (domain: string, renewsIn: number, extra: Partial<ImportRow> = {}): ImportRow => ({
  domain,
  renewalDate: day(renewsIn),
  renewalCost: 12,
  renewalCurrency: 'EUR',
  registrar: 'namecheap',
  ...extra,
});

describe('the renewal clock moves', () => {
  let repo: PortfolioRepository;
  let outcomes: OutcomeRepository;
  let manager: PortfolioManager;

  beforeEach(() => {
    const raw = new Database(':memory:');
    runMigrations(raw);
    const db = new SqliteProvider(raw);
    repo = new PortfolioRepository(db);
    outcomes = new OutcomeRepository(db);
    manager = new PortfolioManager(repo, 25, 60);
  });

  const registrySays = (expiresAt: string): PortfolioRdapService =>
    new PortfolioRdapService(
      { confirm: vi.fn(async () => ({ status: 'registered', expiresAt })) } as never,
      { checkAvailability: vi.fn() } as never,
      repo,
    );
  const check = async (domain: string, expiresAt: string): Promise<string> =>
    (await registrySays(expiresAt).checkOne((await repo.findByDomain(domain))!)).action;

  describe('registry dates', () => {
    it('advances the date of a domain renewed before it expired', async () => {
      await manager.importRows([row('paid.com', 10)]);
      expect(await check('paid.com', `${day(375)}T04:00:00Z`)).toBe('updated');
      expect((await repo.findByDomain('paid.com'))?.renewalDate).toBe(day(375));
    });

    it('does not trust a later date first seen after the expiry', async () => {
      await manager.importRows([row('late.com', -3)]);
      await check('late.com', day(362));
      const entry = await repo.findByDomain('late.com');
      expect(entry?.renewalDate).toBe(day(-3));
      expect(entry?.lastWhoisRenewalDate).toBe(day(362));
    });

    it('treats the same calendar day as unchanged, whatever the format', async () => {
      await manager.importRows([row('same.com', 10)]);
      expect(await check('same.com', `${day(10)}T23:59:59Z`)).toBe('unchanged');
    });
  });

  describe('confirming a renewal after the date', () => {
    it('moves to the registry date and records the renewal', async () => {
      await manager.importRows([row('late.com', -3)]);
      await check('late.com', day(362));
      await manager.confirmRenewal('late.com', true, outcomes);
      expect((await repo.findByDomain('late.com'))?.renewalDate).toBe(day(362));
      expect((await outcomes.findByDomain('late.com'))[0]?.type).toBe('renewed');
    });

    it('refuses to invent a date the registry does not show', async () => {
      await manager.importRows([row('late.com', -3)]);
      await expect(manager.confirmRenewal('late.com', true, outcomes)).rejects.toThrow(/registry/);
    });

    it('archives a lapsed domain: dropped when it was decided, expired when it was not', async () => {
      await manager.importRows([row('chosen.com', -3), row('forgotten.com', -3)]);
      await manager.decide('chosen.com', Verdict.Drop);
      await manager.confirmRenewal('chosen.com', false, outcomes);
      await manager.confirmRenewal('forgotten.com', false, outcomes);
      expect((await repo.findByDomain('chosen.com'))?.closedAs).toBe('dropped');
      expect((await repo.findByDomain('forgotten.com'))?.closedAs).toBe('expired');
    });
  });

  describe('importing the same list again', () => {
    it('updates what changed and keeps the decision of the person', async () => {
      await manager.importRows([row('a.com', 20), row('b.com', 20)]);
      await manager.decide('b.com', Verdict.Keep);
      const result = await manager.importRows([
        row('a.com', 385, { renewalCost: 14, renewalCurrency: 'USD' }),
        row('b.com', 20),
        row('c.com', 30),
      ]);
      expect(result).toMatchObject({ added: ['c.com'], updated: ['a.com'], unchanged: 1 });
      expect(await repo.findByDomain('a.com')).toMatchObject({
        renewalDate: day(385),
        renewalCost: 14,
        renewalCurrency: 'USD',
      });
      expect((await repo.findByDomain('b.com'))?.decision).toBe(Verdict.Keep);
    });

    it('never replaces a known cost with the default of a file without prices', async () => {
      await manager.importRows([row('a.com', 20, { renewalCost: 39, renewalCurrency: 'USD' })]);
      await manager.importRows([
        row('a.com', 385, { renewalCost: 10, costIsDefault: true, registrar: 'manual' }),
      ]);
      expect(await repo.findByDomain('a.com')).toMatchObject({
        renewalDate: day(385),
        renewalCost: 39,
        renewalCurrency: 'USD',
        registrar: 'namecheap',
      });
    });

    it('leaves an archived domain archived', async () => {
      await manager.importRows([row('gone.com', 20)]);
      await outcomes.insert({
        domain: 'gone.com',
        type: 'dropped',
        occurredAt: new Date().toISOString(),
      });
      const result = await manager.importRows([row('gone.com', 21)]);
      expect(result.archived).toEqual(['gone.com']);
      expect((await repo.findByDomain('gone.com'))?.closedAs).toBe('dropped');
    });

    it('previews changes, and the names missing from the same registrar only', async () => {
      await manager.importRows([
        row('a.com', 20),
        row('sold-elsewhere.com', 20),
        row('other.com', 20, { registrar: 'godaddy' }),
      ]);
      const diff = await manager.compareImport([row('a.com', 385), row('new.com', 9)]);
      expect(diff.added).toBe(1);
      expect(diff.changed.map((c) => c.domain)).toEqual(['a.com']);
      expect(diff.changed[0]?.from.renewalDate).toBe(day(20));
      expect(diff.missing).toEqual(['sold-elsewhere.com']);
    });
  });

  it('fills the allowance with the domains renewing first; updates are free', async () => {
    const enforcer = {
      enabled: true,
      remainingTracked: vi.fn(async () => ({ remaining: 1, limitValue: 2 })),
    } as unknown as PipelineUsageEnforcer;
    await manager.importRows([row('held.com', 20)]);
    const limited = new PortfolioManager(repo, 25, 60, {}, enforcer);
    const result = await limited.importRows([
      row('later.com', 90),
      row('held.com', 385),
      row('sooner.com', 5),
    ]);
    expect(result).toMatchObject({
      added: ['sooner.com'],
      updated: ['held.com'],
      overLimit: { count: 1, limitValue: 2 },
    });
  });

  it('imports the 2,500 domains the Portfolio plan sells', async () => {
    const rows = Array.from({ length: 2500 }, (_, i) => row(`d${String(i)}.com`, i % 365));
    const result = await manager.importRows(rows);
    expect(result.added).toHaveLength(2500);
    expect(await repo.findAll()).toHaveLength(2500);
  });
});
