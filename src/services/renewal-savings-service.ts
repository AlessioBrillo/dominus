// SPDX-License-Identifier: AGPL-3.0-only
import type { OutcomeRepository } from '../db/repositories/outcome-repository.js';
import type { PortfolioRepository } from '../db/repositories/portfolio-repository.js';
import type { Outcome } from '../types/outcome.js';

export interface RealisedRenewalSaving {
  domain: string;
  occurredAt: string;
  renewalDate: string;
  amountEur: number;
}

export interface RenewalSavingsSummary {
  /** Sum of renewal costs that were demonstrably avoided. Never projected. */
  realisedAvoidedRenewalEur: number;
  count: number;
  events: RealisedRenewalSaving[];
}

/**
 * Reports renewal money actually avoided, not an estimate of what might have
 * been saved. A dropped domain counts only when all three conditions hold:
 *
 * 1. a `dropped` outcome exists;
 * 2. the drop happened BEFORE the recorded renewal date (a drop after the
 *    registrar already charged the renewal saved nothing);
 * 3. no later `renewed` outcome reverses the decision.
 *
 * A portfolio entry must still exist for the domain. Hard-deleted entries
 * cascade-delete their outcomes, and an entry without a verifiable renewal
 * date is deliberately excluded: an unverifiable saving is not a saving.
 *
 * This is the money figure behind the renewal-triage product. It is kept in
 * one service so the API, CLI and digest cannot each invent their own rule.
 */
export class RenewalSavingsService {
  constructor(
    private readonly outcomeRepo: OutcomeRepository,
    private readonly portfolioRepo: PortfolioRepository,
  ) {}

  async getRealised(): Promise<RenewalSavingsSummary> {
    const outcomes = await this.outcomeRepo.findAll();
    const byDomain = new Map<string, Outcome[]>();
    for (const outcome of outcomes) {
      const list = byDomain.get(outcome.domain) ?? [];
      list.push(outcome);
      byDomain.set(outcome.domain, list);
    }

    const events: RealisedRenewalSaving[] = [];
    // One avoided renewal per domain and renewal cycle. Without this guard a
    // repeated drop before the same renewal date would be counted twice.
    const countedCycles = new Set<string>();
    for (const [domain, domainOutcomes] of byDomain) {
      const entry = await this.portfolioRepo.findByDomain(domain);
      if (entry === null) continue;

      const renewalTime = new Date(entry.renewalDate).getTime();
      if (!Number.isFinite(renewalTime)) continue;

      for (const outcome of domainOutcomes) {
        if (outcome.type !== 'dropped') continue;
        const dropTime = new Date(outcome.occurredAt).getTime();
        if (!Number.isFinite(dropTime) || dropTime >= renewalTime) continue;

        const reversed = domainOutcomes.some(
          (other) => other.type === 'renewed' && new Date(other.occurredAt).getTime() > dropTime,
        );
        if (reversed) continue;

        const cycleKey = `${domain}|${entry.renewalDate}`;
        if (countedCycles.has(cycleKey)) continue;

        // Only euros are summed into a euro figure: a non-EUR renewal is not
        // converted, so it stays out of the total even when an older receipt
        // recorded its native amount in the EUR-named column (ADR-0123).
        if ((entry.renewalCurrency ?? 'EUR').toUpperCase() !== 'EUR') continue;

        // Use the cost recorded at drop time, not the current editable value:
        // a later correction to the portfolio must not rewrite history.
        const recordedCost = outcome.totalRenewalCostEur ?? 0;
        const amountEur = Math.max(0, recordedCost > 0 ? recordedCost : entry.renewalCost);
        if (amountEur <= 0) continue;
        countedCycles.add(cycleKey);

        events.push({
          domain,
          occurredAt: outcome.occurredAt,
          renewalDate: entry.renewalDate,
          amountEur,
        });
      }
    }

    const total = events.reduce((sum, event) => sum + event.amountEur, 0);
    return {
      realisedAvoidedRenewalEur: Math.round(total * 100) / 100,
      count: events.length,
      events: events.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)),
    };
  }
}
