// SPDX-License-Identifier: AGPL-3.0-only
import type { PortfolioEntry } from '@/types/domain';

function cell(value: string | number | undefined): string {
  const text = value === undefined ? '' : String(value);
  // Quote anything that could break the row, and neutralise spreadsheet
  // formulas (=, +, -, @) so an exported domain note cannot execute in Excel.
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** The portfolio as a CSV a spreadsheet (or this tool's importer) can read back. */
export function portfolioToCsv(entries: readonly PortfolioEntry[]): string {
  const header = [
    'domain',
    'renewal_date',
    'renewal_cost',
    'currency',
    'registrar',
    'verdict',
    'decision',
    'archived_as',
    'asking_price_eur',
  ];
  const rows = entries.map((e) =>
    [
      e.domain,
      e.renewalDate.slice(0, 10),
      e.renewalCost,
      e.renewalCurrency ?? 'EUR',
      e.registrar,
      e.verdict,
      e.decision,
      e.closedAs,
      e.askingPriceEur ?? undefined,
    ]
      .map(cell)
      .join(','),
  );
  return [header.join(','), ...rows].join('\n') + '\n';
}

/** Offer the text as a file download (no server round trip: it is the user's own data). */
export function downloadCsv(filename: string, csv: string, type = 'text/csv'): void {
  const url = URL.createObjectURL(new Blob([csv], { type: `${type};charset=utf-8` }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
