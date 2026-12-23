// SPDX-License-Identifier: AGPL-3.0-only
import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import type { OutcomeRepository } from '../../db/repositories/outcome-repository.js';
import type { EventRepository } from '../../db/repositories/event-repository.js';
import { isOutcomeType, type RecordOutcomeInput } from '../../types/outcome.js';
import { getRouteParam } from '../route-utils.js';
import { getLogger } from '../../logger.js';

const outcomeInputSchema = z.object({
  domain: z.string().min(1),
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
    message: 'Request body failed validation',
    issues: err.issues,
  };
}

export function createOutcomesRouter(
  outcomeRepo: OutcomeRepository,
  onSaleRecorded?: (domain: string, salePriceEur: number) => void,
  eventRepo?: EventRepository,
  dropReceipt?: (domain: string) => Promise<Partial<RecordOutcomeInput>>,
  assertCanReopen?: (domain: string) => Promise<void>,
): Router {
  const router = Router();

  router.get('/', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const type = typeof req.query['type'] === 'string' ? req.query['type'] : undefined;
      const outcomes =
        type !== undefined && isOutcomeType(type)
          ? await outcomeRepo.findByType(type)
          : await outcomeRepo.findAll();
      res.json({ outcomes });
    } catch (err: unknown) {
      next(err);
    }
  });

  router.post('/', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = outcomeInputSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parseZodError(parsed.error) });
        return;
      }

      if (parsed.data.type === 'renewed') await assertCanReopen?.(parsed.data.domain);
      const outcome = await outcomeRepo.insert({
        ...(parsed.data.type === 'dropped' && dropReceipt
          ? await dropReceipt(parsed.data.domain)
          : {}),
        domain: parsed.data.domain,
        type: parsed.data.type,
        occurredAt: new Date(parsed.data.occurredAt).toISOString(),
        salePriceEur: parsed.data.salePriceEur,
        listingPriceEur: parsed.data.listingPriceEur,
        daysListed: parsed.data.daysListed,
        venue: parsed.data.venue,
        commissionPct: parsed.data.commissionPct,
        notes: parsed.data.notes,
      });

      if (parsed.data.type === 'sold' && parsed.data.salePriceEur !== undefined && onSaleRecorded) {
        onSaleRecorded(parsed.data.domain, parsed.data.salePriceEur);
      }

      // A recorded outcome is the last step of the validation funnel. The
      // monetised saving itself is derived from outcomes + portfolio entries
      // by RenewalSavingsService; no euro amount is guessed here (ADR-0120).
      if (eventRepo !== undefined) {
        try {
          await eventRepo.recordOnce({
            tenantId: req.tenantId ?? 'default',
            type: 'outcome_recorded',
            props: {
              domain: outcome.domain,
              outcomeType: outcome.type,
              occurredAt: outcome.occurredAt,
            },
          });
        } catch (err: unknown) {
          getLogger().warn({ err }, 'Outcome funnel event could not be recorded');
        }
      }

      res.status(201).json({ outcome });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      if (/not found in portfolio/i.test(message)) {
        res.status(404).json({ error: { code: 'DOMAIN_NOT_FOUND', message } });
        return;
      }
      next(err);
    }
  });

  router.get(
    '/stats/:domain',
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const domain = getRouteParam(req, 'domain');
        if (domain === undefined || domain === '') {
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

  return router;
}
