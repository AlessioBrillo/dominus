// SPDX-License-Identifier: AGPL-3.0-only
import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import type { PortfolioManager } from '../../portfolio/portfolio-manager.js';
import type { OutcomeRepository } from '../../db/repositories/outcome-repository.js';
import type { RenewalSavingsService } from '../../services/renewal-savings-service.js';
import type { EventRepository } from '../../db/repositories/event-repository.js';
import { getLogger } from '../../logger.js';
import { Verdict, type PortfolioEntry } from '../../types/portfolio.js';
import { isOutcomeType } from '../../types/outcome.js';
import { ConfigError, DomainNotFoundError } from '../../types/errors.js';
import { getRouteParam } from '../route-utils.js';
import {
  parseRegistrarImport,
  type RegistrarImportKind,
} from '../../portfolio/registrar-import.js';

const portfolioInputSchema = z.object({
  domain: z.string().min(1).max(255),
  tld: z.string().min(1).max(255),
  acquiredAt: z.string().min(1),
  renewalDate: z.string().min(1),
  acquisitionCost: z.number().nonnegative(),
  renewalCost: z.number().nonnegative(),
  renewalCurrency: z
    .string()
    .regex(/^[A-Za-z]{3}$/)
    .optional(),
  registrar: z.string().min(1).max(255),
  notes: z.string().optional(),
});

/** Domains one group decision can cover. */
const MAX_DECISIONS = 500;

/** The largest self-service plan (ADR-0124), in one file. */
export const MAX_IMPORT_ROWS = 2500;
export const IMPORT_TOO_LARGE = `Import at most ${String(MAX_IMPORT_ROWS)} domains at a time: split the file`;

/**
 * The renewal-clock import contract: only the fields the registrar actually
 * knows are required. Missing or invalid renewal dates are refused, never
 * invented (First Receipts).
 */
const portfolioImportSchema = z.object({
  domains: z
    .array(
      z.object({
        domain: z.string().min(1).max(255),
        renewalDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
        renewalCost: z.number().nonnegative(),
        // The currency the registrar billed in; the row keeps it.
        renewalCurrency: z
          .string()
          .regex(/^[A-Z]{3}$/u)
          .optional(),
        // Optional registrar facts. When absent the entry is explicitly
        // labelled as manual with zero recorded spend, never as a real cost.
        acquiredAt: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/u)
          .optional(),
        acquisitionCost: z.number().nonnegative().optional(),
        registrar: z.string().min(1).max(255).optional(),
        costIsDefault: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(MAX_IMPORT_ROWS, IMPORT_TOO_LARGE),
});

/**
 * Dry-run contract: normalise a registrar export into the import rows and
 * show them to the operator before anything is written (ADR-0120).
 */
const registrarImportPreviewSchema = z.object({
  csv: z.string().min(1),
  registrar: z
    .enum(['godaddy', 'namecheap', 'cloudflare', 'dynadot', 'porkbun', 'canonical'])
    .default('canonical'),
  defaultRenewalCost: z.number().nonnegative(),
  dateFormat: z.enum(['mdy', 'dmy']).optional(),
  defaultCurrency: z
    .string()
    .regex(/^[A-Za-z]{3}$/)
    .optional(),
});

const outcomeInputSchema = z.object({
  type: z.string().refine(isOutcomeType, {
    message: 'type must be one of: sold, dropped, expired, renewed',
  }),
  occurredAt: z.string().min(1),
  salePriceEur: z.number().nonnegative().optional(),
  listingPriceEur: z.number().nonnegative().optional(),
  daysListed: z.number().int().nonnegative().optional(),
  venue: z.string().optional(),
  commissionPct: z.number().nonnegative().optional(),
  notes: z.string().optional(),
});

function parseZodError(err: z.ZodError): { code: string; message: string; issues: unknown } {
  return {
    code: 'VALIDATION_ERROR',
    message:
      err.issues.find((issue) => issue.message === IMPORT_TOO_LARGE)?.message ??
      'Request body failed validation',
    issues: err.issues,
  };
}

export function createPortfolioRouter(
  manager: PortfolioManager,
  outcomeRepo: OutcomeRepository,
  renewalSavingsService?: RenewalSavingsService,
  eventRepo?: EventRepository,
  /** Queue a rescore, so that imported domains get a verdict without waiting for the cron. */
  enqueueRescore?: () => Promise<string>,
): Router {
  const router = Router();

  router.get('/', async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const entries = await manager.list();
      res.json({ portfolio: entries });
    } catch (err: unknown) {
      next(err);
    }
  });

  /**
   * Money already saved, never a projection. A missing service means the
   * deployment has no verified outcome history yet: answer with zeros rather
   * than a guess.
   */
  router.get(
    '/renewal-savings',
    async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        if (renewalSavingsService === undefined) {
          res.json({
            realisedAvoidedRenewalEur: 0,
            count: 0,
            unconvertedCount: 0,
            events: [],
            available: false,
          });
          return;
        }
        res.json({ ...(await renewalSavingsService.getRealised()), available: true });
      } catch (err: unknown) {
        next(err);
      }
    },
  );

  router.post('/', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = portfolioInputSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parseZodError(parsed.error) });
        return;
      }
      const entry = await manager.add(parsed.data);
      res.status(201).json({ entry });
    } catch (err: unknown) {
      next(err);
    }
  });

  /**
   * Preview a registrar CSV. Nothing is persisted: the caller can compare the
   * parsed renewal dates and the applied default cost before confirming.
   */
  router.post(
    '/import/preview',
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const parsed = registrarImportPreviewSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parseZodError(parsed.error) });
          return;
        }
        const result = parseRegistrarImport(
          parsed.data.csv,
          parsed.data.registrar as RegistrarImportKind,
          parsed.data.defaultRenewalCost,
          { dateFormat: parsed.data.dateFormat, defaultCurrency: parsed.data.defaultCurrency },
        );
        res.json(
          result.ok ? { ...result, comparison: await manager.compareImport(result.rows) } : result,
        );
      } catch (err: unknown) {
        next(err);
      }
    },
  );

  router.post('/import', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = portfolioImportSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parseZodError(parsed.error) });
        return;
      }
      const invalidDate = parsed.data.domains.find((item) => {
        const date = new Date(`${item.renewalDate}T00:00:00.000Z`);
        return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== item.renewalDate;
      });
      if (invalidDate !== undefined) {
        res.status(400).json({
          error: {
            code: 'INVALID_RENEWAL_DATE',
            message: `Renewal date '${invalidDate.renewalDate}' is not a real calendar date`,
            issues: [{ domain: invalidDate.domain }],
          },
        });
        return;
      }

      const result = await manager.importRows(parsed.data.domains);
      const imported = result.added.length;
      if (imported > 0) {
        await enqueueRescore?.().catch((err: unknown) => {
          getLogger().warn({ err }, 'Rescore after the import could not be queued');
        });
      }
      if (imported > 0 && eventRepo !== undefined) {
        // The browser import is an activation milestone too, not just the
        // onboarding wizard path.
        try {
          await eventRepo.recordOnce({
            tenantId: req.tenantId ?? 'default',
            type: 'portfolio_import',
            props: { imported },
          });
        } catch (err: unknown) {
          getLogger().warn({ err }, 'Funnel event portfolio_import could not be recorded');
        }
      }
      res.status(201).json({
        imported,
        updated: result.updated.length,
        unchanged: result.unchanged,
        archived: result.archived,
        overLimit: result.overLimit,
        errors: result.invalid.map((domain) => ({ domain, error: 'Invalid domain format' })),
      });
    } catch (err: unknown) {
      next(err);
    }
  });

  /**
   * Save one decision for a group, all or nothing. A decision that disagrees
   * with the engine must say why: the reason is the calibration signal for the
   * design-partner cohort (ADR-0120). Returns the refusal, if any.
   */
  async function recordDecisions(
    tenantId: string,
    domains: readonly string[],
    decision: Verdict | null,
    reason?: string,
  ): Promise<{ code: string; message: string; domains: string[] } | undefined> {
    const entries = await manager.findMany(domains);
    const known = new Set(entries.map((entry) => entry.domain));
    const unknown = domains.find((domain) => !known.has(domain));
    if (unknown !== undefined) throw new DomainNotFoundError(unknown);
    if (decision === null) {
      await manager.decide(domains, null);
      return undefined;
    }
    // "Your call" is no opinion: there is nothing to disagree with.
    const disagrees = (entry: PortfolioEntry): boolean =>
      entry.verdict !== Verdict.Undecided && entry.verdict !== decision;
    const overruled = entries.filter(disagrees).map((entry) => entry.domain);
    if (overruled.length > 0 && (reason ?? '').trim() === '') {
      return {
        code: 'DISAGREEMENT_REASON_REQUIRED',
        message: 'Explain why you overruled the DOMINUS verdict before saving the decision.',
        domains: overruled,
      };
    }

    await manager.decide(domains, decision, reason);
    if (eventRepo === undefined) return undefined;
    try {
      for (const entry of entries) {
        await eventRepo.record({
          tenantId,
          type: 'decision_recorded',
          props: {
            domain: entry.domain,
            verdict: decision,
            toolVerdict: entry.verdict,
            disagreement: disagrees(entry),
          },
        });
      }
    } catch (err: unknown) {
      getLogger().warn({ err }, 'Decision event could not be recorded');
    }
    if (decision !== Verdict.Reprice) {
      // The first real keep/drop decision is the activation outcome the
      // design-partner cohort is measured on (ADR-0117).
      try {
        await eventRepo.recordOnce({
          tenantId,
          type: 'first_keep_drop',
          props: { domain: domains[0], verdict: decision },
        });
      } catch (err: unknown) {
        getLogger().warn({ err }, 'Funnel event first_keep_drop could not be recorded');
      }
    }
    return undefined;
  }

  const domainGroup = z
    .array(z.string().min(1).max(255))
    .min(1)
    .max(MAX_DECISIONS)
    .transform((domains) => [...new Set(domains)]);

  /** The renewal review of a large portfolio: one decision, one reason, many domains. */
  router.post(
    '/decisions',
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const parsed = z
          .object({
            domains: domainGroup,
            decision: z.enum(['keep', 'drop', 'reprice']).nullable(),
            reason: z.string().max(2000).optional(),
          })
          .safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parseZodError(parsed.error) });
          return;
        }
        const { domains, decision, reason } = parsed.data;
        const refusal = await recordDecisions(
          req.tenantId ?? 'default',
          domains,
          decision as Verdict | null,
          reason,
        );
        if (refusal !== undefined) {
          res.status(400).json({ error: refusal });
          return;
        }
        res.json({ decided: domains.length });
      } catch (err: unknown) {
        next(err);
      }
    },
  );

  /** "Auto-renew is off for these": the decided drops become realised savings. */
  router.post(
    '/decisions/confirm-drops',
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const parsed = z.object({ domains: domainGroup }).safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parseZodError(parsed.error) });
          return;
        }
        res.json({ dropped: await manager.confirmDrops(parsed.data.domains, outcomeRepo) });
      } catch (err: unknown) {
        next(err);
      }
    },
  );

  const verdictUpdateSchema = z.object({
    verdict: z.enum(['keep', 'drop', 'reprice']),
    notes: z.string().optional(),
  });

  router.patch(
    '/:domain/verdict',
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const domain = getRouteParam(req, 'domain');
        if (domain === undefined) {
          res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'domain is required' } });
          return;
        }
        const parsed = verdictUpdateSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parseZodError(parsed.error) });
          return;
        }

        const refusal = await recordDecisions(
          req.tenantId ?? 'default',
          [domain],
          parsed.data.verdict as Verdict,
          parsed.data.notes,
        );
        if (refusal !== undefined) {
          res.status(400).json({ error: refusal });
          return;
        }
        res.json({ ok: true });
      } catch (err: unknown) {
        next(err);
      }
    },
  );

  /** "Did you renew it?", asked once the renewal date has passed. */
  router.post(
    '/:domain/renewal',
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const domain = getRouteParam(req, 'domain');
        const parsed = z.object({ renewed: z.boolean() }).safeParse(req.body);
        if (domain === undefined || !parsed.success) {
          res.status(400).json({
            error: { code: 'VALIDATION_ERROR', message: 'renewed must be true or false' },
          });
          return;
        }
        await manager.confirmRenewal(domain, parsed.data.renewed, outcomeRepo);
        res.json({ ok: true });
      } catch (err: unknown) {
        next(err);
      }
    },
  );

  router.patch(
    '/:domain',
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const domain = getRouteParam(req, 'domain');
        if (domain === undefined) {
          res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'domain is required' } });
          return;
        }
        const parsed = z
          .object({
            notes: z.string().optional(),
            renewalDate: z
              .string()
              .regex(/^\d{4}-\d{2}-\d{2}$/, 'renewalDate must be YYYY-MM-DD')
              .optional(),
            acquisitionCost: z.number().nonnegative().optional(),
            renewalCost: z.number().nonnegative().optional(),
            askingPriceEur: z.number().positive().nullable().optional(),
          })
          .safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parseZodError(parsed.error) });
          return;
        }
        if (parsed.data.notes !== undefined) {
          await manager.updateNotes(domain, parsed.data.notes);
        }
        if (parsed.data.renewalDate !== undefined) {
          const date = new Date(`${parsed.data.renewalDate}T00:00:00Z`);
          if (
            !Number.isFinite(date.getTime()) ||
            date.toISOString().slice(0, 10) !== parsed.data.renewalDate
          ) {
            res.status(400).json({
              error: { code: 'VALIDATION_ERROR', message: 'renewalDate is not a real date' },
            });
            return;
          }
          await manager.updateRenewalDate(domain, parsed.data.renewalDate);
        }
        if (parsed.data.askingPriceEur !== undefined) {
          await manager.updateAskingPrice(domain, parsed.data.askingPriceEur);
        }
        if (parsed.data.acquisitionCost !== undefined || parsed.data.renewalCost !== undefined) {
          await manager.updateCosts(domain, parsed.data.acquisitionCost, parsed.data.renewalCost);
        }
        res.json({ ok: true });
      } catch (err: unknown) {
        next(err);
      }
    },
  );

  router.delete(
    '/:domain',
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const domain = getRouteParam(req, 'domain');
        if (domain === undefined) {
          res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'domain is required' } });
          return;
        }
        await manager.remove(domain);
        res.status(204).send();
      } catch (err: unknown) {
        next(err);
      }
    },
  );

  router.post(
    '/verdicts',
    async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        await manager.refreshVerdicts();
        res.json({ ok: true });
      } catch (err: unknown) {
        next(err);
      }
    },
  );

  router.post(
    '/rescore',
    async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const summary = await manager.rescoreAll();
        res.json({
          totalDurationMs: summary.totalDurationMs,
          results: summary.results.map((r) => ({
            domain: r.domain,
            calibratedScore: r.calibratedScore,
            suggestedListPrice: r.suggestedListPrice,
            expectedValue: r.expectedValue,
            confidence: r.confidence,
            trademarkClear: r.trademarkClear,
            trademarkVerdict: r.trademarkVerdict,
            verifiedSources: r.verifiedSources,
            matchedMark: r.matchedMark,
            error: r.error,
          })),
        });
      } catch (err: unknown) {
        next(err);
      }
    },
  );

  router.get(
    '/:domain/outcomes',
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const domain = getRouteParam(req, 'domain');
        if (domain === undefined) {
          res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'domain is required' } });
          return;
        }
        const outcomes = await outcomeRepo.findByDomain(domain);
        res.json({ outcomes });
      } catch (err: unknown) {
        next(err);
      }
    },
  );

  router.get(
    '/:domain/outcomes/stats',
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const domain = getRouteParam(req, 'domain');
        if (domain === undefined) {
          res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'domain is required' } });
          return;
        }
        const stats = await outcomeRepo.statsByDomain(domain);
        res.json({ domain, stats });
      } catch (err: unknown) {
        next(err);
      }
    },
  );

  router.post(
    '/:domain/outcomes',
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const domain = getRouteParam(req, 'domain');
        if (domain === undefined) {
          res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'domain is required' } });
          return;
        }

        const parsed = outcomeInputSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parseZodError(parsed.error) });
          return;
        }

        if (parsed.data.type === 'renewed') await manager.assertCanReopen(domain);
        const outcome = await outcomeRepo.insert({
          ...(parsed.data.type === 'dropped' ? await manager.dropReceipt(domain) : {}),
          domain,
          type: parsed.data.type,
          occurredAt: new Date(parsed.data.occurredAt).toISOString(),
          salePriceEur: parsed.data.salePriceEur,
          listingPriceEur: parsed.data.listingPriceEur,
          daysListed: parsed.data.daysListed,
          venue: parsed.data.venue,
          commissionPct: parsed.data.commissionPct,
          notes: parsed.data.notes,
        });

        res.status(201).json({ outcome });
      } catch (err: unknown) {
        // Map "domain not in portfolio" FK violation to 404 at the edge.
        const message = err instanceof Error ? err.message : String(err);
        if (err instanceof ConfigError) {
          res.status(500).json({ error: { code: err.code, message: err.message } });
          return;
        }
        if (/not found in portfolio/i.test(message)) {
          res.status(404).json({ error: { code: 'DOMAIN_NOT_FOUND', message } });
          return;
        }
        next(err);
      }
    },
  );

  return router;
}
