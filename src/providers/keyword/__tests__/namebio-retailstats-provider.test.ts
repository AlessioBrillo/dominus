// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NameBioRetailStatsKeywordProvider } from '../namebio-retailstats-provider.js';

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const envelope = {
  keyword: 'cloud',
  data: {
    exact: { sale_count: 23, price_avg: 11124.7, price_max: 42500 },
    start: { sale_count: 291, price_avg: 4222.5, price_max: 100000 },
  },
};

describe('NameBioRetailStatsKeywordProvider', () => {
  beforeEach(() => mockFetch.mockReset());

  it('uses exact-placement retail sales and never calls them search volume', async () => {
    mockFetch.mockResolvedValue(response(envelope));
    const provider = new NameBioRetailStatsKeywordProvider(0);

    const metrics = await provider.getMetrics('Cloud');

    const [url, init] = mockFetch.mock.calls[0]! as [string, { body?: string }];
    expect(url).toBe('https://api.namebio.com/retailstats');
    expect(new URLSearchParams(init.body ?? '').get('keyword')).toBe('cloud');
    expect(metrics.source).toBe('namebio-retailstats');
    expect(metrics.monthlySalesCount).toBe(23);
    expect(metrics.averageSalePriceEur).toBe(11124.7);
    expect(metrics.maxSalePriceEur).toBe(42500);
    expect(metrics.monthlySearchVolume).toBe(0);
    expect(metrics.cpc).toBe(0);
    expect(metrics.covered).toBe(true);
  });

  it('reports zero sales as covered, not as a provider failure', async () => {
    mockFetch.mockResolvedValue(
      response({ keyword: 'zzz', data: { exact: { sale_count: 0, price_avg: 0 } } }),
    );
    const metrics = await new NameBioRetailStatsKeywordProvider(0).getMetrics('zzz');
    expect(metrics.covered).toBe(true);
    expect(metrics.monthlySalesCount).toBe(0);
  });

  it('fails closed on HTTP error and on invalid JSON', async () => {
    const provider = new NameBioRetailStatsKeywordProvider(0);
    mockFetch.mockResolvedValue(response({ status: 'error' }, 500));
    expect((await provider.getMetrics('cloud')).covered).toBe(false);

    mockFetch.mockResolvedValue(new Response('not json', { status: 200 }));
    expect((await provider.getMetrics('cloud')).covered).toBe(false);
  });

  it('serialises requests instead of hammering the rate limit', async () => {
    let active = 0;
    let maxActive = 0;
    mockFetch.mockImplementation(async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await Promise.resolve();
      active--;
      return response(envelope);
    });
    const provider = new NameBioRetailStatsKeywordProvider(0);
    await Promise.all([
      provider.getMetrics('a'),
      provider.getMetrics('b'),
      provider.getMetrics('c'),
    ]);
    expect(maxActive).toBe(1);
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });

  it('refuses a lookup when 100 are already queued, then accepts again', async () => {
    mockFetch.mockImplementation(() => Promise.resolve(response(envelope)));
    const provider = new NameBioRetailStatsKeywordProvider(0);
    const queued = Array.from({ length: 100 }, (_, i) => provider.getMetrics(`t${String(i)}`));

    expect((await provider.getMetrics('late')).covered).toBe(false);
    await Promise.all(queued);
    expect(mockFetch).toHaveBeenCalledTimes(100);
    expect((await provider.getMetrics('late')).covered).toBe(true);
  });
});
