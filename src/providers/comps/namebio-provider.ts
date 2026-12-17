// SPDX-License-Identifier: AGPL-3.0-only
import type { ComparableSale, CompsProvider } from './comps-provider.js';
import { getLogger } from '../../logger.js';

export interface NameBioProviderConfig {
  /** The email on the NameBio account that owns the API key. */
  email?: string | undefined;
  apiKey: string | undefined;
}

interface NameBioEnvelope {
  status?: string;
  status_message?: string;
  comps?: unknown;
}

/**
 * NameBio Paid API `comps` endpoint (https://api.namebio.com/comps/).
 *
 * This is a BYOK provider: the operator supplies their own credentials and
 * is responsible for NameBio's terms, including the written permission
 * required to use Paid API data in a product or service and the attribution
 * requirement. DOMINUS neither bundles nor redistributes NameBio data.
 *
 * The response is an envelope `{ status, comps }` where each comp is a tuple
 * `[domain, price, date, venue]` — not the flat object array the previous
 * implementation expected, which silently returned zero sales.
 */
export class NameBioProvider implements CompsProvider {
  readonly source = 'namebio-byok';
  /** Last failure, surfaced by the market signal instead of "no comparables". */
  lastError: string | undefined;
  private readonly email: string | undefined;
  private readonly apiKey: string | undefined;
  private warned: boolean = false;
  /** NameBio forbids parallel requests and caps them at 30/minute. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(config: NameBioProviderConfig) {
    this.email = config.email;
    this.apiKey = config.apiKey;
  }

  async getSales(term: string, signal?: AbortSignal): Promise<ComparableSale[]> {
    this.lastError = undefined;
    if (
      this.apiKey === undefined ||
      this.apiKey === '' ||
      this.email === undefined ||
      this.email === ''
    ) {
      if (!this.warned) {
        getLogger().warn(
          'NameBio BYOK needs NAMEBIO_API_KEY and NAMEBIO_EMAIL. Returning zero comparables.',
        );
        this.warned = true;
      }
      this.lastError = 'NameBio credentials not configured';
      return [];
    }

    const body = new URLSearchParams({
      email: this.email,
      key: this.apiKey,
      domain: term,
      order_by: 'date',
      order_dir: 'desc',
    });

    // NameBio forbids parallel requests. Serialise them here instead of
    // relying on the caller: the scoring engine scores candidates concurrently.
    // The cached provider collapses repeat lookups; a 10s deadline bounds a
    // hung request. The 30/minute cap is enforced by NameBio itself.
    let response: Response;
    try {
      const timeout = AbortSignal.timeout(10_000);
      const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const request = (): Promise<Response> =>
        fetch('https://api.namebio.com/comps/', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
          signal: combined,
        });
      const pending = this.queue.then(request, request);
      this.queue = pending.then(
        () => undefined,
        () => undefined,
      );
      response = await pending;
    } catch (err: unknown) {
      getLogger().error(
        { err: err instanceof Error ? err.message : String(err), term },
        'NameBio request failed — returning zero comparable sales',
      );
      this.lastError = 'NameBio request failed';
      return [];
    }

    if (!response.ok) {
      getLogger().error(
        { status: response.status, term },
        'NameBio returned non-OK status — returning zero comparable sales',
      );
      this.lastError = `NameBio returned HTTP ${String(response.status)}`;
      return [];
    }

    let data: unknown;
    try {
      data = await response.json();
    } catch {
      getLogger().error({ term }, 'NameBio returned invalid JSON — returning zero comparables');
      this.lastError = 'NameBio returned invalid JSON';
      return [];
    }
    return this.parseResponse(data);
  }

  private parseResponse(data: unknown): ComparableSale[] {
    if (typeof data !== 'object' || data === null) return [];
    const envelope = data as NameBioEnvelope;
    if (envelope.status !== 'success' || !Array.isArray(envelope.comps)) return [];

    const sales: ComparableSale[] = [];
    for (const row of envelope.comps) {
      if (!Array.isArray(row) || row.length < 3) continue;
      const price = Number(row[1]);
      if (!Number.isFinite(price) || price <= 0) continue;
      sales.push({
        domain: String(row[0]),
        salePrice: price,
        saleDate: String(row[2]),
        venue: row[3] === undefined ? '' : String(row[3]),
        // The NameBio Paid API quotes sale prices in US dollars. The code is
        // explicit on every sale so the market signal converts it with a dated
        // ECB reference rate instead of labelling dollars as euros.
        currency: 'USD',
      });
    }
    return sales;
  }
}
