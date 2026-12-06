// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Registrar CSV adapters for the renewal-clock import (ADR-0120).
 *
 * A registrar export knows the domain and its renewal/expiry date. It does
 * not know what the domain cost us or what a renewal will cost next year:
 * those values are supplied by the operator as an explicit default and shown
 * in the dry-run preview before anything is written. No date is invented and
 * no cost is silently inferred from a sale price or an appraisal.
 */

export type RegistrarImportKind =
  'godaddy' | 'namecheap' | 'cloudflare' | 'dynadot' | 'porkbun' | 'canonical';

export interface NormalisedImportRow {
  domain: string;
  renewalDate: string;
  renewalCost: number;
  registrar: string;
}

export interface RegistrarImportResult {
  ok: boolean;
  rows: NormalisedImportRow[];
  warnings: string[];
  error?: string;
}

const DOMAIN_HEADERS = new Set(['domain', 'domain name', 'domainname', 'name']);

const DATE_HEADERS = new Set([
  'renewal date',
  'renewaldate',
  'renew date',
  'expiration date',
  'expirationdate',
  'expiry date',
  'expirydate',
  'expires',
  'expires on',
  'expiration',
  'expiry',
]);

const COST_HEADERS = new Set(['renewal cost', 'renewalcost', 'annual cost', 'cost']);

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

/** RFC-4180-style line splitting: quoted commas stay inside one cell. */
function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    if (char === '"') {
      if (quoted && line[index + 1] === '"') {
        cell += '"';
        index++;
      } else {
        quoted = !quoted;
      }
      continue;
    }
    if (char === ',' && !quoted) {
      cells.push(cell.trim());
      cell = '';
      continue;
    }
    cell += char;
  }
  cells.push(cell.trim());
  return cells;
}

function normaliseHeader(value: string): string {
  return value.toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function isCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1000 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

/**
 * Parse only formats registrars actually export: ISO, US-style MM/DD/YYYY
 * and day-month-name. Day-first numeric dates such as 31/12/2027 are refused
 * rather than reinterpreted: a wrong renewal date is a dropped domain nobody
 * meant to drop.
 */
export function parseRegistrarDate(raw: string): string | undefined {
  const value = raw.trim();

  const iso = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (iso !== null) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    const day = Number(iso[3]);
    return isCalendarDate(year, month, day) ? `${iso[1]}-${iso[2]}-${iso[3]}` : undefined;
  }

  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/u.exec(value);
  if (us !== null) {
    const month = Number(us[1]);
    const day = Number(us[2]);
    const year = Number(us[3]);
    if (!isCalendarDate(year, month, day)) return undefined;
    return `${us[3]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  const named = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/u.exec(value);
  if (named !== null) {
    const month = MONTHS[named[2]?.toLowerCase() ?? ''];
    const day = Number(named[1]);
    const year = Number(named[3]);
    if (month === undefined || !isCalendarDate(year, month, day)) return undefined;
    return `${named[3]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  return undefined;
}

const DOMAIN_PATTERN = /^(?=.{4,253}$)(?!-)[a-z0-9-]+(?:\.[a-z0-9-]+)+$/u;

function normaliseDomain(raw: string): string | undefined {
  const domain = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//u, '')
    .replace(/\/.*$/u, '');
  return DOMAIN_PATTERN.test(domain) ? domain : undefined;
}

/**
 * Normalise a registrar export into the portfolio import contract.
 * The returned rows are suitable for `POST /portfolio/import` unchanged.
 */
export function parseRegistrarImport(
  csv: string,
  registrar: RegistrarImportKind,
  defaultRenewalCost: number,
): RegistrarImportResult {
  const warnings: string[] = [];
  if (!Number.isFinite(defaultRenewalCost) || defaultRenewalCost < 0) {
    return {
      ok: false,
      rows: [],
      warnings,
      error: 'Enter a valid annual renewal cost (a non-negative number).',
    };
  }

  const lines = csv
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== '');
  if (lines.length === 0) {
    return { ok: false, rows: [], warnings, error: 'The CSV is empty.' };
  }

  const first = splitCsvLine(lines[0] ?? '').map(normaliseHeader);
  const domainIndex = first.findIndex((cell) => DOMAIN_HEADERS.has(cell));
  const dateIndex = first.findIndex((cell) => DATE_HEADERS.has(cell));
  const costIndex = first.findIndex((cell) => COST_HEADERS.has(cell));
  const hasHeader = domainIndex >= 0 && dateIndex >= 0;

  if (hasHeader && costIndex >= 0) {
    warnings.push(
      'The export contains a cost column: its value is used per row when present, otherwise the declared default applies. Verify these amounts against your registrar before a renewal decision.',
    );
  }

  const body = hasHeader ? lines.slice(1) : lines;
  const rows: NormalisedImportRow[] = [];
  const seen = new Set<string>();

  for (const [lineOffset, line] of body.entries()) {
    const lineNumber = (hasHeader ? 2 : 1) + lineOffset;
    const cells = splitCsvLine(line);
    const rawDomain = hasHeader ? (cells[domainIndex] ?? '') : (cells[0] ?? '');
    const rawDate = hasHeader ? (cells[dateIndex] ?? '') : (cells[1] ?? '');
    const rawCost = hasHeader ? (cells[costIndex] ?? '') : (cells[2] ?? '');

    if (rawDomain.trim() === '' && rawDate.trim() === '') continue;

    const domain = normaliseDomain(rawDomain);
    if (domain === undefined) {
      return {
        ok: false,
        rows: [],
        warnings,
        error: `Line ${lineNumber}: '${rawDomain}' is not a domain name.`,
      };
    }

    const renewalDate = parseRegistrarDate(rawDate);
    if (renewalDate === undefined) {
      return {
        ok: false,
        rows: [],
        warnings,
        error: `Line ${lineNumber} (${domain}): '${rawDate}' is not a renewal date in a supported format. Copy the date from your registrar.`,
      };
    }

    const explicitCost = rawCost.trim() === '' ? defaultRenewalCost : Number(rawCost);
    if (!Number.isFinite(explicitCost) || explicitCost < 0) {
      return {
        ok: false,
        rows: [],
        warnings,
        error: `Line ${lineNumber} (${domain}): the renewal cost must be a non-negative number.`,
      };
    }

    if (seen.has(domain)) {
      warnings.push(`Line ${lineNumber}: duplicate domain ${domain} skipped.`);
      continue;
    }
    seen.add(domain);

    rows.push({
      domain,
      renewalDate,
      renewalCost: explicitCost,
      registrar: registrar === 'canonical' ? 'manual' : registrar,
    });
  }

  if (rows.length === 0) {
    return { ok: false, rows: [], warnings, error: 'No domains with a renewal date were found.' };
  }

  return { ok: true, rows, warnings };
}
