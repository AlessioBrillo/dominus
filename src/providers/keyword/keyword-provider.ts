// SPDX-License-Identifier: AGPL-3.0-only
import type { ProviderProvenance } from '../provenance.js';

export interface KeywordMetrics {
  term: string;
  monthlySearchVolume: number;
  cpc: number;
  competition: number;
  /**
   * False when this provider has no entry for the term. Zero volume/CPC
   * alone cannot express a miss: a real term can genuinely have zero demand.
   * Only providers that can distinguish the two should set this field.
   */
  covered?: boolean | undefined;
  /** Which leg of a composite provider produced the metrics, when known. */
  source?: string | undefined;
  /** Structured provenance declared by the provider, not inferred from a name. */
  provenance?: ProviderProvenance | undefined;
  /**
   * Real retail-sales evidence from NameBio RetailStats. Kept separate from
   * search volume/CPC: a sale count is not a search count, and the engine must
   * never present one as the other.
   */
  monthlySalesCount?: number | undefined;
  averageSalePriceEur?: number | undefined;
  maxSalePriceEur?: number | undefined;
}

export interface KeywordProvider {
  getMetrics(term: string, signal?: AbortSignal): Promise<KeywordMetrics>;
}
