// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('@/api/portfolio', () => ({
  fetchPortfolio: vi.fn(),
  rescorePortfolio: vi.fn(),
  refreshVerdicts: vi.fn(),
  updateVerdict: vi.fn(),
  removeFromPortfolio: vi.fn(),
  updatePortfolioEntry: vi.fn(),
  previewPortfolioImport: vi.fn(),
  fetchRenewalSavings: vi.fn().mockResolvedValue({
    realisedAvoidedRenewalEur: 0,
    count: 0,
    available: false,
    events: [],
  }),
}));

vi.mock('@/api/outcomes', () => ({ createOutcome: vi.fn().mockResolvedValue({}) }));

import { createOutcome } from '@/api/outcomes';
import { PortfolioPage } from '../PortfolioPage';
import { fetchPortfolio, updatePortfolioEntry, updateVerdict } from '@/api/portfolio';
import { createWrapper } from '@/hooks/__tests__/test-utils';

const mockPortfolio = [
  {
    id: 1,
    domain: 'keep-domain.com',
    tld: 'com',
    acquiredAt: '2026-01-01T00:00:00Z',
    renewalDate: '2027-01-01T00:00:00Z',
    acquisitionCost: 10,
    renewalCost: 12,
    registrar: 'manual',
    currentScore: 85,
    suggestedListPrice: 2000,
    verdict: 'keep',
  },
  {
    id: 2,
    domain: 'drop-domain.net',
    tld: 'net',
    acquiredAt: '2026-02-01T00:00:00Z',
    renewalDate: '2027-02-01T00:00:00Z',
    acquisitionCost: 8,
    renewalCost: 10,
    registrar: 'manual',
    currentScore: 20,
    suggestedListPrice: 100,
    verdict: 'drop',
  },
];

describe('PortfolioPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(updatePortfolioEntry).mockResolvedValue({ ok: true });
  });

  it('shows loading state', () => {
    vi.mocked(fetchPortfolio).mockReturnValueOnce(new Promise(() => {}));
    render(<PortfolioPage />, { wrapper: createWrapper() });
    expect(screen.getByText('Portfolio')).toBeInTheDocument();
  });

  it('renders portfolio table', async () => {
    vi.mocked(fetchPortfolio).mockResolvedValueOnce({ portfolio: mockPortfolio });
    render(<PortfolioPage />, { wrapper: createWrapper() });

    // Both the desktop table and the mobile cards render the same domains;
    // this test is about the table, so scope the assertions to it.
    await waitFor(() => {
      expect(screen.getByTestId('portfolio-table')).toBeInTheDocument();
    });
    const table = within(screen.getByTestId('portfolio-table'));

    expect(table.getByText('keep-domain.com')).toBeInTheDocument();
    expect(table.getByText('drop-domain.net')).toBeInTheDocument();
    // The stored score is already on a 0-100 scale: it must not be multiplied again.
    expect(table.getByText('85')).toBeInTheDocument();
    expect(table.queryByText('8500')).not.toBeInTheDocument();
    expect(table.getByText('keep')).toBeInTheDocument();
    expect(table.getByText('drop')).toBeInTheDocument();
  });

  it('renders one-decision cards for phones', async () => {
    vi.mocked(fetchPortfolio).mockResolvedValueOnce({ portfolio: mockPortfolio });
    render(<PortfolioPage />, { wrapper: createWrapper() });

    await waitFor(() => {
      expect(screen.getByTestId('portfolio-cards')).toBeInTheDocument();
    });
    const cards = within(screen.getByTestId('portfolio-cards'));
    expect(cards.getByText('keep-domain.com')).toBeInTheDocument();
    expect(cards.getAllByRole('button', { name: 'Drop' })).toHaveLength(2);
  });

  it('shows empty state', async () => {
    vi.mocked(fetchPortfolio).mockResolvedValueOnce({ portfolio: [] });
    render(<PortfolioPage />, { wrapper: createWrapper() });

    await waitFor(() => {
      expect(screen.getByText(/No domains in portfolio/)).toBeInTheDocument();
    });
  });

  it('shows error state', async () => {
    vi.mocked(fetchPortfolio).mockRejectedValueOnce(new Error('Failed to load'));
    render(<PortfolioPage />, { wrapper: createWrapper() });

    await waitFor(() => {
      expect(screen.getByText(/Failed to load/)).toBeInTheDocument();
    });
  });

  it('renders action buttons', async () => {
    vi.mocked(fetchPortfolio).mockResolvedValueOnce({ portfolio: mockPortfolio });
    render(<PortfolioPage />, { wrapper: createWrapper() });

    await waitFor(() => {
      expect(screen.getByText('Rescore')).toBeInTheDocument();
    });

    expect(screen.getByText('Verdicts')).toBeInTheDocument();
  });

  it('edits and saves the renewal date and cost from the table', async () => {
    vi.mocked(fetchPortfolio).mockResolvedValue({ portfolio: mockPortfolio });
    render(<PortfolioPage />, { wrapper: createWrapper() });

    await waitFor(() => expect(screen.getByTestId('portfolio-table')).toBeInTheDocument());
    const table = within(screen.getByTestId('portfolio-table'));
    const dateInput = table.getByLabelText('Renewal date for keep-domain.com');
    const costInput = table.getByLabelText('Renewal cost for keep-domain.com');

    // The stored value is shown; the page does not fabricate one.
    expect(dateInput).toHaveValue('2027-01-01');
    expect(costInput).toHaveValue(12);

    fireEvent.change(dateInput, { target: { value: '2028-03-15' } });
    await userEvent.click(table.getByRole('button', { name: 'Save date for keep-domain.com' }));
    await waitFor(() =>
      expect(updatePortfolioEntry).toHaveBeenCalledWith('keep-domain.com', {
        renewalDate: '2028-03-15',
      }),
    );

    // Re-query: the table cell can be recreated after the first save.
    const costInputAfterSave = within(screen.getByTestId('portfolio-table')).getByLabelText(
      'Renewal cost for keep-domain.com',
    );
    fireEvent.change(costInputAfterSave, { target: { value: '14.5' } });
    await userEvent.click(
      within(screen.getByTestId('portfolio-table')).getByRole('button', {
        name: 'Save cost for keep-domain.com',
      }),
    );
    await waitFor(() =>
      expect(updatePortfolioEntry).toHaveBeenCalledWith('keep-domain.com', { renewalCost: 14.5 }),
    );
  });

  it('does not send an invalid renewal date', async () => {
    vi.mocked(fetchPortfolio).mockResolvedValueOnce({ portfolio: mockPortfolio });
    render(<PortfolioPage />, { wrapper: createWrapper() });

    await waitFor(() => expect(screen.getByTestId('portfolio-table')).toBeInTheDocument());
    const table = within(screen.getByTestId('portfolio-table'));
    fireEvent.change(table.getByLabelText('Renewal date for keep-domain.com'), {
      target: { value: '2027-02-30' },
    });
    await userEvent.click(table.getByRole('button', { name: 'Save date for keep-domain.com' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/YYYY-MM-DD/);
    expect(updatePortfolioEntry).not.toHaveBeenCalled();
  });

  it('requires a reason when the investor overrules the engine verdict', async () => {
    vi.mocked(fetchPortfolio).mockResolvedValueOnce({ portfolio: mockPortfolio });
    vi.mocked(updateVerdict).mockResolvedValue({ ok: true });
    render(<PortfolioPage />, { wrapper: createWrapper() });

    await waitFor(() => expect(screen.getByTestId('portfolio-cards')).toBeInTheDocument());
    const cards = within(screen.getByTestId('portfolio-cards'));
    await userEvent.click(cards.getAllByRole('button', { name: 'Drop' })[0]!);

    const prompt = await screen.findByTestId('disagreement-reason');
    expect(within(prompt).getByText(/engine suggested/)).toBeInTheDocument();
    expect(updateVerdict).not.toHaveBeenCalled();

    await userEvent.type(
      within(prompt).getByLabelText('Reason for disagreeing with the verdict'),
      'The registrar doubled the renewal cost',
    );
    await userEvent.click(within(prompt).getByRole('button', { name: 'Save decision' }));
    await waitFor(() =>
      expect(updateVerdict).toHaveBeenCalledWith('keep-domain.com', {
        verdict: 'drop',
        notes: 'The registrar doubled the renewal cost',
      }),
    );
  });

  it('shows the same renewal editors on mobile cards', async () => {
    vi.mocked(fetchPortfolio).mockResolvedValueOnce({ portfolio: mockPortfolio });
    render(<PortfolioPage />, { wrapper: createWrapper() });

    await waitFor(() => expect(screen.getByTestId('portfolio-cards')).toBeInTheDocument());
    const cards = within(screen.getByTestId('portfolio-cards'));
    expect(cards.getByLabelText('Renewal date for keep-domain.com')).toHaveValue('2027-01-01');
    expect(cards.getByLabelText('Renewal cost for keep-domain.com')).toHaveValue(12);
  });

  it('shows the decision of the person next to the opinion of the engine', async () => {
    vi.mocked(fetchPortfolio).mockResolvedValue({
      portfolio: [{ ...mockPortfolio[1]!, decision: 'keep' }],
    });
    render(<PortfolioPage />, { wrapper: createWrapper() });
    expect((await screen.findAllByText(/your decision · engine: drop/)).length).toBeGreaterThan(0);
  });

  it('keeps archived domains out of the active list and can reactivate them', async () => {
    vi.mocked(fetchPortfolio).mockResolvedValue({
      portfolio: [
        mockPortfolio[0]!,
        { ...mockPortfolio[1]!, closedAt: '2026-12-01T00:00:00Z', closedAs: 'dropped' },
      ],
    });
    render(<PortfolioPage />, { wrapper: createWrapper() });
    await screen.findAllByText('keep-domain.com');
    expect(screen.queryByText('drop-domain.net')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Archive (1)' }));
    expect(screen.queryByText('keep-domain.com')).not.toBeInTheDocument();
    await userEvent.click(screen.getAllByRole('button', { name: 'Reactivate' })[0]!);
    await waitFor(() =>
      expect(createOutcome).toHaveBeenCalledWith(
        expect.objectContaining({ domain: 'drop-domain.net', type: 'renewed' }),
      ),
    );
  });
});
