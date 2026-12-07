// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../client.js', () => ({ api: { get: vi.fn(), post: vi.fn() } }));

import { api } from '../client.js';
import { cancelSubscription, changeSubscription, resumeSubscription } from '../billing.js';

beforeEach(() => vi.clearAllMocks());

describe('api/billing lifecycle', () => {
  it('changes the plan with the interval and the contract acceptance', async () => {
    vi.mocked(api.post).mockResolvedValueOnce({});
    const contract = {
      documentVersion: 'v1',
      documentHashes: {},
      immediatePerformance: true,
      businessCustomer: false,
    };
    await changeSubscription('pro', 'year', contract);
    expect(api.post).toHaveBeenCalledWith('/billing/subscription', {
      action: 'change',
      plan: 'pro',
      interval: 'year',
      contract,
    });
  });

  it('cancels at the end of the period or immediately', async () => {
    vi.mocked(api.post).mockResolvedValue({});
    await cancelSubscription('period_end');
    expect(api.post).toHaveBeenCalledWith('/billing/subscription', {
      action: 'cancel',
      mode: 'period_end',
    });
  });

  it('resumes a scheduled cancellation', async () => {
    vi.mocked(api.post).mockResolvedValueOnce({ subscriptionId: 's' });
    await resumeSubscription();
    expect(api.post).toHaveBeenCalledWith('/billing/subscription', { action: 'resume' });
  });
});
