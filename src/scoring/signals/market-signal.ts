// SPDX-License-Identifier: AGPL-3.0-only
import type { CompsProvider, ComparableSale } from '../../providers/comps/comps-provider.js';
import type { FxRateProvider } from '../../providers/fx/ecb-fx-rate-provider.js';
import type { ComparableEvidence, SignalOutput, ScoringInput } from '../../types/score.js';
import type { MarketSignalConfig } from '../scoring-config.js';
import { DEFAULT_MARKET_CONFIG } from '../scoring-config.js';

export interface MarketSignalDetails {
  comparables: number;
  medianSalePrice: number;
  /** Structured provenance declared by the provider (ADR-0120). */
  provenance?: string | undefined;
  /** Attribution and report link required by a public source's terms. */
  attribution?: string | undefined;
  sourceUrl?: string | undefined;
  /** The individual sales with the reasons they were treated as comparable. */
  comparableEvidence: ComparableEvidence[];
  /** 0-1 measure of how much evidence the market signal has.
   *  Derived from the number of comparable sales weighted by recency.
   *  A domain with 50+ recent sales gets 1.0; one with 2 old sales
   *  gets ~0.05. Used by resolveEffectiveWeights() to scale the
   *  market weight contribution proportionally. */
  dataDensity: number;
}

/**
 * Explain, in plain language, why a sale was selected as comparable.
 * At most three reasons are kept: a receipt a human can accept or reject.
 */
export function comparisonReasons(candidateDomain: string, saleDomain: string): string[] {
  const candidate = candidateDomain.toLowerCase().split('.');
  const sale = saleDomain.toLowerCase().split('.');
  const candidateTld = candidate.at(-1) ?? '';
  const saleTld = sale.at(-1) ?? '';
  const reasons: string[] = [];

  if (candidateTld !== '' && candidateTld === saleTld) {
    reasons.push(`Same .${candidateTld} extension`);
  }
  const candidateSld = candidate.slice(0, -1).join('.');
  const saleSld = sale.slice(0, -1).join('.');
  const words = (label: string): string[] => label.split(/[^a-z]+/u).filter((w) => w.length > 0);
  const shared = words(candidateSld).filter((word) => words(saleSld).includes(word));
  if (shared.length > 0) reasons.push(`Shares word ${shared.slice(0, 2).join(', ')}`);
  if (Math.abs(candidateSld.length - saleSld.length) <= 2) reasons.push('Similar length');
  if (reasons.length === 0) reasons.push('Matches the searched term');
  return reasons.slice(0, 3);
}

interface PricedSale {
  sale: ComparableSale;
  currency: string;
  priceOriginal: number;
  priceEur: number;
  fxRate?: number;
  fxRateDate?: string;
}

export async function computeMarketScore(
  input: ScoringInput,
  provider: CompsProvider,
  weight: number,
  config: MarketSignalConfig = DEFAULT_MARKET_CONFIG,
  signal?: AbortSignal,
  fxProvider?: FxRateProvider,
): Promise<SignalOutput & MarketSignalDetails> {
  // Engine always sets sld before calling signal functions;
  // non-null assertion is safe here (see ScoringEngine.score()).
  const sld = input.sld!;
  let sales: ComparableSale[];
  let providerError: string | undefined;

  try {
    sales = await provider.getSales(sld, signal);
  } catch (err) {
    providerError = err instanceof Error ? err.message : String(err);
    sales = [];
  }

  const salesTarget = config.salesTarget ?? 20;

  // An unanswered source is not evidence that no sales exist. Preserve the
  // distinction so the score can say "source unavailable" instead of
  // silently redistributing the weight as if the market were empty.
  const sourceError = providerError ?? provider.lastError;

  const unavailable = (error: string | undefined): SignalOutput & MarketSignalDetails => ({
    score: 0,
    weight,
    dataAvailable: false,
    ...(error !== undefined ? { providerError: error } : {}),
    details: {
      comparables: 0,
      medianSalePrice: 0,
      dataDensity: 0,
      ...(error !== undefined ? { sourceUnavailable: true } : {}),
      ...(provider.source !== undefined ? { source: provider.source } : {}),
      ...(provider.provenance !== undefined ? { provenance: provider.provenance } : {}),
      ...(provider.attribution !== undefined ? { attribution: provider.attribution } : {}),
      ...(provider.sourceUrl !== undefined ? { sourceUrl: provider.sourceUrl } : {}),
    },
    medianSalePrice: 0,
    comparables: 0,
    dataDensity: 0,
    comparableEvidence: [],
  });

  if (sales.length === 0) {
    return unavailable(sourceError);
  }

  // Every comparable carries its own currency. Native evidence is preserved
  // and converted to EUR only with a dated ECB reference rate; a missing
  // currency or rate withholds the signal instead of assuming 1:1 parity
  // (ADR-0123).
  type RateResolution = { ok: true; rate: number; rateDate: string } | { ok: false; error: string };
  const rateCache = new Map<string, RateResolution>();
  const resolveRate = async (currency: string): Promise<RateResolution> => {
    const cached = rateCache.get(currency);
    if (cached !== undefined) return cached;
    if (fxProvider === undefined) {
      const missing: RateResolution = {
        ok: false,
        error: `No exchange-rate source available to convert ${currency} comparable sales to EUR`,
      };
      rateCache.set(currency, missing);
      return missing;
    }
    let result: RateResolution;
    try {
      const quote = await fxProvider.getRate(currency, signal);
      if (
        quote === undefined ||
        quote.currency.toUpperCase() !== currency ||
        !Number.isFinite(quote.rate) ||
        quote.rate <= 0
      ) {
        result = { ok: false, error: `No ECB reference rate available for ${currency}` };
      } else {
        result = { ok: true, rate: quote.rate, rateDate: quote.date };
      }
    } catch (err: unknown) {
      result = {
        ok: false,
        error: `Exchange-rate lookup failed for ${currency}: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    rateCache.set(currency, result);
    return result;
  };

  const pricedSales: PricedSale[] = [];
  for (const sale of sales) {
    const currency = typeof sale.currency === 'string' ? sale.currency.trim().toUpperCase() : '';
    if (!/^[A-Z]{3}$/u.test(currency)) {
      return unavailable(`Comparable sale "${sale.domain}" carries no valid ISO 4217 currency`);
    }
    if (currency === 'EUR') {
      pricedSales.push({
        sale,
        currency,
        priceOriginal: sale.salePrice,
        priceEur: sale.salePrice,
      });
      continue;
    }
    const resolved = await resolveRate(currency);
    if (!resolved.ok) return unavailable(resolved.error);
    pricedSales.push({
      sale,
      currency,
      priceOriginal: sale.salePrice,
      priceEur: Math.round((sale.salePrice / resolved.rate) * 100) / 100,
      fxRate: resolved.rate,
      fxRateDate: resolved.rateDate,
    });
  }

  const now = Date.now();
  const YEAR_MS = 365.25 * 24 * 60 * 60 * 1000;

  const recencyWeight = (saleDate: string): number => {
    const ageMs = now - new Date(saleDate).getTime();
    if (Number.isNaN(ageMs) || ageMs < 0) return 0.5;
    const ageYears = ageMs / YEAR_MS;
    if (ageYears <= 1) return 1.0;
    if (ageYears <= 2) return 0.7;
    if (ageYears <= 5) return 0.4;
    return 0.2;
  };

  const weighted = pricedSales
    .map((s) => ({
      price: s.priceEur,
      weight: recencyWeight(s.sale.saleDate),
      saleDate: s.sale.saleDate,
    }))
    .sort((a, b) => a.price - b.price);

  const totalWeight = weighted.reduce((sum, w) => sum + w.weight, 0);
  const halfWeight = totalWeight / 2;
  let cumulative = 0;
  let median = 0;

  for (let i = 0; i < weighted.length; i++) {
    cumulative += weighted[i]!.weight;
    if (cumulative >= halfWeight) {
      // When cumulative lands exactly on halfWeight and there's a next
      // element (equal-weight case), interpolate to match simple median.
      const next = weighted[i + 1];
      if (cumulative === halfWeight && next) {
        median = (weighted[i]!.price + next.price) / 2;
      } else {
        median = weighted[i]!.price;
      }
      break;
    }
  }

  // Data density: how much evidence do we have for this median?
  // Combines sale count (vs target) and recency into a 0-1 measure.
  const byDate = [...weighted].sort(
    (a, b) => new Date(b.saleDate).getTime() - new Date(a.saleDate).getTime(),
  );
  const recencyFactor =
    totalWeight > 0 ? Math.min(1, byDate.slice(0, 10).reduce((s, w) => s + w.weight, 0) / 5) : 0;
  const countFactor = Math.min(1, sales.length / salesTarget);
  const dataDensity = Math.round((countFactor * 0.7 + recencyFactor * 0.3) * 1000) / 1000;

  const score = Math.min(
    1,
    Math.max(0, (median - config.floorValue) / (config.highValue - config.floorValue)),
  );

  const comparableEvidence: ComparableEvidence[] = pricedSales.map((priced) => ({
    domain: priced.sale.domain,
    priceEur: priced.priceEur,
    priceOriginal: priced.priceOriginal,
    currency: priced.currency,
    ...(priced.fxRate !== undefined && priced.fxRateDate !== undefined
      ? { fxRate: priced.fxRate, fxRateDate: priced.fxRateDate }
      : {}),
    saleDate: priced.sale.saleDate,
    venue: priced.sale.venue,
    reasons: comparisonReasons(input.domain, priced.sale.domain),
    source: provider.source ?? 'comps-provider',
    ...(provider.attribution !== undefined ? { attribution: provider.attribution } : {}),
    ...(priced.sale.sourceUrl !== undefined ? { sourceUrl: priced.sale.sourceUrl } : {}),
  }));

  return {
    score,
    weight,
    dataAvailable: true,
    providerError: sourceError,
    details: {
      comparables: sales.length,
      medianSalePrice: median,
      dataDensity,
      ...(provider.source !== undefined ? { source: provider.source } : {}),
      ...(provider.provenance !== undefined ? { provenance: provider.provenance } : {}),
      ...(provider.attribution !== undefined ? { attribution: provider.attribution } : {}),
      ...(provider.sourceUrl !== undefined ? { sourceUrl: provider.sourceUrl } : {}),
    },
    medianSalePrice: median,
    comparables: sales.length,
    dataDensity,
    comparableEvidence,
  };
}
