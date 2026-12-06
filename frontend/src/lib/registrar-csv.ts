// SPDX-License-Identifier: AGPL-3.0-only
import {
  isValidIsoCalendarDate,
  type ParsedPortfolioRow,
  type PortfolioImportParseResult,
} from './portfolio-import.js';

/**
 * Registrar CSV on-ramp (ADR-0120). A real export is a copy/paste away for an
 * investor; asking them to rewrite 200 rows by hand loses most of the funnel.
 * Dates are copied from the registrar and validated; they are never invented.
 * Acquisition cost is not in a registrar export, so it stays an explicit €0.
 */
export type RegistrarId =
  'godaddy' | 'namecheap' | 'cloudflare' | 'dynadot' | 'porkbun' | 'canonical';

export interface RegistrarCsvAdapter {
  id: RegistrarId;
  label: string;
  /** True when the header row looks like this registrar's export. */
  detect(header: string[]): boolean;
}

function normalize(value: string | undefined): string {
  return (value ?? '')
    .trim()
    .replace(/^\uFEFF/, '')
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ');
}

/** GoDaddy: "Domain,Expiration Date,Auto Renew,...". */
const godaddy: RegistrarCsvAdapter = {
  id: 'godaddy',
  label: 'GoDaddy',
  detect: (header) =>
    header.some((cell) => normalize(cell).includes('domain')) &&
    header.some((cell) => {
      const value = normalize(cell);
      return value.includes('expiration') || value.includes('expiry');
    }),
};

/** Namecheap: "Domain Name,Expires,..." with the renewal price in some exports. */
const namecheap: RegistrarCsvAdapter = {
  id: 'namecheap',
  label: 'Namecheap',
  detect: (header) =>
    header.some((cell) => normalize(cell).includes('domain')) &&
    header.some((cell) => normalize(cell).includes('expires')),
};

/** Cloudflare: "Domain,Expires On,Renewal Price,...". */
const cloudflare: RegistrarCsvAdapter = {
  id: 'cloudflare',
  label: 'Cloudflare',
  detect: (header) =>
    header.some((cell) => normalize(cell).includes('domain')) &&
    header.some((cell) => normalize(cell).includes('expires on')),
};

/** Dynadot: "Domain,Expiration Date,..." */
const dynadot: RegistrarCsvAdapter = {
  id: 'dynadot',
  label: 'Dynadot',
  detect: (header) =>
    header.some((cell) => normalize(cell).includes('domain')) &&
    header.some((cell) => normalize(cell).includes('expiration')),
};

/** Porkbun: "Domain,Status,Expiration Date,..." */
const porkbun: RegistrarCsvAdapter = {
  id: 'porkbun',
  label: 'Porkbun',
  detect: (header) =>
    header.some((cell) => normalize(cell).includes('domain')) &&
    header.some((cell) => normalize(cell).includes('expiration')),
};

export const REGISTRAR_ADAPTERS: readonly RegistrarCsvAdapter[] = [
  godaddy,
  cloudflare,
  namecheap,
  dynadot,
  porkbun,
];

/** RFC4180-ish row parser: quoted fields may contain commas and escaped quotes. */
export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        field += '"';
        index++;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(field.trim());
      field = '';
    } else if (char === '\n') {
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = '';
    } else if (char !== '\r') {
      field += char;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field.trim());
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((cell) => cell !== ''));
}

/** Copy the registrar's date, accepting only unambiguous formats. */
export function normalizeRegistrarDate(value: string | undefined): string {
  const text = (value ?? '').trim();
  if (isValidIsoCalendarDate(text)) return text;
  const slash = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(text);
  if (slash !== null) {
    const iso = `${slash[1]}-${slash[2]?.padStart(2, '0')}-${slash[3]?.padStart(2, '0')}`;
    return isValidIsoCalendarDate(iso) ? iso : '';
  }
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (us !== null) {
    const iso = `${us[3]}-${us[1]?.padStart(2, '0')}-${us[2]?.padStart(2, '0')}`;
    return isValidIsoCalendarDate(iso) ? iso : '';
  }
  return '';
}

/** Money cells arrive as "$18.00", "€18,00", "18.00 EUR" or plain numbers. */
export function parseRegistrarCost(value: string | undefined): number | null {
  const text = (value ?? '').trim();
  if (text === '') return null;
  const cleaned = text.replace(/[^\d.,-]/g, '');
  if (cleaned === '') return null;
  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');
  let numeric = cleaned;
  if (lastComma > -1 && lastDot > -1) {
    // The rightmost separator is the decimal mark; the other is grouping.
    numeric =
      lastComma > lastDot
        ? cleaned.replace(/\./g, '').replace(',', '.')
        : cleaned.replace(/,/g, '');
  } else if (lastComma > -1) {
    numeric = cleaned.replace(',', '.');
  }
  const amount = Number(numeric);
  return Number.isFinite(amount) && amount >= 0 ? amount : null;
}

function findColumn(headers: string[], patterns: readonly RegExp[]): number | undefined {
  const index = headers.findIndex((header) => {
    const value = normalize(header);
    return patterns.some((pattern) => pattern.test(value));
  });
  return index >= 0 ? index : undefined;
}

const DOMAIN_COLUMN = [/domain/, /^name$/];
const DATE_COLUMN = [/expir/, /renewal ?date/];
const COST_COLUMN = [/renewal ?(price|cost|fee)/, /^price$/, /^cost$/, /annual/];

export type RegistrarImportResult =
  | ({ ok: true; registrar: RegistrarId } & Extract<PortfolioImportParseResult, { ok: true }>)
  | ({ ok: false; registrar: RegistrarId } & Extract<PortfolioImportParseResult, { ok: false }>);

/**
 * Parse a real registrar export. The dry-import preview calls this without
 * persisting anything; the server repeats the validation before writing.
 */
export function parseRegistrarCsv(
  text: string,
  defaultRenewalCost: string | number,
): RegistrarImportResult {
  const fallback = Number(defaultRenewalCost);
  if (!Number.isFinite(fallback) || fallback < 0) {
    return {
      ok: false,
      error: 'Enter a valid default annual renewal cost.',
      registrar: 'canonical',
    };
  }

  const rows = parseCsvRows(text);
  if (rows.length === 0) {
    return {
      ok: false,
      error: 'Paste a registrar CSV export or a domain list.',
      registrar: 'canonical',
    };
  }

  const header = rows[0] ?? [];
  const hasHeader = header.some((cell) =>
    DOMAIN_COLUMN.some((pattern) => pattern.test(normalize(cell))),
  );
  const adapter = hasHeader ? REGISTRAR_ADAPTERS.find((item) => item.detect(header)) : undefined;
  const registrar = adapter?.id ?? 'canonical';
  const headers = hasHeader ? header : [];
  const dataRows = hasHeader ? rows.slice(1) : rows;

  const domainIndex = hasHeader ? findColumn(headers, DOMAIN_COLUMN) : 0;
  const dateIndex = hasHeader ? findColumn(headers, DATE_COLUMN) : 1;
  const costIndex = hasHeader ? findColumn(headers, COST_COLUMN) : 2;

  if (hasHeader && (domainIndex === undefined || dateIndex === undefined)) {
    return {
      ok: false,
      registrar,
      error: `Could not find a domain column and a renewal/expiry date column in the ${registrar} header.`,
    };
  }

  const parsedRows: ParsedPortfolioRow[] = [];
  for (const [offset, cells] of dataRows.entries()) {
    const lineNumber = offset + (hasHeader ? 2 : 1);
    const domain = (cells[domainIndex ?? 0] ?? '').trim().toLowerCase();
    if (domain === '' || domain.includes(',') || /\s/u.test(domain)) {
      return { ok: false, registrar, error: `Line ${String(lineNumber)}: expected a domain name.` };
    }
    const renewalDate = normalizeRegistrarDate(cells[dateIndex ?? 1]);
    if (renewalDate === '') {
      return {
        ok: false,
        registrar,
        error: `Line ${String(lineNumber)} (${domain}): no valid renewal date. Copy it from your registrar in YYYY-MM-DD, YYYY/MM/DD or M/D/YYYY format; we never guess one.`,
      };
    }
    const cellCost = costIndex === undefined ? undefined : cells[costIndex];
    const renewalCost =
      cellCost === undefined || cellCost === ''
        ? fallback
        : (parseRegistrarCost(cellCost) ?? fallback);
    if (!Number.isFinite(renewalCost) || renewalCost < 0) {
      return {
        ok: false,
        registrar,
        error: `Line ${String(lineNumber)} (${domain}): invalid renewal cost.`,
      };
    }
    parsedRows.push({
      domain,
      tld: domain.includes('.') ? `.${domain.split('.').pop() ?? 'com'}` : '.com',
      renewalDate,
      acquisitionCost: 0,
      renewalCost,
    });
  }

  return { ok: true, registrar, rows: parsedRows };
}
