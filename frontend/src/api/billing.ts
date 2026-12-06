// SPDX-License-Identifier: AGPL-3.0-only
import { api } from './client.js';

export interface SubscriptionData {
  id: number;
  tenantId: string;
  plan: 'free' | 'pro' | 'team' | 'enterprise';
  status: 'active' | 'past_due' | 'canceled' | 'incomplete' | 'trialing';
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  trialEnd: string | null;
  /** True when the subscription ends at the close of the paid period. */
  cancelAtPeriodEnd: boolean;
  canceledAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BillingResponse {
  subscription: SubscriptionData;
  plans: PlanCatalogEntry[];
  isStripeConfigured: boolean;
  checkoutEnabled?: boolean;
  publishableKey: string | null;
}

export type BillingPlan = 'pro' | 'team' | 'enterprise';
export type BillingInterval = 'month' | 'year';

export interface PlanCatalogEntry {
  id: BillingPlan;
  name: string;
  monthlyPriceId: string | null;
  yearlyPriceId: string | null;
  available: boolean;
}

export interface PortalResponse {
  url: string;
}

export interface CheckoutResponse {
  url: string;
  plan: BillingPlan;
}

export function fetchSubscription(): Promise<BillingResponse> {
  return api.get<BillingResponse>('/billing');
}

export interface ContractAcceptanceRef {
  documentVersion: string;
  documentHashes: Record<string, string>;
  immediatePerformance: boolean;
  businessCustomer: boolean;
  art1341Approved?: boolean;
  dpaAccepted?: boolean;
  billingCode?: string;
}

export function createCheckoutSession(
  plan: BillingPlan,
  interval: BillingInterval,
  successUrl: string,
  cancelUrl: string,
  contract?: ContractAcceptanceRef,
): Promise<CheckoutResponse> {
  return api.post<CheckoutResponse>('/billing/checkout', {
    plan,
    interval,
    successUrl,
    cancelUrl,
    ...(contract ? { contract } : {}),
  });
}

export function createPortalSession(returnUrl: string): Promise<PortalResponse> {
  return api.post<PortalResponse>('/billing/portal', { returnUrl });
}

/**
 * Change the plan or cancel the subscription.
 *
 * The plan change mutates the EXISTING subscription (ADR-0103): opening a
 * second Checkout for a customer who already subscribes leaves them with
 * two subscriptions and two invoices.
 */
export function changeSubscription(
  plan: BillingPlan,
  interval: BillingInterval,
  contract?: ContractAcceptanceRef,
): Promise<SubscriptionChangeResponse> {
  return api.post<SubscriptionChangeResponse>('/billing/subscription', {
    action: 'change',
    plan,
    interval,
    ...(contract ? { contract } : {}),
  });
}

export function cancelSubscription(mode: 'immediate' | 'period_end'): Promise<CancelResponse> {
  return api.post<CancelResponse>('/billing/subscription', { action: 'cancel', mode });
}

export function resumeSubscription(): Promise<{ subscriptionId: string }> {
  return api.post<{ subscriptionId: string }>('/billing/subscription', { action: 'resume' });
}

export interface SubscriptionChangeResponse {
  subscriptionId: string;
  priceId: string;
  plan: BillingPlan;
}

export interface CancelResponse {
  subscriptionId: string;
  cancelAtPeriodEnd: boolean;
}
