// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createWrapper } from '@/hooks/__tests__/test-utils';

vi.mock('@/hooks/useBilling', () => ({
  useSubscription: vi.fn(),
  useCreateCheckoutSession: vi.fn(),
  useCreatePortalSession: vi.fn(),
  useChangeSubscription: vi.fn(),
  useCancelSubscription: vi.fn(),
  useResumeSubscription: vi.fn(),
}));

vi.mock('@/api/legal', () => ({
  getLegalContent: vi.fn(),
}));

import { BillingPage } from '../BillingPage';
import { getLegalContent } from '@/api/legal';
import {
  useSubscription,
  useCreateCheckoutSession,
  useCreatePortalSession,
  useChangeSubscription,
  useCancelSubscription,
  useResumeSubscription,
} from '@/hooks/useBilling';

const plans = [
  { id: 'pro', available: true },
  { id: 'team', available: true },
  { id: 'enterprise', available: true },
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getLegalContent).mockResolvedValue({
    version: '2026-11-23',
    contentHash: 'a'.repeat(64),
    documentHashes: { terms: 'a'.repeat(64), privacy: 'a'.repeat(64) },
    identity: { vatRegime: 'ordinary' },
  } as never);
  vi.mocked(useCreateCheckoutSession).mockReturnValue({
    mutate: vi.fn(),
    isPending: false,
  } as never);
  vi.mocked(useCreatePortalSession).mockReturnValue({
    mutate: vi.fn(),
    isPending: false,
  } as never);
  vi.mocked(useChangeSubscription).mockReturnValue({
    mutate: vi.fn(),
    isPending: false,
  } as never);
  vi.mocked(useCancelSubscription).mockReturnValue({
    mutate: vi.fn(),
    isPending: false,
  } as never);
  vi.mocked(useResumeSubscription).mockReturnValue({
    mutate: vi.fn(),
    isPending: false,
  } as never);
});

describe('BillingPage', () => {
  it('renders the current plan card', async () => {
    vi.mocked(useSubscription).mockReturnValue({
      data: {
        subscription: { plan: 'pro', status: 'active', stripeCustomerId: 'cus_1' },
        isStripeConfigured: true,
        plans,
      },
      isLoading: false,
    } as never);

    render(<BillingPage />, { wrapper: createWrapper() });

    await waitFor(() => expect(screen.getByText('Billing')).toBeInTheDocument());
    expect(screen.getByText(/You are on the Pro plan/)).toBeInTheDocument();
  });

  it('shows one VAT-inclusive Pro price and no net-plus-VAT figure', async () => {
    vi.mocked(useSubscription).mockReturnValue({
      data: { subscription: null, isStripeConfigured: true, plans },
      isLoading: false,
    } as never);

    render(<BillingPage />, { wrapper: createWrapper() });

    await waitFor(() => expect(screen.getByText('Plans')).toBeInTheDocument());
    expect(screen.getByText('€29/mo')).toBeInTheDocument();
    expect(screen.getAllByText(/VAT included where applicable/).length).toBeGreaterThan(0);
    expect(screen.queryByText('€35.38/mo')).not.toBeInTheDocument();
    expect(screen.queryByText(/VAT for business/)).not.toBeInTheDocument();
    // Team and Enterprise are not sold self-service (ADR-0111).
    expect(screen.queryByText('€96.38/mo')).not.toBeInTheDocument();
    expect(screen.queryByText('Custom')).not.toBeInTheDocument();
  });

  it('does not change the published price with the operator VAT regime', async () => {
    vi.mocked(getLegalContent).mockResolvedValue({
      identity: { vatRegime: 'forfettario' },
    } as never);
    vi.mocked(useSubscription).mockReturnValue({
      data: { subscription: null, isStripeConfigured: true, plans },
      isLoading: false,
    } as never);

    render(<BillingPage />, { wrapper: createWrapper() });

    await waitFor(() => expect(screen.getByText('€29/mo')).toBeInTheDocument());
    expect(screen.queryByText(/VAT for business/)).not.toBeInTheDocument();
  });

  it('advertises the real hosted plan limits (50/15 free, 500/500 Pro)', async () => {
    vi.mocked(useSubscription).mockReturnValue({
      data: { subscription: null, isStripeConfigured: true, plans },
      isLoading: false,
    } as never);

    render(<BillingPage />, { wrapper: createWrapper() });

    await waitFor(() =>
      expect(screen.getByText('500 domains tracked (watchlist included)')).toBeInTheDocument(),
    );
    expect(screen.getByText('500 candidates scored per month')).toBeInTheDocument();
    expect(screen.getByText('50 candidates scored per month')).toBeInTheDocument();
    expect(screen.getByText('15 domains tracked (watchlist included)')).toBeInTheDocument();
    expect(screen.queryByText('50 domains tracked')).not.toBeInTheDocument();
    expect(screen.queryByText('250 domains tracked')).not.toBeInTheDocument();
    expect(screen.queryByText('25 candidates scored per month')).not.toBeInTheDocument();
  });

  it('offers the cancellation to a subscriber', async () => {
    vi.mocked(useSubscription).mockReturnValue({
      data: {
        subscription: {
          plan: 'pro',
          status: 'active',
          stripeCustomerId: 'cus_1',
          stripeSubscriptionId: 'sub_1',
        },
        isStripeConfigured: true,
        plans,
      },
      isLoading: false,
    } as never);

    render(<BillingPage />, { wrapper: createWrapper() });

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Cancel subscription' })).toBeInTheDocument(),
    );
  });

  it('asks for confirmation before cancelling, then offers to keep a scheduled cancellation', async () => {
    const user = userEvent.setup();
    const cancel = vi.fn();
    vi.mocked(useCancelSubscription).mockReturnValue({ mutate: cancel, isPending: false } as never);
    vi.mocked(useSubscription).mockReturnValue({
      data: {
        subscription: {
          plan: 'pro',
          status: 'active',
          stripeCustomerId: 'cus_1',
          stripeSubscriptionId: 'sub_1',
          cancelAtPeriodEnd: false,
        },
        isStripeConfigured: true,
        plans,
      },
      isLoading: false,
    } as never);

    render(<BillingPage />, { wrapper: createWrapper() });
    await user.click(await screen.findByRole('button', { name: 'Cancel subscription' }));
    expect(cancel).not.toHaveBeenCalled(); // one click is not a cancellation
    await user.click(screen.getByRole('button', { name: 'Yes, cancel' }));
    expect(cancel).toHaveBeenCalledWith('period_end', expect.anything());
  });

  it('shows the end date and a resume button once a cancellation is scheduled', async () => {
    vi.mocked(useSubscription).mockReturnValue({
      data: {
        subscription: {
          plan: 'pro',
          status: 'active',
          stripeCustomerId: 'cus_1',
          stripeSubscriptionId: 'sub_1',
          currentPeriodEnd: '2027-01-15T00:00:00.000Z',
          cancelAtPeriodEnd: true,
        },
        isStripeConfigured: true,
        plans,
      },
      isLoading: false,
    } as never);

    render(<BillingPage />, { wrapper: createWrapper() });
    expect(await screen.findByRole('button', { name: 'Keep my subscription' })).toBeInTheDocument();
    expect(screen.getByText(/Your subscription ends on/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel subscription' })).not.toBeInTheDocument();
  });

  it('changes the plan on the existing subscription instead of opening a checkout', async () => {
    const mutate = vi.fn();
    vi.mocked(useChangeSubscription).mockReturnValue({ mutate, isPending: false } as never);
    vi.mocked(useSubscription).mockReturnValue({
      data: {
        subscription: {
          plan: 'free',
          status: 'active',
          stripeCustomerId: 'cus_1',
          stripeSubscriptionId: 'sub_1',
        },
        isStripeConfigured: true,
        plans,
      },
      isLoading: false,
    } as never);

    render(<BillingPage />, { wrapper: createWrapper() });

    const user = userEvent.setup();
    const switchButtons = await screen.findAllByRole('button', { name: 'Switch plan' });
    expect(switchButtons.length).toBeGreaterThan(0);
    await user.click(switchButtons[0]!);

    // The contract is formed in the app before the subscription is mutated.
    await user.type(await screen.findByLabelText('Billing email'), 'buyer@example.com');
    const checkboxes = screen.getAllByRole('checkbox');
    await user.click(checkboxes[0]!); // accept the terms
    await user.click(checkboxes[1]!); // request immediate performance
    await user.click(screen.getByRole('button', { name: 'Continue to payment' }));

    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
    expect(mutate.mock.calls[0]?.[0]).toMatchObject({ interval: 'month' });
  });
});
