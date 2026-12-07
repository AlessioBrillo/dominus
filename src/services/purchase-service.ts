// SPDX-License-Identifier: AGPL-3.0-only
import type {
  RegistrarProvider,
  RegistrarPriceCheck,
  RegistrarPurchaseResult,
} from '../providers/registrar/registrar-provider.js';
import type { PortfolioManager } from '../portfolio/portfolio-manager.js';
import type { OutcomeRepository } from '../db/repositories/outcome-repository.js';
import type { ScoringEngine } from '../scoring/scoring-engine.js';
import type { TrademarkGate } from '../trademark/trademark-gate.js';
import { GateVerdict } from '../trademark/trademark-gate.js';
import { hasMonetaryEvidence } from '../scoring/decision-contract.js';
import { parseDomain } from '../utils/domain.js';
import {
  PurchaseNotApprovedError,
  PurchaseTrademarkError,
  type PurchaseRecord,
} from '../types/registrar.js';
import { addYearsToDate } from '../types/acquisition.js';
import type {
  AutoListingService,
  AutoListSource,
  AutoListEnqueuer,
} from './auto-listing-service.js';
import type { PostAcquisitionTrigger } from './post-acquisition-service.js';
import { getLogger } from '../logger.js';

const logger = getLogger();

export interface PurchaseCheckResult {
  domain: string;
  available: boolean;
  registerPriceEur: number | null;
  renewalPriceEur: number | null;
  expectedValue: number | null;
  confidence: number | null;
  suggestedBuyMax: number | null;
  trademarkClear: boolean;
  /** The gate verdict itself, so 'unverified' is not reported as a match. */
  trademarkVerdict?: string | undefined;
  operatorApprovalRequired: boolean;
}

export interface PurchaseExecutionResult {
  success: boolean;
  purchase?: PurchaseRecord | undefined;
  error?: string | undefined;
  message?: string | undefined;
}

export enum AutoApprovalPolicy {
  Never = 'never',
  UnderBuyMax = 'under_buy_max',
  Always = 'always',
}

export class PurchaseService {
  readonly #registrar: RegistrarProvider;
  readonly #portfolioManager: PortfolioManager;
  readonly #outcomeRepo: OutcomeRepository;
  readonly #engine: ScoringEngine | undefined;
  readonly #gate: TrademarkGate | undefined;
  readonly #autoApproval: AutoApprovalPolicy;
  readonly #buyMaxAbsoluteCap: number;
  readonly #autoListing: AutoListingService | undefined;
  readonly #autoListEnqueuer: AutoListEnqueuer | undefined;
  readonly #postAcquisition: PostAcquisitionTrigger | undefined;

  constructor(options: {
    registrar: RegistrarProvider;
    portfolioManager: PortfolioManager;
    outcomeRepo: OutcomeRepository;
    engine?: ScoringEngine | undefined;
    gate?: TrademarkGate | undefined;
    autoApproval?: AutoApprovalPolicy;
    buyMaxAbsoluteCap?: number;
    autoListing?: AutoListingService | undefined;
    autoListEnqueuer?: AutoListEnqueuer | undefined;
    postAcquisition?: PostAcquisitionTrigger | undefined;
  }) {
    this.#registrar = options.registrar;
    this.#portfolioManager = options.portfolioManager;
    this.#outcomeRepo = options.outcomeRepo;
    this.#engine = options.engine;
    this.#gate = options.gate;
    this.#autoApproval = options.autoApproval ?? AutoApprovalPolicy.Never;
    this.#buyMaxAbsoluteCap = options.buyMaxAbsoluteCap ?? 500;
    this.#autoListing = options.autoListing;
    this.#autoListEnqueuer = options.autoListEnqueuer;
    this.#postAcquisition = options.postAcquisition;
  }

  get registrarName(): string {
    return this.#registrar.name;
  }

  async preflight(domain: string): Promise<PurchaseCheckResult> {
    const priceResults = await this.#registrar.checkPrice([domain]);
    const price = priceResults[0];
    if (!price) {
      return {
        domain,
        available: false,
        registerPriceEur: null,
        renewalPriceEur: null,
        expectedValue: null,
        confidence: null,
        suggestedBuyMax: null,
        trademarkClear: false,
        trademarkVerdict: 'unavailable',
        operatorApprovalRequired: true,
      };
    }

    let expectedValue: number | null = null;
    let confidence: number | null = null;
    let suggestedBuyMax: number | null = null;
    let trademarkClear = false;
    let trademarkVerdict = 'unverified';

    if (this.#engine) {
      try {
        const parsed = parseDomain(domain);
        const score = await this.#engine.score({
          domain,
          tld: parsed.tld ?? '',
          sld: parsed.sld,
          isCloseout: false,
        });
        // ADR-0119: no monetary figure without a comparable-sales range.
        if (hasMonetaryEvidence(score)) {
          expectedValue = score.expectedValue;
          suggestedBuyMax = score.suggestedBuyMax;
        }
        confidence = score.confidence;
      } catch {
        expectedValue = null;
      }
    }

    if (this.#gate) {
      try {
        const result = await this.#gate.check(domain);
        trademarkVerdict = result.verdict;
        // A partial screen is never clear (ADR-0120): same rule as the score decision.
        trademarkClear = result.verdict === GateVerdict.Clear && result.partial !== true;
        if (result.partial === true) trademarkVerdict = 'partial';
      } catch {
        trademarkVerdict = 'unverified';
        trademarkClear = false;
      }
    }

    const cost = price.registerPriceEur ?? 0;
    // Without an evidence-backed buy ceiling there is nothing to auto-approve
    // against: the absolute cap is a safety bound, not a valuation.
    const buyMax =
      suggestedBuyMax !== null ? Math.min(suggestedBuyMax, this.#buyMaxAbsoluteCap) : 0;
    let operatorApprovalRequired = true;

    // A domain that has not been cleared by the trademark gate must always
    // require operator approval — auto-approval never overrides it.
    if (!trademarkClear) {
      operatorApprovalRequired = true;
    } else if (this.#autoApproval === AutoApprovalPolicy.Always) {
      operatorApprovalRequired = false;
    } else if (
      this.#autoApproval === AutoApprovalPolicy.UnderBuyMax &&
      cost > 0 &&
      cost <= buyMax
    ) {
      operatorApprovalRequired = false;
    }

    return {
      domain,
      available: price.available,
      registerPriceEur: price.registerPriceEur,
      renewalPriceEur: price.renewalPriceEur,
      expectedValue,
      confidence,
      suggestedBuyMax,
      trademarkClear,
      trademarkVerdict,
      operatorApprovalRequired,
    };
  }

  async execute(
    domain: string,
    years: number = 1,
    operatorApproved: boolean = false,
  ): Promise<PurchaseExecutionResult> {
    try {
      const check = await this.preflight(domain);

      // Trademark gate is non-negotiable: no purchase proceeds without a Clear
      // verdict, regardless of operator approval or auto-approval policy.
      if (!check.trademarkClear) {
        throw new PurchaseTrademarkError(
          domain,
          this.#registrar.name,
          check.trademarkVerdict ?? 'unverified',
        );
      }

      // Manual registrar: allow recording purchases made externally.
      // The preflight check is still performed for scoring + TM gate,
      // but we don't call a registrar API for the actual purchase.
      if (this.#registrar.name === 'manual') {
        const tld = parseDomain(domain).tld ?? '';
        const now = new Date();
        // Mandated bookkeeping: the purchase is a financial transaction, so
        // portfolio tracking bypasses the domains_tracked usage gate — a
        // plan allowance must never break post-purchase accounting
        // (ADR-0038).
        await this.#portfolioManager.add(
          {
            domain,
            tld,
            acquiredAt: now.toISOString(),
            renewalDate: addYearsToDate(now, years).toISOString(),
            acquisitionCost: check.registerPriceEur ?? 0,
            renewalCost: check.renewalPriceEur ?? 0,
            registrar: this.#registrar.name,
          },
          { skipUsageMeter: true },
        );

        await this.#outcomeRepo.insert({
          domain,
          type: 'purchased',
          occurredAt: new Date().toISOString(),
          venue: 'manual',
        });

        logger.info({ domain }, 'Manual purchase recorded in portfolio');

        this.#runPostAcquisition(domain, 'purchase');

        return {
          success: true,
          message:
            'Manual purchase recorded in portfolio. ' +
            'Use `dominus portfolio update-costs` to set the actual acquisition price.',
          purchase: {
            domain,
            registrar: this.#registrar.name,
            priceEur: check.registerPriceEur ?? 0,
            renewalPriceEur: check.renewalPriceEur ?? 0,
            purchasedAt: new Date().toISOString(),
          },
        };
      }

      if (!check.available) {
        return { success: false, error: `Domain ${domain} is not available for registration` };
      }

      if (check.operatorApprovalRequired && !operatorApproved) {
        throw new PurchaseNotApprovedError(domain, this.#registrar.name);
      }

      const tld = parseDomain(domain).tld ?? '';
      const result: RegistrarPurchaseResult = await this.#registrar.purchase({
        domain,
        years,
        expectedPriceEur: check.registerPriceEur ?? undefined,
      });

      if (!result.success) {
        return { success: false, error: result.error ?? 'Purchase failed at registrar' };
      }

      const now = new Date();
      // Mandated bookkeeping after a real registrar purchase: portfolio
      // tracking bypasses the domains_tracked usage gate (ADR-0038) — the
      // money is already spent, so the plan must not break accounting.
      await this.#portfolioManager.add(
        {
          domain,
          tld,
          acquiredAt: now.toISOString(),
          renewalDate: addYearsToDate(now, years).toISOString(),
          acquisitionCost: result.priceEur,
          renewalCost: result.renewalPriceEur,
          registrar: this.#registrar.name,
        },
        { skipUsageMeter: true },
      );

      await this.#outcomeRepo.insert({
        domain,
        type: 'purchased',
        occurredAt: new Date().toISOString(),
        salePriceEur: undefined,
        listingPriceEur: undefined,
        venue: this.#registrar.name,
      });

      logger.info(
        { domain, registrar: this.#registrar.name, priceEur: result.priceEur },
        'Domain purchased successfully',
      );

      this.#runPostAcquisition(domain, 'purchase');

      return {
        success: true,
        message: result.message ?? 'Domain purchased successfully and added to portfolio',
        purchase: {
          domain,
          registrar: this.#registrar.name,
          priceEur: result.priceEur,
          renewalPriceEur: result.renewalPriceEur,
          purchasedAt: new Date().toISOString(),
          orderId: result.orderId,
        },
      };
    } catch (err: unknown) {
      if (err instanceof PurchaseNotApprovedError) throw err;
      if (err instanceof PurchaseTrademarkError) throw err;
      const message = err instanceof Error ? err.message : String(err);
      logger.error({ domain, error: message }, 'Purchase failed');
      return { success: false, error: message };
    }
  }

  /**
   * Post-acquisition hook (ADR-0083). Prefers the full automation
   * pipeline (journaled, kill-switch aware); falls back to the legacy
   * auto-list path when no pipeline trigger is wired.
   */
  #runPostAcquisition(domain: string, source: AutoListSource): void {
    if (this.#postAcquisition) {
      this.#postAcquisition
        .trigger(domain, source)
        .then((jobId) => {
          logger.info(
            { domain, source, jobId },
            'PurchaseService: post-acquisition pipeline triggered',
          );
        })
        .catch((err: unknown) => {
          logger.warn(
            { domain, source, err },
            'PurchaseService: failed to trigger post-acquisition pipeline (non-fatal)',
          );
        });
      return;
    }
    this.#enqueueAutoList(domain, source);
  }

  #enqueueAutoList(domain: string, source: AutoListSource): void {
    if (this.#autoListEnqueuer) {
      this.#autoListEnqueuer
        .enqueue(domain, source, null)
        .then((jobId) => {
          logger.info({ domain, source, jobId }, 'PurchaseService: auto-list job enqueued');
        })
        .catch((err: unknown) => {
          logger.warn({ domain, err }, 'PurchaseService: failed to enqueue auto-list job');
        });
    } else if (this.#autoListing) {
      this.#autoListing
        .autoList(domain, null, source)
        .then((outcome) => {
          if (!outcome.skipped) {
            logger.info(
              { domain, listingId: outcome.listing.id, source },
              'PurchaseService: auto-listed after purchase',
            );
          }
        })
        .catch((err: unknown) => {
          logger.warn(
            { domain, err },
            'PurchaseService: auto-listing failed after purchase (non-fatal)',
          );
        });
    }
  }

  async checkPrice(domains: string[]): Promise<RegistrarPriceCheck[]> {
    return this.#registrar.checkPrice(domains);
  }

  async listManagedDomains(): Promise<
    Array<{ domain: string; expiryDate: string; autoRenew: boolean }>
  > {
    try {
      const domains = await this.#registrar.listDomains();
      return domains.map((d) => ({
        domain: d.domain,
        expiryDate: d.expiryDate,
        autoRenew: d.autoRenew,
      }));
    } catch {
      return [];
    }
  }
}
