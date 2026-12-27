// SPDX-License-Identifier: AGPL-3.0-only
import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import type { DatabaseProvider } from '../../db/provider/interface.js';
import type { ScoringEngine } from '../../scoring/scoring-engine.js';
import {
  buildDecisionView,
  hasMarketEvidence,
  sanitizeScoreForDecision,
  isProvisional,
} from '../../scoring/decision-contract.js';
import { GateVerdict, type TrademarkGate } from '../../trademark/trademark-gate.js';
import type { PortfolioManager } from '../../portfolio/portfolio-manager.js';
import { IMPORT_TOO_LARGE, MAX_IMPORT_ROWS } from './portfolio.js';
import { parseDomain } from '../../utils/domain.js';
import { toBatches } from '../../utils/array.js';
import { getLogger } from '../../logger.js';
import type { EventRepository } from '../../db/repositories/event-repository.js';

const logger = getLogger();

/**
 * Activation milestones feed the operator funnel (ADR-0117). Telemetry is
 * best-effort: a failed INSERT must never turn a successful wizard step into
 * a 500 for the customer.
 */
async function recordMilestone(
  repo: EventRepository | undefined,
  tenantId: string,
  type: 'first_score' | 'portfolio_import',
  props: Record<string, unknown>,
): Promise<void> {
  if (!repo) return;
  try {
    await repo.recordOnce({ tenantId, type, props });
  } catch (err) {
    logger.warn({ err, type }, 'Funnel milestone could not be recorded');
  }
}

const SAMPLE_DOMAINS = [
  {
    domain: 'vintagecoffee.com',
    tld: '.com',
    sld: 'vintagecoffee',
    age: 14,
    backlinks: 420,
    wayback: 180,
  },
  { domain: 'oldmaproom.net', tld: '.net', sld: 'oldmaproom', age: 9, backlinks: 75, wayback: 40 },
  {
    domain: 'greenharvest.io',
    tld: '.io',
    sld: 'greenharvest',
    age: 6,
    backlinks: 210,
    wayback: 95,
  },
] as const;

/** Verdicts computed while the person waits; the rest is queued. */
const INLINE_VERDICTS = 25;

const portfolioImportSchema = z.object({
  domains: z
    .array(
      z.object({
        domain: z.string().min(1).max(255),
        tld: z.string().min(1).max(255),
        acquiredAt: z.string().min(1),
        renewalDate: z.string().min(1),
        acquisitionCost: z.number().nonnegative().default(0),
        renewalCost: z.number().nonnegative().default(0),
        renewalCurrency: z
          .string()
          .regex(/^[A-Za-z]{3}$/)
          .default('EUR'),
        registrar: z.string().min(1).default('manual'),
        costIsDefault: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(MAX_IMPORT_ROWS, IMPORT_TOO_LARGE),
});

const wizardStateSchema = z.object({
  currentStep: z.string().min(1).max(50),
  stepData: z.record(z.string(), z.unknown()).optional(),
});

export function createOnboardingRouter(
  db: DatabaseProvider,
  engine: ScoringEngine,
  trademarkGate: TrademarkGate | undefined,
  portfolioManager: PortfolioManager,
  eventRepo?: EventRepository,
  /**
   * Engine for the synthetic sample run. It must use local providers: a
   * demo must never wait on a rate-limited third-party API (ADR-0115).
   */
  sampleEngine: ScoringEngine = engine,
  /** Queue the rescore of what the import did not score inline. */
  enqueueRescore?: () => Promise<string>,
): Router {
  const router = Router();

  router.post(
    '/sample-run',
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const tid = req.tenantId ?? 'default';
        const results = await Promise.all(
          SAMPLE_DOMAINS.map(async (d) => {
            const score = await sampleEngine.score({
              domain: d.domain,
              tld: d.tld,
              sld: d.sld,
              isCloseout: true,
              domainAge: d.age,
              backlinks: d.backlinks,
              waybackSnapshots: d.wayback,
            });

            let trademark: {
              verdict: string;
              verifiedSources: unknown;
              partial?: boolean | undefined;
            } | null = null;
            if (trademarkGate) {
              try {
                const gateResult = await trademarkGate.check(d.domain);
                trademark = {
                  verdict: gateResult.verdict,
                  verifiedSources: gateResult.verifiedSources,
                  partial: gateResult.partial,
                };
              } catch {
                trademark = { verdict: 'unverified', verifiedSources: [] };
              }
            }

            return {
              domain: d.domain,
              score: sanitizeScoreForDecision(score, trademark ?? undefined),
              trademark,
            };
          }),
        );

        await db.exec('INSERT INTO events (tenant_id, type, props) VALUES (?, ?, ?)', [
          tid,
          'sample_run_viewed',
          JSON.stringify({ sampleCount: SAMPLE_DOMAINS.length }),
        ]);
        // A canned sample is not the user's first score: the ADR-0120 funnel counts real work only.

        res.json({ results, sampleCount: SAMPLE_DOMAINS.length });
      } catch (err: unknown) {
        next(err);
      }
    },
  );

  /**
   * POST /portfolio/import — Import domains into the portfolio, score them,
   * and return verdicts with annual savings calculation.
   */
  router.post(
    '/portfolio/import',
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const parsed = portfolioImportSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            error: {
              code: 'VALIDATION_ERROR',
              message:
                parsed.error.issues.find((issue) => issue.message === IMPORT_TOO_LARGE)?.message ??
                'Invalid portfolio import payload',
              issues: parsed.error.issues,
            },
          });
          return;
        }

        const { domains } = parsed.data;
        const verdicts: Array<{
          domain: string;
          verdict: string;
          weightedScore: number;
          expectedValue: number | null;
          confidence: number;
          suggestedBuyMax: number | null;
          suggestedListPrice: number | null;
          rangeText: string;
          monetaryFiguresAllowed: boolean;
          trademarkClear: boolean;
          renewalCost: number;
          renewalCurrency: string;
        }> = [];
        let keep = 0;
        let drop = 0;
        let reprice = 0;
        let undecided = 0;
        // Never add dollars to euros: savings are kept per currency.
        const savingsByCurrency: Record<string, number> = {};
        const errors: Array<{ domain: string; error: string }> = [];
        const imported = await portfolioManager.importRows(domains);
        for (const domain of imported.invalid) {
          errors.push({ domain, error: 'Invalid domain format' });
        }
        // The decisions due soonest are answered now; a long list is finished
        // by the worker, because scoring it here would outlive the request.
        const byDomain = new Map(domains.map((item) => [item.domain, item]));
        const inline = imported.added.slice(0, INLINE_VERDICTS);
        const pending = imported.added.length - inline.length;
        let provisional = false;
        const scoreOne = async (item: (typeof domains)[number]): Promise<void> => {
          try {
            const parsedDomain = parseDomain(item.domain);
            const scoreResult = await engine.score({
              domain: item.domain,
              tld: parsedDomain.tld,
              sld: parsedDomain.sld,
              isCloseout: false,
              renewalCost: item.renewalCost,
            });
            provisional ||= isProvisional(scoreResult);
            const decisionForPrice = buildDecisionView(scoreResult);
            // The score and its (evidence-backed) list price are persisted so
            // the verdict comes from the same engine as the monthly review.
            const applied = await portfolioManager.applyScore(
              item.domain,
              Math.round(scoreResult.weightedScore * 100),
              decisionForPrice.suggestedListPrice,
              hasMarketEvidence(scoreResult),
            );

            // No gate, a partial screen or an unanswered source is never a
            // clear verdict: withhold the buy figure in all three cases.
            let trademarkClear = false;
            if (trademarkGate) {
              try {
                const gateResult = await trademarkGate.check(item.domain);
                trademarkClear =
                  gateResult.verdict === GateVerdict.Clear && gateResult.partial !== true;
              } catch {
                trademarkClear = false;
              }
            }

            const verdict: string = applied.verdict;
            // A verdict shown to a customer is a decision surface: it carries
            // no money unless comparable sales back it up, and no buy figure
            // unless the trademark gate positively cleared (ADR-0115).
            const decision = buildDecisionView(scoreResult, {
              verdict: trademarkClear ? 'clear' : 'unverified',
            });

            if (verdict === 'drop') {
              drop++;
              const code = item.renewalCurrency.toUpperCase();
              savingsByCurrency[code] = (savingsByCurrency[code] ?? 0) + item.renewalCost;
            } else if (verdict === 'reprice') {
              reprice++;
            } else if (verdict === 'undecided') {
              undecided++;
            } else {
              keep++;
            }

            verdicts.push({
              domain: item.domain,
              verdict,
              weightedScore: scoreResult.weightedScore,
              expectedValue: decision.expectedValue,
              confidence: scoreResult.confidence,
              suggestedBuyMax: decision.suggestedBuyMax,
              suggestedListPrice: decision.suggestedListPrice,
              rangeText: decision.rangeText,
              monetaryFiguresAllowed: decision.monetaryFiguresAllowed,
              trademarkClear,
              renewalCost: item.renewalCost,
              renewalCurrency: item.renewalCurrency.toUpperCase(),
            });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            logger.warn({ domain: item.domain, err }, 'Portfolio import failed for domain');
            errors.push({ domain: item.domain, error: message });
          }
        };
        for (const batch of toBatches(inline, 5)) {
          await Promise.all(batch.map((domain) => scoreOne(byDomain.get(domain)!)));
        }
        if (pending > 0 || provisional) {
          await enqueueRescore?.().catch((err: unknown) => {
            logger.warn({ err }, 'Rescore after the onboarding import could not be queued');
          });
        }

        await db.exec('INSERT INTO events (tenant_id, type, props) VALUES (?, ?, ?)', [
          req.tenantId ?? 'default',
          'portfolio_imported',
          JSON.stringify({ imported: imported.added.length, errors: errors.length }),
        ]);
        await recordMilestone(eventRepo, req.tenantId ?? 'default', 'portfolio_import', {
          imported: imported.added.length,
        });

        res.status(201).json({
          imported: imported.added.length,
          updated: imported.updated.length,
          pending,
          errors: errors.length > 0 ? errors : undefined,
          // Rows left out because the plan allowance is full: the client shows
          // the upgrade prompt from this, not from guessing.
          overLimit: imported.overLimit,
          verdicts,
          summary: {
            keep,
            drop,
            reprice,
            undecided,
            annualSavingsEur: savingsByCurrency['EUR'] ?? 0,
            annualSavingsByCurrency: savingsByCurrency,
          },
        });
      } catch (err: unknown) {
        next(err);
      }
    },
  );

  /**
   * GET /state — Get the current onboarding wizard state.
   */
  router.get('/state', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const tid = req.tenantId ?? 'default';
      const row = await db.queryOne<{
        current_step: string;
        step_data: string | null;
        completed_at: string | null;
      }>('SELECT current_step, step_data, completed_at FROM onboarding_state WHERE tenant_id = ?', [
        tid,
      ]);

      if (!row) {
        res.json({ currentStep: 'welcome', stepData: null, completedAt: null });
        return;
      }

      res.json({
        currentStep: row.current_step,
        stepData: row.step_data ? JSON.parse(row.step_data) : null,
        completedAt: row.completed_at,
      });
    } catch (err: unknown) {
      next(err);
    }
  });

  /**
   * PATCH /state — Update the onboarding wizard state.
   */
  router.patch('/state', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const tid = req.tenantId ?? 'default';
      const parsed = wizardStateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid wizard state payload',
            issues: parsed.error.issues,
          },
        });
        return;
      }

      const { currentStep, stepData } = parsed.data;
      await db.exec(
        `INSERT INTO onboarding_state (tenant_id, current_step, step_data, updated_at)
         VALUES (?, ?, ?, CURRENT_TIMESTAMP)
         ON CONFLICT(tenant_id) DO UPDATE SET
           current_step = excluded.current_step,
           step_data = excluded.step_data,
           updated_at = CURRENT_TIMESTAMP`,
        [tid, currentStep, stepData ? JSON.stringify(stepData) : null],
      );

      if (currentStep === 'complete') {
        await db.exec(
          'UPDATE onboarding_state SET completed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE tenant_id = ?',
          [tid],
        );
        await db.exec('INSERT INTO events (tenant_id, type, props) VALUES (?, ?, ?)', [
          tid,
          'onboarding_completed',
          JSON.stringify({}),
        ]);
      }

      res.json({ currentStep, saved: true });
    } catch (err: unknown) {
      next(err);
    }
  });

  return router;
}
