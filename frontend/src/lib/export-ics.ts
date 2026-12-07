// SPDX-License-Identifier: AGPL-3.0-only
import type { PortfolioEntry } from '@/types/domain';

// ponytail: a one-off file from the browser. A subscribable feed needs a
// per-tenant token and a public route; add it if users ask for auto-refresh.
/** Renewal dates as all-day calendar events with reminders 30 and 7 days before. */
export function portfolioToIcs(entries: readonly PortfolioEntry[], now = new Date()): string {
  const stamp = `${now.toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`;
  const escape = (text: string) => text.replace(/[\\;,]/g, '\\$&');
  const alarm = (days: number) => [
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'DESCRIPTION:Domain renewal',
    `TRIGGER:-P${days}D`,
    'END:VALARM',
  ];
  const events = entries.flatMap((entry) => [
    'BEGIN:VEVENT',
    `UID:${entry.domain}-${entry.renewalDate.slice(0, 10)}@dominus`,
    `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${entry.renewalDate.slice(0, 10).replace(/-/g, '')}`,
    `SUMMARY:${escape(`Renew or drop ${entry.domain}`)}`,
    ...alarm(30),
    ...alarm(7),
    'END:VEVENT',
  ]);
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//DOMINUS//Renewals//EN',
    ...events,
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}
