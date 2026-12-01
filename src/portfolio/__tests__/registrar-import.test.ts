// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest';
import {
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
        registrar: 'manual',
      },
      {
        domain: 'beta.io',
        renewalDate: '2027-09-01',
        renewalCost: 42,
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
      const result = parseRegistrarImport(csv, registrar, 10);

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
    expect(parseRegistrarDate('03/04/2027')).toBe('2027-03-04');
    expect(parseRegistrarDate('31/12/2027')).toBeUndefined();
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
});
