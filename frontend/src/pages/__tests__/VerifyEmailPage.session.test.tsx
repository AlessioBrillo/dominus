// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('@/api/auth', () => ({
  verifyEmail: vi.fn().mockResolvedValue({ session: true, key: 'k', tenantId: 't' }),
}));

import { VerifyEmailPage } from '../VerifyEmailPage';

describe('VerifyEmailPage with a session', () => {
  it('goes straight to onboarding', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    render(
      <MemoryRouter initialEntries={['/verify-email?token=abc']}>
        <VerifyEmailPage />
      </MemoryRouter>,
    );
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/onboarding'));
    vi.unstubAllGlobals();
  });
});
