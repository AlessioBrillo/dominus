// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { PostgresAdapter } from '../provider/postgres-adapter.js';
import { JobQueueRepository } from '../repositories/job-queue-repository.js';
import { TeamSeatsRepository } from '../repositories/team-seats-repository.js';
import { PortfolioRepository } from '../repositories/portfolio-repository.js';
import { PortfolioManager, type ImportRow } from '../../portfolio/portfolio-manager.js';
import { RenewalAlertRepository } from '../repositories/renewal-alert-repository.js';
import { RenewalAlertEngine } from '../../portfolio/renewal-alert-engine.js';
import type { Config } from '../../config.js';
import { OutcomeRepository } from '../repositories/outcome-repository.js';
import { portfolioToIcs } from '../../portfolio/renewal-calendar.js';
import { RenewalDigestService } from '../../services/renewal-digest-service.js';
import { RenewalSavingsService } from '../../services/renewal-savings-service.js';
import { Verdict } from '../../types/portfolio.js';
import { runWithTenant } from '../../utils/tenant-context.js';

/**
 * The statements that SQLite and PostgreSQL do not agree on.
 *
 * SQLite is dynamically typed and it infers the type of a bound parameter
 * from the context; PostgreSQL does not, and it refuses a statement whose
 * parameter type it cannot determine ("could not determine data type of
 * parameter $9"). The same is true of a COALESCE that mixes a text column
 * with a timestamp.
 *
 * These two statements are the ones that broke on PostgreSQL while the
 * SQLite suite was green, so they are asserted here, on the real engine.
 *
 * Runs only when DATABASE_URL is set (the postgres step of the gate).
 */
const PG_URL = process.env.DATABASE_URL ?? '';

describe.runIf(PG_URL)('the tenant statements on PostgreSQL', () => {
  let adapter: PostgresAdapter;

  beforeAll(async () => {
    adapter = await PostgresAdapter.create(PG_URL);
    // The whole schema, on a shared container: the default 10 s budget is the
    // time a single migration takes on an idle machine, and this hook runs
    // all of them. The gate's migrate step exists precisely because that is
    // not instantaneous.
    await adapter.runMigrations();
  }, 180_000);

  afterAll(async () => {
    if (adapter?.isOpen()) await adapter.close();
  });

  it('enqueues a job with the per-tenant depth check', async () => {
    const repo = new JobQueueRepository(adapter);
    const jobId = await repo.enqueueWithDepthCheck(
      'WATCHLIST_POLL',
      { tenantId: 'tenant-pg' },
      100,
      { tenantId: 'tenant-pg', maxDepthPerTenant: 5 },
    );
    expect(jobId).toBeGreaterThan(0);

    const row = await adapter.queryOne<{ tenant_id: string | null }>(
      'SELECT tenant_id FROM job_queue WHERE id = ?',
      [jobId],
    );
    expect(row?.tenant_id).toBe('tenant-pg');

    await adapter.exec('DELETE FROM job_queue WHERE id = ?', [jobId]);
  });

  it('refuses the enqueue of a tenant that reached its share of the queue', async () => {
    const repo = new JobQueueRepository(adapter);
    await repo.enqueueWithDepthCheck('WATCHLIST_POLL', {}, 100, {
      tenantId: 'tenant-full',
      maxDepthPerTenant: 1,
    });
    await expect(
      repo.enqueueWithDepthCheck('WATCHLIST_POLL', {}, 100, {
        tenantId: 'tenant-full',
        maxDepthPerTenant: 1,
      }),
    ).rejects.toThrow(/depth limit reached for this tenant/);

    // Another tenant is not affected.
    const other = await repo.enqueueWithDepthCheck('WATCHLIST_POLL', {}, 100, {
      tenantId: 'tenant-other',
      maxDepthPerTenant: 1,
    });
    expect(other).toBeGreaterThan(0);

    await adapter.exec('DELETE FROM job_queue WHERE tenant_id IN (?, ?)', [
      'tenant-full',
      'tenant-other',
    ]);
  });

  it('records the verification of a seat (text column, timestamp default)', async () => {
    const seats = new TeamSeatsRepository(adapter);
    await seats.invite('tenant-verify', 'owner@example.com', 'admin', 'owner@example.com');

    await seats.markEmailVerified('tenant-verify', 'owner@example.com');

    const row = await adapter.queryOne<{ email_verified_at: string | null }>(
      'SELECT email_verified_at FROM team_seats WHERE tenant_id = ? AND user_id = ?',
      ['tenant-verify', 'owner@example.com'],
    );
    expect(row?.email_verified_at).toBeTruthy();

    // The verification is recorded once: a second call keeps the first.
    await seats.markEmailVerified('tenant-verify', 'owner@example.com');
    const again = await adapter.queryOne<{ email_verified_at: string | null }>(
      'SELECT email_verified_at FROM team_seats WHERE tenant_id = ? AND user_id = ?',
      ['tenant-verify', 'owner@example.com'],
    );
    expect(again?.email_verified_at).toBe(row?.email_verified_at);

    await adapter.exec('DELETE FROM team_seats WHERE tenant_id = ?', ['tenant-verify']);
  });

  it('claims the jobs of a tenant without letting it take every worker', async () => {
    const repo = new JobQueueRepository(adapter);
    await repo.enqueue('WATCHLIST_POLL', {}, { tenantId: 'tenant-cap' });
    await repo.enqueue('WATCHLIST_POLL', {}, { tenantId: 'tenant-cap' });
    await repo.enqueue('WATCHLIST_POLL', {}, { tenantId: 'tenant-free' });

    const first = await repo.dequeue('pg-worker-1', 1);
    expect(first?.tenantId).toBe('tenant-cap');

    // The cap of the first tenant does not block the other one.
    const second = await repo.dequeue('pg-worker-2', 1);
    expect(second?.tenantId).toBe('tenant-free');

    await adapter.exec('DELETE FROM job_queue WHERE tenant_id IN (?, ?)', [
      'tenant-cap',
      'tenant-free',
    ]);
  });

  it('sees the rows of the tenant of the context and only those', async () => {
    const seats = new TeamSeatsRepository(adapter);
    await runWithTenant('tenant-read-a', () =>
      seats.invite('tenant-read-a', 'a@example.com', 'admin', 'a@example.com'),
    );
    await runWithTenant('tenant-read-b', () =>
      seats.invite('tenant-read-b', 'b@example.com', 'admin', 'b@example.com'),
    );

    const found = await runWithTenant('tenant-read-a', () => seats.findByUserId('a@example.com'));
    expect(found).toHaveLength(1);
    expect(found[0]?.tenantId).toBe('tenant-read-a');

    await adapter.exec('DELETE FROM team_seats WHERE tenant_id IN (?, ?)', [
      'tenant-read-a',
      'tenant-read-b',
    ]);
  });

  it('records a decision and archives a dropped domain inside its tenant', async () => {
    await runWithTenant('tenant-archive', async () => {
      const repo = new PortfolioRepository(adapter);
      const outcomes = new OutcomeRepository(adapter);
      await repo.insert({
        domain: 'archive-pg.com',
        tld: 'com',
        acquiredAt: '2026-01-01',
        renewalDate: '2027-01-01',
        acquisitionCost: 0,
        renewalCost: 12,
        registrar: 'manual',
      });
      await repo.setDecisions(['archive-pg.com'], Verdict.Drop, 'unused');
      expect((await repo.findByDomain('archive-pg.com'))?.decision).toBe(Verdict.Drop);
      expect(await repo.setDecisions(['archive-pg.com', 'absent-pg.com'], null)).toBe(1);
      expect((await repo.findByDomain('archive-pg.com'))?.decision).toBeUndefined();
      await repo.setDecisions(['archive-pg.com'], Verdict.Drop);

      await outcomes.insert({
        domain: 'archive-pg.com',
        type: 'dropped',
        occurredAt: '2026-12-01T00:00:00.000Z',
      });
      expect(await repo.findMonitored()).toEqual([]);
      expect(await repo.getExpiringInDays(3650)).toEqual([]);
      expect((await repo.findByDomain('archive-pg.com'))?.closedAs).toBe('dropped');
      await repo.delete('archive-pg.com');
    });
  });

  it('imports 2,500 domains, and the same list again a year later, within a request', async () => {
    await runWithTenant('tenant-import', async () => {
      await adapter.exec('DELETE FROM portfolio_entries WHERE tenant_id = ?', ['tenant-import']);
      const manager = new PortfolioManager(new PortfolioRepository(adapter));
      const rows = (year: number): ImportRow[] =>
        Array.from({ length: 2500 }, (_, i) => ({
          domain: `pg-${String(i)}.com`,
          renewalDate: `${String(year)}-06-01`,
          renewalCost: 12,
        }));
      expect((await manager.importRows(rows(2027))).added).toHaveLength(2500);
      expect((await manager.importRows(rows(2028))).updated).toHaveLength(2500);
      await adapter.exec('DELETE FROM portfolio_entries WHERE tenant_id = ?', ['tenant-import']);
    });
  }, 10_000);

  it('stores the evidence, the verdict and the asking price of a domain', async () => {
    await runWithTenant('tenant-evidence', async () => {
      const clean = (): Promise<unknown> =>
        adapter.exec('DELETE FROM portfolio_entries WHERE tenant_id = ?', ['tenant-evidence']);
      await clean();
      const repo = new PortfolioRepository(adapter);
      const manager = new PortfolioManager(repo);
      await manager.importRows([
        { domain: 'evidence-pg.com', renewalDate: '2030-06-01', renewalCost: 12 },
      ]);
      expect((await repo.findByDomain('evidence-pg.com'))?.verdict).toBe(Verdict.Undecided);
      await manager.applyScore('evidence-pg.com', 65, null, false);
      await manager.updateAskingPrice('evidence-pg.com', 1500);
      await manager.refreshVerdicts();
      expect(await repo.findByDomain('evidence-pg.com')).toMatchObject({
        verdict: Verdict.Undecided,
        hasMarketEvidence: false,
        askingPriceEur: 1500,
      });
      await manager.updateAskingPrice('evidence-pg.com', null);
      expect((await repo.findByDomain('evidence-pg.com'))?.askingPriceEur).toBeUndefined();
      await clean();
    });
  });

  it('sends an alert once per renewal and keeps it dismissed', async () => {
    await runWithTenant('tenant-alerts', async () => {
      const clean = async (): Promise<void> => {
        for (const table of ['renewal_alerts', 'portfolio_entries']) {
          await adapter.exec(`DELETE FROM ${table} WHERE tenant_id = ?`, ['tenant-alerts']);
        }
      };
      await clean();
      const repo = new PortfolioRepository(adapter);
      const alerts = new RenewalAlertRepository(adapter);
      const renewIn = (days: number): string =>
        new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
      const importAt = (days: number): Promise<unknown> =>
        new PortfolioManager(repo).importRows([
          { domain: 'alerts-pg.com', renewalDate: renewIn(days), renewalCost: 12 },
        ]);
      const send = vi.fn(async () => undefined);
      const engine = new RenewalAlertEngine(
        repo,
        alerts,
        { RENEWAL_WARNING_DAYS: 30, RENEWAL_CRITICAL_DAYS: 7 } as Config,
        [{ channel: 'email', send }],
      );

      await importAt(20);
      await engine.checkAll();
      await alerts.acknowledgeAll();
      await engine.checkAll();
      expect(send).toHaveBeenCalledTimes(1);
      expect(await alerts.findAll(undefined, true)).toEqual([]);

      await importAt(25);
      await engine.checkAll();
      expect(send).toHaveBeenCalledTimes(2);
      expect(await alerts.findAll(undefined, true)).toHaveLength(1);
      await clean();
    });
  });

  it('returns dates as ISO strings, so the digest and the calendar can read them', async () => {
    await runWithTenant('tenant-dates', async () => {
      await adapter.exec('DELETE FROM portfolio_entries WHERE tenant_id = ?', ['tenant-dates']);
      const manager = new PortfolioManager(new PortfolioRepository(adapter));
      const renewalDate = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
      await manager.importRows([{ domain: 'dates-pg.com', renewalDate, renewalCost: 12 }]);
      const outcomes = new OutcomeRepository(adapter);
      const savings = new RenewalSavingsService(outcomes, new PortfolioRepository(adapter));
      const send = vi.fn(async () => undefined);
      const digest = new RenewalDigestService({
        portfolioManager: manager,
        savings,
        mailer: { configured: true, send } as never,
        recipient: vi.fn(async () => ({ to: 'owner@example.com' })),
      });

      expect((await manager.list())[0]?.entry.renewalDate.slice(0, 10)).toBe(renewalDate);
      expect(portfolioToIcs((await manager.list()).map((item) => item.entry))).toContain(
        renewalDate.replace(/-/g, ''),
      );
      expect((await digest.sendForTenant('tenant-dates')).sent).toBe(true);
      expect(send).toHaveBeenCalledTimes(1);
      await adapter.exec('DELETE FROM portfolio_entries WHERE tenant_id = ?', ['tenant-dates']);
    });
  });
});
