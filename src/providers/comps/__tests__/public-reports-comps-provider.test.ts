// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi } from 'vitest';
import { PublicReportsCompsProvider } from '../public-reports-comps-provider.js';

const REPORT = [
  'domain,price,date,venue,sourceUrl',
  'cloud.com,4000,2026-01-10,Namecheap,https://example.org/report/1',
  'cloud.com,4000,2026-01-10,Namecheap,https://example.org/report/1',
  'my-cloud.net,900,2025-06-02,Dan,https://example.org/report/2',
  'unrelated.com,12000,2026-02-01,Sedo,https://example.org/report/3',
].join('\n');

function response(body: string, ok = true, status = 200): Response {
  return {
    ok,
    status,
    text: () => Promise.resolve(body),
  } as unknown as Response;
}

describe('PublicReportsCompsProvider', () => {
  it('reads a public report at runtime, matches the term and deduplicates rows', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(response(REPORT)));
    const provider = new PublicReportsCompsProvider({
      url: 'https://example.org/sales.csv',
      attribution: 'Public daily sales report',
      sourceUrl: 'https://example.org/report',
      fetchImpl,
    });

    const sales = await provider.getSales('cloud');

    // Arrange: two rows share the same "cloud" token, the third is unrelated.
    expect(sales).toHaveLength(2);
    expect(sales.map((sale) => sale.domain)).toEqual(['cloud.com', 'my-cloud.net']);
    expect(sales[0]?.sourceUrl).toBe('https://example.org/report/1');
    expect(provider.attribution).toBe('Public daily sales report');
    expect(provider.lastError).toBeUndefined();
  });

  it('refreshes an expired public report instead of serving stale comparables', async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () =>
      response(calls++ === 0 ? REPORT : REPORT.replace('4000', '9000')),
    );
    const provider = new PublicReportsCompsProvider({
      url: 'https://example.org/sales.csv',
      attribution: 'Public daily sales report',
      sourceUrl: 'https://example.org/report',
      fetchImpl,
      cacheTtlMs: 0,
    });

    await provider.getSales('cloud');
    const refreshed = await provider.getSales('cloud');

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(refreshed[0]?.salePrice).toBe(9000);
  });

  it('reports a failed source instead of claiming there are no comparable sales', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(response('', false, 503)));
    const provider = new PublicReportsCompsProvider({
      url: 'https://example.org/sales.csv',
      attribution: 'Public daily sales report',
      sourceUrl: 'https://example.org/report',
      fetchImpl,
    });

    const sales = await provider.getSales('cloud');

    expect(sales).toEqual([]);
    expect(provider.lastError).toContain('503');
  });

  it('fails closed when no public source is configured', async () => {
    const provider = new PublicReportsCompsProvider({
      url: '',
      attribution: '',
      sourceUrl: '',
    });

    const sales = await provider.getSales('cloud');

    expect(sales).toEqual([]);
    expect(provider.lastError).toContain('No public comps report URL');
  });
});
