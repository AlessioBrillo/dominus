// SPDX-License-Identifier: AGPL-3.0-only
import type { FxRateProvider } from '../providers/fx/ecb-fx-rate-provider.js';
import {
  describeConversion,
  loadRenewalToEur,
  type RenewalToEur,
} from '../portfolio/renewal-cost.js';
import type { PortfolioRepository } from '../db/repositories/portfolio-repository.js';
import type { PortfolioEntry } from '../types/portfolio.js';
import type { MonetizationRevenueRepository } from '../db/repositories/monetization-revenue-repository.js';
import {
  computeCarryCostVerdict,
  type CarryCostResult,
  type CarryCostVerdict,
} from '../portfolio/carry-cost-verdict.js';
import { getLogger } from '../logger.js';

const logger = getLogger();

/** Signal the PortfolioManager consumes to feed the drop engine (M5). */
export interface CarryCostSignal {
  getSignal(domain: string): Promise<{
    verdict: CarryCostVerdict;
    netAnnualEur: number;
    annualRevenueEur: number;
    renewalCostEur: number;
    /** How the renewal was converted to euro; empty when it was not. */
    conversion?: string;
  } | null>;
}

export interface PortfolioSustainabilityDeps {
  portfolioRepo: PortfolioRepository;
  revenueRepo: MonetizationRevenueRepository;
  /** Converts renewals billed in another currency (ADR-0123). */
  fx?: FxRateProvider;
}

/**
 * Per-domain sustainability verdicts (ADR-0083, M5).
 *
 * Juxtaposes the recorded ad revenue of each portfolio domain with its
 * carry cost (the annual renewal). The verdicts are conservative: less
 * than a month of revenue data is never judged, and a negative carry
 * cost never drops a domain by itself — it feeds the drop engine as a
 * Reprice signal, so the drop decision keeps its human gate.
 */
export class PortfolioSustainabilityService implements CarryCostSignal {
  readonly #portfolioRepo: PortfolioRepository;
  readonly #revenueRepo: MonetizationRevenueRepository;
  readonly #fx: FxRateProvider | undefined;

  constructor(deps: PortfolioSustainabilityDeps) {
    this.#portfolioRepo = deps.portfolioRepo;
    this.#revenueRepo = deps.revenueRepo;
    this.#fx = deps.fx;
  }

  /** Carry-cost verdict for one portfolio domain, or null when not tracked. */
  async getDomainVerdict(domain: string): Promise<CarryCostResult | null> {
    const entry = await this.#portfolioRepo.findByDomain(domain);
    if (entry === null || entry === undefined) return null;
    return this.#verdictFor(entry, await loadRenewalToEur([entry], this.#fx));
  }

  /** Carry-cost verdicts for the whole portfolio. */
  async getAllVerdicts(): Promise<CarryCostResult[]> {
    const entries = await this.#portfolioRepo.findOpen();
    const toEur = await loadRenewalToEur(entries, this.#fx);
    const verdicts: CarryCostResult[] = [];
    for (const entry of entries) {
      verdicts.push(await this.#verdictFor(entry, toEur));
    }
    return verdicts;
  }

  /** Compact signal for the drop engine; null for non-portfolio domains. */
  async getSignal(domain: string): Promise<{
    verdict: CarryCostVerdict;
    netAnnualEur: number;
    annualRevenueEur: number;
    renewalCostEur: number;
    conversion?: string;
  } | null> {
    const entry = await this.#portfolioRepo.findByDomain(domain);
    if (entry === null || entry === undefined) return null;
    const toEur = await loadRenewalToEur([entry], this.#fx);
    const result = await this.#verdictFor(entry, toEur);
    if (result.netAnnualEur === null || result.annualCarryCostEur === null) return null;
    const cost = toEur(entry);
    return {
      verdict: result.verdict,
      netAnnualEur: result.netAnnualEur,
      annualRevenueEur: result.annualRevenueEur,
      renewalCostEur: result.annualCarryCostEur,
      conversion: cost ? describeConversion(cost) : '',
    };
  }

  async #verdictFor(entry: PortfolioEntry, toEur: RenewalToEur): Promise<CarryCostResult> {
    const first = await this.#revenueRepo.firstRecordDate(entry.domain);
    const last = await this.#revenueRepo.lastRecordDate(entry.domain);
    const totalEur = await this.#revenueRepo.totalSince(entry.domain);
    // Observe the recorded span (first to last record), not first-to-now:
    // a monetization gap must not deflate the annualised rate and push a
    // healthy domain towards a loss verdict.
    const daysMonetized =
      first !== null && last !== null
        ? Math.max(
            0,
            Math.floor(
              (new Date(`${last}T00:00:00Z`).getTime() - new Date(`${first}T00:00:00Z`).getTime()) /
                86400000,
            ),
          )
        : 0;

    const cost = toEur(entry);
    const result = computeCarryCostVerdict({
      domain: entry.domain,
      revenueEur: totalEur,
      daysMonetized,
      renewalCostEur: cost?.eur ?? null,
      conversion: cost ? describeConversion(cost) : '',
    });

    if (result.verdict === 'loss') {
      logger.warn(
        { domain: entry.domain, netAnnualEur: result.netAnnualEur },
        'PortfolioSustainabilityService: carry cost negative',
      );
    }

    return result;
  }
}
