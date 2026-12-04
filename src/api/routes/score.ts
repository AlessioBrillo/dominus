// SPDX-License-Identifier: AGPL-3.0-only
import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import type { ScoringEngine } from '../../scoring/scoring-engine.js';
import {
  buildDecisionView,
  hasMonetaryEvidence,
  isTrademarkClear,
  sanitizeScoreForDecision,
} from '../../scoring/decision-contract.js';
import type { TrademarkGate } from '../../trademark/trademark-gate.js';
import { isValidDomain, parseDomain } from '../../utils/domain.js';
import { getRouteParam } from '../route-utils.js';
import { getLogger } from '../../logger.js';
import type { EventRepository } from '../../db/repositories/event-repository.js';

const logger = getLogger();

/** Funnel telemetry is best-effort: it must never fail a successful score. */
async function recordFunnelMilestone(
  repo: EventRepository | undefined,
  tenantId: string,
  domain: string,
  hasReceipts: boolean,
): Promise<void> {
  if (!repo) return;
  try {
    await repo.recordOnce({ tenantId, type: 'first_score', props: { domain } });
    if (hasReceipts) {
      await repo.recordOnce({ tenantId, type: 'first_receipt', props: { domain } });
    }
  } catch (err) {
    logger.warn({ err, type: 'funnel' }, 'Funnel event could not be recorded');
  }
}

export function createScoreRouter(
  engine: ScoringEngine,
  gate?: TrademarkGate,
  eventRepo?: EventRepository,
): Router {
  const router = Router();

  router.get('/:domain', (req: Request, res: Response, next: NextFunction): void => {
    const domain = getRouteParam(req, 'domain');
    if (domain === undefined || !isValidDomain(domain)) {
      res.status(400).json({
        error: { code: 'INVALID_DOMAIN', message: `'${domain ?? ''}' is not a valid domain` },
      });
      return;
    }

    const closeout = req.query['closeout'] === 'true';
    const age = req.query['age'] !== undefined ? Number(req.query['age']) : undefined;
    const backlinks =
      req.query['backlinks'] !== undefined ? Number(req.query['backlinks']) : undefined;
    const wayback = req.query['wayback'] !== undefined ? Number(req.query['wayback']) : undefined;

    const parsed = parseDomain(domain);

    engine
      .score({
        domain,
        tld: parsed.tld,
        sld: parsed.sld,
        isCloseout: closeout,
        domainAge: !isNaN(age!) ? age : undefined,
        backlinks: !isNaN(backlinks!) ? backlinks : undefined,
        waybackSnapshots: !isNaN(wayback!) ? wayback : undefined,
      })
      .then(async (scoreResult) => {
        let trademark: Record<string, unknown> | undefined;

        if (gate !== undefined) {
          try {
            const gateResult = await gate.check(domain);
            trademark = {
              verdict: gateResult.verdict,
              verifiedSources: gateResult.verifiedSources,
              ...(gateResult.matchedMark !== undefined
                ? { matchedMark: gateResult.matchedMark }
                : {}),
              ...(gateResult.matchedOwner !== undefined
                ? { matchedOwner: gateResult.matchedOwner }
                : {}),
              ...(gateResult.partial !== undefined ? { partial: gateResult.partial } : {}),
              ...(gateResult.usptoFailed !== undefined
                ? { usptoFailed: gateResult.usptoFailed }
                : {}),
            };
          } catch {
            trademark = { verdict: 'unverified', verifiedSources: [] };
          }
        }

        const trademarkView =
          trademark !== undefined
            ? {
                verdict: String(trademark['verdict'] ?? 'not-run'),
                partial: trademark['partial'] === true,
              }
            : undefined;
        // The legacy flag must agree with the structured decision: a partial
        // screen or a missing gate is a block, not "not blocked".
        const trademarkBuyBlocked = !isTrademarkClear(trademarkView);

        await recordFunnelMilestone(
          eventRepo,
          req.tenantId ?? 'default',
          domain,
          hasMonetaryEvidence(scoreResult),
        );

        // Defense in depth: the engine keeps its internal figures for
        // analytics, but the served copy never exposes money without a
        // comparable-sales range (ADR-0120). The single shared sanitizer is
        // the same one the CLI, the public router and the onboarding verdicts
        // use, so the surfaces cannot drift apart.
        const decision = buildDecisionView(scoreResult, trademarkView);
        const responseScore = {
          ...sanitizeScoreForDecision(scoreResult, trademarkView),
          recommended: decision.recommended,
        };

        res.json({ domain, score: responseScore, decision, trademark, trademarkBuyBlocked });
      })
      .catch(next);
  });

  return router;
}
