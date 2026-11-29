// SPDX-License-Identifier: AGPL-3.0-only
export interface IntrinsicSignalConfig {
  idealLength: number;
  maxLength: number;
}

export interface CommercialSignalConfig {
  maxVolume: number;
  maxCpc: number;
  /** Scales real retail-sales counts when NameBio RetailStats answers. */
  maxRetailSalesCount?: number;
  /** Scales average sale price (EUR) for the same real-data path. */
  maxAverageSalePriceEur?: number;
  /** Enable run degradation when commercial signal has no data for many candidates. */
  degradationEnabled?: boolean;
}

export interface MarketSignalConfig {
  floorValue: number;
  highValue: number;
  /** Number of comparable sales needed for full confidence in the market signal.
   *  Used by dataDensity calculation to scale market weight proportionally
   *  to available evidence. Default: 20. */
  salesTarget?: number;
  /** Maximum age in years for a comparable sale to be considered relevant.
   *  Sales older than this get minimal recency weight. Default: 5. */
  maxSaleAgeYears?: number;
}

export interface ExpirySignalConfig {
  maxAgeYears: number;
  maxBacklinks: number;
  maxWaybackSnapshots: number;
}

export interface ScoringConstants {
  buyMaxRatio: number;
  listPriceMultiplier: number;
  baseMarketValueEur: number;
  confidenceBase: number;
  confidenceCap: number;
  /**
   * Influence of the intrinsic quality score on the final confidence.
   * The confidence formula splits into a signal-coverage portion
   * (weight-covered proportion) and a quality-boost portion driven by
   * intrinsic.score. A value of 0.12 means 12% of the confidence range
   * is reserved for intrinsic quality, reducing the signal-coverage
   * contribution proportionally. Default: 0.12.
   */
  intrinsicQualityInfluence: number;
  /**
   * Number of years of renewal costs to subtract from the raw
   * buy-max calculation. A holding period of 3 years means
   * `suggestedBuyMax` is reduced by `renewalCost × 3`.
   */
  holdingYears: number;
}

export interface ScoringConfig {
  intrinsic: IntrinsicSignalConfig;
  commercial: CommercialSignalConfig;
  market: MarketSignalConfig;
  expiry: ExpirySignalConfig;
  constants: ScoringConstants;
}

export const DEFAULT_INTRINSIC_CONFIG: IntrinsicSignalConfig = {
  idealLength: 7,
  maxLength: 20,
};

export const DEFAULT_COMMERCIAL_CONFIG: CommercialSignalConfig = {
  maxVolume: 1_000_000,
  maxCpc: 50,
  maxRetailSalesCount: 300,
  maxAverageSalePriceEur: 10_000,
  degradationEnabled: true,
};

export const DEFAULT_MARKET_CONFIG: MarketSignalConfig = {
  floorValue: 500,
  highValue: 10_000,
};

export const DEFAULT_EXPIRY_CONFIG: ExpirySignalConfig = {
  maxAgeYears: 20,
  maxBacklinks: 1000,
  maxWaybackSnapshots: 500,
};

export const DEFAULT_SCORING_CONSTANTS: ScoringConstants = {
  buyMaxRatio: 0.5,
  listPriceMultiplier: 2.5,
  baseMarketValueEur: 500,
  confidenceBase: 0.2,
  confidenceCap: 0.8,
  intrinsicQualityInfluence: 0.12,
  holdingYears: 3,
};

export const DEFAULT_SCORING_CONFIG: ScoringConfig = {
  intrinsic: DEFAULT_INTRINSIC_CONFIG,
  commercial: DEFAULT_COMMERCIAL_CONFIG,
  market: DEFAULT_MARKET_CONFIG,
  expiry: DEFAULT_EXPIRY_CONFIG,
  constants: DEFAULT_SCORING_CONSTANTS,
};
