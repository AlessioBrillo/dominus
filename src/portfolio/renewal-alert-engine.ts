// SPDX-License-Identifier: AGPL-3.0-only
import type { PortfolioRepository } from '../db/repositories/portfolio-repository.js';
import type { RenewalAlertRepository } from '../db/repositories/renewal-alert-repository.js';
import { computeRenewalClock } from './renewal-clock.js';
import { AlertType, AlertSeverity } from '../types/alert.js';
import type { InsertRenewalAlertInput, Notification, RenewalAlert } from '../types/alert.js';
import { Verdict } from '../types/portfolio.js';
import type { PortfolioEntry } from '../types/portfolio.js';
import type { Config } from '../config.js';
import type { Notifier } from '../notifiers/notifier.js';
import { sendAlert } from '../notifiers/notifier-router.js';

export interface AlertEngineResult {
  generated: number;
  alerts: RenewalAlert[];
}

/** Telegram refuses a message above 4,096 characters, and nobody reads a longer list. */
const MAX_LISTED = 20;

const keyOf = (alert: { domain: string; alertType: AlertType }): string =>
  `${alert.domain}|${alert.alertType}`;

const isRenewalAlert = (alert: RenewalAlert): boolean => alert.alertType.startsWith('renewal_');

/** One message for the whole run; `alerts` arrives most urgent first. */
function summarise(alerts: RenewalAlert[]): Notification {
  const [first, ...others] = alerts as [RenewalAlert, ...RenewalAlert[]];
  if (others.length === 0) return first;
  const more = alerts.length - MAX_LISTED;
  return {
    domain: first.domain,
    alertType: first.alertType,
    severity: first.severity,
    message: `${alerts.length} domains need attention: ${first.domain} and ${others.length} more`,
    details: [
      ...alerts.slice(0, MAX_LISTED).map((alert) => `- ${alert.message}`),
      ...(more > 0 ? [`- and ${more} more, in the renewal review`] : []),
    ].join('\n'),
    createdAt: new Date().toISOString(),
    alerts: alerts.map(({ domain, alertType, message }) => ({ domain, alertType, message })),
  };
}

export class RenewalAlertEngine {
  constructor(
    private readonly portfolioRepo: PortfolioRepository,
    private readonly alertRepo: RenewalAlertRepository,
    private readonly config: Config,
    private readonly notifiers: Notifier[],
  ) {}

  /**
   * One message per run with the domains that crossed a threshold (30 days,
   * 7 days, the date itself) and were not reported yet for this renewal.
   */
  async checkAll(): Promise<AlertEngineResult> {
    const due = (await this.portfolioRepo.findMonitored())
      .map((entry) => ({ entry, days: computeRenewalClock(entry).daysUntilRenewal }))
      .sort((a, b) => a.days - b.days)
      .map(({ entry, days }) => this.#buildAlertInput(entry, days))
      .filter((input) => input !== null);

    const known = new Map((await this.alertRepo.findAll()).map((alert) => [keyOf(alert), alert]));
    const unreported: { input: InsertRenewalAlertInput; alert: RenewalAlert }[] = [];
    for (const input of due) {
      const previous = known.get(keyOf(input));
      known.delete(keyOf(input));
      const sameRenewal = previous?.renewalDate === input.renewalDate;
      const channels = sameRenewal ? (previous?.notifiedChannels ?? []) : [];
      const alert = await this.alertRepo.upsert(input, channels);
      // The console is the server log: an alert that reached nothing else is tried again.
      const reported = alert.acknowledgedAt !== undefined || channels.some((c) => c !== 'console');
      if (!reported) unreported.push({ input, alert });
    }

    // Decided, renewed or archived since: what is left of the open alerts is stale.
    for (const alert of known.values()) {
      if (alert.id !== undefined && !alert.acknowledgedAt && isRenewalAlert(alert)) {
        await this.alertRepo.acknowledge(alert.id);
      }
    }

    if (unreported.length === 0) return { generated: 0, alerts: [] };
    const channels = await sendAlert(this.notifiers, summarise(unreported.map((u) => u.alert)));
    const alerts: RenewalAlert[] = [];
    for (const { input, alert } of unreported) {
      alerts.push(channels.length > 0 ? await this.alertRepo.upsert(input, channels) : alert);
    }
    return { generated: alerts.length, alerts };
  }

  #buildAlertInput(
    entry: PortfolioEntry,
    daysUntilRenewal: number,
  ): InsertRenewalAlertInput | null {
    const { domain, id: portfolioEntryId, renewalDate, decision } = entry;
    if (!renewalDate || portfolioEntryId === undefined) return null;

    if (decision !== undefined) {
      // A decided domain needs no alert, unless the drop is still to be carried out.
      const reminder =
        decision === Verdict.Drop &&
        daysUntilRenewal > 0 &&
        daysUntilRenewal <= this.config.RENEWAL_CRITICAL_DAYS;
      if (!reminder) return null;
      return {
        domain,
        portfolioEntryId,
        renewalDate,
        alertType: AlertType.RenewalCritical,
        severity: AlertSeverity.Critical,
        message: `You decided to drop ${domain}: switch off auto-renew, it renews in ${daysUntilRenewal} day(s)`,
      };
    }
    if (daysUntilRenewal <= 0) {
      return {
        domain,
        portfolioEntryId,
        renewalDate,
        alertType: AlertType.RenewalPastDue,
        severity: AlertSeverity.Critical,
        message:
          daysUntilRenewal === 0
            ? `Domain ${domain} renews today`
            : `Domain ${domain} renewal is PAST DUE by ${Math.abs(daysUntilRenewal)} day(s)`,
      };
    }
    if (daysUntilRenewal <= this.config.RENEWAL_CRITICAL_DAYS) {
      return {
        domain,
        portfolioEntryId,
        renewalDate,
        alertType: AlertType.RenewalCritical,
        severity: AlertSeverity.Critical,
        message: `Domain ${domain} renews in ${daysUntilRenewal} day(s) — critical`,
        details: `Renewal in ${daysUntilRenewal} days. Action required.`,
      };
    }
    if (daysUntilRenewal <= this.config.RENEWAL_WARNING_DAYS) {
      return {
        domain,
        portfolioEntryId,
        renewalDate,
        alertType: AlertType.RenewalImminent,
        severity: AlertSeverity.Warning,
        message: `Domain ${domain} renews in ${daysUntilRenewal} day(s)`,
        details: `Renewal window: ${daysUntilRenewal} days remaining.`,
      };
    }

    return null;
  }
}
