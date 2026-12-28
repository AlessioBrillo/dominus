// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../../db/migrator.js';
import { PortfolioRepository } from '../../db/repositories/portfolio-repository.js';
import { UsageRepository } from '../../db/repositories/usage-repository.js';
import { SubscriptionRepository } from '../../db/repositories/subscription-repository.js';
import { SqliteProvider } from '../../db/provider/sqlite-adapter.js';
import { PortfolioManager } from '../portfolio-manager.js';
import { UsageMeterService } from '../../services/usage-meter-service.js';
import { PipelineUsageEnforcer } from '../../services/pipeline-usage-enforcer.js';
import { Verdict } from '../../types/portfolio.js';
import type { AddPortfolioEntryInput } from '../../types/portfolio.js';

function openTestDb(): SqliteProvider {
  const db = new Database(':memory:');
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  return new SqliteProvider(db);
}

function makeAddInput(
  domain: string,
  overrides: Partial<AddPortfolioEntryInput> = {},
): AddPortfolioEntryInput {
  return {
    domain,
    tld: '.com',
    acquiredAt: '2025-01-01T00:00:00.000Z',
    renewalDate: '2026-01-01T00:00:00.000Z',
    acquisitionCost: 10,
    renewalCost: 10,
    registrar: 'namecheap',
    ...overrides,
  };
}

describe('PortfolioManager (CRUD)', () => {
  let db: SqliteProvider;
  let repo: PortfolioRepository;
  let manager: PortfolioManager;

  beforeEach(() => {
    db = openTestDb();
    repo = new PortfolioRepository(db);
    manager = new PortfolioManager(repo, 25, 60);
  });

  describe('add', () => {
    it('adds a domain to the portfolio', async () => {
      const entry = await manager.add(makeAddInput('example.com'));
      expect(entry.domain).toBe('example.com');
      expect(entry.acquisitionCost).toBe(10);
    });

    it('throws on duplicate domain', async () => {
      await manager.add(makeAddInput('example.com'));
      await expect(manager.add(makeAddInput('example.com'))).rejects.toThrow();
    });

    it('preserves notes on add', async () => {
      const entry = await manager.add(makeAddInput('example.com', { notes: 'test note' }));
      expect(entry.notes).toBe('test note');
    });
  });

  describe('usage guard (domains_tracked)', () => {
    const PERIOD = UsageMeterService.periodStart(new Date().toISOString());

    async function makeGuardedManager(): Promise<{
      manager: PortfolioManager;
      usageRepo: UsageRepository;
    }> {
      const usageRepo = new UsageRepository(db);
      const subRepo = new SubscriptionRepository(db);
      await subRepo.ensureDefault('default');
      const usageService = new UsageMeterService(usageRepo, subRepo);
      const enforcer = new PipelineUsageEnforcer(usageService, true);
      return { manager: new PortfolioManager(repo, 50, 60, {}, enforcer), usageRepo };
    }

    it('meters one tracked domain per add when enforcement is enabled', async () => {
      const { manager: guarded, usageRepo } = await makeGuardedManager();
      await guarded.add(makeAddInput('a.com'));
      await guarded.add(makeAddInput('b.com'));
      const tracked = await usageRepo.getUsageForPeriod('default', 'domains_tracked', PERIOD);
      expect(tracked).toBe(2);
    });

    // domains_tracked is a stock (ADR-0121): the free plan allows 15 live domains.
    async function makeStockManager(): Promise<PortfolioManager> {
      const subRepo = new SubscriptionRepository(db);
      await subRepo.ensureDefault('default');
      const usageService = new UsageMeterService(new UsageRepository(db), subRepo, {
        trackedCounter: async (): Promise<number> => (await repo.findAll()).length,
      });
      return new PortfolioManager(repo, 50, 60, {}, new PipelineUsageEnforcer(usageService, true));
    }

    it('rejects the add past the free allowance and frees a slot when a domain is removed', async () => {
      const guarded = await makeStockManager();
      for (let i = 0; i < 15; i++) await guarded.add(makeAddInput(`d${i}.com`));

      await expect(guarded.add(makeAddInput('over.com'))).rejects.toThrow(/usage limit exceeded/i);

      await guarded.remove('d0.com');
      await expect(guarded.add(makeAddInput('over.com'))).resolves.toBeDefined();
    });

    it('does not record when enforcement is disabled', async () => {
      const usageRepo = new UsageRepository(db);
      const subRepo = new SubscriptionRepository(db);
      const usageService = new UsageMeterService(usageRepo, subRepo);
      const enforcer = new PipelineUsageEnforcer(usageService, false);
      const unguarded = new PortfolioManager(repo, 50, 60, {}, enforcer);

      await unguarded.add(makeAddInput('d.com'));
      const tracked = await usageRepo.getUsageForPeriod('default', 'domains_tracked', PERIOD);
      expect(tracked).toBe(0);
    });

    it('refunds the metered unit when the insert fails (duplicate add)', async () => {
      const { manager: guarded, usageRepo } = await makeGuardedManager();
      await guarded.add(makeAddInput('a.com'));
      await expect(guarded.add(makeAddInput('a.com', { notes: 'duplicate' }))).rejects.toThrow();

      const tracked = await usageRepo.getUsageForPeriod('default', 'domains_tracked', PERIOD);
      expect(tracked).toBe(1);
    });

    it('does not meter when skipUsageMeter is set (mandated bookkeeping)', async () => {
      const { manager: guarded, usageRepo } = await makeGuardedManager();
      await guarded.add(makeAddInput('purchased.com'), { skipUsageMeter: true });

      const tracked = await usageRepo.getUsageForPeriod('default', 'domains_tracked', PERIOD);
      expect(tracked).toBe(0);
    });

    it('skipUsageMeter bypasses the gate when the allowance is exhausted (bookkeeping carve-out)', async () => {
      const guarded = await makeStockManager();
      for (let i = 0; i < 15; i++) await guarded.add(makeAddInput(`d${i}.com`));

      const entry = await guarded.add(makeAddInput('purchased.com'), { skipUsageMeter: true });
      expect(entry.domain).toBe('purchased.com');
    });
  });

  describe('applyScore', () => {
    it('turns a low score near renewal into a persisted Drop, and never drops a good one', async () => {
      const soon = new Date(Date.now() + 20 * 86_400_000).toISOString();
      await manager.add(makeAddInput('weak.com', { renewalDate: soon, acquisitionCost: 0 }));
      await manager.add(makeAddInput('strong.com', { renewalDate: soon, acquisitionCost: 0 }));

      const weak = await manager.applyScore('weak.com', 8, null);
      const strong = await manager.applyScore('strong.com', 70, 900);

      expect(weak.verdict).toBe(Verdict.Drop);
      expect(strong.verdict).not.toBe(Verdict.Drop); // a good score is never dropped
      expect((await repo.findByDomain('weak.com'))?.verdict).toBe(Verdict.Drop);
      expect((await repo.findByDomain('weak.com'))?.currentScore).toBe(8);
      expect((await repo.findByDomain('weak.com'))?.suggestedListPrice).toBeUndefined();
    });

    it('leaves a domain to its owner until there is evidence, also on later refreshes', async () => {
      const soon = new Date(Date.now() + 20 * 86_400_000).toISOString();
      const added = await manager.add(makeAddInput('zxqkvbn.com', { renewalDate: soon }));
      expect(added.verdict).toBe(Verdict.Undecided);

      expect((await manager.applyScore('zxqkvbn.com', 65, null, false)).verdict).toBe(
        Verdict.Undecided,
      );
      await manager.refreshVerdicts();
      const entry = await repo.findByDomain('zxqkvbn.com');
      expect(entry?.verdict).toBe(Verdict.Undecided);
      expect(entry?.verdictReason).toContain('No comparable sales or measured demand');

      expect((await manager.applyScore('zxqkvbn.com', 65, null, true)).verdict).toBe(Verdict.Keep);
    });
  });

  describe('list', () => {
    it('returns empty array when portfolio is empty', async () => {
      const result = await manager.list();
      expect(result).toEqual([]);
    });

    it('returns all entries with renewal clock', async () => {
      await manager.add(makeAddInput('alpha.com'));
      await manager.add(makeAddInput('beta.com'));
      const result = await manager.list();
      expect(result).toHaveLength(2);
      for (const item of result) {
        expect(item.renewalClock).toBeDefined();
        expect(item.renewalClock.domain).toBe(item.entry.domain);
      }
    });
  });

  describe('updateCosts', () => {
    it('updates acquisition cost', async () => {
      await manager.add(makeAddInput('example.com'));
      await manager.updateCosts('example.com', 100);
      const list = await manager.list();
      expect(list[0]!.entry.acquisitionCost).toBe(100);
    });

    it('updates renewal cost', async () => {
      await manager.add(makeAddInput('example.com'));
      await manager.updateCosts('example.com', undefined, 25);
      const list = await manager.list();
      expect(list[0]!.entry.renewalCost).toBe(25);
    });

    it('updates both costs simultaneously', async () => {
      await manager.add(makeAddInput('example.com'));
      await manager.updateCosts('example.com', 200, 30);
      const list = await manager.list();
      expect(list[0]!.entry.acquisitionCost).toBe(200);
      expect(list[0]!.entry.renewalCost).toBe(30);
    });
  });

  describe('decide', () => {
    it('records the decision and leaves the verdict of the engine', async () => {
      await manager.add(makeAddInput('example.com'));
      await manager.decide('example.com', Verdict.Drop, 'low score');
      const list = await manager.list();
      expect(list[0]!.entry.decision).toBe(Verdict.Drop);
      expect(list[0]!.entry.decisionReason).toBe('low score');
      expect(list[0]!.entry.verdict).toBe(Verdict.Undecided);
    });
  });

  describe('updateNotes', () => {
    it('updates notes on a domain', async () => {
      await manager.add(makeAddInput('example.com'));
      await manager.updateNotes('example.com', 'priority domain');
      const list = await manager.list();
      expect(list[0]!.entry.notes).toBe('priority domain');
    });
  });

  describe('updateScore', () => {
    it('updates score and list price', async () => {
      await manager.add(makeAddInput('example.com'));
      await manager.updateScore('example.com', 65, 1500);
      const list = await manager.list();
      expect(list[0]!.entry.currentScore).toBe(65);
      expect(list[0]!.entry.suggestedListPrice).toBe(1500);
    });
  });

  describe('remove', () => {
    it('removes a domain from the portfolio', async () => {
      await manager.add(makeAddInput('example.com'));
      await manager.remove('example.com');
      const list = await manager.list();
      expect(list).toHaveLength(0);
    });
  });

  describe('refreshVerdicts', () => {
    it('updates verdict for a low-score domain approaching renewal', async () => {
      const renewal = new Date(Date.now() + 30 * 86_400_000).toISOString();
      await manager.add(
        makeAddInput('low.com', { renewalDate: renewal, acquisitionCost: 12, renewalCost: 12 }),
      );
      await manager.updateScore('low.com', 10, 50);

      await manager.refreshVerdicts();
      const entry = await repo.findByDomain('low.com');
      expect(entry?.verdict).toBe(Verdict.Drop);
    });

    it('does not change verdict when Keep conditions are satisfied', async () => {
      const renewal = new Date(Date.now() + 200 * 86_400_000).toISOString();
      await manager.add(makeAddInput('good.com', { renewalDate: renewal }));
      await manager.updateScore('good.com', 60, 1000);

      await manager.refreshVerdicts();
      const entry = await repo.findByDomain('good.com');
      expect(entry?.verdict).toBe(Verdict.Keep);
    });

    it('leaves an unscored domain undecided', async () => {
      await manager.add(makeAddInput('unscored.com'));
      await manager.refreshVerdicts();
      const entry = await repo.findByDomain('unscored.com');
      expect(entry?.verdict).toBe(Verdict.Undecided);
    });
  });

  describe('refreshVerdicts with the carry-cost signal (M5)', () => {
    it('refines a Keep into Reprice when the carry cost is negative', async () => {
      const renewal = new Date(Date.now() + 200 * 86_400_000).toISOString();
      await manager.add(makeAddInput('lossy.com', { renewalDate: renewal, renewalCost: 12 }));
      await manager.updateScore('lossy.com', 60, 1000);

      manager.setCarryCostSignal({
        getSignal: async (domain: string) =>
          domain === 'lossy.com'
            ? {
                verdict: 'loss' as const,
                netAnnualEur: -10.8,
                annualRevenueEur: 1.2,
                renewalCostEur: 12,
              }
            : null,
      });

      await manager.refreshVerdicts();
      const entry = await repo.findByDomain('lossy.com');

      expect(entry?.verdict).toBe(Verdict.Reprice);
      expect(entry?.verdictReason).toContain('Carry cost negative');
    });

    it('keeps a sustainable domain on Keep', async () => {
      const renewal = new Date(Date.now() + 200 * 86_400_000).toISOString();
      await manager.add(makeAddInput('earner.com', { renewalDate: renewal, renewalCost: 12 }));
      await manager.updateScore('earner.com', 60, 1000);

      manager.setCarryCostSignal({
        getSignal: async () => ({
          verdict: 'sustainable' as const,
          netAnnualEur: 20,
          annualRevenueEur: 32,
          renewalCostEur: 12,
        }),
      });

      await manager.refreshVerdicts();
      const entry = await repo.findByDomain('earner.com');
      expect(entry?.verdict).toBe(Verdict.Keep);
    });

    it('a signal failure never blocks the verdict refresh', async () => {
      const renewal = new Date(Date.now() + 200 * 86_400_000).toISOString();
      await manager.add(makeAddInput('flaky.com', { renewalDate: renewal }));
      await manager.updateScore('flaky.com', 60, 1000);

      manager.setCarryCostSignal({
        getSignal: async () => {
          throw new Error('revenue store down');
        },
      });

      await manager.refreshVerdicts();
      const entry = await repo.findByDomain('flaky.com');
      expect(entry?.verdict).toBe(Verdict.Keep);
    });
  });
});
