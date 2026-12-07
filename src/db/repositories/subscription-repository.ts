// SPDX-License-Identifier: AGPL-3.0-only
import type { DatabaseProvider } from '../provider/interface.js';
import type {
  Subscription,
  SubscriptionRow,
  SubscriptionPlan,
  SubscriptionStatus,
} from '../../types/subscription.js';
import { subscriptionFromRow } from '../../types/subscription.js';
import { resolveTenantId } from '../../utils/tenant-context.js';

export class SubscriptionRepository {
  readonly #db: DatabaseProvider;

  constructor(db: DatabaseProvider) {
    this.#db = db;
  }

  async findByTenantId(tenantId?: string): Promise<Subscription | undefined> {
    const tid = resolveTenantId(tenantId);
    const row = await this.#db.queryOne<SubscriptionRow>(
      'SELECT * FROM tenant_subscriptions WHERE tenant_id = ?',
      [tid],
    );
    return row ? subscriptionFromRow(row) : undefined;
  }

  async findByStripeCustomerId(stripeCustomerId: string): Promise<Subscription | undefined> {
    const row = await this.#db.queryOne<SubscriptionRow>(
      'SELECT * FROM tenant_subscriptions WHERE stripe_customer_id = ?',
      [stripeCustomerId],
    );
    return row ? subscriptionFromRow(row) : undefined;
  }

  async upsert(sub: {
    tenantId: string;
    plan: SubscriptionPlan;
    status: SubscriptionStatus;
    stripeCustomerId?: string | null;
    stripeSubscriptionId?: string | null;
    currentPeriodStart?: string | null;
    currentPeriodEnd?: string | null;
    trialEnd?: string | null;
  }): Promise<void> {
    await this.#db.exec(
      `INSERT INTO tenant_subscriptions (tenant_id, plan, status, stripe_customer_id, stripe_subscription_id, current_period_start, current_period_end, trial_end, past_due_since)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? = 'past_due' THEN CURRENT_TIMESTAMP ELSE NULL END)
       ON CONFLICT(tenant_id) DO UPDATE SET
         plan = excluded.plan,
         status = excluded.status,
         stripe_customer_id = excluded.stripe_customer_id,
         stripe_subscription_id = excluded.stripe_subscription_id,
         current_period_start = excluded.current_period_start,
         current_period_end = excluded.current_period_end,
         trial_end = excluded.trial_end,
         past_due_since = CASE
           WHEN excluded.status = 'past_due' AND tenant_subscriptions.status <> 'past_due' THEN CURRENT_TIMESTAMP
           WHEN excluded.status = 'past_due' THEN tenant_subscriptions.past_due_since
           ELSE NULL END,
         updated_at = CURRENT_TIMESTAMP`,
      [
        sub.tenantId,
        sub.plan,
        sub.status,
        sub.stripeCustomerId ?? null,
        sub.stripeSubscriptionId ?? null,
        sub.currentPeriodStart ?? null,
        sub.currentPeriodEnd ?? null,
        sub.trialEnd ?? null,
        sub.status,
      ],
    );
  }

  async updateStatus(tenantId: string, status: SubscriptionStatus): Promise<void> {
    await this.#db.exec(
      `UPDATE tenant_subscriptions SET status = ?, updated_at = CURRENT_TIMESTAMP,
        past_due_since = CASE
          WHEN ? = 'past_due' AND status <> 'past_due' THEN CURRENT_TIMESTAMP
          WHEN ? = 'past_due' THEN past_due_since
          ELSE NULL END
       WHERE tenant_id = ?`,
      [status, status, status, tenantId],
    );
  }

  async updateStripeSubscription(
    tenantId: string,
    stripeSubscriptionId: string,
    status: SubscriptionStatus,
    periodStart: string,
    periodEnd: string,
    plan?: SubscriptionPlan,
    cancelAtPeriodEnd?: boolean,
  ): Promise<void> {
    await this.#db.exec(
      `UPDATE tenant_subscriptions
       SET stripe_subscription_id = ?, status = ?, current_period_start = ?, current_period_end = ?,
           plan = COALESCE(?, plan), cancel_at_period_end = COALESCE(?, cancel_at_period_end),
           updated_at = CURRENT_TIMESTAMP,
           past_due_since = CASE
             WHEN ? = 'past_due' AND status <> 'past_due' THEN CURRENT_TIMESTAMP
             WHEN ? = 'past_due' THEN past_due_since
             ELSE NULL END
       WHERE tenant_id = ?`,
      [
        stripeSubscriptionId,
        status,
        periodStart,
        periodEnd,
        plan ?? null,
        cancelAtPeriodEnd === undefined ? null : cancelAtPeriodEnd ? 1 : 0,
        status,
        status,
        tenantId,
      ],
    );
  }

  async setCancelAtPeriodEnd(tenantId: string, value: boolean): Promise<void> {
    await this.#db.exec(
      'UPDATE tenant_subscriptions SET cancel_at_period_end = ?, updated_at = CURRENT_TIMESTAMP WHERE tenant_id = ?',
      [value ? 1 : 0, tenantId],
    );
  }

  async cancel(tenantId: string, canceledAt: string): Promise<void> {
    await this.#db.exec(
      "UPDATE tenant_subscriptions SET status = 'canceled', canceled_at = ?, past_due_since = NULL, updated_at = CURRENT_TIMESTAMP WHERE tenant_id = ?",
      [canceledAt, tenantId],
    );
  }

  async ensureDefault(tenantId: string): Promise<Subscription> {
    const existing = await this.findByTenantId(tenantId);
    if (existing) return existing;

    await this.#db.exec(
      `INSERT INTO tenant_subscriptions (tenant_id, plan, status)
       VALUES (?, 'free', 'active')
       ON CONFLICT(tenant_id) DO NOTHING`,
      [tenantId],
    );

    return (await this.findByTenantId(tenantId))!;
  }
}
