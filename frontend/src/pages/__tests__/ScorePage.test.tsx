// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('@/api/score', () => ({
  scoreDomain: vi.fn(),
}));

import { MemoryRouter } from 'react-router-dom';
import { ScorePage } from '../ScorePage';
import { scoreDomain } from '@/api/score';

const scoreResponse = {
  domain: 'example.com',
  score: {
    expectedValue: 250,
    confidence: 0.8,
    recommended: true,
    suggestedBuyMax: 150,
    suggestedListPrice: 1000,
    weightedScore: 0.7,
    valueRange: {
      basis: 'comps',
      compsCount: 4,
      lowEur: 200,
      likelyEur: 500,
      highEur: 900,
    },
    breakdown: {
      intrinsic: { score: 0.9, weight: 0.4 },
      commercial: { score: 0.5, weight: 0.6 },
    },
  },
  decision: {
    domain: 'example.com',
    verdict: 'BUY',
    recommended: true,
    range: { basis: 'comps', compsCount: 4, lowEur: 200, likelyEur: 500, highEur: 900 },
    rangeText: '€200 / €500 / €900 (low / likely / high, 4 sales)',
    monetaryFiguresAllowed: true,
    expectedValue: 250,
    suggestedBuyMax: 150,
    suggestedListPrice: 1000,
    confidence: 0.8,
    signalQuality: [],
    missingEvidence: [],
    rationale: '',
  },
  trademark: {
    verdict: 'clear',
    verifiedSources: ['USPTO'],
    partial: false,
  },
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('ScorePage', () => {
  it('renders the lookup form', () => {
    render(
      <MemoryRouter>
        <ScorePage />
      </MemoryRouter>,
    );
    expect(screen.getByPlaceholderText('example.com')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /score/i })).toBeInTheDocument();
  });

  it('scores a domain on Enter and shows the result', async () => {
    vi.mocked(scoreDomain).mockResolvedValueOnce(scoreResponse as never);
    render(
      <MemoryRouter>
        <ScorePage />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByPlaceholderText('example.com'), {
      target: { value: 'example.com' },
    });
    fireEvent.keyDown(screen.getByPlaceholderText('example.com'), { key: 'Enter' });

    await waitFor(() => expect(scoreDomain).toHaveBeenCalledWith('example.com'));
    expect(await screen.findByText('€250')).toBeInTheDocument();
    expect(screen.getByText('BUY')).toBeInTheDocument();
    expect(screen.getByText('€150')).toBeInTheDocument();
    expect(screen.getByText('€1000')).toBeInTheDocument();
    expect(screen.getByText('90')).toBeInTheDocument();
    expect(screen.getByText('(w: 40%)')).toBeInTheDocument();
  });

  it('renders the trademark verdict when present', async () => {
    vi.mocked(scoreDomain).mockResolvedValueOnce(scoreResponse as never);
    render(
      <MemoryRouter>
        <ScorePage />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByPlaceholderText('example.com'), {
      target: { value: 'example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: /score/i }));

    expect(await screen.findByText('clear')).toBeInTheDocument();
    expect(screen.getByText(/Verified sources: USPTO/)).toBeInTheDocument();
  });

  it('shows an error message when scoring fails', async () => {
    vi.mocked(scoreDomain).mockRejectedValueOnce(new Error('rate limited'));
    render(
      <MemoryRouter>
        <ScorePage />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByPlaceholderText('example.com'), {
      target: { value: 'example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: /score/i }));

    expect(await screen.findByText('rate limited')).toBeInTheDocument();
  });

  it('ignores empty input', async () => {
    render(
      <MemoryRouter>
        <ScorePage />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: /score/i }));
    expect(scoreDomain).not.toHaveBeenCalled();
  });

  it('passes closeout metadata from the form to the API', async () => {
    vi.mocked(scoreDomain).mockResolvedValueOnce(scoreResponse as never);
    render(
      <MemoryRouter>
        <ScorePage />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByPlaceholderText('example.com'), {
      target: { value: 'vintagecoffee.com' },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.change(screen.getByLabelText('Domain age in years'), { target: { value: '12' } });
    fireEvent.change(screen.getByLabelText('Backlinks'), { target: { value: '45' } });
    fireEvent.change(screen.getByLabelText('Wayback snapshots'), { target: { value: '120' } });
    fireEvent.click(screen.getByRole('button', { name: /score/i }));

    await waitFor(() =>
      expect(scoreDomain).toHaveBeenCalledWith('vintagecoffee.com', {
        closeout: true,
        age: 12,
        backlinks: 45,
        wayback: 120,
      }),
    );
  });

  it('shows the evidence-backed range and the comparable sales behind it', async () => {
    vi.mocked(scoreDomain).mockResolvedValueOnce({
      ...scoreResponse,
      score: {
        ...scoreResponse.score,
        valueRange: {
          basis: 'comps',
          compsCount: 4,
          lowEur: 200,
          likelyEur: 500,
          highEur: 900,
        },
        comps: [
          {
            domain: 'coffee.com',
            priceEur: 500,
            saleDate: '2026-01-10',
            venue: 'Dan',
            reasons: ['Same .com extension', 'Shares word coffee'],
            source: 'public-reports',
            attribution: 'Public daily sales report',
            sourceUrl: 'https://example.org/report/1',
          },
        ],
        missingEvidence: ['measured keyword volume and CPC'],
        rationale: 'Range from 4 comparable sales; buy ceiling stays below the low end.',
      },
    } as never);
    render(
      <MemoryRouter>
        <ScorePage />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByPlaceholderText('example.com'), {
      target: { value: 'example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: /score/i }));

    expect(await screen.findByText(/€200 \/ €500 \/ €900/)).toBeInTheDocument();
    expect(screen.getByText(/coffee\.com: €500/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'source' })).toHaveAttribute(
      'href',
      'https://example.org/report/1',
    );
    expect(screen.getByText(/Public daily sales report/)).toBeInTheDocument();
    expect(
      screen.getByText(/Missing evidence: measured keyword volume and CPC/),
    ).toBeInTheDocument();
  });

  it('does not recommend a domain whose trademark is unverified', async () => {
    vi.mocked(scoreDomain).mockResolvedValueOnce({
      ...scoreResponse,
      decision: {
        ...scoreResponse.decision,
        verdict: 'PASS',
        recommended: false,
        suggestedBuyMax: null,
      },
      trademark: { verdict: 'unverified', verifiedSources: [] },
    } as never);
    render(
      <MemoryRouter>
        <ScorePage />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByPlaceholderText('example.com'), {
      target: { value: 'example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: /score/i }));

    expect(await screen.findByText('PASS')).toBeInTheDocument();
    expect(screen.getByText('unverified')).toBeInTheDocument();
    expect(screen.getByText('Score alone')).toBeInTheDocument();
  });

  it('hides monetary figures when there is no comparable-sales range', async () => {
    vi.mocked(scoreDomain).mockResolvedValueOnce({
      ...scoreResponse,
      score: {
        ...scoreResponse.score,
        valueRange: {
          basis: 'unavailable',
          compsCount: 2,
          lowEur: 0,
          likelyEur: 0,
          highEur: 0,
        },
        missingEvidence: ['at least 3 comparable sales'],
      },
      decision: {
        ...scoreResponse.decision,
        verdict: 'PASS',
        recommended: false,
        rangeText: 'not calculable (fewer than 3 comparable sales; 2 found)',
        monetaryFiguresAllowed: false,
        expectedValue: null,
        suggestedBuyMax: null,
        suggestedListPrice: null,
        missingEvidence: ['at least 3 comparable sales'],
      },
    } as never);
    render(
      <MemoryRouter>
        <ScorePage />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByPlaceholderText('example.com'), {
      target: { value: 'example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: /score/i }));

    expect(await screen.findByText(/not calculable/)).toBeInTheDocument();
    expect(screen.getByTestId('evidence-card')).toBeInTheDocument();
    expect(screen.queryByText('€250')).not.toBeInTheDocument();
    expect(screen.queryByText('€150')).not.toBeInTheDocument();
    expect(screen.queryByText('€1000')).not.toBeInTheDocument();
    expect(screen.queryByText('Score alone')).not.toBeInTheDocument();
    expect(screen.getByText(/Missing evidence: at least 3 comparable sales/)).toBeInTheDocument();
  });

  it('never presents a partial trademark verdict as clear', async () => {
    vi.mocked(scoreDomain).mockResolvedValueOnce({
      ...scoreResponse,
      decision: {
        ...scoreResponse.decision,
        verdict: 'PASS',
        recommended: false,
        suggestedBuyMax: null,
      },
      trademark: {
        verdict: 'clear',
        verifiedSources: ['USPTO', 'EUIPO'],
        partial: true,
      },
    } as never);
    render(
      <MemoryRouter>
        <ScorePage />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByPlaceholderText('example.com'), {
      target: { value: 'example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: /score/i }));

    expect(await screen.findByText('not clear (partial)')).toBeInTheDocument();
    expect(
      screen.getByText(/(partial - US\/EU coverage only; not clear, buy not authorized)/),
    ).toBeInTheDocument();
    expect(screen.getAllByText('PASS').length).toBeGreaterThan(0);
  });

  it('prefills the domain carried from a public page', () => {
    render(
      <MemoryRouter initialEntries={['/score?domain=example.com']}>
        <ScorePage />
      </MemoryRouter>,
    );
    expect(screen.getByLabelText('Domain to score')).toHaveValue('example.com');
  });
});
