// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest';
import {
  detectRegistrar,
  parseRegistrarDate,
  parseRegistrarImport,
  type RegistrarImportKind,
} from '../registrar-import.js';

describe('registrar import adapters (ADR-0120)', () => {
  it('parses the canonical three-column format', () => {
    const result = parseRegistrarImport(
      'alpha.com,2027-04-12,10\nbeta.io,2027-09-01,42',
      'canonical',
      10,
    );

    expect(result.ok).toBe(true);
    expect(result.rows).toEqual([
      {
        domain: 'alpha.com',
        renewalDate: '2027-04-12',
        renewalCost: 10,
        renewalCurrency: 'EUR',
        registrar: 'manual',
      },
      {
        domain: 'beta.io',
        renewalDate: '2027-09-01',
        renewalCost: 42,
        renewalCurrency: 'EUR',
        registrar: 'manual',
      },
    ]);
  });

  const headerCases: Array<{
    registrar: RegistrarImportKind;
    csv: string;
  }> = [
    {
      registrar: 'godaddy',
      csv: 'Domain,Status,Expires\nalpha.com,Active,04/12/2027\n"beta.io",Active,9/1/2027',
    },
    {
      registrar: 'namecheap',
      csv: 'Domain Name,Created,Expires\nalpha.com,2020-01-01,12-Apr-2027',
    },
    {
      registrar: 'cloudflare',
      csv: 'Name,Expiration Date,Status\nalpha.com,2027-04-12,active',
    },
  ];

  for (const { registrar, csv } of headerCases) {
    it(`normalises a ${registrar} export by header name`, () => {
      const result = parseRegistrarImport(csv, registrar, 10, { dateFormat: 'mdy' });

      expect(result.ok).toBe(true);
      expect(result.rows.map((row) => row.domain)).toContain('alpha.com');
      expect(result.rows[0]?.renewalDate).toBe('2027-04-12');
      expect(result.rows[0]?.registrar).toBe(registrar);
      expect(result.rows[0]?.renewalCost).toBe(10);
    });
  }

  it('applies the operator default cost to a two-column registrar export', () => {
    const result = parseRegistrarImport(
      'Domain Name,Expires\nalpha.com,2027-04-12\nbeta.com,2027-05-01',
      'namecheap',
      12,
    );

    expect(result.ok).toBe(true);
    expect(result.rows.every((row) => row.renewalCost === 12)).toBe(true);
  });

  it('refuses an ambiguous or impossible date instead of guessing', () => {
    expect(parseRegistrarDate('2027-02-31')).toBeUndefined();
    // 03/04/2027 may be 3 April or 4 March: refused until the format is declared.
    expect(parseRegistrarDate('03/04/2027')).toBeUndefined();
    expect(parseRegistrarDate('03/04/2027', 'mdy')).toBe('2027-03-04');
    expect(parseRegistrarDate('03/04/2027', 'dmy')).toBe('2027-04-03');
    // A part above 12 says which one is the day.
    expect(parseRegistrarDate('31/12/2027')).toBe('2027-12-31');
    expect(parseRegistrarDate('12/31/2027')).toBe('2027-12-31');
    expect(parseRegistrarDate('2027/04/12')).toBe('2027-04-12');
    expect(parseRegistrarDate('12-Apr-2027')).toBe('2027-04-12');

    const result = parseRegistrarImport('alpha.com,not-a-date,10', 'canonical', 10);
    expect(result.ok).toBe(false);
    expect(result.rows).toEqual([]);
    expect(result.error).toContain('renewal date');
  });

  it('skips duplicate domains and reports them as warnings', () => {
    const result = parseRegistrarImport(
      'Domain,Expires\nalpha.com,2027-04-12\nalpha.com,2028-04-12',
      'godaddy',
      10,
    );

    expect(result.ok).toBe(true);
    expect(result.rows).toHaveLength(1);
    expect(result.warnings.join(' ')).toContain('duplicate');
  });

  it('refuses a negative default renewal cost', () => {
    const result = parseRegistrarImport('alpha.com,2027-04-12', 'canonical', -1);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('non-negative');
  });

  it('explains an ambiguous numeric date instead of reading it as US', () => {
    const result = parseRegistrarImport('alpha.com,04/10/2027,10', 'canonical', 10);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('month/day or day/month');
    expect(
      parseRegistrarImport('alpha.com,04/10/2027,10', 'canonical', 10, { dateFormat: 'dmy' })
        .rows[0]?.renewalDate,
    ).toBe('2027-10-04');
  });

  it('reads the currency of the cost cell and never converts it', () => {
    const csv = [
      'Domain,Expiration Date,Renewal Price',
      'alpha.com,2027-04-12,$18.00',
      'beta.com,2027-05-01,"€12,50"',
      'gamma.com,2027-06-01,9',
    ].join(String.fromCharCode(10));
    const rows = parseRegistrarImport(csv, 'canonical', 10, { defaultCurrency: 'GBP' }).rows;
    expect(rows.map((r) => [r.renewalCost, r.renewalCurrency])).toEqual([
      [18, 'USD'],
      [12.5, 'EUR'],
      [9, 'GBP'],
    ]);
  });

  it('detects only the registrars it can tell apart', () => {
    expect(detectRegistrar(['Domain', 'Expires On', 'Renewal Price'])).toBe('cloudflare');
    expect(detectRegistrar(['Domain', 'Expiration Date', 'Auto Renew'])).toBe('godaddy');
    expect(detectRegistrar(['Domain Name', 'Created', 'Expires'])).toBe('namecheap');
    // Same generic headers as several registrars: not guessed.
    expect(detectRegistrar(['Domain', 'Status', 'Expiration Date'])).toBe('canonical');
  });
});
