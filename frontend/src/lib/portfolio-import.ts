// SPDX-License-Identifier: AGPL-3.0-only

/**
 * CSV import format for the activation wizard:
 *
 *   domain[,YYYY-MM-DD[,renewalCost]]
 *
 * The renewal date is mandatory and must be copied from the registrar. We
 * never synthesise one: the renewal clock and the keep/drop verdicts are only
 * as honest as the date the user gives us (ADR-0117).
 */

export interface ParsedPortfolioRow {
  domain: string;
  tld: string;
  renewalDate: string;
  acquisitionCost: number;
  renewalCost: number;
}

export type PortfolioImportParseResult =
  { ok: true; rows: ParsedPortfolioRow[] } | { ok: false; error: string };

/** Strict YYYY-MM-DD check, including real calendar days (leap years, month lengths). */
export function isValidIsoCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1000 || month < 1 || month > 12 || day < 1 || day > 31) return false;

  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

function defaultRenewalCostFrom(value: string | number): number | null {
  const cost = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(cost) && cost >= 0 ? cost : null;
}

/**
 * Parse and validate the wizard textarea. Returns the first problem found so
 * the caller can show it inline next to the textarea, before any request is
 * made. An optional header line whose first column is `domain` is skipped.
 */
export function parsePortfolioImport(
  input: string,
  globalRenewalCost: string | number,
): PortfolioImportParseResult {
  const defaultCost = defaultRenewalCostFrom(globalRenewalCost);
  if (defaultCost === null) {
    return {
      ok: false,
      error: 'Enter a valid default annual renewal cost (a non-negative number).',
    };
  }

  const rows: ParsedPortfolioRow[] = [];
  let seenDataRow = false;

  for (const [index, rawLine] of input.split(/\r?\n/).entries()) {
    const lineNumber = index + 1;
    const line = rawLine.trim();
    if (!line) continue;

    const columns = line.split(',').map((column) => column.trim());
    const domain = (columns[0] ?? '').toLowerCase();

    if (!seenDataRow && domain === 'domain') {
      seenDataRow = true;
      continue;
    }
    seenDataRow = true;

    if (!domain) {
      return { ok: false, error: `Line ${lineNumber}: enter a domain name.` };
    }

    const renewalDate = columns[1] ?? '';
    if (!isValidIsoCalendarDate(renewalDate)) {
      return {
        ok: false,
        error: `Line ${lineNumber} (${domain}): the renewal date must be a real calendar date in YYYY-MM-DD format, copied from your registrar.`,
      };
    }

    const rowCost = columns[2];
    const renewalCost = rowCost === undefined || rowCost === '' ? defaultCost : Number(rowCost);
    if (!Number.isFinite(renewalCost) || renewalCost < 0) {
      return {
        ok: false,
        error: `Line ${lineNumber} (${domain}): the renewal cost must be a non-negative number.`,
      };
    }

    rows.push({
      domain,
      tld: domain.includes('.') ? `.${domain.split('.').pop() ?? 'com'}` : '.com',
      renewalDate,
      // No acquisition cost is supplied by the CSV: €0 is an explicit,
      // documented default, not an estimate of what the domain cost.
      acquisitionCost: 0,
      renewalCost,
    });
  }

  if (rows.length === 0) {
    return {
      ok: false,
      error: 'Enter at least one domain with its registrar renewal date (domain,YYYY-MM-DD).',
    };
  }

  return { ok: true, rows };
}
