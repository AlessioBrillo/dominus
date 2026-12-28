// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';
import { runRenewalCheck } from '../renewal-check.js';
import type { ScoreResult } from '../../types/score.js';
import { DEFAULT_DROP_VERDICT_CONFIG } from '../drop-verdict-engine.js';

const scored = (weightedScore: number, demand: 'measured' | 'estimated'): ScoreResult =>
  ({
    weightedScore,
    signalStatus: [{ name: 'commercial', available: true, quality: demand }],
  }) as unknown as ScoreResult;

describe('runRenewalCheck', () => {
  it('drops a weak name due soon and sums only the renewals it would skip', async () => {
    const score = vi.fn(async (domain: string) =>
      scored(domain === 'weak.com' ? 0.1 : 0.8, 'measured'),
    );
    const result = await runRenewalCheck(
      [
        { domain: 'weak.com', renewalCost: 12 },
        { domain: 'strong.com', renewalCost: 20 },
      ],
      score,
      DEFAULT_DROP_VERDICT_CONFIG,
    );

    expect(result.rows.map((r) => r.verdict)).toEqual(['drop', 'keep']);
    expect(result.projectedSaving).toBe(12);
  });

  it('does not call a good-looking name a keep without market evidence', async () => {
    const result = await runRenewalCheck(
      [
        { domain: 'weak.com', renewalCost: 12 },
        { domain: 'zxqkvbn.com', renewalCost: 20 },
      ],
      async (domain) => scored(domain === 'weak.com' ? 0.1 : 0.65, 'estimated'),
      DEFAULT_DROP_VERDICT_CONFIG,
    );
    expect(result.rows.map((r) => r.verdict)).toEqual(['drop', 'undecided']);
    expect(result.rows[0]?.reason).toContain('based on the name only');
  });

  it('leaves a name it cannot score undecided instead of dropping it', async () => {
    const score = vi.fn().mockRejectedValue(new Error('provider down'));
    const result = await runRenewalCheck(
      [{ domain: 'weak.com', renewalCost: 12 }],
      score,
      DEFAULT_DROP_VERDICT_CONFIG,
    );

    expect(result.rows[0]?.verdict).toBe('undecided');
    expect(result.projectedSaving).toBe(0);
  });
});
