// SPDX-License-Identifier: AGPL-3.0-only
import type { ComparableSale, CompsProvider } from './comps-provider.js';
import { classifyEvidenceSource, type ProviderProvenance } from '../provenance.js';

export interface PublicReportsCompsConfig {
  /** URL of a public sales report exported as CSV. No data is bundled. */
  url: string;
  /** Attribution text required by the source's terms. */
  attribution: string;
  /** Link to the source's terms/report, rendered next to the receipts. */
  sourceUrl: string;
  /**
   * ISO 4217 currency declared by the operator for reports that have no
   * `currency` column. A row-level `currency` column wins. With neither, the
   * provider fails closed instead of labelling the prices EUR (ADR-0123).
   */
  currency?: string | undefined;
  /**
   * Declared provenance. A public report is an estimate by default: the
   * operator may declare `measured` here when they have verified the report
   * themselves (ADR-0120).
   */
  provenance?: string | undefined;
  /** Injectable for deterministic tests; defaults to global fetch. */
  fetchImpl?: typeof fetch | undefined;
  /** How long a fetched report stays fresh. Default: one hour. */
  cacheTtlMs?: number | undefined;
}

interface CsvRow {
  domain: string;
  price: string;
  date: string;
  venue: string;
  sourceUrl: string;
  currency: string;
}

/** Split one CSV line, honouring quoted fields and doubled quotes. */
function parseLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (quoted && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        quoted = !quoted;
      }
    } else if (char === ',' && !quoted) {
      cells.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  cells.push(current);
  return cells;
}

function parseCsv(content: string): CsvRow[] {
  const lines = content.trim().split(/\r?\n/u);
  if (lines.length < 2) return [];
  const header = parseLine(lines[0] ?? '').map((cell) => cell.trim().toLowerCase());
  const index = (name: string): number => header.indexOf(name);
  if (index('domain') < 0 || index('price') < 0) return [];
  const rows: CsvRow[] = [];
  for (const line of lines.slice(1)) {
    const parts = parseLine(line);
    const domain = parts[index('domain')]?.trim() ?? '';
    const price = parts[index('price')]?.trim() ?? '';
    if (domain === '' || price === '') continue;
    rows.push({
      domain,
      price,
      date: (parts[index('date')] ?? '').trim(),
      venue: (parts[index('venue')] ?? '').trim(),
      sourceUrl: (parts[index('sourceurl')] ?? '').trim(),
      currency: index('currency') >= 0 ? (parts[index('currency')] ?? '').trim() : '',
    });
  }
  return rows;
}

function sldOf(domain: string): string {
  const labels = domain.trim().toLowerCase().split('.');
  return labels.length < 2 ? (labels[0] ?? '') : (labels[0] ?? '');
}

function tokenize(label: string): string[] {
  return label.split(/[^a-z]+/u).filter((token) => token.length > 0);
}

/**
 * Comparable sales read at runtime from a public report (for example the
 * daily sales reports commonly republished across domain-investor forums).
 *
 * No sales data is committed to this repository. The operator chooses the
 * source, supplies the attribution the source requires, and can remove the
 * URL at any time. A failed fetch is reported as `lastError`, never as an
 * empty market: "the source did not answer" and "no sale exists" are not the
 * same decision.
 */
export class PublicReportsCompsProvider implements CompsProvider {
  readonly source = 'public-report';
  readonly provenance: ProviderProvenance;
  readonly attribution: string;
  readonly sourceUrl: string;
  lastError: string | undefined;

  readonly #url: string;
  readonly #fetch: typeof fetch;
  readonly #cacheTtlMs: number;
  readonly #defaultCurrency: string;
  #sales: ComparableSale[] | undefined;
  #loadedAt = 0;

  constructor(config: PublicReportsCompsConfig) {
    this.#url = config.url;
    this.attribution = config.attribution;
    this.sourceUrl = config.sourceUrl;
    const declared = (config.currency ?? '').trim().toUpperCase();
    this.#defaultCurrency = /^[A-Z]{3}$/u.test(declared) ? declared : '';
    this.provenance =
      classifyEvidenceSource(config.provenance) === 'measured' ? 'measured' : 'public-report';
    this.#fetch = config.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.#cacheTtlMs = config.cacheTtlMs ?? 3_600_000;
  }

  async getSales(term: string, signal?: AbortSignal): Promise<ComparableSale[]> {
    this.lastError = undefined;
    if (this.#url === '') {
      this.lastError = 'No public comps report URL configured';
      return [];
    }
    if (this.attribution === '') {
      // Attribution is a condition of using a public report. No attribution,
      // no receipts: fail closed rather than publish uncredited sales.
      this.lastError = 'PUBLIC_COMPS_ATTRIBUTION is required for a public report';
      return [];
    }
    try {
      const sales = await this.#load(signal);
      const needles = term
        .toLowerCase()
        .split(/[^a-z0-9]+/u)
        .filter((token) => token !== '');
      if (needles.length === 0) return [];
      return sales.filter((sale) => {
        const tokens = tokenize(sldOf(sale.domain));
        return needles.every((needle) => tokens.includes(needle));
      });
    } catch (err: unknown) {
      this.lastError = err instanceof Error ? err.message : String(err);
      return [];
    }
  }

  async #load(signal?: AbortSignal): Promise<ComparableSale[]> {
    if (this.#sales !== undefined && Date.now() - this.#loadedAt < this.#cacheTtlMs) {
      return this.#sales;
    }
    const timeout = AbortSignal.timeout(10_000);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const response = await this.#fetch(this.#url, { signal: combined });
    if (!response.ok) {
      throw new Error(`Public comps report returned HTTP ${String(response.status)}`);
    }
    const text = await response.text();
    const seen = new Set<string>();
    const sales: ComparableSale[] = [];
    for (const row of parseCsv(text)) {
      const price = Number(row.price);
      if (!Number.isFinite(price) || price <= 0) continue;
      const rowCurrency = row.currency === '' ? this.#defaultCurrency : row.currency.toUpperCase();
      if (rowCurrency === '' || !/^[A-Z]{3}$/u.test(rowCurrency)) {
        throw new Error(
          'Public comps report must declare a currency column or PUBLIC_COMPS_CURRENCY',
        );
      }
      const key = `${row.domain.toLowerCase()}|${String(price)}|${row.date}|${rowCurrency}`;
      if (seen.has(key)) continue;
      seen.add(key);
      sales.push({
        domain: row.domain,
        salePrice: price,
        saleDate: row.date,
        venue: row.venue,
        currency: rowCurrency,
        ...(row.sourceUrl !== '' ? { sourceUrl: row.sourceUrl } : {}),
      });
    }
    this.#sales = sales;
    this.#loadedAt = Date.now();
    return sales;
  }
}
