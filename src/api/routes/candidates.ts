// SPDX-License-Identifier: AGPL-3.0-only
import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import type { PipelineRunService } from '../../app/pipeline-run-service.js';
import type { CandidateRepository } from '../../db/repositories/candidate-repository.js';
import type { DatabaseProvider } from '../../db/provider/interface.js';
import {
  CandidateStatus,
  type CloseoutEntry,
  type DomainCandidate,
} from '../../types/candidate.js';
import type { ScoreResult } from '../../types/score.js';
import type { ScoringRepository, ScoringRow } from '../../db/repositories/scoring-repository.js';
import { sanitizeScoreForDecision, type DecisionScore } from '../../scoring/decision-contract.js';
import { isValidDomain } from '../../utils/domain.js';
import { getRouteParam } from '../route-utils.js';
import { validate } from '../middleware/validate.js';

const runBodySchema = z.object({
  keywords: z.array(z.string()).optional(),
  brandableNames: z.array(z.string()).optional(),
  closeoutDomains: z.array(z.string()).optional(),
  closeoutEntries: z
    .array(
      z.object({
        domain: z.string().min(1),
        domainAge: z.number().optional(),
        backlinks: z.number().optional(),
        waybackSnapshots: z.number().optional(),
      }),
    )
    .optional(),
});

/** The stored score, with the same money and trademark gating as a live one. */
function servedScore(row: ScoringRow, candidate: DomainCandidate): DecisionScore {
  const score = {
    domain: candidate.domain,
    expectedValue: row.expected_value,
    confidence: row.confidence,
    suggestedBuyMax: row.suggested_buy_max,
    suggestedListPrice: row.suggested_list_price,
    weightedScore: row.weighted_score,
    recommended: row.recommended === 1,
    breakdown: JSON.parse(row.signal_scores) as ScoreResult['breakdown'],
    scoredAt: row.scored_at,
    signalStatus: [],
    ...(row.value_range
      ? { valueRange: JSON.parse(row.value_range) as ScoreResult['valueRange'] }
      : {}),
  } as unknown as ScoreResult;
  // 'recommended' is only reachable through a fully clear trademark gate.
  const cleared = candidate.status === CandidateStatus.Recommended;
  return sanitizeScoreForDecision(score, cleared ? { verdict: 'clear' } : undefined);
}

export function createCandidatesRouter(
  runService: PipelineRunService,
  candidateRepo: CandidateRepository,
  db?: DatabaseProvider,
  scoringRepo?: ScoringRepository,
): Router {
  const router = Router();

  router.get('/', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const runId = typeof req.query['runId'] === 'string' ? req.query['runId'] : '';
      if (runId === '') {
        res.status(400).json({
          error: { code: 'BAD_REQUEST', message: 'runId query parameter is required' },
        });
        return;
      }
      const candidates = await candidateRepo.findByRunId(runId);
      res.json({
        candidates: await Promise.all(
          candidates.map(async (candidate) => {
            const row =
              candidate.id === undefined
                ? null
                : await scoringRepo?.findLatestByCandidate(candidate.id);
            return row ? { ...candidate, scoreResult: servedScore(row, candidate) } : candidate;
          }),
        ),
      });
    } catch (err: unknown) {
      next(err);
    }
  });

  router.post(
    '/run',
    validate({ body: runBodySchema }),
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const body = req.body as z.infer<typeof runBodySchema>;

        const result = await runService.runSync({
          keywords: body.keywords,
          brandableNames: body.brandableNames,
          closeoutDomains: body.closeoutDomains,
          closeoutEntries: body.closeoutEntries as CloseoutEntry[] | undefined,
        });

        res.json({
          runId: result.runId,
          recommended: result.recommended,
          stageSummary: result.stageSummary,
          totalDurationMs: result.totalDurationMs,
          persistence: result.persistence,
        });
      } catch (err: unknown) {
        next(err);
      }
    },
  );

  /**
   * The 'pass' half of the buy/pass decision. It is a first-party event, not
   * a portfolio mutation: a passed candidate is still available, we simply
   * decided not to act on it. Telemetry is best-effort only when the
   * deployment has no database wired; in the application it is an INSERT
   * inside the tenant context.
   */
  router.post(
    '/:domain/pass',
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const domain = getRouteParam(req, 'domain');
        if (domain === undefined || !isValidDomain(domain)) {
          res.status(400).json({
            error: { code: 'INVALID_DOMAIN', message: 'a valid domain is required' },
          });
          return;
        }
        if (db !== undefined) {
          await db.exec('INSERT INTO events (tenant_id, type, props) VALUES (?, ?, ?)', [
            req.tenantId ?? 'default',
            'candidate_passed',
            JSON.stringify({ domain }),
          ]);
        }
        res.json({ ok: true, domain });
      } catch (err: unknown) {
        next(err);
      }
    },
  );

  return router;
}
