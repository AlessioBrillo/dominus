// SPDX-License-Identifier: AGPL-3.0-only
import type { KeywordMetrics, KeywordProvider } from './keyword-provider.js';
import { getLogger } from '../../logger.js';

interface RetailStats {
  sale_count?: number;
  price_avg?: number;
  price_max?: number;
}

interface RetailStatsEnvelope {
  keyword?: string;
  data?: Record<string, RetailStats>;
}

const ENDPOINT = 'https://api.namebio.com/retailstats';
/** NameBio allows four requests per minute on this free endpoint. */
const DEFAULT_MIN_INTERVAL_MS = 15_000;
/** 25 minutes of lookups. Beyond it public traffic would grow the queue without end. */
const MAX_QUEUED = 100;

/**
 * Real, keyless market demand from NameBio's free RetailStats endpoint.
 *
 * This is NOT search volume or CPC: it is the number of recorded retail domain
 * sales for a keyword and their prices. `KeywordMetrics` carries those fields
 * separately so the commercial signal never relabels sales as search demand.
 *
 * NameBio requires attribution when data from this endpoint is displayed.
 * The `namebio-retailstats` source string reaches the score's signalStatus and
 * must be rendered as "Source: NameBio RetailStats" in any public surface.
 */
export class NameBioRetailStatsKeywordProvider implements KeywordProvider {
  private queue: Promise<unknown> = Promise.resolve();
  private lastRequestAt = 0;
  private queued = 0;

  constructor(
    private readonly minIntervalMs: number = DEFAULT_MIN_INTERVAL_MS,
    private readonly timeoutMs: number = 10_000,
  ) {}

  async getMetrics(term: string, signal?: AbortSignal): Promise<KeywordMetrics> {
    const key = term.toLowerCase().trim();
    if (key === '') {
      return { term, monthlySearchVolume: 0, cpc: 0, competition: 0, covered: false };
    }

    if (this.queued >= MAX_QUEUED) {
      return { term: key, monthlySearchVolume: 0, cpc: 0, competition: 0, covered: false };
    }

    const run = async (): Promise<KeywordMetrics> => {
      const wait = Math.max(0, this.lastRequestAt + this.minIntervalMs - Date.now());
      if (wait > 0) await new Promise<void>((resolve) => setTimeout(resolve, wait));
      this.lastRequestAt = Date.now();

      const deadline = AbortSignal.timeout(this.timeoutMs);
      const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
      const body = new URLSearchParams({ keyword: key });
      const response = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        signal: combined,
      });
      if (!response.ok) throw new Error(`NameBio RetailStats returned HTTP ${response.status}`);
      const data = (await response.json()) as RetailStatsEnvelope;
      if (data === null || typeof data !== 'object')
        throw new Error('Invalid RetailStats response');

      const placements = data.data ?? {};
      const exact = placements['exact'] ?? {};
      const all = Object.values(placements);
      const sales = exact.sale_count ?? all.reduce((sum, p) => sum + (p.sale_count ?? 0), 0);
      const average =
        exact.price_avg ??
        (sales > 0
          ? all.reduce((sum, p) => sum + (p.price_avg ?? 0) * (p.sale_count ?? 0), 0) / sales
          : 0);
      const max = exact.price_max ?? Math.max(0, ...all.map((p) => p.price_max ?? 0));

      if (sales <= 0) {
        // An answer of "no sales" is real coverage, not a provider failure.
        return {
          term: key,
          monthlySearchVolume: 0,
          cpc: 0,
          competition: 0,
          covered: true,
          source: 'namebio-retailstats',
          monthlySalesCount: 0,
          averageSalePriceEur: 0,
          maxSalePriceEur: 0,
        };
      }

      return {
        term: key,
        // Never pretend these are Keyword Planner measurements. The legacy
        // fields stay at zero; the commercial signal reads the sales fields.
        monthlySearchVolume: 0,
        cpc: 0,
        competition: Math.min(1, Math.log10(sales + 1) / 4),
        covered: true,
        source: 'namebio-retailstats',
        monthlySalesCount: sales,
        averageSalePriceEur: average,
        maxSalePriceEur: max,
      };
    };

    // NameBio forbids parallel requests. Serialise every lookup.
    this.queued++;
    const pending = this.queue.then(run, run);
    this.queue = pending.then(
      () => undefined,
      () => undefined,
    );
    try {
      return await pending;
    } catch (err) {
      getLogger().warn(
        { term: key, err: err instanceof Error ? err.message : String(err) },
        'NameBio RetailStats unavailable — commercial signal will report no data',
      );
      return { term: key, monthlySearchVolume: 0, cpc: 0, competition: 0, covered: false };
    } finally {
      this.queued--;
    }
  }
}
