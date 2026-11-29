// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest';
import { isValidIsoCalendarDate, parsePortfolioImport } from '../portfolio-import';

describe('isValidIsoCalendarDate', () => {
  it('accepts real calendar days', () => {
    expect(isValidIsoCalendarDate('2027-04-10')).toBe(true);
    expect(isValidIsoCalendarDate('2028-02-29')).toBe(true);
  });

  it('rejects impossible days, wrong shapes and timestamps', () => {
    expect(isValidIsoCalendarDate('2027-02-30')).toBe(false);
    expect(isValidIsoCalendarDate('2027-13-01')).toBe(false);
    expect(isValidIsoCalendarDate('2027-4-10')).toBe(false);
    expect(isValidIsoCalendarDate('2027-04-10T00:00:00Z')).toBe(false);
    expect(isValidIsoCalendarDate('')).toBe(false);
  });
});

describe('parsePortfolioImport', () => {
  it('parses valid rows with per-row renewal costs and a global fallback', () => {
    const result = parsePortfolioImport(
      'VintageCoffee.COM,2027-04-10,18\noldmaproom.net,2027-06-01\ngreenharvest.io,2027-09-30,12',
      '9',
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows).toEqual([
      {
        domain: 'vintagecoffee.com',
        tld: '.com',
        renewalDate: '2027-04-10',
        acquisitionCost: 0,
        renewalCost: 18,
      },
      {
        domain: 'oldmaproom.net',
        tld: '.net',
        renewalDate: '2027-06-01',
        acquisitionCost: 0,
        renewalCost: 9,
      },
      {
        domain: 'greenharvest.io',
        tld: '.io',
        renewalDate: '2027-09-30',
        acquisitionCost: 0,
        renewalCost: 12,
      },
    ]);
  });

  it('skips an optional header line and blank lines', () => {
    const result = parsePortfolioImport(
      'domain,renewalDate,renewalCost\n\nexample.com,2028-01-01,20\n',
      '12',
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ domain: 'example.com', renewalDate: '2028-01-01' });
  });

  it('rejects a missing or invalid renewal date instead of inventing one', () => {
    const missing = parsePortfolioImport('vintagecoffee.com', '12');
    expect(missing.ok).toBe(false);
    if (missing.ok) return;
    expect(missing.error).toMatch(/Line 1.*YYYY-MM-DD/);

    const invalid = parsePortfolioImport(
      'vintagecoffee.com,2027-04-10,18\noldmaproom.net,2027-02-30',
      '12',
    );
    expect(invalid.ok).toBe(false);
    if (invalid.ok) return;
    expect(invalid.error).toMatch(/Line 2.*YYYY-MM-DD/);
  });

  it('rejects empty input', () => {
    const result = parsePortfolioImport('   \n\n', '12');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/at least one domain/i);
  });

  it('rejects a negative or non-numeric renewal cost', () => {
    const rowCost = parsePortfolioImport('example.com,2028-01-01,-3', '12');
    expect(rowCost.ok).toBe(false);

    const globalCost = parsePortfolioImport('example.com,2028-01-01', 'foo');
    expect(globalCost.ok).toBe(false);
  });
});
