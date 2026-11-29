// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/api/client', () => ({
  api: { get: vi.fn(), post: vi.fn() },
}));

import { api } from '@/api/client';
import { passCandidate } from '../candidates.js';

describe('passCandidate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('posts to the pass endpoint with the domain encoded in the path', async () => {
    vi.mocked(api.post).mockResolvedValueOnce({ ok: true });

    await expect(passCandidate('example.com')).resolves.toEqual({ ok: true });
    expect(api.post).toHaveBeenCalledWith('/candidates/example.com/pass');
  });

  it('encodes path separators instead of letting them change the route', async () => {
    vi.mocked(api.post).mockResolvedValueOnce({ ok: true });

    await passCandidate('example.com/../other');
    expect(api.post).toHaveBeenCalledWith('/candidates/example.com%2F..%2Fother/pass');
  });
});
