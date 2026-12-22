// SPDX-License-Identifier: AGPL-3.0-only
import type { FxRateProvider } from '../providers/fx/ecb-fx-rate-provider.js';
import { loadRenewalToEur } from '../portfolio/renewal-cost.js';
import { hasMonetaryEvidence, isTrademarkClear } from '../scoring/decision-contract.js';
import type { ListingProvider } from '../providers/listing/listing-provider.js';
import type { ListingRepository } from '../db/repositories/listing-repository.js';
import type { ScoringEngine } from '../scoring/scoring-engine.js';
import { GateVerdict, type TrademarkGate } from '../trademark/trademark-gate.js';
import type { TenantListingSettingsRepository } from '../db/repositories/tenant-listing-settings-repository.js';
import type { OutcomeRepository } from '../db/repositories/outcome-repository.js';
import type { PortfolioRepository } from '../db/repositories/portfolio-repository.js';
import { evaluateOfferRules } from './offer-rules.js';
import type {
  Listing,
  ListingOffer,
  NewListing,
  ListingUpdate,
  MarketplaceName,
  ListingsFilter,
} from '../types/listing.js';
import { getLogger } from '../logger.js';
import { DominusError, TrademarkGateError } from '../types/errors.js';

const logger = getLogger();

export interface SaleOutcome {
  salePriceEur: number;
  commissionPct: number | null;
  venue: string | null;
  notes: string | null;
}

export class ListingManager {
  readonly #provider: ListingProvider;
  readonly #repo: ListingRepository;
  readonly #engine: ScoringEngine;
  readonly #trademarkGate: TrademarkGate;
  readonly #listingSettingsRepo: TenantListingSettingsRepository | undefined;
  readonly #outcomeRepo: OutcomeRepository | undefined;
  readonly #portfolioRepo: PortfolioRepository | undefined;

  constructor(
    provider: ListingProvider,
    repo: ListingRepository,
    engine: ScoringEngine,
    trademarkGate: TrademarkGate,
    listingSettingsRepo?: TenantListingSettingsRepository,
    outcomeRepo?: OutcomeRepository,
    portfolioRepo?: PortfolioRepository,
    private readonly fx?: FxRateProvider,
  ) {
    this.#provider = provider;
    this.#repo = repo;
    this.#engine = engine;
    this.#trademarkGate = trademarkGate;
    this.#listingSettingsRepo = listingSettingsRepo;
    this.#outcomeRepo = outcomeRepo;
    this.#portfolioRepo = portfolioRepo;
  }

  get provider(): ListingProvider {
    return this.#provider;
  }

  async listDomain(
    domain: string,
    marketplace: MarketplaceName,
    priceEur?: number,
    options?: { notes?: string },
  ): Promise<Listing> {
    const existing = await this.#repo.findByDomainAndMarketplace(domain, marketplace);
    if (existing) {
      logger.warn(
        { domain, marketplace },
        'ListingManager: domain already listed on this marketplace',
      );
      return existing;
    }

    // Trademark gate (Principle 6, ADR-0006): a Blocked domain must never
    // enter the sell pipeline, not even as a local draft. Unverified
    // (sources unreachable) is still tracked as a draft — local-only,
    // no legal exposure — but publish is refused in listOnMarketplace.
    const gate = await this.#trademarkGate.check(domain);
    if (gate.verdict === GateVerdict.Blocked) {
      throw new TrademarkGateError(
        `Refusing to list ${domain}: trademark match on ${gate.matchedMark ?? 'unknown mark'} (${gate.matchSource ?? 'unknown source'})`,
      );
    }
    if (gate.verdict === GateVerdict.Unverified) {
      logger.warn({ domain, marketplace }, 'ListingManager: trademark unverified — draft only');
    }

    let finalPrice = priceEur;
    if (finalPrice === undefined) {
      const score = await this.#engine.score({ domain, isCloseout: false });
      if (!hasMonetaryEvidence(score)) {
        throw new DominusError(
          `No price for ${domain}: fewer than 3 comparable sales. Pass a price explicitly.`,
          'LISTING_PRICE_REQUIRED',
          { domain },
        );
      }
      finalPrice = score.suggestedListPrice;
      logger.info(
        { domain, suggestedPrice: finalPrice },
        'ListingManager: using scoring engine price',
      );
    }

    const newListing: NewListing = {
      domain,
      marketplace,
      priceEur: finalPrice,
      listingUrl: null,
      status: 'draft',
      listedAt: null,
      expiresAt: null,
      notes: options?.notes ?? null,
    };

    const { id } = await this.#repo.insert(newListing);
    const listing = await this.#repo.findById(id);
    if (!listing) throw new Error(`Failed to create listing for ${domain}`);

    logger.info({ domain, marketplace, price: finalPrice }, 'ListingManager: listing created');
    return listing;
  }

  async updateListing(id: number, update: ListingUpdate): Promise<Listing> {
    const listing = await this.#repo.findById(id);
    if (!listing) throw new Error(`Listing ${id} not found`);

    // Gate-bypass guard (Principle 6, ADR-0006): 'listed', 'sold' and
    // 'offer_received' are reachable only through listOnMarketplace /
    // recordOffer / respondToOffer, which enforce the trademark gate and
    // offer ownership. A PATCH must never manufacture them.
    if (
      update.status !== undefined &&
      (update.status === 'listed' || update.status === 'sold' || update.status === 'offer_received')
    ) {
      throw new Error(
        `Refusing status transition to '${update.status}': publish via listOnMarketplace, offers via recordOffer/respondToOffer`,
      );
    }

    await this.#repo.update(id, update);

    if (listing.status !== 'draft' && this.#provider.isAvailable) {
      try {
        await this.#provider.updateListing(listing.externalId ?? String(id), update);
      } catch (err) {
        logger.error({ err, listingId: id }, 'ListingManager: failed to update remote listing');
      }
    }

    const updated = await this.#repo.findById(id);
    if (!updated) throw new Error(`Listing ${id} not found after update`);
    return updated;
  }

  async deleteListing(id: number): Promise<void> {
    const listing = await this.#repo.findById(id);
    if (!listing) return;

    if (listing.status === 'listed' && this.#provider.isAvailable) {
      try {
        await this.#provider.cancelListing(listing.externalId ?? String(id));
      } catch (err) {
        logger.error({ err, listingId: id }, 'ListingManager: failed to cancel remote listing');
      }
    }

    await this.#repo.delete(id);
    logger.info({ listingId: id, domain: listing.domain }, 'ListingManager: listing deleted');
  }

  async listOnMarketplace(id: number): Promise<Listing> {
    const listing = await this.#repo.findById(id);
    if (!listing) throw new Error(`Listing ${id} not found`);

    if (listing.status !== 'draft') {
      logger.warn(
        { listingId: id, status: listing.status },
        'ListingManager: listing already published',
      );
      return listing;
    }

    // Re-check at publish time: a match may have appeared after the draft
    // was created, and pre-gate drafts bypassed listDomain entirely.
    // Publishing is the legal-exposure point, so Unverified blocks here.
    const gate = await this.#trademarkGate.check(listing.domain);
    if (!isTrademarkClear(gate)) {
      throw new TrademarkGateError(
        `Refusing to publish ${listing.domain}: trademark verdict is ${gate.partial === true ? 'partial' : gate.verdict}`,
      );
    }

    // Single active provider (ADR-0070): a draft labelled for another
    // marketplace must fail loudly, never publish silently elsewhere.
    // The manual provider is local-only tracking, so any label is fine.
    if (this.#provider.name !== 'manual' && listing.marketplace !== this.#provider.name) {
      throw new DominusError(
        `Refusing to publish ${listing.domain}: listing targets '${listing.marketplace}' but the active provider is '${this.#provider.name}'`,
        'LISTING_MARKETPLACE_MISMATCH',
        { marketplace: listing.marketplace, provider: this.#provider.name },
      );
    }

    // Local-only path: the manual provider has no remote API (its
    // createListing would re-INSERT the same domain and hit the
    // UNIQUE(tenant_id, domain, marketplace) constraint), and an unavailable remote
    // provider degrades to local tracking by design.
    if (this.#provider.name === 'manual' || !this.#provider.isAvailable) {
      logger.info({ listingId: id }, 'ListingManager: marking as listed (manual mode)');
      await this.#repo.update(id, { status: 'listed' });
      const updated = await this.#repo.findById(id);
      if (!updated) throw new Error(`Listing ${id} not found after publish`);
      return updated;
    }

    try {
      const remoteListing = await this.#provider.createListing({
        domain: listing.domain,
        marketplace: listing.marketplace,
        priceEur: listing.priceEur,
        listingUrl: null,
        status: 'listed',
        listedAt: null,
        expiresAt: null,
        notes: null,
      });

      const updateFields: ListingUpdate = { status: 'listed' };
      if (remoteListing.listingUrl !== null) {
        updateFields.listingUrl = remoteListing.listingUrl;
      }
      // Persist the remote id separately from the local primary key so
      // later update/cancel calls address the remote listing, not a
      // parseInt() collision in the local id space.
      updateFields.externalId = remoteListing.externalId ?? String(remoteListing.id);
      await this.#repo.update(id, updateFields);

      logger.info(
        { listingId: id, domain: listing.domain },
        'ListingManager: listed on marketplace',
      );
    } catch (err) {
      logger.error({ err, listingId: id }, 'ListingManager: failed to list on marketplace');
      await this.#repo.update(id, { status: 'pending' });
    }

    const updated = await this.#repo.findById(id);
    if (!updated) throw new Error(`Listing ${id} not found after publish`);
    return updated;
  }

  async syncAll(): Promise<{ listings: Listing[]; offers: ListingOffer[]; errors: string[] }> {
    if (!this.#provider.isAvailable) {
      const listings = await this.#repo.findAll();
      return { listings, offers: [], errors: [] };
    }

    const result = await this.#provider.sync();
    const allOffers: ListingOffer[] = [];
    const allErrors: string[] = [...result.errors];

    // Remote numeric ids live in the provider's id space, not ours:
    // resolve every remote listing to its local row first, then link
    // offers through the local id. Never persist parseInt(remoteId).
    const remoteExternalId = (remote: { externalId?: string | null; id: number }): string =>
      remote.externalId ?? String(remote.id);
    const localByExternal = new Map<string, Listing>();

    for (const remote of result.listings) {
      const externalId = remoteExternalId(remote);
      const local =
        (await this.#repo.findByMarketplaceAndExternalId(remote.marketplace, externalId)) ??
        (await this.#repo.findByDomainAndMarketplace(remote.domain, remote.marketplace));

      // Trademark gate applies to the local mirror too: a Blocked domain
      // must never be shown as listed/sold, even if the marketplace did.
      const gate = await this.#trademarkGate.check(remote.domain);
      if (gate.verdict === GateVerdict.Blocked) {
        allErrors.push(`${remote.domain}: trademark ${gate.verdict} — not mirrored as listed`);
        if (local && (local.status === 'listed' || local.status === 'offer_received')) {
          await this.#repo.update(local.id, { status: 'unlisted' });
        }
        continue;
      }

      if (local) {
        localByExternal.set(externalId, local);
        const patch: ListingUpdate = {};
        if (local.externalId !== externalId) patch.externalId = externalId;
        if (local.status !== remote.status) patch.status = remote.status;
        if (local.priceEur !== remote.priceEur) patch.priceEur = remote.priceEur;
        if (Object.keys(patch).length > 0) await this.#repo.update(local.id, patch);
      } else {
        const { id } = await this.#repo.insert({
          domain: remote.domain,
          marketplace: remote.marketplace,
          externalId,
          priceEur: remote.priceEur,
          status: remote.status,
          listingUrl: remote.listingUrl,
          listedAt: remote.listedAt,
          expiresAt: remote.expiresAt,
          notes: null,
        });
        const inserted = await this.#repo.findById(id);
        if (inserted) localByExternal.set(externalId, inserted);
      }
    }

    const remoteById = new Map(result.listings.map((r) => [r.id, r] as const));
    for (const remoteOffer of result.offers) {
      const remoteListing = remoteById.get(remoteOffer.listingId);
      const local = remoteListing
        ? localByExternal.get(remoteExternalId(remoteListing))
        : undefined;
      if (!local) {
        allErrors.push(`orphan offer ${remoteOffer.id}: unknown remote listing — skipped`);
        continue;
      }
      const existing = await this.#repo.findPendingOffer(local.id);
      if (!existing || existing.amountEur !== remoteOffer.amountEur) {
        const { id } = await this.#repo.insertOffer({
          listingId: local.id,
          amountEur: remoteOffer.amountEur,
          buyer: remoteOffer.buyer,
          notes: null,
        });
        remoteOffer.id = id;
        remoteOffer.listingId = local.id;

        if (remoteOffer.status === 'pending') {
          await this.#repo.update(local.id, { status: 'offer_received' });
        }
      }
      allOffers.push(remoteOffer);
    }

    const localListings = await this.#repo.findAll();

    logger.info(
      { listings: localListings.length, offers: allOffers.length, errors: allErrors.length },
      'ListingManager: sync complete',
    );

    return { listings: localListings, offers: allOffers, errors: allErrors };
  }

  async recordOffer(
    listingId: number,
    amountEur: number,
    buyer: string,
    notes?: string,
  ): Promise<ListingOffer> {
    const listing = await this.#repo.findById(listingId);
    if (!listing) throw new Error(`Listing ${listingId} not found`);
    if (!Number.isFinite(amountEur) || amountEur <= 0) {
      throw new Error(`Invalid offer amount: ${amountEur}`);
    }

    const { id } = await this.#repo.insertOffer({
      listingId,
      amountEur,
      buyer,
      notes: notes ?? null,
    });
    await this.#repo.update(listingId, { status: 'offer_received' });

    const offer: ListingOffer = {
      id,
      listingId,
      amountEur,
      buyer,
      status: 'pending',
      receivedAt: new Date().toISOString(),
      respondedAt: null,
      notes: notes ?? null,
    };

    // Tenant offer rules (ADR-0083, M4): conservative by default — with
    // no configured rule the offer stays pending for a human, exactly as
    // before. A rule never overrides an accepted/declined listing state
    // that a human already set.
    const answered = await this.#applyOfferRules(listing, offer);
    if (answered !== null) return answered;

    logger.info({ listingId, amountEur, buyer }, 'ListingManager: offer recorded');
    return offer;
  }

  /**
   * Apply the tenant's offer rules to a freshly recorded offer.
   * Returns the answered offer (declined/countered) or null when the
   * offer stays pending for a human decision.
   */
  async #applyOfferRules(listing: Listing, offer: ListingOffer): Promise<ListingOffer | null> {
    if (this.#listingSettingsRepo === undefined) return null;
    if (listing.status === 'sold') return null;

    const settings = await this.#listingSettingsRepo.get();
    const outcome = evaluateOfferRules(settings, offer.amountEur);

    if (outcome.action === 'declined') {
      await this.#repo.updateOfferStatus(offer.id, 'declined', `Auto-declined: ${outcome.reason}`);
      // The domain is still for sale: the listing goes back to listed.
      await this.#repo.update(offer.listingId, { status: 'listed' });
      const answered: ListingOffer = {
        ...offer,
        status: 'declined',
        respondedAt: new Date().toISOString(),
        notes: `Auto-declined: ${outcome.reason}`,
      };
      logger.info(
        { listingId: offer.listingId, offerId: offer.id, amountEur: offer.amountEur },
        'ListingManager: offer auto-declined by tenant rule',
      );
      return answered;
    }

    if (outcome.action === 'countered') {
      await this.#repo.updateOfferStatus(
        offer.id,
        'countered',
        `Auto-countered at €${outcome.counterEur.toFixed(0)}: ${outcome.reason}`,
      );
      await this.#repo.update(offer.listingId, { status: 'listed' });
      const answered: ListingOffer = {
        ...offer,
        status: 'countered',
        respondedAt: new Date().toISOString(),
        notes: `Auto-countered at €${outcome.counterEur.toFixed(0)}: ${outcome.reason}`,
      };
      logger.info(
        { listingId: offer.listingId, offerId: offer.id, counterEur: outcome.counterEur },
        'ListingManager: offer auto-countered by tenant rule',
      );
      return answered;
    }

    return null;
  }

  async respondToOffer(
    offerId: number,
    listingId: number,
    status: 'accepted' | 'declined',
  ): Promise<void> {
    const offers = await this.#repo.findOffersByListingId(listingId);
    const offer = offers.find((o) => o.id === offerId);
    if (!offer) throw new Error(`Offer ${offerId} not found for listing ${listingId}`);
    if (offer.status !== 'pending') {
      throw new Error(`Offer ${offerId} is not pending (status: ${offer.status})`);
    }
    await this.#repo.updateOfferStatus(offerId, status);
    if (status === 'accepted') {
      await this.#repo.update(listingId, { status: 'sold' });
    }
    logger.info({ offerId, listingId, status }, 'ListingManager: offer response recorded');
  }

  /**
   * Complete a sale: transition the listing to `sold` and the offer to
   * `accepted`, then record a `sold` outcome with the full financials so the
   * P&L report realises the capital (ADR-0089). The sale is only allowed on a
   * pending offer belonging to a listing that has been published (`listed`)
   * or has an offer pending (`offer_received`) and is not already sold.
   */
  async sellDomain(
    listingId: number,
    offerId: number,
    sale: SaleOutcome,
  ): Promise<{ listing: Listing; offer: ListingOffer; outcomeId: number }> {
    const listing = await this.#repo.findById(listingId);
    if (!listing) throw new Error(`Listing ${listingId} not found`);
    if (listing.status === 'sold') {
      throw new Error(`Listing ${listingId} is already sold`);
    }

    const offers = await this.#repo.findOffersByListingId(listingId);
    const offer = offers.find((o) => o.id === offerId);
    if (!offer) throw new Error(`Offer ${offerId} not found for listing ${listingId}`);
    if (offer.status !== 'pending') {
      throw new Error(`Offer ${offerId} is not pending (status: ${offer.status})`);
    }
    if (!Number.isFinite(sale.salePriceEur) || sale.salePriceEur <= 0) {
      throw new Error(`Invalid sale price: ${sale.salePriceEur}`);
    }

    await this.#repo.update(listingId, { status: 'sold' });
    await this.#repo.updateOfferStatus(
      offerId,
      'accepted',
      `Accepted sale at €${sale.salePriceEur.toFixed(0)}${sale.notes ? ` — ${sale.notes}` : ''}`,
    );

    const acquiredAt = new Date(listing.createdAt).getTime();
    const daysListed = Math.max(1, Math.round((Date.now() - acquiredAt) / (1000 * 60 * 60 * 24)));

    let acquisitionCostEur: number | undefined;
    let totalRenewalCostEur: number | undefined;
    if (this.#portfolioRepo) {
      const entry = await this.#portfolioRepo.findByDomain(listing.domain);
      if (entry) {
        acquisitionCostEur = entry.acquisitionCost;
        totalRenewalCostEur = (await loadRenewalToEur([entry], this.fx))(entry)?.eur;
      }
    }

    let outcomeId: number | undefined;
    if (this.#outcomeRepo) {
      const outcome = await this.#outcomeRepo.insert({
        domain: listing.domain,
        type: 'sold',
        occurredAt: new Date().toISOString(),
        salePriceEur: sale.salePriceEur,
        listingPriceEur: listing.priceEur ?? undefined,
        daysListed,
        venue: sale.venue ?? undefined,
        commissionPct: sale.commissionPct ?? undefined,
        acquisitionCostEur,
        totalRenewalCostEur,
        notes: sale.notes ?? undefined,
      });
      outcomeId = outcome.id;
    }

    logger.info(
      {
        listingId,
        offerId,
        domain: listing.domain,
        salePriceEur: sale.salePriceEur,
        commissionPct: sale.commissionPct,
        daysListed,
      },
      'ListingManager: sale completed',
    );

    return {
      listing: { ...listing, status: 'sold' },
      offer: { ...offer, status: 'accepted' },
      outcomeId: outcomeId ?? -1,
    };
  }

  /**
   * Public buyer-facing offer intake: record a pending offer on the listing
   * found by `domain`, executed under the listing's own tenant so the offer
   * is visible to the domain's owner (ADR-0089). Rate-limited per domain by
   * the public router.
   */
  async recordPublicOffer(
    domain: string,
    amountEur: number,
    buyer: string,
    notes: string | null,
  ): Promise<ListingOffer> {
    if (!Number.isFinite(amountEur) || amountEur <= 0) {
      throw new Error(`Invalid offer amount: ${amountEur}`);
    }
    if (!buyer || typeof buyer !== 'string') {
      throw new Error('buyer is required');
    }

    const listings = await this.#repo.findByDomain(domain);
    const listing = listings.find((l) => l.status !== 'sold');
    if (!listing) {
      throw new Error(`No active listing found for ${domain}`);
    }

    return this.recordOffer(listing.id, amountEur, buyer, notes ?? undefined);
  }

  /** Resolve the tenant id that owns a listing for `domain` (public-intake routing). */
  async getTenantForDomain(domain: string): Promise<string | null> {
    return this.#repo.getTenantForDomain(domain);
  }

  async getListings(filter?: ListingsFilter): Promise<Listing[]> {
    return await this.#repo.findAll(filter);
  }

  async getListing(id: number): Promise<Listing | undefined> {
    return await this.#repo.findById(id);
  }

  async getOffers(listingId: number): Promise<ListingOffer[]> {
    return await this.#repo.findOffersByListingId(listingId);
  }
}
