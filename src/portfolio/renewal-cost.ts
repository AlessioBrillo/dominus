// SPDX-License-Identifier: AGPL-3.0-only
import type { FxRateProvider, FxRateQuote } from '../providers/fx/ecb-fx-rate-provider.js';
import type { RecordOutcomeInput } from '../types/outcome.js';

/** A renewal cost in euro, with the evidence needed to reproduce it (ADR-0123). */
export interface RenewalCostEur {
  eur: number;
  /** What the registrar bills, in `currency`. */
  native: number;
  currency: string;
  /** Units of `currency` per 1 EUR. Absent when nothing had to be converted. */
  rate?: number;
  rateDate?: string;
}

interface Billed {
  renewalCost: number;
  renewalCurrency?: string | undefined;
}

/** `undefined` means "no published rate": the caller must say so, not assume 1:1. */
export type RenewalToEur = (entry: Billed) => RenewalCostEur | undefined;

function currencyOf(entry: Billed): string {
  return (entry.renewalCurrency ?? 'EUR').toUpperCase();
}

function converter(quotes: ReadonlyMap<string, FxRateQuote>): RenewalToEur {
  return (entry) => {
    const currency = currencyOf(entry);
    const native = entry.renewalCost;
    // Zero is zero in every currency.
    if (currency === 'EUR' || native === 0) return { eur: native, native, currency };
    const quote = quotes.get(currency);
    if (quote === undefined) return undefined;
    return {
      eur: Math.round((native / quote.rate) * 100) / 100,
      native,
      currency,
      rate: quote.rate,
      rateDate: quote.date,
    };
  };
}

/** The fail-closed default: without a rate source only euros are euros. */
export const euroOnly: RenewalToEur = converter(new Map());

/** Resolve one dated rate per currency in use, then convert synchronously. */
export async function loadRenewalToEur(
  entries: readonly Billed[],
  fx: FxRateProvider | undefined,
): Promise<RenewalToEur> {
  if (fx === undefined) return euroOnly;
  const currencies = new Set(
    entries.filter((e) => e.renewalCost !== 0 && currencyOf(e) !== 'EUR').map(currencyOf),
  );
  const quotes = new Map<string, FxRateQuote>();
  await Promise.all(
    [...currencies].map(async (currency) => {
      const quote = await fx.getRate(currency).catch(() => undefined);
      if (quote !== undefined) quotes.set(currency, quote);
    }),
  );
  return converter(quotes);
}

/** "USD 10.98 ≈ €10.12, ECB 2026-12-19"; empty when nothing was converted. */
export function describeConversion(cost: RenewalCostEur): string {
  if (cost.rateDate === undefined) return '';
  return `${cost.currency} ${cost.native.toFixed(2)} ≈ €${cost.eur.toFixed(2)}, ECB ${cost.rateDate}`;
}

/**
 * The renewal cost as it stood when a domain was dropped. Stored with the
 * outcome so that neither a later rate nor a later edit rewrites a saving.
 * Without a rate the native amount is kept and the euro amount is omitted.
 */
export function dropReceipt(entry: Billed, toEur: RenewalToEur): Partial<RecordOutcomeInput> {
  const cost = toEur(entry);
  return {
    renewalCostNative: entry.renewalCost,
    renewalCurrency: currencyOf(entry),
    ...(cost !== undefined ? { totalRenewalCostEur: cost.eur } : {}),
    ...(cost?.rate !== undefined ? { renewalFxRate: cost.rate, renewalFxDate: cost.rateDate } : {}),
  };
}
