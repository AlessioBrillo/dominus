// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('@/api/candidates', () => ({
  fetchCandidates: vi.fn(),
  fetchRuns: vi.fn(),
  runPipeline: vi.fn(),
  passCandidate: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { CandidatesPage } from '../CandidatesPage';
import { fetchCandidates, fetchRuns, passCandidate } from '@/api/candidates';
import { toast } from 'sonner';
import { createWrapper } from '@/hooks/__tests__/test-utils';

describe('CandidatesPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders page title', async () => {
    vi.mocked(fetchCandidates).mockResolvedValueOnce([]);
    vi.mocked(fetchRuns).mockResolvedValueOnce([]);
    render(<CandidatesPage />, { wrapper: createWrapper() });

    await waitFor(() => {
      expect(screen.getByText('Candidates')).toBeInTheDocument();
    });
  });

  it('shows empty state when no candidates', async () => {
    vi.mocked(fetchCandidates).mockResolvedValueOnce([]);
    vi.mocked(fetchRuns).mockResolvedValueOnce([]);
    render(<CandidatesPage />, { wrapper: createWrapper() });

    await waitFor(() => {
      expect(screen.getByText(/Run a pipeline to generate candidates/i)).toBeInTheDocument();
    });
  });

  it('renders candidate list', async () => {
    vi.mocked(fetchCandidates).mockResolvedValueOnce([
      {
        id: 1,
        domain: 'test.com',
        tld: 'com',
        source: 'manual',
        status: 'new',
        createdAt: '2026-06-01T00:00:00Z',
      },
      {
        id: 2,
        domain: 'test2.com',
        tld: 'com',
        source: 'keyword',
        status: 'scored',
        createdAt: '2026-06-02T00:00:00Z',
      },
    ]);
    vi.mocked(fetchRuns).mockResolvedValueOnce([]);
    render(<CandidatesPage />, { wrapper: createWrapper() });

    await waitFor(() => {
      expect(screen.getByText('test.com')).toBeInTheDocument();
    });
    expect(screen.getByText('test2.com')).toBeInTheDocument();
  });

  it('renders run pipeline button', async () => {
    vi.mocked(fetchCandidates).mockResolvedValueOnce([]);
    vi.mocked(fetchRuns).mockResolvedValueOnce([]);
    render(<CandidatesPage />, { wrapper: createWrapper() });

    await waitFor(() => {
      expect(screen.getByText('Run Pipeline')).toBeInTheDocument();
    });
  });

  it('auto-selects the most recent run so candidates load without a manual pick', async () => {
    vi.mocked(fetchCandidates).mockResolvedValue([
      {
        id: 1,
        domain: 'auto-run.com',
        tld: 'com',
        source: 'closeout',
        status: 'recommended',
        createdAt: '2026-08-01T00:00:00Z',
      },
    ]);
    vi.mocked(fetchRuns).mockResolvedValue([
      { runId: 'run-abc', createdAt: '2026-08-01T00:00:00Z' },
    ] as never);
    render(<CandidatesPage />, { wrapper: createWrapper() });

    await waitFor(() => {
      expect(screen.getByText('auto-run.com')).toBeInTheDocument();
    });
    expect(fetchCandidates).toHaveBeenCalledWith('run-abc');
  });

  it('keeps a manual run selection after auto-selection', async () => {
    vi.mocked(fetchCandidates).mockResolvedValue([]);
    vi.mocked(fetchRuns).mockResolvedValue([
      { runId: 'run-first', createdAt: '2026-08-01T00:00:00Z' },
    ] as never);
    render(<CandidatesPage />, { wrapper: createWrapper() });

    await waitFor(() => {
      expect(fetchCandidates).toHaveBeenCalledWith('run-first');
    });

    await userEvent.click(screen.getByText('All Runs'));

    await waitFor(() => {
      expect(fetchCandidates).toHaveBeenCalledWith(undefined);
    });
  });

  const recommendedCandidate = {
    id: 1,
    domain: 'pass-me.com',
    tld: 'com',
    source: 'keyword',
    status: 'recommended',
    createdAt: '2026-08-01T00:00:00Z',
  };

  it('records a pass on a recommended candidate and removes its card locally', async () => {
    vi.mocked(fetchCandidates).mockResolvedValueOnce([recommendedCandidate]);
    vi.mocked(fetchRuns).mockResolvedValueOnce([]);
    vi.mocked(passCandidate).mockResolvedValueOnce({ ok: true });
    const user = userEvent.setup();
    render(<CandidatesPage />, { wrapper: createWrapper() });

    await user.click(await screen.findByRole('button', { name: 'Pass on pass-me.com' }));

    await waitFor(() => expect(passCandidate).toHaveBeenCalledWith('pass-me.com'));
    await waitFor(() => expect(screen.queryByText('pass-me.com')).not.toBeInTheDocument());
    expect(toast.success).toHaveBeenCalledWith('Passed on pass-me.com');
  });

  it('does not submit the same pass twice while the request is in flight', async () => {
    vi.mocked(fetchCandidates).mockResolvedValueOnce([recommendedCandidate]);
    vi.mocked(fetchRuns).mockResolvedValueOnce([]);
    let finish: (value: { ok: boolean }) => void = () => {};
    vi.mocked(passCandidate).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const user = userEvent.setup();
    render(<CandidatesPage />, { wrapper: createWrapper() });

    const button = await screen.findByRole('button', { name: 'Pass on pass-me.com' });
    await user.click(button);
    expect(button).toBeDisabled();
    await user.click(button);
    expect(passCandidate).toHaveBeenCalledTimes(1);

    finish({ ok: true });
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
  });

  it('keeps the card and reports an error when the pass endpoint fails', async () => {
    vi.mocked(fetchCandidates).mockResolvedValueOnce([recommendedCandidate]);
    vi.mocked(fetchRuns).mockResolvedValueOnce([]);
    vi.mocked(passCandidate).mockRejectedValueOnce(new Error('pass service down'));
    const user = userEvent.setup();
    render(<CandidatesPage />, { wrapper: createWrapper() });

    await user.click(await screen.findByRole('button', { name: 'Pass on pass-me.com' }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('pass service down'));
    expect(screen.getByText('pass-me.com')).toBeInTheDocument();
  });
});
