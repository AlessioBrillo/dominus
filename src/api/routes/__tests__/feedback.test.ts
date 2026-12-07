// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createFeedbackRouter } from '../feedback.js';
import type { EventRepository } from '../../../db/repositories/event-repository.js';

function build(): { app: express.Application; record: ReturnType<typeof vi.fn> } {
  const record = vi.fn();
  const app = express();
  app.use(express.json());
  app.use('/feedback', createFeedbackRouter({ record } as unknown as EventRepository));
  return { app, record };
}

describe('POST /feedback', () => {
  it('stores the message as a product event', async () => {
    const { app, record } = build();
    const res = await request(app).post('/feedback').send({ message: ' hi ', page: '/portfolio' });
    expect(res.status).toBe(201);
    expect(record).toHaveBeenCalledWith({
      tenantId: 'default',
      type: 'feedback',
      props: { message: 'hi', page: '/portfolio' },
    });
  });

  it('rejects an empty or oversized message', async () => {
    const { app, record } = build();
    for (const message of ['  ', 'x'.repeat(1001)]) {
      const res = await request(app).post('/feedback').send({ message, page: '/' });
      expect(res.status).toBe(400);
    }
    expect(record).not.toHaveBeenCalled();
  });
});
