// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi } from 'vitest';
import { DomainNotFoundError } from '../../../types/errors.js';
import { PortfolioRescoreHandler } from '../portfolio-rescore-handler.js';

describe('PortfolioRescoreHandler', () => {
  const handlerWith = (rescoreAll: ReturnType<typeof vi.fn>): PortfolioRescoreHandler =>
    new PortfolioRescoreHandler({ portfolioManager: { rescoreAll } } as any);

  it.each([undefined, 'example.com'])(
    'rescores through the manager, which persists the result (domain: %s)',
    async (domain) => {
      const rescoreAll = vi
        .fn()
        .mockResolvedValue({ results: [{ domain: 'example.com' }], totalDurationMs: 5 });
      const result = await handlerWith(rescoreAll).handle(domain ? { domain } : {});
      expect(rescoreAll).toHaveBeenCalledWith(domain);
      expect(result.rescored).toBe(1);
    },
  );

  it('returns an error when the domain is not in the portfolio', async () => {
    const rescoreAll = vi.fn().mockRejectedValue(new DomainNotFoundError('missing.com'));
    const result = await handlerWith(rescoreAll).handle({ domain: 'missing.com' });
    expect(result.rescored).toBe(0);
    expect(result.errors).toEqual([{ domain: 'missing.com', error: 'Not found in portfolio' }]);
  });

  it('reports rescore errors', async () => {
    const rescoreAll = vi.fn().mockResolvedValue({
      results: [{ domain: 'bad.com', error: 'TM gate failed' }],
      totalDurationMs: 100,
    });
    const result = await handlerWith(rescoreAll).handle({ domain: 'bad.com' });
    expect(result.errors).toEqual([{ domain: 'bad.com', error: 'TM gate failed' }]);
  });

  it('has the correct jobType', () => {
    const handler = new PortfolioRescoreHandler({
      portfolioManager: {},
    } as any);
    expect(handler.jobType).toBe('PORTFOLIO_RESCORE');
  });
});
