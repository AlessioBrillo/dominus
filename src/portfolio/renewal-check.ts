// SPDX-License-Identifier: AGPL-3.0-only
import { computeDropVerdict, type DropVerdictConfig } from './drop-verdict-engine.js';
import { Verdict, type PortfolioEntry } from '../types/portfolio.js';

export interface RenewalCheckRow {
  domain: string;
  renewalCost: number;
  /** ISO date. Absent means "assume it renews within 30 days". */
  renewalDate?: string | undefined;
}

export interface RenewalCheckResult {
  rows: Array<{ domain: string; verdict: Verdict; reason: string; renewalCost: number }>;
  /** Renewals the Drop verdicts would skip. A projection, never a realised saving. */
  projectedSaving: number;
}

/**
 * Keep / drop / reprice for a pasted list, with the same verdict engine as the
 * portfolio and nothing persisted. Backs the public demo and the sample list.
 */
export async function runRenewalCheck(
  rows: RenewalCheckRow[],
  weightedScore: (domain: string) => Promise<number>,
  config: DropVerdictConfig,
): Promise<RenewalCheckResult> {
  const inThirtyDays = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  const checked = await Promise.all(
    rows.map(async (row) => {
      let currentScore: number | undefined;
      try {
        currentScore = Math.round((await weightedScore(row.domain)) * 100);
      } catch {
        currentScore = undefined; // unscored is never a drop
      }
      const entry = {
        domain: row.domain,
        renewalCost: row.renewalCost,
        renewalDate: row.renewalDate ?? inThirtyDays,
        acquisitionCost: 0,
        currentScore,
      } as PortfolioEntry;
      const { verdict, reason } = computeDropVerdict(entry, config);
      return {
        domain: row.domain,
        verdict,
        reason: currentScore === undefined ? 'Could not be scored right now' : reason,
        renewalCost: row.renewalCost,
      };
    }),
  );
  return {
    rows: checked,
    projectedSaving: checked
      .filter((r) => r.verdict === Verdict.Drop)
      .reduce((sum, r) => sum + r.renewalCost, 0),
  };
}
