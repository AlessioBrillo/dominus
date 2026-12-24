// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SqliteProvider } from '../../db/provider/sqlite-adapter.js';
import { PortfolioRepository } from '../../db/repositories/portfolio-repository.js';
import { RenewalAlertRepository } from '../../db/repositories/renewal-alert-repository.js';
import { RenewalAlertEngine } from '../renewal-alert-engine.js';
import type { Notifier } from '../../notifiers/notifier.js';
import type { Config } from '../../config.js';
import type { Notification } from '../../types/alert.js';
import { Verdict } from '../../types/portfolio.js';

const DAY = 86_400_000;
const inDays = (days: number): string =>
  new Date(Date.now() + days * DAY).toISOString().slice(0, 10);

describe('RenewalAlertEngine', () => {
  let db: SqliteProvider;
  let portfolio: PortfolioRepository;
  let alerts: RenewalAlertRepository;
  let engine: RenewalAlertEngine;
  let send: ReturnType<typeof vi.fn<(alert: Notification) => Promise<void | false>>>;

  const add = (domain: string, renewalDate: string): Promise<unknown> =>
    portfolio.insert({
      domain,
      tld: 'com',
      acquiredAt: '2025-01-01',
      renewalDate,
      acquisitionCost: 10,
      renewalCost: 12,
      registrar: 'manual',
    });
  /** Runs the daily check on each of the next `days` days. */
  const runDaily = async (days: number): Promise<void> => {
    for (let day = 0; day < days; day++) {
      await engine.checkAll();
      vi.setSystemTime(Date.now() + DAY);
    }
  };

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-10T08:00:00Z') });
    db = SqliteProvider.openInMemory();
    await db.runMigrations();
    portfolio = new PortfolioRepository(db);
    alerts = new RenewalAlertRepository(db);
    send = vi.fn<(alert: Notification) => Promise<void | false>>().mockResolvedValue(undefined);
    engine = new RenewalAlertEngine(
      portfolio,
      alerts,
      { RENEWAL_WARNING_DAYS: 30, RENEWAL_CRITICAL_DAYS: 7 } as Config,
      [{ channel: 'email', send } as Notifier],
    );
  });

  afterEach(async () => {
    vi.useRealTimers();
    await db.close();
  });

  it('writes once per threshold, not once per day', async () => {
    await add('alpha.com', inDays(35));
    await runDaily(50);
    expect(send.mock.calls.map(([alert]) => alert.alertType)).toEqual([
      'renewal_imminent',
      'renewal_critical',
      'renewal_past_due',
    ]);
  });

  it('puts every domain of the day in one message, most urgent first', async () => {
    await add('later.com', inDays(20));
    await add('urgent.com', inDays(3));
    const result = await engine.checkAll();
    expect(result.generated).toBe(2);
    expect(send).toHaveBeenCalledTimes(1);
    const sent = send.mock.calls[0]![0];
    expect(sent.domain).toBe('urgent.com');
    expect(sent.severity).toBe('critical');
    expect(sent.alerts?.map((alert) => alert.domain)).toEqual(['urgent.com', 'later.com']);
  });

  it('keeps a dismissed alert dismissed, until the next renewal cycle', async () => {
    await add('alpha.com', inDays(20));
    await engine.checkAll();
    await alerts.acknowledgeAll();
    await runDaily(3);
    expect(await alerts.findAll(undefined, true)).toEqual([]);

    vi.setSystemTime(Date.now() + 365 * DAY);
    await db.exec('UPDATE portfolio_entries SET renewal_date = ?', [inDays(20)]);
    await engine.checkAll();
    expect(send).toHaveBeenCalledTimes(2);
    expect(await alerts.findAll(undefined, true)).toHaveLength(1);
  });

  it('is silent on decided domains, except a drop still open at 7 days', async () => {
    await add('kept.com', inDays(35));
    await add('dropped.com', inDays(35));
    await portfolio.setDecisions(['kept.com'], Verdict.Keep);
    await portfolio.setDecisions(['dropped.com'], Verdict.Drop);
    await runDaily(50);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0].domain).toBe('dropped.com');
    expect(send.mock.calls[0]![0].message).toContain('auto-renew');
  });

  it('closes the open alert once the domain is decided', async () => {
    await add('alpha.com', inDays(20));
    await engine.checkAll();
    await portfolio.setDecisions(['alpha.com'], Verdict.Keep);
    await engine.checkAll();
    expect(await alerts.findAll(undefined, true)).toEqual([]);
  });

  it('tries again the next day when the delivery failed', async () => {
    await add('alpha.com', inDays(20));
    send.mockResolvedValueOnce(false);
    await runDaily(5);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('keeps a long list readable', async () => {
    for (let i = 0; i < 60; i++) await add(`name${String(i)}.com`, inDays(20));
    await engine.checkAll();
    const sent = send.mock.calls[0]![0];
    expect(sent.details).toContain('and 40 more');
    expect(`${sent.message}${sent.details ?? ''}`.length).toBeLessThan(3500);
  });
});
