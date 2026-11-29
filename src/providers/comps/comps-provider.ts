// SPDX-License-Identifier: AGPL-3.0-only
export interface ComparableSale {
  domain: string;
  salePrice: number;
  saleDate: string;
  venue: string;
}

export interface CompsProvider {
  getSales(term: string, signal?: AbortSignal): Promise<ComparableSale[]>;
  /**
   * Where the sales came from. Surfaced in `signalStatus` so a score can say
   * "measured", "estimated" or "synthetic" instead of silently treating a
   * demo fixture as market evidence.
   */
  readonly source?: string | undefined;
}
