// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest';
import { portfolioToCsv } from '../export-csv';
import type { PortfolioEntry } from '@/types/domain';

const entry = (over: Partial<PortfolioEntry>): PortfolioEntry => ({
  id: 1,
  domain: 'a.com',
  tld: '.com',
  acquiredAt: '2025-01-01',
  renewalDate: '2027-04-12T00:00:00.000Z',
  acquisitionCost: 0,
  renewalCost: 12.5,
  registrar: 'namecheap',
  verdict: 'keep',
  ...over,
});

describe('portfolioToCsv', () => {
  it('writes a header and one row per domain', () => {
    expect(portfolioToCsv([entry({})])).toBe(
      'domain,renewal_date,renewal_cost,currency,registrar,verdict,decision,archived_as,asking_price_eur\na.com,2027-04-12,12.5,EUR,namecheap,keep,,,\n',
    );
  });

  it('quotes commas and neutralises spreadsheet formulas', () => {
    const csv = portfolioToCsv([
      entry({ registrar: '=HYPERLINK("x")' }),
      entry({ domain: 'b,c.com' }),
    ]);
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv).toContain('"b,c.com"');
  });
});
