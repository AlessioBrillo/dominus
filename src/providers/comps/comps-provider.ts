// SPDX-License-Identifier: AGPL-3.0-only
import type { ProviderProvenance } from '../provenance.js';

export interface ComparableSale {
  domain: string;
  salePrice: number;
  saleDate: string;
  venue: string;
  /**
   * ISO 4217 code of `salePrice`, declared by the provider or the operator's
   * file (never assumed or inferred from a venue). Non-EUR sales are converted
   * to EUR only with a dated ECB reference rate (ADR-0123).
   */
  currency: string;
  /** Link to the public report the sale was read from, when available. */
  sourceUrl?: string | undefined;
}

export interface CompsProvider {
  getSales(term: string, signal?: AbortSignal): Promise<ComparableSale[]>;
  /**
   * Where the sales came from. Surfaced in `signalStatus` so a score can say
   * "measured", "estimated" or "synthetic" instead of silently treating a
   * demo fixture as market evidence.
   */
  readonly source?: string | undefined;
  /**
   * The provider's own statement of what the data is. Structured provenance
   * replaces guessing from a filename (ADR-0120).
   */
  readonly provenance?: ProviderProvenance | undefined;
  /**
   * Set when the provider failed to answer. An unanswered source must never
   * be reported to the score as "no comparable sales exist": the two states
   * have different decision meaning.
   */
  readonly lastError?: string | undefined;
  /** Attribution required by the source's terms, when applicable. */
  readonly attribution?: string | undefined;
  /** Link to the report or terms the sales were read from, when applicable. */
  readonly sourceUrl?: string | undefined;
}
