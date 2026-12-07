// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('@/api/billing', () => ({
  fetchSubscription: vi.fn(),
  createCheckoutSession: vi.fn(),
  createPortalSession: vi.fn(),
  changeSubscription: vi.fn(),
  cancelSubscription: vi.fn(),
  resumeSubscription: vi.fn(),
}));

import { toast } from 'sonner';
import { cancelSubscription, changeSubscription, resumeSubscription } from '@/api/billing';
import { useCancelSubscription, useChangeSubscription, useResumeSubscription } from '../useBilling';

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => vi.clearAllMocks());

describe('subscription lifecycle hooks', () => {
  it('changes the plan on the existing subscription with the chosen interval', async () => {
    vi.mocked(changeSubscription).mockResolvedValueOnce({
      subscriptionId: 's',
      priceId: 'p',
      plan: 'pro',
    });
    const { result } = renderHook(() => useChangeSubscription(), { wrapper });
    act(() => result.current.mutate({ plan: 'pro', interval: 'year' }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(changeSubscription).toHaveBeenCalledWith('pro', 'year');
    expect(toast.success).toHaveBeenCalled();
  });

  it('says the subscription ends at the close of the period when cancelled', async () => {
    vi.mocked(cancelSubscription).mockResolvedValueOnce({
      subscriptionId: 's',
      cancelAtPeriodEnd: true,
    });
    const { result } = renderHook(() => useCancelSubscription(), { wrapper });
    act(() => result.current.mutate('period_end'));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(toast.success).toHaveBeenCalledWith(expect.stringMatching(/end at the close/));
  });

  it('resumes a scheduled cancellation, and reports a failure', async () => {
    vi.mocked(resumeSubscription).mockResolvedValueOnce({ subscriptionId: 's' });
    const ok = renderHook(() => useResumeSubscription(), { wrapper });
    act(() => ok.result.current.mutate());
    await waitFor(() => expect(ok.result.current.isSuccess).toBe(true));
    expect(toast.success).toHaveBeenCalledWith('The subscription will continue.');

    vi.mocked(resumeSubscription).mockRejectedValueOnce(new Error('nope'));
    const bad = renderHook(() => useResumeSubscription(), { wrapper });
    act(() => bad.result.current.mutate());
    await waitFor(() => expect(bad.result.current.isError).toBe(true));
    expect(toast.error).toHaveBeenCalledWith('nope');
  });
});
