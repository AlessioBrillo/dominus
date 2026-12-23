// SPDX-License-Identifier: AGPL-3.0-only
import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import type { BillingInterval, BillingService } from '../../services/billing-service.js';
import { ContractAcceptanceError, getContractService } from '../../services/contract-service.js';
import type { Config } from '../../config.js';
import type { SubscriptionPlan } from '../../types/subscription.js';
import { isAllowedAppUrl } from '../route-utils.js';

const checkoutSchema = z
  .object({
    plan: z.enum(['pro', 'team', 'enterprise']),
    interval: z.enum(['month', 'year']),
    successUrl: z.string().url(),
    cancelUrl: z.string().url(),
    // Optional: custom price ID for enterprise custom pricing (admin use)
    customPriceId: z.string().optional(),
    // The acceptance of a specific version of the terms, recorded first-party.
    contract: z
      .object({
        documentVersion: z.string().min(1).max(64),
        documentHashes: z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/)),
        immediatePerformance: z.boolean(),
        businessCustomer: z.boolean().default(false),
        art1341Approved: z.boolean().default(false),
        dpaAccepted: z.boolean().default(false),
        billingCode: z.string().max(64).optional(),
      })
      .optional(),
  })
  .refine((v) => v.plan !== 'enterprise' || v.customPriceId !== undefined, {
    message:
      'Pro and Portfolio are sold self-service (ADR-0124); Enterprise needs an operator-issued price',
    path: ['plan'],
  });

/**
 * The subscription lifecycle: a plan change and a cancellation.
 *
 * A plan change MUST mutate the existing Stripe subscription. Opening a
 * new Checkout for a customer who already subscribes leaves them with two
 * active subscriptions and two invoices, which is the defect this
 * endpoint exists to remove.
 */
const subscriptionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('change'),
    plan: z.enum(['pro', 'team']),
    interval: z.enum(['month', 'year']),
    contract: z
      .object({
        documentVersion: z.string().min(1).max(64),
        documentHashes: z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/)),
        immediatePerformance: z.boolean(),
        businessCustomer: z.boolean().default(false),
        art1341Approved: z.boolean().default(false),
        dpaAccepted: z.boolean().default(false),
        billingCode: z.string().max(64).optional(),
      })
      .optional(),
  }),
  z.object({ action: z.literal('resume') }),
  z.object({
    action: z.literal('cancel'),
    mode: z.enum(['immediate', 'period_end']).default('period_end'),
  }),
]);

export function createBillingRouter(config: Config, billingService: BillingService): Router {
  const router = Router();

  router.get('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const subscription = await billingService.getSubscription(req.tenantId ?? 'default');
      const sellable = config.CLOUD_PAID_ENABLED && billingService.isConfigured;
      const plans: Array<{
        id: SubscriptionPlan;
        name: string;
        monthlyPriceId: string | null;
        yearlyPriceId: string | null;
        available: boolean;
      }> = (
        [
          ['pro', 'Pro'],
          ['team', 'Portfolio'],
        ] as const
      ).map(([id, name]) => {
        const monthlyPriceId = billingService.resolvePriceId(id, 'month') ?? null;
        const yearlyPriceId = billingService.resolvePriceId(id, 'year') ?? null;
        // A plan without its prices cannot be bought: do not offer it.
        const available = sellable && monthlyPriceId !== null && yearlyPriceId !== null;
        return { id, name, monthlyPriceId, yearlyPriceId, available };
      });
      res.json({
        subscription,
        plans,
        isStripeConfigured: billingService.isConfigured,
        checkoutEnabled: config.CLOUD_PAID_ENABLED,
        publishableKey: config.STRIPE_PUBLISHABLE_KEY ?? null,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/checkout', async (req: Request, res: Response, next: NextFunction) => {
    try {
      // CLOUD_PAID_ENABLED is the difference between a waitlist and a shop.
      // Closing checkout here is fail-closed: a Stripe key left in the
      // environment does not turn the sale back on.
      if (!config.CLOUD_PAID_ENABLED) {
        res.status(503).json({
          error: {
            code: 'CHECKOUT_DISABLED',
            message:
              'DOMINUS Cloud is not open for paid subscriptions yet. Join the waitlist from the landing page.',
          },
        });
        return;
      }

      const parsed = checkoutSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid checkout request',
            issues: parsed.error.issues,
          },
        });
        return;
      }

      const tenantId = req.tenantId ?? 'default';

      // The contract is formed here, not in Stripe. The authenticated tenant
      // is the accepting subject; the client cannot choose whose acceptance
      // this is, and the document version/hash must match what we published.
      const acceptance = parsed.data.contract;
      const contractService = getContractService();
      // index.ts always configures the ledger; unit tests mounting the router
      // alone have no ledger and skip the check (asserted by the guardrail).
      if (config.CLOUD_PAID_ENABLED && contractService) {
        if (!acceptance) {
          res.status(428).json({
            error: {
              code: 'CONTRACT_ACCEPTANCE_REQUIRED',
              message: 'Accept the terms and request immediate performance before checkout',
            },
          });
          return;
        }
        const ref = {
          version: acceptance.documentVersion,
          documentHashes: acceptance.documentHashes,
        };
        try {
          await contractService.recordCheckout({
            subject: req.auth?.userId ?? tenantId,
            tenantId,
            ref,
            immediatePerformance: acceptance.immediatePerformance,
            businessCustomer: acceptance.businessCustomer,
            art1341Approved: acceptance.art1341Approved,
            dpaAccepted: acceptance.dpaAccepted,
            ...(acceptance.billingCode ? { billingCode: acceptance.billingCode } : {}),
          });
          await contractService.requireCheckout({
            tenantId,
            ref,
            needsArt1341: acceptance.businessCustomer,
          });
        } catch (err) {
          if (err instanceof ContractAcceptanceError) {
            res.status(428).json({
              error: {
                code: err.code,
                message: err.message,
              },
            });
            return;
          }
          throw err;
        }
      }

      // When PUBLIC_APP_URL is configured, redirect the payer back to our own
      // origin - never to an attacker-controlled URL. The comparison is on
      // the parsed origin: a prefix check would accept
      // 'https://dominus.app.attacker.tld'.
      const appOrigin = config.PUBLIC_APP_URL;
      if (appOrigin) {
        for (const field of ['successUrl', 'cancelUrl'] as const) {
          const url = parsed.data[field];
          if (!isAllowedAppUrl(url, appOrigin)) {
            res.status(400).json({
              error: {
                code: 'VALIDATION_ERROR',
                message: `${field} must be on the configured app origin (${appOrigin})`,
              },
            });
            return;
          }
        }
      }

      const session = await billingService.createCheckoutSession(
        tenantId,
        parsed.data.plan as SubscriptionPlan,
        parsed.data.interval as BillingInterval,
        parsed.data.successUrl,
        parsed.data.cancelUrl,
        req.auth?.userId,
        parsed.data.customPriceId,
      );

      if (!session) {
        res.status(400).json({
          error: {
            code: 'BILLING_NOT_CONFIGURED',
            message: 'Billing is not configured. Set STRIPE_SECRET_KEY to enable subscriptions.',
          },
        });
        return;
      }

      res.json(session);
    } catch (err) {
      next(err);
    }
  });

  router.post('/portal', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const tenantId = req.tenantId ?? 'default';
      const returnUrl =
        (req.body as { returnUrl?: string })?.returnUrl ??
        `${req.protocol}://${req.get('host')}/billing`;
      const appOrigin = config.PUBLIC_APP_URL;
      if (appOrigin && !isAllowedAppUrl(returnUrl, appOrigin)) {
        res.status(400).json({
          error: {
            code: 'VALIDATION_ERROR',
            message: `returnUrl must be on the configured app origin (${appOrigin})`,
          },
        });
        return;
      }
      const session = await billingService.createPortalSession(tenantId, returnUrl);

      if (!session) {
        res.status(400).json({
          error: {
            code: 'NO_STRIPE_CUSTOMER',
            message: 'No Stripe customer found. Subscribe first.',
          },
        });
        return;
      }

      res.json(session);
    } catch (err) {
      next(err);
    }
  });

  /**
   * Change the plan or cancel the subscription.
   *
   * The endpoint mutates the EXISTING Stripe subscription: a customer who
   * switches plan keeps one subscription and one invoice, and the plan is
   * granted when Stripe confirms the change through the webhook.
   */
  router.post('/subscription', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = subscriptionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid subscription request',
            issues: parsed.error.issues,
          },
        });
        return;
      }

      const tenantId = req.tenantId ?? 'default';

      if (parsed.data.action === 'change' && !config.CLOUD_PAID_ENABLED) {
        res.status(503).json({
          error: {
            code: 'CHECKOUT_DISABLED',
            message:
              'Plan changes are disabled until DOMINUS Cloud is open for paid subscriptions.',
          },
        });
        return;
      }

      if (!billingService.isConfigured) {
        res.status(400).json({
          error: {
            code: 'BILLING_NOT_CONFIGURED',
            message: 'Billing is not configured. Set STRIPE_SECRET_KEY to enable subscriptions.',
          },
        });
        return;
      }

      if (parsed.data.action === 'change') {
        // A plan change is a new contract act: the terms currently in force
        // must have been accepted before the subscription is mutated.
        const contractService = getContractService();
        if (config.CLOUD_PAID_ENABLED && contractService && !parsed.data.contract) {
          res.status(428).json({
            error: {
              code: 'CONTRACT_ACCEPTANCE_REQUIRED',
              message: 'Accept the current terms before changing the plan',
            },
          });
          return;
        }
        if (config.CLOUD_PAID_ENABLED && contractService && parsed.data.contract) {
          try {
            const ref = {
              version: parsed.data.contract.documentVersion,
              documentHashes: parsed.data.contract.documentHashes,
            };
            const c = parsed.data.contract;
            await contractService.recordCheckout({
              subject: req.auth?.userId ?? tenantId,
              tenantId,
              ref,
              immediatePerformance: c.immediatePerformance,
              businessCustomer: c.businessCustomer,
              art1341Approved: c.art1341Approved,
              dpaAccepted: c.dpaAccepted,
              ...(c.billingCode ? { billingCode: c.billingCode } : {}),
            });
            await contractService.requireCheckout({
              tenantId,
              ref,
              needsArt1341: c.businessCustomer,
            });
          } catch (err) {
            if (err instanceof ContractAcceptanceError) {
              res.status(428).json({ error: { code: err.code, message: err.message } });
              return;
            }
            throw err;
          }
        }
        const changed = await billingService.changeSubscription(
          tenantId,
          parsed.data.plan as SubscriptionPlan,
          parsed.data.interval as BillingInterval,
        );
        if (!changed) {
          const subscription = await billingService.getSubscription(tenantId);
          if (!subscription.stripeSubscriptionId) {
            res.status(404).json({
              error: {
                code: 'NO_SUBSCRIPTION',
                message: 'This tenant has no subscription to change. Start one with checkout.',
              },
            });
            return;
          }
          res.status(400).json({
            error: {
              code: 'PRICE_NOT_CONFIGURED',
              message: 'The price for the requested plan and interval is not configured.',
            },
          });
          return;
        }
        res.json(changed);
        return;
      }

      if (parsed.data.action === 'resume') {
        const resumed = await billingService.resumeSubscription(tenantId);
        if (!resumed) {
          res.status(404).json({
            error: {
              code: 'NOTHING_TO_RESUME',
              message: 'This subscription is not scheduled to end.',
            },
          });
          return;
        }
        res.json(resumed);
        return;
      }

      const cancelled = await billingService.cancelSubscription(tenantId, parsed.data.mode);
      if (!cancelled) {
        res.status(404).json({
          error: {
            code: 'NO_SUBSCRIPTION',
            message: 'This tenant has no subscription to cancel.',
          },
        });
        return;
      }
      res.json(cancelled);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
