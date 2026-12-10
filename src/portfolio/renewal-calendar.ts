// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Renewal dates as all-day calendar events with reminders 30 and 7 days
 * before. Served as a subscribable feed (`/public/calendar/:token`), so a
 * calendar app keeps the dates current as the portfolio changes.
 */
export function portfolioToIcs(
  entries: ReadonlyArray<{ domain: string; renewalDate: string }>,
  now = new Date(),
): string {
  const stamp = `${now.toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`;
  const escape = (text: string): string => text.replace(/[\\;,]/g, '\\$&');
  const alarm = (days: number): string[] => [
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
