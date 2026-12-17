// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync, existsSync } from 'node:fs';
import type { ComparableSale, CompsProvider } from './comps-provider.js';
import { resolveProviderProvenance, type ProviderProvenance } from '../provenance.js';

interface CsvRow {
  domain: string;
  price: string;
  date: string;
  venue: string;
  currency: string;
}

function parseCsv(content: string): CsvRow[] {
  const lines = content.trim().split(/\r?\n/u);
  if (lines.length < 2) return [];
  const header = (lines[0] ?? '').split(',').map((cell) => cell.trim().toLowerCase());
  const column = (name: string, fallback: number): number => {
    const index = header.indexOf(name);
    return index >= 0 ? index : fallback;
  };
  const domainIndex = column('domain', 0);
  const priceIndex = column('price', 1);
  const dateIndex = column('date', 2);
  const venueIndex = column('venue', 3);
  const currencyIndex = header.indexOf('currency');
  const rows: CsvRow[] = [];
  for (const line of lines.slice(1)) {
    const parts = line.split(',');
    if (parts.length >= 4) {
      rows.push({
        domain: (parts[domainIndex] ?? '').trim(),
        price: (parts[priceIndex] ?? '').trim(),
        date: (parts[dateIndex] ?? '').trim(),
        venue: (parts[venueIndex] ?? '').trim(),
        currency: currencyIndex >= 0 ? (parts[currencyIndex] ?? '').trim() : '',
      });
    }
  }
  return rows;
}

/**
 * Extract the second-level label (the "name") from a domain.
 * "snapps.com"   → "snapps"
 * "my-app.io"    → "my-app"
 * "foo.co.uk"    → "foo"
 * ".com"         → ""
 * ""             → ""
 */
function sldOf(domain: string): string {
  const trimmed = domain.trim();
  if (trimmed === '') return '';
  const labels = trimmed.split('.');
  if (labels.length < 2) return trimmed;
  return labels[0] ?? '';
}

/**
 * Split a label into lowercase word tokens on any non-letter character.
 * "snapps"       → ["snapps"]
 * "my-app"       → ["my", "app"]
 * "myApp123"     → ["myapp"]
 * "1cloud"       → ["cloud"]
 */
function tokenize(label: string): string[] {
  return label
    .toLowerCase()
    .split(/[^a-z]+/u)
    .filter((t) => t.length > 0);
}

export class ManualCompsProvider implements CompsProvider {
  private readonly sales: ComparableSale[];
  readonly source: string;
  readonly provenance: ProviderProvenance;
  lastError: string | undefined;

  constructor(csvFilePath?: string, declaredProvenance?: string, defaultCurrency = 'EUR') {
    this.provenance = resolveProviderProvenance(declaredProvenance, csvFilePath);
    this.source = this.provenance === 'synthetic' ? 'synthetic-sample' : 'manual-csv';
    this.sales = [];
    const declared = defaultCurrency.trim().toUpperCase();
    const fallbackCurrency = /^[A-Z]{3}$/u.test(declared) ? declared : undefined;
    if (csvFilePath !== undefined && csvFilePath !== '' && !existsSync(csvFilePath)) {
      this.lastError = `Comparable sales file not found: ${csvFilePath}`;
    }
    if (csvFilePath && existsSync(csvFilePath)) {
      const content = readFileSync(csvFilePath, 'utf-8');
      for (const row of parseCsv(content)) {
        const price = parseFloat(row.price);
        if (isNaN(price)) continue;
        const rowCurrency = row.currency === '' ? fallbackCurrency : row.currency.toUpperCase();
        if (rowCurrency === undefined || !/^[A-Z]{3}$/u.test(rowCurrency)) {
          // An invalid currency is a malformed row, not a reason to guess EUR.
          continue;
        }
        this.sales.push({
          domain: row.domain,
          salePrice: price,
          saleDate: row.date,
          venue: row.venue,
          currency: rowCurrency,
        });
      }
    }
  }

  /**
   * Find sales whose second-level label contains the search term as a
   * whole word token.
   *
   * The previous implementation used `s.domain.toLowerCase().includes(term)`
   * which produced false positives: searching for "app" matched
   * "snapps.com" and "appsolutely.com". The new rule tokenises the SLD on
   * non-letters and matches on exact token equality, so "app" only matches
   * "app.com", "my-app.com", or any label whose tokens include "app".
   */
  getSales(term: string): Promise<ComparableSale[]> {
    const needle = term.toLowerCase().trim();
    if (needle === '') return Promise.resolve([]);
    return Promise.resolve(
      this.sales.filter((s) => {
        const tokens = tokenize(sldOf(s.domain));
        return tokens.includes(needle);
      }),
    );
  }
}
