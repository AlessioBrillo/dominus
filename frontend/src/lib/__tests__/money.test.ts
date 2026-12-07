// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi } from 'vitest';
import { money } from '../money';
import { downloadCsv } from '../export-csv';

describe('money', () => {
  it('keeps the currency the registrar billed in', () => {
    expect(money(18, 'USD')).toContain('18');
    expect(money(18, 'USD')).toMatch(/\$|US\$|USD/);
    expect(money(12.5, undefined)).toMatch(/€|EUR/);
  });
});

describe('downloadCsv', () => {
  it('offers the CSV as a file download and releases the object URL', () => {
    const click = vi.fn();
    const link = { href: '', download: '', click } as unknown as HTMLAnchorElement;
    vi.spyOn(document, 'createElement').mockReturnValueOnce(link);
    URL.createObjectURL = vi.fn().mockReturnValue('blob:x');
    URL.revokeObjectURL = vi.fn();

    downloadCsv('p.csv', 'a,b\n');

    expect(link.download).toBe('p.csv');
    expect(link.href).toBe('blob:x');
    expect(click).toHaveBeenCalled();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:x');
  });
});
