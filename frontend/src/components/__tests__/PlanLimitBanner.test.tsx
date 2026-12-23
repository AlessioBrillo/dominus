// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

vi.mock('@/hooks/useLegalContent', () => ({
  useLegalContent: () => ({ data: { status: 'cloud_paid' } }),
}));
vi.mock('@/api/usage', () => ({
  fetchUsageHistory: vi
    .fn()
    .mockResolvedValue([
      { plan: 'pro', usage: { domains_tracked: { currentUsage: 15, limitValue: 15 } } },
    ]),
}));

import { PlanLimitBanner } from '../PlanLimitBanner';
import { fetchUsageHistory } from '@/api/usage';

describe('PlanLimitBanner', () => {
  it('says the allowance is full and links to the next plan', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <PlanLimitBanner />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('link', { name: 'See Portfolio' })).toHaveAttribute(
      'href',
      '/billing',
    );
  });

  it('counts the domains a downgraded workspace no longer monitors', async () => {
    vi.mocked(fetchUsageHistory).mockResolvedValueOnce([
      { usage: { domains_tracked: { currentUsage: 40, limitValue: 15 } } },
    ] as never);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <PlanLimitBanner />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText(/25 of your domains are not monitored/)).toBeInTheDocument();
  });
});
