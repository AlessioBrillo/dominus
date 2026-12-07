// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('@/api/renewal-check', () => ({
  checkRenewals: vi.fn().mockResolvedValue({
    rows: [{ domain: 'xk7qzt.io', verdict: 'drop', reason: 'low score', renewalCost: 39 }],
    projectedSaving: 39,
  }),
}));

import { RenewalDemo } from '../RenewalDemo';
import { checkRenewals } from '@/api/renewal-check';

describe('RenewalDemo', () => {
  it('shows verdicts for the sample list', async () => {
    render(<RenewalDemo />);
    fireEvent.click(screen.getByRole('button', { name: 'Try a sample list' }));

    expect(await screen.findByText('drop')).toBeInTheDocument();
    expect(vi.mocked(checkRenewals).mock.calls[0]?.[0]).toHaveLength(5);
  });

  it('explains the format instead of sending an empty check', () => {
    vi.mocked(checkRenewals).mockClear();
    render(<RenewalDemo />);
    fireEvent.click(screen.getByRole('button', { name: 'Check renewals' }));

    expect(screen.getByRole('alert')).toHaveTextContent('domain, renewal cost');
    expect(checkRenewals).not.toHaveBeenCalled();
  });
});
