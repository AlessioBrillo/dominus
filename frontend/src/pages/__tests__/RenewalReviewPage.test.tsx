// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const confirmRenewal = vi.hoisted(() => vi.fn());
const updateEntry = vi.hoisted(() => vi.fn());

vi.mock('@/hooks/usePortfolio', () => ({
  usePortfolioList: vi.fn(),
  useUpdateVerdict: vi.fn(),
  useUpdatePortfolioEntry: vi.fn(() => ({ mutate: updateEntry, isPending: false })),
  useConfirmRenewal: vi.fn(() => ({ mutate: confirmRenewal, isPending: false })),
}));

vi.mock('@/api/portfolio', () => ({
  fetchRenewalSavings: vi.fn().mockResolvedValue({
    realisedAvoidedRenewalEur: 18,
    count: 1,
    available: true,
    events: [],
  }),
}));

vi.mock('@/api/outcomes', () => ({ createOutcome: vi.fn().mockResolvedValue({}) }));

import { RenewalReviewPage } from '../RenewalReviewPage';
import { createOutcome } from '@/api/outcomes';
import { usePortfolioList, useUpdateVerdict } from '@/hooks/usePortfolio';
import { createWrapper } from '@/hooks/__tests__/test-utils';

const today = new Date();
const soon = new Date(today.getTime() + 20 * 86_400_000).toISOString().slice(0, 10);

function entry(renewalDate: string) {
  return {
    id: 1,
    domain: 'alpha.com',
    tld: 'com',
    acquiredAt: '2025-01-01T00:00:00Z',
    renewalDate,
    acquisitionCost: 10,
    renewalCost: 12,
    registrar: 'namecheap',
    currentScore: 0.5,
    suggestedListPrice: 100,
    verdict: 'keep',
  };
}

describe('RenewalReviewPage', () => {
  const mutate = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useUpdateVerdict).mockReturnValue({ mutate, isPending: false } as never);
  });

  it('shows only domains renewing within 60 days and the realised saving', async () => {
    vi.mocked(usePortfolioList).mockReturnValue({
      data: [entry(soon), entry('2030-01-01')],
      isLoading: false,
    } as never);

    render(<RenewalReviewPage />, { wrapper: createWrapper() });

    const table = await screen.findByTestId('renewal-review-table');
    expect(within(table).getByText('alpha.com')).toBeInTheDocument();
    expect(within(table).queryByText('2030-01-01')).not.toBeInTheDocument();
    expect(await screen.findByTestId('realised-savings')).toHaveTextContent('€18.00');
  });

  it('requires an explanation when the drop overrules the engine', async () => {
    vi.mocked(usePortfolioList).mockReturnValue({
      data: [entry(soon)],
      isLoading: false,
    } as never);

    render(<RenewalReviewPage />, { wrapper: createWrapper() });
    const table = await screen.findByTestId('renewal-review-table');
    await userEvent.click(within(table).getByRole('button', { name: /^drop /i }));

    const prompt = await screen.findByTestId('disagreement-reason');
    expect(mutate).not.toHaveBeenCalled();
    await userEvent.type(
      within(prompt).getByLabelText('Reason for disagreeing with the verdict'),
      'Renewal cost doubled',
    );
    await userEvent.click(within(prompt).getByRole('button', { name: 'Save decision' }));
    await waitFor(() =>
      expect(mutate).toHaveBeenCalledWith(
        {
          domain: 'alpha.com',
          input: { verdict: 'drop', notes: 'Renewal cost doubled' },
        },
        expect.anything(),
      ),
    );
  });

  it('records the saving once the investor confirms auto-renew is off', async () => {
    mutate.mockImplementation((_vars, options?: { onSuccess?: () => void }) =>
      options?.onSuccess?.(),
    );
    vi.mocked(usePortfolioList).mockReturnValue({
      data: [{ ...entry(soon), verdict: 'drop' }],
      isLoading: false,
    } as never);

    render(<RenewalReviewPage />, { wrapper: createWrapper() });
    const table = await screen.findByTestId('renewal-review-table');
    await userEvent.click(within(table).getAllByRole('button', { name: 'drop alpha.com' })[0]!);

    await userEvent.click(await screen.findByRole('button', { name: 'Auto-renew is off' }));
    await waitFor(() => {
      expect(createOutcome).toHaveBeenCalledWith(
        expect.objectContaining({ domain: 'alpha.com', type: 'dropped' }),
      );
    });
  });

  it('leaves a domain without evidence to the owner and takes the asking price', async () => {
    vi.mocked(usePortfolioList).mockReturnValue({
      data: [{ ...entry(soon), verdict: 'undecided', askingPriceEur: 1500 }],
      isLoading: false,
    } as never);
    render(<RenewalReviewPage />, { wrapper: createWrapper() });
    expect(await screen.findByText('your call')).toBeInTheDocument();
    expect(screen.getByText(/Renewing costs 0\.8%/)).toBeInTheDocument();
    const input = screen.getByLabelText('Asking price in euro for alpha.com');
    await userEvent.clear(input);
    await userEvent.type(input, '900{Enter}');
    expect(updateEntry).toHaveBeenCalledWith({
      domain: 'alpha.com',
      input: { askingPriceEur: 900 },
    });
    await userEvent.click(screen.getByRole('button', { name: 'keep alpha.com' }));
    expect(mutate).toHaveBeenCalled();
  });

  it('asks about a domain whose date has passed instead of hiding it', async () => {
    vi.mocked(usePortfolioList).mockReturnValue({
      data: [{ ...entry('2020-01-01'), lastWhoisRenewalDate: '2021-01-01' }],
      isLoading: false,
    } as never);
    render(<RenewalReviewPage />, { wrapper: createWrapper() });
    await userEvent.click(await screen.findByRole('button', { name: 'Yes, I renewed alpha.com' }));
    expect(confirmRenewal).toHaveBeenCalledWith({ domain: 'alpha.com', renewed: true });
    await userEvent.click(screen.getByRole('button', { name: 'No, alpha.com was not renewed' }));
    expect(confirmRenewal).toHaveBeenCalledWith({ domain: 'alpha.com', renewed: false });
  });
});
