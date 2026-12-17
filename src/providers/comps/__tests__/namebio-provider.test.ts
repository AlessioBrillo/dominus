// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NameBioProvider } from '../namebio-provider.js';

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

const CREDENTIALS = { email: 'owner@example.com', apiKey: 'test-key-123' };

function envelope(comps: unknown[]): string {
  return JSON.stringify({ status: 'success', status_message: '', credits_remaining: 100, comps });
}

describe('NameBioProvider', () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  it('returns empty array when the API key is missing', async () => {
    const provider = new NameBioProvider({ email: CREDENTIALS.email, apiKey: undefined });
    expect(await provider.getSales('example')).toEqual([]);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('returns empty array when the account email is missing', async () => {
    const provider = new NameBioProvider({ apiKey: CREDENTIALS.apiKey });
    expect(await provider.getSales('example')).toEqual([]);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('posts email, key and domain to the current comps endpoint', async () => {
    mockFetch.mockResolvedValue(
      new Response(envelope([['example.com', '500', '2024-01-15', 'NameJet']]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const provider = new NameBioProvider(CREDENTIALS);
    const result = await provider.getSales('example');

    expect(mockFetch).toHaveBeenCalledOnce();
    const [url, init] = mockFetch.mock.calls[0]! as [string, { method?: string; body?: string }];
    expect(url).toBe('https://api.namebio.com/comps/');
    expect(init.method).toBe('POST');
    const body = new URLSearchParams(String(init.body));
    expect(body.get('email')).toBe(CREDENTIALS.email);
    expect(body.get('key')).toBe(CREDENTIALS.apiKey);
    expect(body.get('domain')).toBe('example');
    expect(result).toEqual([
      {
        domain: 'example.com',
        salePrice: 500,
        saleDate: '2024-01-15',
        venue: 'NameJet',
        currency: 'USD',
      },
    ]);
    expect(provider.source).toBe('namebio-byok');
  });

  it('parses multiple sales from the envelope', async () => {
    mockFetch.mockResolvedValue(
      new Response(
        envelope([
          ['example.com', '1000', '2024-01-15', 'NameJet'],
          ['example.io', '750', '2024-02-10', 'Sedo'],
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const result = await new NameBioProvider(CREDENTIALS).getSales('example');
    expect(result).toHaveLength(2);
    expect(result[0]!.domain).toBe('example.com');
    expect(result[1]!.domain).toBe('example.io');
  });

  it('filters out malformed comps and non-success envelopes', async () => {
    mockFetch.mockResolvedValue(
      new Response(
        envelope([
          ['valid.com', '500', '2024-01-15', 'NameJet'],
          ['invalid.com', 'free', '', ''],
          ['negative.com', '-1', '', ''],
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const result = await new NameBioProvider(CREDENTIALS).getSales('example');
    expect(result).toHaveLength(1);
    expect(result[0]!.domain).toBe('valid.com');

    mockFetch.mockResolvedValue(
      new Response(JSON.stringify({ status: 'error', status_message: 'No credits' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    expect(await new NameBioProvider(CREDENTIALS).getSales('example')).toEqual([]);
  });

  it('returns empty array on HTTP error, network failure and invalid JSON', async () => {
    const provider = new NameBioProvider(CREDENTIALS);

    mockFetch.mockResolvedValue(new Response('Unauthorized', { status: 401 }));
    expect(await provider.getSales('example')).toEqual([]);

    mockFetch.mockRejectedValue(new Error('Network failure'));
    expect(await provider.getSales('example')).toEqual([]);

    mockFetch.mockResolvedValue(
      new Response('not json', { status: 200, headers: { 'Content-Type': 'application/json' } }),
    );
    expect(await provider.getSales('example')).toEqual([]);
  });

  it('handles an empty comps list', async () => {
    mockFetch.mockResolvedValue(
      new Response(envelope([]), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    );
    expect(await new NameBioProvider(CREDENTIALS).getSales('example')).toEqual([]);
  });
});
