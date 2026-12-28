// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const confirmRenewal = vi.hoisted(() => vi.fn());
const updateEntry = vi.hoisted(() => vi.fn());
const mutate = vi.hoisted(() => vi.fn());
const confirmDrops = vi.hoisted(() => vi.fn());

vi.mock('@/hooks/usePortfolio', () => ({
  usePortfolioList: vi.fn(),
  useDecide: vi.fn(() => ({ mutate, isPending: false })),
  useConfirmDrops: vi.fn(() => ({ mutate: confirmDrops, isPending: false })),
  useUpdatePortfolioEntry: vi.fn(() => ({ mutate: updateEntry, isPending: false })),
  useConfirmRenewal: vi.fn(() => ({ mutate: confirmRenewal, isPending: false })),
}));

vi.mock('@/api/portfolio', () => ({
  MAX_GROUP: 500,
  fetchRenewalSavings: vi.fn().mockResolvedValue({
    realisedAvoidedRenewalEur: 18,
    count: 1,
    available: true,
    events: [],
  }),
}));

import { RenewalReviewPage } from '../RenewalReviewPage';
import { usePortfolioList } from '@/hooks/usePortfolio';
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
  beforeEach(() => {
    vi.clearAllMocks();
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
          domains: ['alpha.com'],
          decision: 'drop',
          reason: 'Renewal cost doubled',
        },
        expect.anything(),
      ),
    );
  });

  it('confirms decided drops together, except the ones still renewing', async () => {
    const drop = { ...entry(soon), verdict: 'drop', decision: 'drop' };
    vi.mocked(usePortfolioList).mockReturnValue({
      data: [drop, { ...drop, domain: 'beta.com' }, { ...drop, domain: 'gamma.com' }],
      isLoading: false,
    } as never);

    render(<RenewalReviewPage />, { wrapper: createWrapper() });
    const card = await screen.findByTestId('drop-confirmation');
    await userEvent.click(within(card).getByRole('checkbox', { name: 'beta.com' }));
    await userEvent.click(
      within(card).getByRole('button', { name: 'Auto-renew is off for these 2' }),
    );
    expect(confirmDrops).toHaveBeenCalledWith(['alpha.com', 'gamma.com']);
  });

  it('decides for a selection with one reason, and undoes a decision', async () => {
    vi.mocked(usePortfolioList).mockReturnValue({
      data: [
        entry(soon),
        { ...entry(soon), domain: 'beta.com', verdict: 'undecided' },
        { ...entry(soon), domain: 'done.com', decision: 'keep' },
      ],
      isLoading: false,
    } as never);

    render(<RenewalReviewPage />, { wrapper: createWrapper() });
    expect(await screen.findByTestId('left-to-decide')).toHaveTextContent('2 left to decide');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select 2 to decide' }));
    await userEvent.click(screen.getByRole('button', { name: 'drop the selected domains' }));

    const prompt = await screen.findByTestId('disagreement-reason');
    expect(prompt).toHaveTextContent('Why overrule keep for alpha.com?');
    expect(mutate).not.toHaveBeenCalled();
    await userEvent.type(within(prompt).getByRole('textbox'), 'Leaving this niche');
    await userEvent.click(within(prompt).getByRole('button', { name: 'Save decision' }));
    expect(mutate).toHaveBeenCalledWith(
      { domains: ['alpha.com', 'beta.com'], decision: 'drop', reason: 'Leaving this niche' },
      expect.anything(),
    );

    await userEvent.click(screen.getByRole('button', { name: 'Undo the decision on done.com' }));
    expect(mutate).toHaveBeenLastCalledWith({ domains: ['done.com'], decision: null });
  });

  it('looks up to a year ahead and draws a large portfolio in pages', async () => {
    const later = new Date(today.getTime() + 200 * 86_400_000).toISOString().slice(0, 10);
    vi.mocked(usePortfolioList).mockReturnValue({
      data: Array.from({ length: 130 }, (_, i) => ({
        ...entry(later),
        domain: `d${String(i)}.com`,
      })),
      isLoading: false,
    } as never);

    render(<RenewalReviewPage />, { wrapper: createWrapper() });
    expect(screen.queryByTestId('renewal-review-table')).not.toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Renewing in the next'), '365');
    const table = screen.getByTestId('renewal-review-table');
    expect(within(table).getAllByRole('checkbox')).toHaveLength(100);
    expect(screen.getByTestId('left-to-decide')).toHaveTextContent('130 left to decide');
    await userEvent.click(screen.getByRole('button', { name: 'Show 30 more of 130' }));
    expect(within(table).getAllByRole('checkbox')).toHaveLength(130);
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
