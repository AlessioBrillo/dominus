// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createBillingRouter } from '../routes/billing.js';
import type { BillingService } from '../../services/billing-service.js';

function buildApp(service: BillingService, paid = true): express.Express {
  const app = express();
  app.use(express.json());
  app.use(
    '/billing',
    createBillingRouter(
      { CLOUD_PAID_ENABLED: paid, STRIPE_PUBLISHABLE_KEY: undefined } as never,
      service,
    ),
  );
  return app;
}

function fakeBillingService(overrides: Partial<BillingService> = {}): BillingService {
  return {
    getSubscription: vi.fn().mockResolvedValue({ plan: 'free', status: 'active' }),
    resolvePriceId: vi.fn((plan: string, interval: string) =>
      plan === 'free' ? undefined : `price_${plan}_${interval}`,
    ),
    isConfigured: true,
    createCheckoutSession: vi.fn().mockResolvedValue({
      url: 'https://checkout.stripe.com/pay_1',
      plan: 'team',
    }),
    createPortalSession: vi.fn(),
    ...overrides,
  } as unknown as BillingService;
}

describe('billing router', () => {
  it('sells Pro and Portfolio self-service (ADR-0124)', async () => {
    const res = await request(buildApp(fakeBillingService())).get('/billing');
    expect(res.status).toBe(200);
    const ids = res.body.plans.map((p: { id: string }) => p.id);
    expect(ids).toEqual(['pro', 'team']);
    expect(res.body.plans.every((p: { available: boolean }) => p.available)).toBe(true);
  });

  it('does not offer a plan whose prices are not configured', async () => {
    const service = fakeBillingService({
      resolvePriceId: vi.fn((plan: string, interval: string) =>
        plan === 'pro' ? `price_pro_${interval}` : undefined,
      ),
    });
    const res = await request(buildApp(service)).get('/billing');
    expect(
      res.body.plans.map((p: { id: string; available: boolean }) => [p.id, p.available]),
    ).toEqual([
      ['pro', true],
      ['team', false],
    ]);
  });

  it('accepts a Portfolio checkout and still refuses Enterprise without a custom price', async () => {
    const service = fakeBillingService();
    const checkout = (plan: string): request.Test =>
      request(buildApp(service)).post('/billing/checkout').send({
        plan,
        interval: 'month',
        successUrl: 'https://dominus.app/billing?ok=1',
        cancelUrl: 'https://dominus.app/billing?cancel=1',
      });
    expect((await checkout('team')).status).toBe(200);
    expect((await checkout('enterprise')).status).toBe(400);
  });

  it('accepts an annual Pro checkout and forwards the interval', async () => {
    const service = fakeBillingService();
    const res = await request(buildApp(service)).post('/billing/checkout').send({
      plan: 'pro',
      interval: 'year',
      successUrl: 'https://dominus.app/billing?ok=1',
      cancelUrl: 'https://dominus.app/billing?cancel=1',
    });
    expect(res.status).toBe(200);
    expect(res.body.url).toBe('https://checkout.stripe.com/pay_1');
    expect(service.createCheckoutSession).toHaveBeenCalledWith(
      'default',
      'pro',
      'year',
      'https://dominus.app/billing?ok=1',
      'https://dominus.app/billing?cancel=1',
      undefined,
      undefined,
    );
  });

  it('rejects plans outside the sellable set', async () => {
    const res = await request(buildApp(fakeBillingService())).post('/billing/checkout').send({
      plan: 'free',
      interval: 'month',
      successUrl: 'https://dominus.app/billing?ok=1',
      cancelUrl: 'https://dominus.app/billing?cancel=1',
    });
    expect(res.status).toBe(400);
  });

  it('refuses checkout while the deployment is not on sale', async () => {
    const service = fakeBillingService();
    const res = await request(buildApp(service, false)).post('/billing/checkout').send({
      plan: 'team',
      interval: 'year',
      successUrl: 'https://dominus.app/billing?ok=1',
      cancelUrl: 'https://dominus.app/billing?cancel=1',
    });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('CHECKOUT_DISABLED');
    expect(service.createCheckoutSession).not.toHaveBeenCalled();
  });
});
