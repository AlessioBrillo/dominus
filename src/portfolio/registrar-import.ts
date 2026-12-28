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
  /** ISO 4217 code the registrar billed in. Nothing is converted. */
  renewalCurrency: string;
  registrar: string;
  /** The file had no price for this row: the cost is the declared default. */
  costIsDefault?: boolean;
}

/** Order of the two numbers in an ambiguous `NN/NN/YYYY` date. */
export type DateFormat = 'mdy' | 'dmy';

export interface RegistrarImportOptions {
  /** Required to read `04/10/2027`; never guessed (a wrong date drops a domain). */
  dateFormat?: DateFormat | undefined;
  /** Currency of a cost cell that carries no symbol or code. */
  defaultCurrency?: string | undefined;
}

const CURRENCY_SYMBOLS: Record<string, string> = { $: 'USD', '€': 'EUR', '£': 'GBP' };
const CURRENCY_CODES = new Set(['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'CHF', 'SEK', 'NOK', 'DKK']);

/**
 * A money cell as registrars export it: `$18.00`, `€18,00`, `18.00 EUR`,
 * `USD 18`, `1,234.50`. The currency is read, never converted.
 */
export function parseMoney(
  raw: string,
  fallbackCurrency = 'EUR',
): { amount: number; currency: string } | undefined {
  const text = raw.trim();
  if (text === '') return undefined;
  let currency = fallbackCurrency.toUpperCase();
  for (const [symbol, code] of Object.entries(CURRENCY_SYMBOLS)) {
    if (text.includes(symbol)) currency = code;
  }
  const code = /[A-Za-z]{3}/u.exec(text)?.[0]?.toUpperCase();
  if (code !== undefined && CURRENCY_CODES.has(code)) currency = code;

  const cleaned = text.replace(/[^\d.,-]/gu, '');
  if (cleaned === '') return undefined;
  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');
  let numeric = cleaned;
  if (lastComma > -1 && lastDot > -1) {
    // The rightmost separator is the decimal mark; the other is grouping.
    numeric =
      lastComma > lastDot
        ? cleaned.replace(/\./gu, '').replace(',', '.')
        : cleaned.replace(/,/gu, '');
  } else if (lastComma > -1) {
    numeric = cleaned.replace(',', '.');
  }
  const amount = Number(numeric);
  return Number.isFinite(amount) && amount >= 0 ? { amount, currency } : undefined;
}

/**
 * Registrar detection from header cues that are specific to one export.
 * GoDaddy-style and Porkbun-style files share the same generic headers, so
 * a file without a distinctive cue is labelled `canonical`, not guessed.
 */
export function detectRegistrar(headerCells: string[]): RegistrarImportKind {
  const header = headerCells.map(normaliseHeader);
  if (header.includes('expires on')) return 'cloudflare';
  if (header.includes('auto renew') || header.includes('autorenew')) return 'godaddy';
  if (header.includes('expires') && !header.some((cell) => cell.includes('expiration'))) {
    return 'namecheap';
  }
  return 'canonical';
}

export interface RegistrarImportResult {
  ok: boolean;
  /** The registrar the rows are attributed to (detected when the caller sent `canonical`). */
  registrar?: RegistrarImportKind;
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

const COST_HEADERS = new Set([
  'renewal cost',
  'renewalcost',
  'annual cost',
  'cost',
  'renewal price',
  'renew price',
  'renewal fee',
  'annual price',
  'price',
]);

/** True for `04/10/2027`-style dates whose month/day order cannot be inferred. */
export function isAmbiguousNumericDate(raw: string): boolean {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/u.exec(raw.trim());
  if (match === null) return false;
  const first = Number(match[1]);
  const second = Number(match[2]);
  return first <= 12 && second <= 12 && first !== second;
}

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
export function parseRegistrarDate(raw: string, dateFormat?: DateFormat): string | undefined {
  const value = raw.trim();

  const iso = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (iso !== null) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    const day = Number(iso[3]);
    return isCalendarDate(year, month, day) ? `${iso[1]}-${iso[2]}-${iso[3]}` : undefined;
  }

  const ymd = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/u.exec(value);
  if (ymd !== null) {
    const year = Number(ymd[1]);
    const month = Number(ymd[2]);
    const day = Number(ymd[3]);
    if (!isCalendarDate(year, month, day)) return undefined;
    return `${ymd[1]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  const numeric = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/u.exec(value);
  if (numeric !== null) {
    const first = Number(numeric[1]);
    const second = Number(numeric[2]);
    const year = Number(numeric[3]);
    // 31/12/2027 and 12/31/2027 say which part is the month; 04/10/2027 does
    // not, so it needs the declared format instead of a silent US reading.
    let order: DateFormat | undefined = dateFormat;
    if (first > 12 && second <= 12) order = 'dmy';
    else if (second > 12 && first <= 12) order = 'mdy';
    else if (first === second) order = 'mdy';
    if (order === undefined) return undefined;
    const month = order === 'mdy' ? first : second;
    const day = order === 'mdy' ? second : first;
    if (!isCalendarDate(year, month, day)) return undefined;
    return `${numeric[3]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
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
  options: RegistrarImportOptions = {},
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

  const effectiveRegistrar: RegistrarImportKind =
    registrar === 'canonical' && hasHeader ? detectRegistrar(first) : registrar;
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

    const renewalDate = parseRegistrarDate(rawDate, options.dateFormat);
    if (renewalDate === undefined) {
      return {
        ok: false,
        rows: [],
        warnings,
        error: isAmbiguousNumericDate(rawDate)
          ? `Line ${lineNumber} (${domain}): '${rawDate}' could be month/day or day/month. Choose the date format of your export (MM/DD/YYYY or DD/MM/YYYY); we never guess.`
          : `Line ${lineNumber} (${domain}): '${rawDate}' is not a renewal date in a supported format. Copy the date from your registrar.`,
      };
    }

    const fallbackCurrency = options.defaultCurrency ?? 'EUR';
    const money =
      rawCost.trim() === ''
        ? { amount: defaultRenewalCost, currency: fallbackCurrency.toUpperCase() }
        : parseMoney(rawCost, fallbackCurrency);
    if (money === undefined) {
      return {
        ok: false,
        rows: [],
        warnings,
        error: `Line ${lineNumber} (${domain}): the renewal cost '${rawCost}' is not an amount.`,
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
      renewalCost: money.amount,
      renewalCurrency: money.currency,
      registrar: effectiveRegistrar === 'canonical' ? 'manual' : effectiveRegistrar,
      ...(rawCost.trim() === '' ? { costIsDefault: true } : {}),
    });
  }

  if (rows.length === 0) {
    return { ok: false, rows: [], warnings, error: 'No domains with a renewal date were found.' };
  }

  return { ok: true, registrar: effectiveRegistrar, rows, warnings };
}
