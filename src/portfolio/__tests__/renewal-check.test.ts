// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';
import { runRenewalCheck } from '../renewal-check.js';
import { DEFAULT_DROP_VERDICT_CONFIG } from '../drop-verdict-engine.js';

describe('runRenewalCheck', () => {
  it('drops a weak name due soon and sums only the renewals it would skip', async () => {
    const score = vi.fn(async (domain: string) => (domain === 'weak.com' ? 0.1 : 0.8));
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

  it('leaves a name it cannot score undecided instead of dropping it', async () => {
    const score = vi.fn().mockRejectedValue(new Error('provider down'));
    const result = await runRenewalCheck(
      [{ domain: 'weak.com', renewalCost: 12 }],
      score,
      DEFAULT_DROP_VERDICT_CONFIG,
    );

    expect(result.rows[0]?.verdict).toBe('reprice');
    expect(result.projectedSaving).toBe(0);
  });
});
