// SPDX-License-Identifier: AGPL-3.0-only
import { getLogger } from '../../logger.js';

/** One dated reference rate. `rate` is units of `currency` per 1 EUR. */
export interface FxRateQuote {
  currency: string;
  rate: number;
  date: string;
}

/**
 * Source of EUR reference rates. Fail-closed by contract: a missing quote is
 * `undefined`, never an invented rate (ADR-0123).
 */
export interface FxRateProvider {
  getRate(currency: string, signal?: AbortSignal): Promise<FxRateQuote | undefined>;
}

export interface EcbFxRateProviderOptions {
  /** Injectable for deterministic tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /** How long a successful daily fetch is reused. Default: 6 hours. */
  ttlMs?: number;
  /** Deadline for one fetch. Default: 5 seconds. */
  timeoutMs?: number;
  now?: () => number;
  url?: string;
}

export const ECB_DAILY_RATES_URL = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';

interface RateCache {
  fetchedAt: number;
  date: string;
  rates: Map<string, number>;
}

/**
 * Parse the ECB `eurofxref-daily.xml` document.
 *
 * The document lists one `<Cube time="YYYY-MM-DD">` containing one
 * `<Cube currency="USD" rate="..."/>` per currency, quoted per 1 EUR.
 * The live document quotes attributes with apostrophes; XML allows both.
 * Returns `undefined` for a malformed or empty document so the caller can
 * fail closed instead of publishing an unlabelled number.
 */
export function parseEcbDailyXml(
  xml: string,
): { date: string; rates: Record<string, number> } | undefined {
  const dateMatch = /<Cube\s+time=["'](\d{4}-\d{2}-\d{2})["']/u.exec(xml);
  const date = dateMatch?.[1];
  if (date === undefined || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) return undefined;

  const rates: Record<string, number> = {};
  const ratePattern =
    /<Cube\s+currency=["']([A-Z]{3})["']\s+rate=["']([0-9]+(?:\.[0-9]+)?)["']\s*\/>/gu;
  for (const match of xml.matchAll(ratePattern)) {
    const currency = match[1];
    const rate = Number(match[2]);
    if (currency !== undefined && Number.isFinite(rate) && rate > 0) {
      rates[currency] = rate;
    }
  }
  if (Object.keys(rates).length === 0) return undefined;
  return { date, rates };
}

/**
 * European Central Bank daily reference rates (free, no API key).
 *
 * Only fetched when a sale or a renewal is quoted in a currency other than EUR.
 * A failed refresh keeps the last successful, dated snapshot when one exists;
 * with no snapshot at all the lookup returns `undefined` and the caller must
 * decline to aggregate rather than assume 1:1 (ADR-0123).
 */
export class EcbFxRateProvider implements FxRateProvider {
  readonly #fetch: typeof fetch;
  readonly #ttlMs: number;
  readonly #timeoutMs: number;
  readonly #now: () => number;
  readonly #url: string;
  #cache: RateCache | undefined;
  #inflight: Promise<RateCache | undefined> | undefined;

  constructor(options: EcbFxRateProviderOptions = {}) {
    this.#fetch = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.#ttlMs = options.ttlMs ?? 6 * 60 * 60 * 1000;
    this.#timeoutMs = options.timeoutMs ?? 5_000;
    this.#now = options.now ?? ((): number => Date.now());
    this.#url = options.url ?? ECB_DAILY_RATES_URL;
  }

  async getRate(currency: string, signal?: AbortSignal): Promise<FxRateQuote | undefined> {
    const code = currency.trim().toUpperCase();
    if (!/^[A-Z]{3}$/u.test(code)) return undefined;
    if (code === 'EUR') {
      return {
        currency: 'EUR',
        rate: 1,
        date: new Date(this.#now()).toISOString().slice(0, 10),
      };
    }

    const cache = await this.#load(signal);
    if (cache === undefined) return undefined;
    const rate = cache.rates.get(code);
    if (rate === undefined || !Number.isFinite(rate) || rate <= 0) return undefined;
    return { currency: code, rate, date: cache.date };
  }

  async #load(signal?: AbortSignal): Promise<RateCache | undefined> {
    if (this.#cache !== undefined && this.#now() - this.#cache.fetchedAt < this.#ttlMs) {
      return this.#cache;
    }
    if (this.#inflight !== undefined) return this.#inflight;

    const pending = this.#refresh(signal).finally(() => {
      if (this.#inflight === pending) this.#inflight = undefined;
    });
    this.#inflight = pending;
    return pending;
  }

  async #refresh(signal?: AbortSignal): Promise<RateCache | undefined> {
    try {
      const timeout = AbortSignal.timeout(this.#timeoutMs);
      const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const response = await this.#fetch(this.#url, {
        signal: combined,
        headers: { Accept: 'application/xml, text/xml' },
      });
      if (!response.ok) {
        throw new Error(`ECB rates returned HTTP ${String(response.status)}`);
      }
      const xml = await response.text();
      const parsed = parseEcbDailyXml(xml);
      if (parsed === undefined) throw new Error('ECB rates response could not be parsed');
      const cache: RateCache = {
        fetchedAt: this.#now(),
        date: parsed.date,
        rates: new Map(Object.entries(parsed.rates)),
      };
      this.#cache = cache;
      return cache;
    } catch (err: unknown) {
      if (signal?.aborted === true) return undefined;
      getLogger().warn(
        { err: err instanceof Error ? err.message : String(err) },
        'ECB reference rates unavailable',
      );
      // A previous successful snapshot keeps its own date: stale and dated is
      // still honest evidence, an assumed 1:1 rate is not.
      return this.#cache;
    }
  }
}
