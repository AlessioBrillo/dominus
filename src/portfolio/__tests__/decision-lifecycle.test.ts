// SPDX-License-Identifier: AGPL-3.0-only
import { beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../../db/migrator.js';
import { up as backfillClosed } from '../../db/migrations/0087_add_portfolio_decision_and_archive.js';
import { SqliteProvider } from '../../db/provider/sqlite-adapter.js';
import { PortfolioRepository } from '../../db/repositories/portfolio-repository.js';
import { OutcomeRepository } from '../../db/repositories/outcome-repository.js';
import { RenewalSavingsService } from '../../services/renewal-savings-service.js';
import { PortfolioManager } from '../portfolio-manager.js';
import { DropExecutor } from '../drop-executor.js';
import { Verdict } from '../../types/portfolio.js';
import type { OutcomeType } from '../../types/outcome.js';

const day = (offset: number): string =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

describe('a decision lasts and a closed domain is archived', () => {
  let raw: Database.Database;
  let db: SqliteProvider;
  let repo: PortfolioRepository;
  let outcomes: OutcomeRepository;
  let manager: PortfolioManager;

  const add = async (domain: string, renewsIn: number, score = 10): Promise<void> => {
    await manager.add({
      domain,
      tld: 'com',
      acquiredAt: '2025-01-01',
      renewalDate: day(renewsIn),
      acquisitionCost: 0,
      renewalCost: 12,
      registrar: 'manual',
    });
    await manager.updateScore(domain, score, null);
  };
  const record = (domain: string, type: OutcomeType, daysAgo = 0): Promise<unknown> =>
    outcomes.insert({ domain, type, occurredAt: `${day(-daysAgo)}T00:00:00.000Z` });

  beforeEach(() => {
    raw = new Database(':memory:');
    runMigrations(raw);
    db = new SqliteProvider(raw);
    repo = new PortfolioRepository(db);
    outcomes = new OutcomeRepository(db);
    manager = new PortfolioManager(repo, 25, 60);
  });

  it('keeps the decision of the person when the engine re-evaluates', async () => {
    await add('mine.com', 20);
    await manager.decide('mine.com', Verdict.Keep, 'client project');
    await manager.refreshVerdicts();
    await manager.applyScore('mine.com', 5, null);

    const entry = await repo.findByDomain('mine.com');
    expect(entry?.decision).toBe(Verdict.Keep);
    expect(entry?.decisionReason).toBe('client project');
    expect(entry?.verdict).toBe(Verdict.Drop); // the engine's opinion stays visible
    expect(entry?.verdictReason).toContain('threshold');
  });

  it('asks again in the next renewal cycle, not after a small date correction', async () => {
    await add('mine.com', 20);
    await manager.decide('mine.com', Verdict.Keep);
    await manager.updateRenewalDate('mine.com', day(23));
    expect((await repo.findByDomain('mine.com'))?.decision).toBe(Verdict.Keep);

    await manager.updateRenewalDate('mine.com', day(20 + 365));
    expect((await repo.findByDomain('mine.com'))?.decision).toBeUndefined();
  });

  it('executes only the drops a person decided', async () => {
    await add('engine-only.com', 20);
    await add('overruled.com', 20);
    await add('confirmed.com', 20);
    await manager.refreshVerdicts();
    await manager.decide('overruled.com', Verdict.Keep, 'mine');
    await manager.decide('confirmed.com', Verdict.Drop);

    const result = await new DropExecutor(repo, outcomes, []).executeAll();
    expect(result.executed).toEqual(['confirmed.com']);
    expect((await repo.findByDomain('confirmed.com'))?.closedAs).toBe('dropped');
  });

  it.each(['dropped', 'sold', 'expired'] as const)(
    'archives a %s domain: no monitoring, history kept',
    async (type) => {
      await add('gone.com', 5);
      await add('kept.com', 5);
      await record('gone.com', type);

      expect((await repo.findMonitored()).map((e) => e.domain)).toEqual(['kept.com']);
      expect((await repo.getExpiringInDays(90)).map((e) => e.domain)).toEqual(['kept.com']);
      expect(await repo.findAll()).toHaveLength(2);
      expect((await repo.findByDomain('gone.com'))?.closedAs).toBe(type);
    },
  );

  it('counts the saving of an archived drop, and reverses it when reactivated', async () => {
    await add('gone.com', 30);
    const savings = new RenewalSavingsService(outcomes, repo);
    await record('gone.com', 'dropped', 1);
    expect((await savings.getRealised()).realisedAvoidedRenewalEur).toBe(12);

    await record('gone.com', 'renewed');
    expect((await repo.findByDomain('gone.com'))?.closedAt).toBeUndefined();
    expect((await savings.getRealised()).count).toBe(0);
  });

  it('asks again about a reactivated domain instead of dropping it twice', async () => {
    await add('oops.com', 20);
    await manager.decide('oops.com', Verdict.Drop);
    await record('oops.com', 'dropped', 1);
    await record('oops.com', 'renewed');
    expect((await repo.findByDomain('oops.com'))?.decision).toBeUndefined();
  });

  it('ignores a backdated outcome older than the latest one', async () => {
    await add('back.com', 30);
    await record('back.com', 'renewed', 10);
    await record('back.com', 'dropped', 400);
    expect((await repo.findByDomain('back.com'))?.closedAt).toBeUndefined();
  });

  it('archives on upgrade the domains already dropped before the column existed', async () => {
    await add('old-drop.com', 5);
    await add('renewed.com', 5);
    await record('old-drop.com', 'dropped', 3);
    await record('renewed.com', 'dropped', 3);
    await record('renewed.com', 'renewed', 1);
    for (const column of [
      'decision',
      'decision_reason',
      'decided_at',
      'decided_for_renewal',
      'closed_at',
      'closed_as',
      'asking_price_eur',
      'has_market_evidence',
    ]) {
      raw.exec(`ALTER TABLE portfolio_entries DROP COLUMN ${column}`);
    }
    raw.exec('ALTER TABLE renewal_alerts DROP COLUMN renewal_date');

    backfillClosed(raw);
    expect((await repo.findOpen()).map((e) => e.domain)).toEqual(['renewed.com']);
  });
});
