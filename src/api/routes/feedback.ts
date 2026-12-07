// SPDX-License-Identifier: AGPL-3.0-only
import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import type { EventRepository } from '../../db/repositories/event-repository.js';

const feedbackSchema = z.object({
  message: z.string().trim().min(1).max(1000),
  page: z.string().max(200),
});

/** In-app feedback, stored as a first-party product event (ADR-0120). */
export function createFeedbackRouter(events: EventRepository): Router {
  const router = Router();
  router.post('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = feedbackSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: { code: 'VALIDATION_ERROR', message: 'Feedback needs 1 to 1000 characters' },
        });
        return;
      }
      await events.record({
        tenantId: req.tenantId ?? 'default',
        type: 'feedback',
        props: parsed.data,
      });
      res.status(201).json({ received: true });
    } catch (err) {
      next(err);
    }
  });
  return router;
}
