// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteProvider } from '../../db/provider/sqlite-adapter.js';
import { PortfolioRepository } from '../../db/repositories/portfolio-repository.js';
import { OutcomeRepository } from '../../db/repositories/outcome-repository.js';
import { RenewalAlertRepository } from '../../db/repositories/renewal-alert-repository.js';
import { RenewalSavingsService } from '../../services/renewal-savings-service.js';
import { PortfolioManager } from '../portfolio-manager.js';
import { PortfolioRdapService } from '../portfolio-rdap-service.js';
import { RenewalAlertEngine } from '../renewal-alert-engine.js';
import { Verdict } from '../../types/portfolio.js';
import type { Notifier } from '../../notifiers/notifier.js';
import type { Config } from '../../config.js';
import type { Notification } from '../../types/alert.js';

const DAY = 86_400_000;
const inDays = (days: number): string =>
  new Date(Date.now() + days * DAY).toISOString().slice(0, 10);

/** The first hour works in every demo. This is what a subscriber sees next. */
describe('the second month', () => {
  let db: SqliteProvider;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-10T08:00:00Z') });
    db = SqliteProvider.openInMemory();
    await db.runMigrations();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await db.close();
  });

  it('keeps decisions, moves the renewed date and stays quiet for 40 days', async () => {
    const repo = new PortfolioRepository(db);
    const outcomes = new OutcomeRepository(db);
    const manager = new PortfolioManager(repo, 25, 60);
    const send = vi
      .fn<(alert: Notification) => Promise<void | false>>()
      .mockResolvedValue(undefined);
    const alerts = new RenewalAlertEngine(
      repo,
      new RenewalAlertRepository(db),
      { RENEWAL_WARNING_DAYS: 30, RENEWAL_CRITICAL_DAYS: 7 } as Config,
      [{ channel: 'email', send } as Notifier],
    );

    await manager.importRows(
      ['kept.com', 'left.com', 'open.com'].map((domain) => ({
        domain,
        renewalDate: inDays(35),
        renewalCost: 12,
        renewalCurrency: 'EUR',
      })),
    );
    // The engine is against all three; the person keeps one and lets one go.
    for (const domain of ['kept.com', 'left.com', 'open.com']) {
      await manager.updateScore(domain, 10, null);
    }
    await manager.decide('kept.com', Verdict.Keep, 'client project');
    await manager.decide('left.com', Verdict.Drop);
    await manager.confirmDrops(['left.com', 'open.com'], outcomes);

    const renewed = inDays(35 + 365);
    const registry = new PortfolioRdapService(
      { confirm: async () => ({ status: 'registered', expiresAt: renewed }) } as never,
      { checkAvailability: vi.fn() } as never,
      repo,
    );
    for (let day = 0; day < 40; day++) {
      await manager.refreshVerdicts();
      await alerts.checkAll();
      if (day === 20) {
        const kept = await repo.findByDomain('kept.com');
        expect(kept).toMatchObject({ decision: 'keep', decisionReason: 'client project' });
        expect(kept?.verdict).toBe('drop');
        await registry.checkOne(kept!);
      }
      vi.setSystemTime(Date.now() + DAY);
    }

    // Renewed: a year ahead, and a new question for the new cycle.
    const kept = await repo.findByDomain('kept.com');
    expect(kept?.renewalDate).toBe(renewed);
    expect(kept?.decision).toBeUndefined();
    // Dropped: archived, with the saving counted once.
    expect((await repo.findByDomain('left.com'))?.closedAs).toBe('dropped');
    expect(await new RenewalSavingsService(outcomes, repo).getRealised()).toMatchObject({
      count: 1,
      realisedAvoidedRenewalEur: 12,
    });
    // Undecided: one message per threshold, and nobody else is written about.
    expect(send.mock.calls.map(([alert]) => [alert.domain, alert.alertType])).toEqual([
      ['open.com', 'renewal_imminent'],
      ['open.com', 'renewal_critical'],
      ['open.com', 'renewal_past_due'],
    ]);
  });
});
