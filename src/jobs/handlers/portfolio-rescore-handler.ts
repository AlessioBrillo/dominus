// SPDX-License-Identifier: AGPL-3.0-only
import type { PortfolioManager } from '../../portfolio/portfolio-manager.js';
import type {
  PortfolioRescorePayload,
  PortfolioRescoreResult,
  JobHandler,
} from '../../types/job-queue.js';
import { DomainNotFoundError } from '../../types/errors.js';
import { getLogger } from '../../logger.js';

const logger = getLogger();

export interface PortfolioRescoreHandlerDeps {
  portfolioManager: PortfolioManager;
}

export class PortfolioRescoreHandler implements JobHandler<
  PortfolioRescorePayload,
  PortfolioRescoreResult
> {
  readonly jobType = 'PORTFOLIO_RESCORE' as const;

  constructor(private readonly deps: PortfolioRescoreHandlerDeps) {}

  async handle(payload: PortfolioRescorePayload): Promise<PortfolioRescoreResult> {
    logger.info({ domain: payload.domain }, 'PortfolioRescoreHandler: starting rescore');

    let result;
    try {
      result = await this.deps.portfolioManager.rescoreAll(payload.domain);
    } catch (err: unknown) {
      if (!(err instanceof DomainNotFoundError)) throw err;
      return {
        rescored: 0,
        totalDurationMs: 0,
        errors: [{ domain: err.domain, error: 'Not found in portfolio' }],
      };
    }

    const errors = result.results
      .filter((r) => r.error)
      .map((r) => ({ domain: r.domain, error: r.error! }));

    logger.info(
      { rescored: result.results.length, errors: errors.length },
      'PortfolioRescoreHandler: completed',
    );
    return { rescored: result.results.length, totalDurationMs: result.totalDurationMs, errors };
  }
}
