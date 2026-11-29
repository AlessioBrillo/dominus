// SPDX-License-Identifier: AGPL-3.0-only
import type { ComparableSale, CompsProvider } from './comps-provider.js';

export interface PublicReportsCompsConfig {
  /** URL of a public sales report exported as CSV. No data is bundled. */
  url: string;
  /** Attribution text required by the source's terms. */
  attribution: string;
  /** Link to the source's terms/report, rendered next to the receipts. */
  sourceUrl: string;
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
}

function parseCsv(content: string): CsvRow[] {
  const lines = content.trim().split(/\r?\n/u);
  if (lines.length < 2) return [];
  const header = lines[0]?.split(',').map((cell) => cell.trim().toLowerCase()) ?? [];
  const index = (name: string): number => header.indexOf(name);
  if (index('domain') < 0 || index('price') < 0) return [];
  const rows: CsvRow[] = [];
  for (const line of lines.slice(1)) {
    const parts = line.split(',');
    const domain = parts[index('domain')]?.trim() ?? '';
    const price = parts[index('price')]?.trim() ?? '';
    if (domain === '' || price === '') continue;
    rows.push({
      domain,
      price,
      date: (parts[index('date')] ?? '').trim(),
      venue: (parts[index('venue')] ?? '').trim(),
      sourceUrl: (parts[index('sourceurl')] ?? '').trim(),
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
  readonly source = 'public-reports';
  readonly attribution: string;
  readonly sourceUrl: string;
  lastError: string | undefined;

  readonly #url: string;
  readonly #fetch: typeof fetch;
  readonly #cacheTtlMs: number;
  #sales: ComparableSale[] | undefined;
  #loadedAt = 0;

  constructor(config: PublicReportsCompsConfig) {
    this.#url = config.url;
    this.attribution = config.attribution;
    this.sourceUrl = config.sourceUrl;
    this.#fetch = config.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.#cacheTtlMs = config.cacheTtlMs ?? 3_600_000;
  }

  async getSales(term: string, signal?: AbortSignal): Promise<ComparableSale[]> {
    this.lastError = undefined;
    if (this.#url === '') {
      this.lastError = 'No public comps report URL configured';
      return [];
    }
    try {
      const sales = await this.#load(signal);
      const needle = term.toLowerCase().trim();
      if (needle === '') return [];
      return sales.filter((sale) => tokenize(sldOf(sale.domain)).includes(needle));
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
      const key = `${row.domain.toLowerCase()}|${String(price)}|${row.date}`;
      if (seen.has(key)) continue;
      seen.add(key);
      sales.push({
        domain: row.domain,
        salePrice: price,
        saleDate: row.date,
        venue: row.venue,
        ...(row.sourceUrl !== '' ? { sourceUrl: row.sourceUrl } : {}),
      });
    }
    this.#sales = sales;
    this.#loadedAt = Date.now();
    return sales;
  }
}
