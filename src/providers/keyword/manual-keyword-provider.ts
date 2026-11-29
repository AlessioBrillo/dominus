// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync, existsSync } from 'node:fs';
import { basename } from 'node:path';
import type { KeywordMetrics, KeywordProvider } from './keyword-provider.js';

/** True when the configured path is one of the repository's synthetic demos. */
function isSyntheticFixture(dataFilePath: string | undefined): boolean {
  if (dataFilePath === undefined) return false;
  const name = basename(dataFilePath).replace(/\\/g, '/');
  return name === 'keywords-sample.json';
}

/**
 * Reads an operator-supplied Keyword Planner export.
 *
 * Provenance is part of the data: a bundled synthetic fixture is tagged
 * `synthetic-sample` so the scoring engine never presents invented volume
 * as measured demand (ADR-0115). With no path, every term is uncovered and
 * the composite provider falls through to the real RetailStats leg.
 */
export class ManualKeywordProvider implements KeywordProvider {
  private readonly data: Map<string, KeywordMetrics>;
  readonly source: string;

  constructor(dataFilePath?: string) {
    this.source = isSyntheticFixture(dataFilePath) ? 'synthetic-sample' : 'manual';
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
      return Promise.resolve({ ...found, covered: true, source: this.source });
    }
    return Promise.resolve({
      term,
      monthlySearchVolume: 0,
      cpc: 0,
      competition: 0,
      covered: false,
      source: this.source,
    });
  }
}
