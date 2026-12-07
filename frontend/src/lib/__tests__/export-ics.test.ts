// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest';
import { portfolioToIcs } from '../export-ics';
import type { PortfolioEntry } from '@/types/domain';

describe('portfolioToIcs', () => {
  it('writes one all-day event per domain with two reminders', () => {
    const ics = portfolioToIcs(
      [{ domain: 'alpha.com', renewalDate: '2027-03-09' } as PortfolioEntry],
      new Date('2026-12-08T10:00:00Z'),
    );
    expect(ics).toContain('DTSTART;VALUE=DATE:20270309');
    expect(ics).toContain('DTSTAMP:20261208T100000Z');
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    expect(ics.match(/BEGIN:VALARM/g)).toHaveLength(2);
  });

  it('escapes separators and ends lines with CRLF', () => {
    const ics = portfolioToIcs([{ domain: 'a,b;c', renewalDate: '2027-01-01' } as PortfolioEntry]);
    expect(ics).toContain(String.raw`Renew or drop a\,b\;c`);
    expect(ics).toContain('END:VEVENT\r\nEND:VCALENDAR');
  });
});
