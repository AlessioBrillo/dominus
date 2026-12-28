// SPDX-License-Identifier: AGPL-3.0-only
import type { Mailer } from '../providers/email/mailer.js';
import { getLogger } from '../logger.js';
import type { PortfolioManager, PortfolioSummary } from '../portfolio/portfolio-manager.js';
import { describeConversion } from '../portfolio/renewal-cost.js';
import { Verdict } from '../types/portfolio.js';
import type { EmailRecipient } from './tenant-notification-service.js';

const logger = getLogger();

export interface RenewalDigestSummary {
  sent: boolean;
  domainCount: number;
  renewingSoon: number;
  realisedAvoidedRenewalEur: number;
}

interface RenewalDigestDeps {
  portfolioManager: PortfolioManager;
  savings: {
    getRealised(): Promise<{
      realisedAvoidedRenewalEur: number;
      count: number;
      unconvertedCount?: number;
    }>;
  };
  mailer: Mailer | undefined;
  /** Product-event sink for the validation evidence (ADR-0120). */
  events?: { record(event: { tenantId: string; type: string }): Promise<void> };
  /** Where the digest goes, or undefined when the tenant turned it off. */
  recipient: (tenantId: string) => Promise<EmailRecipient | undefined>;
  /** Public origin of the app, for the link back to the renewal review. */
  appUrl?: string | undefined;
  /** Who sends the email (the operator named in the legal notice). */
  sender?: string | undefined;
  /** Look-ahead window in days. Default 60. */
  horizonDays?: number;
}

function costText({ entry, renewalEur }: PortfolioSummary): string {
  if (!(entry.renewalCost > 0)) return '';
  const converted = renewalEur ? describeConversion(renewalEur) : '';
  return converted
    ? ` at ${converted}`
    : ` at ${entry.renewalCurrency ?? 'EUR'} ${entry.renewalCost.toFixed(2)}`;
}

function daysUntil(renewalDate: string): number | undefined {
  const value = Date.parse(`${renewalDate.slice(0, 10)}T00:00:00.000Z`);
  if (Number.isNaN(value)) return undefined;
  const today = Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
  return Math.ceil((value - today) / 86_400_000);
}

/**
 * The monthly renewal digest (ADR-0120). It reports the domains that need a
 * decision and the money already saved. It never quotes a projected saving:
 * only recorded drops before their renewal date count.
 */
export class RenewalDigestService {
  constructor(private readonly deps: RenewalDigestDeps) {}

  async sendForTenant(tenantId: string): Promise<RenewalDigestSummary> {
    const entries = await this.deps.portfolioManager.listMonitored();
    const horizon = this.deps.horizonDays ?? 60;
    const due = entries
      .map((item) => ({ ...item, days: daysUntil(item.entry.renewalDate) }))
      .filter((item): item is typeof item & { days: number } => item.days !== undefined)
      .filter((item) => item.days <= horizon)
      .sort((a, b) => a.days - b.days);
    const soon = due.filter((item) => item.days >= 0);
    const undecided = soon.filter((item) => item.entry.decision === undefined);
    const toDrop = soon.filter((item) => item.entry.decision === Verdict.Drop);
    const overdue = due.filter((item) => item.days < 0);
    const section = (title: string, lines: string[]): string[] =>
      lines.length > 0 ? ['', title, ...lines] : [];

    const savings = await this.deps.savings.getRealised();
    const summary: RenewalDigestSummary = {
      sent: false,
      domainCount: entries.length,
      renewingSoon: soon.length,
      realisedAvoidedRenewalEur: savings.realisedAvoidedRenewalEur,
    };

    // An empty workspace has nothing to review: a digest saying so is noise.
    if (!this.deps.mailer?.configured || entries.length === 0) return summary;

    let recipient: EmailRecipient | undefined;
    try {
      recipient = await this.deps.recipient(tenantId);
    } catch (error) {
      logger.warn({ error, tenantId }, 'Could not resolve the renewal digest recipient');
      return summary;
    }
    if (!recipient) return summary;

    const lines = [
      `You track ${String(entries.length)} domain(s). ${String(soon.length)} renew within ${String(horizon)} days.`,
      ...section(
        'Domains needing a decision:',
        undecided.map(
          (item) =>
            `- ${item.entry.domain} — renews in ${String(item.days)} day(s)${costText(item)}, ${item.entry.verdict === Verdict.Undecided ? 'no market evidence: your call' : `verdict: ${item.entry.verdict}`}`,
        ),
      ),
      ...section(
        'Decided to drop — switch off auto-renew, then confirm:',
        toDrop.map((item) => `- ${item.entry.domain} — renews in ${String(item.days)} day(s)`),
      ),
      ...section(
        'Past their renewal date — did you renew them?',
        overdue.map((item) => `- ${item.entry.domain} — was due ${String(-item.days)} day(s) ago`),
      ),
      '',
      `Renewal money already saved: €${savings.realisedAvoidedRenewalEur.toFixed(2)} (${String(savings.count)} recorded drop(s)).`,
      'This is realised money, not a projection.',
      ...(savings.unconvertedCount
        ? [
            `${String(savings.unconvertedCount)} more drop(s) are not counted: no exchange rate to euro when they were recorded.`,
          ]
        : []),
      ...(this.deps.appUrl
        ? ['', `Review and decide: ${this.deps.appUrl.replace(/\/$/, '')}/renewal-review`]
        : []),
      '',
      '--',
      `You receive this because you track domains in DOMINUS${this.deps.sender ? ` (sent by ${this.deps.sender})` : ''}.`,
      ...(recipient.unsubscribeUrl
        ? [`Stop this digest: ${recipient.unsubscribeUrl}`]
        : ['Turn this digest off in Settings → Notifications.']),
    ];

    try {
      await this.deps.mailer.send({
        to: recipient.to,
        subject: 'Your DOMINUS renewal review',
        text: `${lines.join('\n')}\n`,
        ...(recipient.headers ? { headers: recipient.headers } : {}),
      });
      summary.sent = true;
      await this.deps.events?.record({ tenantId, type: 'digest_sent' });
    } catch (error) {
      logger.warn({ error, tenantId }, 'Renewal digest could not be delivered');
    }
    return summary;
  }
}
