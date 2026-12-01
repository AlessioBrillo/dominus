// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync, existsSync } from 'node:fs';
import type { KeywordMetrics, KeywordProvider } from './keyword-provider.js';
import { resolveProviderProvenance, type ProviderProvenance } from '../provenance.js';

/**
 * Reads an operator-supplied Keyword Planner export.
 *
 * Provenance is part of the data: a bundled synthetic fixture is tagged
 * `synthetic-sample` so the scoring engine never presents invented volume
 * as measured demand (ADR-0115). The classification comes from a declared
 * tag or an `examples/` path, never from a basename (ADR-0120). With no path,
 * every term is uncovered and the composite provider falls through to the
 * real RetailStats leg.
 */
export class ManualKeywordProvider implements KeywordProvider {
  private readonly data: Map<string, KeywordMetrics>;
  readonly source: string;
  readonly provenance: ProviderProvenance;

  constructor(dataFilePath?: string, declaredProvenance?: string) {
    this.provenance = resolveProviderProvenance(declaredProvenance, dataFilePath);
    this.source = this.provenance === 'synthetic' ? 'synthetic-sample' : 'manual';
    this.data = new Map();
    if (dataFilePath && existsSync(dataFilePath)) {
      const raw = JSON.parse(readFileSync(dataFilePath, 'utf-8')) as KeywordMetrics[];
      for (const entry of raw) {
        this.data.set(entry.term.toLowerCase(), entry);
      }
    }
  }

  getMetrics(term: string): Promise<KeywordMetrics> {
    const key = term.toLowerCase();
    const found = this.data.get(key);
    if (found !== undefined) {
      return Promise.resolve({
        ...found,
        covered: true,
        source: this.source,
        provenance: this.provenance,
      });
    }
    return Promise.resolve({
      term,
      monthlySearchVolume: 0,
      cpc: 0,
      competition: 0,
      covered: false,
      source: this.source,
      provenance: this.provenance,
    });
  }
}
