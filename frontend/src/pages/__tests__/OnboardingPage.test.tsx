// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { importPortfolio, updateOnboardingState } from '@/api/onboarding';
import { scoreDomain } from '@/api/score';
import { previewPortfolioImport } from '@/api/portfolio';
import { MemoryRouter } from 'react-router-dom';

vi.mock('@/api/onboarding', () => ({
  getOnboardingState: vi.fn().mockResolvedValue({ completedAt: null }),
  runSample: vi.fn().mockResolvedValue({
    results: [
      {
        domain: 'example.com',
        score: { expectedValue: 2500, confidence: 0.65, weightedScore: 0.6, signalStatus: [] },
      },
    ],
  }),
  importPortfolio: vi.fn().mockResolvedValue({ imported: 0, errors: [] }),
  updateOnboardingState: vi.fn().mockResolvedValue(undefined),
}));

// A faithful stand-in for the server parser: one row per line, "domain,date[,cost]".
vi.mock('@/api/portfolio', () => ({
  previewPortfolioImport: vi.fn(({ csv, defaultRenewalCost, defaultCurrency }) => {
    const rows = [];
    for (const line of csv.split(String.fromCharCode(10)).filter((l: string) => l.trim() !== '')) {
      const [domain, date, cost] = line.split(',');
      if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date.trim())) {
        return Promise.resolve({
          ok: false,
          rows: [],
          warnings: [],
          error: domain + ': no valid renewal date (YYYY-MM-DD). We never guess one.',
        });
      }
      rows.push({
        domain: domain.trim().toLowerCase(),
        renewalDate: date.trim(),
        renewalCost: cost ? Number(cost) : defaultRenewalCost,
        renewalCurrency: defaultCurrency ?? 'EUR',
        registrar: 'manual',
      });
    }
    return Promise.resolve({ ok: true, registrar: 'canonical', rows, warnings: [] });
  }),
}));

vi.mock('@/api/score', () => ({
  scoreDomain: vi.fn().mockResolvedValue({
    domain: 'vintagecoffee.com',
    score: {
      expectedValue: 246,
      confidence: 0.6,
      weightedScore: 0.62,
      suggestedBuyMax: 123,
      suggestedListPrice: 615,
      signalStatus: [{ name: 'market', available: false }],
    },
  }),
}));

vi.mock('@/api/mobile', () => ({
  createDevice: vi.fn().mockResolvedValue({ token: 'dominus_device_test' }),
  fetchPushStatus: vi
    .fn()
    .mockResolvedValue({ enabled: false, vapidPublicKey: null, subscriptions: [] }),
  subscribePush: vi.fn().mockResolvedValue({ subscription: { id: 1 } }),
}));

vi.mock('@/api/client', () => ({
  IS_STORE_BUILD: false,
  getStoredDeviceToken: vi.fn().mockReturnValue(null),
  storeDeviceToken: vi.fn(),
}));

vi.mock('@/api/usage', () => ({
  fetchUsageHistory: vi.fn().mockResolvedValue([
    {
      periodStart: '2026-11-01',
      periodEnd: '2026-11-30',
      plan: 'free',
      usage: {
        domains_tracked: {
          feature: 'domains_tracked',
          currentUsage: 0,
          limitValue: 5,
          remaining: 5,
          isOverLimit: false,
          plan: 'free',
          periodStart: '2026-11-01',
          periodEnd: '2026-11-30',
        },
      },
    },
  ]),
}));

import { OnboardingPage } from '../OnboardingPage';

function renderWithProviders() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <OnboardingPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function typeCsv(user: ReturnType<typeof userEvent.setup>, csv: string) {
  const box = await screen.findByLabelText(/registrar csv export/i);
  await user.click(box);
  await user.paste(csv);
  // The preview comes from the server (debounced): wait until it is ready.
  await waitFor(() =>
    expect(screen.getByRole('button', { name: /analyze portfolio/i })).toBeEnabled(),
  );
}

describe('OnboardingPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('starts with the portfolio import, not a score or a welcome page', async () => {
    renderWithProviders();
    expect(
      await screen.findByRole('heading', { name: /import your portfolio/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /skip for now/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /analyze portfolio/i })).toBeDisabled();
  });

  it('shows the three activation steps, import first', async () => {
    renderWithProviders();
    await waitFor(() => {
      const indicators = screen.getAllByText(/Score a domain|Import portfolio|Turn on alerts/);
      expect(indicators.length).toBeGreaterThanOrEqual(3);
    });
  });

  it('can be skipped and resumes later: it records the skip and leaves', async () => {
    const user = userEvent.setup();
    renderWithProviders();
    await user.click(await screen.findByRole('button', { name: /skip for now/i }));
    await waitFor(() =>
      expect(updateOnboardingState).toHaveBeenLastCalledWith(
        'complete',
        expect.objectContaining({ skipped: true }),
      ),
    );
  });

  it('scores a real domain after the import, with its evidence state', async () => {
    vi.mocked(importPortfolio).mockResolvedValueOnce({
      imported: 1,
      verdicts: [],
      summary: { keep: 1, drop: 0, reprice: 0, annualSavingsEur: 0 },
    });
    const user = userEvent.setup();
    renderWithProviders();
    await typeCsv(user, 'a.com,2027-04-10,18');
    await user.click(screen.getByRole('button', { name: /analyze portfolio/i }));
    await user.click(await screen.findByRole('button', { name: /next: try a score/i }));
    await user.type(await screen.findByLabelText(/domain to score/i), 'vintagecoffee.com');
    await user.click(screen.getByRole('button', { name: /^score$/i }));
    expect(await screen.findByText(/market: not available/i)).toBeInTheDocument();
    expect(scoreDomain).toHaveBeenCalledWith('vintagecoffee.com');
  });

  it('reports rows the plan left out, from the server, not from a guess', async () => {
    vi.mocked(importPortfolio).mockResolvedValueOnce({
      imported: 15,
      verdicts: [],
      summary: { keep: 9, drop: 3, reprice: 3, annualSavingsEur: 120 },
      overLimit: { count: 7, limitValue: 15 },
    });
    const user = userEvent.setup();
    renderWithProviders();
    await typeCsv(user, 'a.com,2027-04-10,18');
    await user.click(screen.getByRole('button', { name: /analyze portfolio/i }));

    expect(
      await screen.findByText(/7 of your domains did not fit the free plan \(15 domains\)/i),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /see plans/i })).toHaveAttribute('href', '/billing');
  });

  it('requires an explicit alert decision to complete the wizard', async () => {
    vi.mocked(importPortfolio).mockResolvedValueOnce({
      imported: 2,
      verdicts: [],
      summary: { keep: 1, drop: 1, reprice: 0, annualSavingsEur: 24 },
    });
    const user = userEvent.setup();
    renderWithProviders();
    await typeCsv(user, 'a.com,2027-04-10');
    await user.click(screen.getByRole('button', { name: /analyze portfolio/i }));
    await user.click(await screen.findByRole('button', { name: /next: try a score/i }));
    await user.click(await screen.findByRole('button', { name: /skip scoring/i }));

    expect(await screen.findByRole('heading', { name: /turn on alerts/i })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /continue without notifications/i }));

    await waitFor(() => {
      expect(updateOnboardingState).toHaveBeenLastCalledWith(
        'complete',
        expect.objectContaining({ pushEnabled: false, portfolioImported: 2 }),
      );
    });
  });

  it('imports the server-parsed dates, costs and currency, never invented ones', async () => {
    vi.mocked(importPortfolio).mockResolvedValueOnce({
      imported: 2,
      verdicts: [],
      summary: { keep: 1, drop: 0, reprice: 1, annualSavingsEur: 0 },
    });
    const user = userEvent.setup();
    renderWithProviders();
    await typeCsv(
      user,
      'VintageCoffee.com,2027-04-10,18' + String.fromCharCode(10) + 'oldmaproom.net,2027-06-01',
    );
    await user.click(screen.getByRole('button', { name: /analyze portfolio/i }));

    await waitFor(() => expect(importPortfolio).toHaveBeenCalledTimes(1));
    expect(previewPortfolioImport).toHaveBeenCalled();
    const domains = vi.mocked(importPortfolio).mock.calls[0]?.[0];
    expect(domains).toMatchObject([
      {
        domain: 'vintagecoffee.com',
        renewalDate: '2027-04-10',
        renewalCost: 18,
        renewalCurrency: 'EUR',
        acquisitionCost: 0,
      },
      { domain: 'oldmaproom.net', renewalDate: '2027-06-01', renewalCost: 12 },
    ]);
  });

  it('refuses to import a domain without a valid renewal date', async () => {
    const user = userEvent.setup();
    renderWithProviders();
    const box = await screen.findByLabelText(/registrar csv export/i);
    await user.click(box);
    await user.paste('vintagecoffee.com');

    expect(await screen.findByText(/no valid renewal date/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /analyze portfolio/i })).toBeDisabled();
    expect(importPortfolio).not.toHaveBeenCalled();
  });
});
