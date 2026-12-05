// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest';
import {
  normalizeRegistrarDate,
  parseCsvRows,
  parseRegistrarCost,
  parseRegistrarCsv,
} from '../registrar-csv.js';

describe('registrar CSV on-ramp', () => {
  it('parses a GoDaddy export with quoted commas and a US renewal date', () => {
    const text = [
      'Domain,Expiration Date,Auto Renew, renewal price',
      '"vintagecoffee.com","4/10/2027","Yes","$18.00"',
      'oldmaproom.net,6/1/2027,No,$12.50',
    ].join('\n');

    const result = parseRegistrarCsv(text, 10);

    expect(result.ok).toBe(true);
    expect(result.registrar).toBe('godaddy');
    if (!result.ok) return;
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]?.domain).toBe('vintagecoffee.com');
    expect(result.rows[0]?.renewalDate).toBe('2027-04-10');
    expect(result.rows[0]?.renewalCost).toBe(18);
    expect(result.rows[1]?.renewalDate).toBe('2027-06-01');
  });

  it('parses a Namecheap export and keeps the explicit zero acquisition cost', () => {
    const result = parseRegistrarCsv(
      'Domain Name,Expires,Status\noldmaproom.net,2027-06-01,ACTIVE\n',
      11,
    );

    expect(result.ok).toBe(true);
    expect(result.registrar).toBe('namecheap');
    if (!result.ok) return;
    expect(result.rows[0]?.renewalDate).toBe('2027-06-01');
    expect(result.rows[0]?.renewalCost).toBe(11);
    expect(result.rows[0]?.acquisitionCost).toBe(0);
  });

  it('parses a Cloudflare export with a European currency cell', () => {
    const result = parseRegistrarCsv(
      'Domain,Expires On,Renewal Price,Status\ngreenharvest.io,2027-09-30,"€18,00",active\n',
      10,
    );

    expect(result.ok).toBe(true);
    expect(result.registrar).toBe('cloudflare');
    if (!result.ok) return;
    expect(result.rows[0]?.renewalCost).toBe(18);
  });

  it('keeps the canonical format as a fallback', () => {
    const result = parseRegistrarCsv('vintagecoffee.com,2027-04-10,18\n', 10);

    expect(result.ok).toBe(true);
    expect(result.registrar).toBe('canonical');
    if (!result.ok) return;
    expect(result.rows[0]?.renewalCost).toBe(18);
  });

  it('accepts the documented camelCase canonical header', () => {
    const result = parseRegistrarCsv(
      'domain,renewalDate,renewalCost\nvintagecoffee.com,2027-04-10,18\n',
      10,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0]?.renewalDate).toBe('2027-04-10');
    expect(result.rows[0]?.renewalCost).toBe(18);
  });

  it('refuses the whole import when a registrar row has no valid renewal date', () => {
    const result = parseRegistrarCsv('Domain,Expiration Date\nexample.com,not a date\n', 10);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('never guess');
  });

  it('normalizes only unambiguous date formats', () => {
    expect(normalizeRegistrarDate('2027-04-10')).toBe('2027-04-10');
    expect(normalizeRegistrarDate('2027/04/10')).toBe('2027-04-10');
    expect(normalizeRegistrarDate('4/10/2027')).toBe('2027-04-10');
    expect(normalizeRegistrarDate('10/04/2027')).toBe('2027-10-04');
    expect(normalizeRegistrarDate('31/02/2027')).toBe('');
    expect(normalizeRegistrarDate('tomorrow')).toBe('');
  });

  it('parses money with symbols, grouping and both decimal marks', () => {
    expect(parseRegistrarCost('$1,234.56')).toBe(1234.56);
    expect(parseRegistrarCost('€1.234,56')).toBe(1234.56);
    expect(parseRegistrarCost('18.00 EUR')).toBe(18);
    expect(parseRegistrarCost('')).toBeNull();
  });

  it('splits quoted CSV fields containing commas', () => {
    const rows = parseCsvRows('a,"b,c","he said ""hi"""\n');

    expect(rows[0]).toEqual(['a', 'b,c', 'he said "hi"']);
  });
});
