// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi } from 'vitest';
import Database from 'better-sqlite3';
import { SqliteProvider } from '../../db/provider/sqlite-adapter.js';
import { ListingRepository } from '../../db/repositories/listing-repository.js';
import { ManualListingProvider } from '../../providers/listing/manual-listing-provider.js';
import { ListingManager } from '../listing-manager.js';
import type { ListingProvider } from '../../providers/listing/listing-provider.js';
import type { ScoringEngine } from '../../scoring/scoring-engine.js';
import { GateVerdict, type TrademarkGate } from '../../trademark/trademark-gate.js';
import { TrademarkGateError } from '../../types/errors.js';

function createTestDb(): { db: Database.Database; dbProvider: SqliteProvider } {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE IF NOT EXISTS listings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      domain TEXT NOT NULL,
      marketplace TEXT NOT NULL,
      external_id TEXT,
      listing_url TEXT,
      price_eur REAL NOT NULL,
      list_price_eur REAL,
      status TEXT NOT NULL DEFAULT 'draft',
      tenant_id TEXT NOT NULL DEFAULT 'default',
      scoring_snapshot_json TEXT,
      listed_at TEXT,
      expires_at TEXT,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_listings_domain_marketplace ON listings(domain, marketplace);
    CREATE TABLE IF NOT EXISTS listing_offers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
      amount_eur REAL NOT NULL,
      buyer TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      received_at TEXT NOT NULL DEFAULT (datetime('now')),
      responded_at TEXT,
      notes TEXT,
      tenant_id TEXT NOT NULL DEFAULT 'default',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  const dbProvider = new SqliteProvider(db);
  return { db, dbProvider };
}

function createMockEngine(): ScoringEngine {
  return {
    score: vi.fn().mockResolvedValue({
      domain: 'example.com',
      expectedValue: 800,
      confidence: 0.65,
      suggestedBuyMax: 350,
      suggestedListPrice: 2000,
      valueRange: { basis: 'comps', compsCount: 5, lowEur: 500, likelyEur: 800, highEur: 2000 },
      weightedScore: 0.72,
      breakdown: {} as never,
      recommended: true,
      scoredAt: new Date().toISOString(),
      signalStatus: [],
      effectiveWeights: { intrinsic: 0.3, commercial: 0.3, market: 0.2, expiry: 0.2 },
      effectiveRecommendThreshold: 0.4,
      effectiveConfidenceThreshold: 0.3,
      bidRange: { conservative: 200, aggressive: 350 },
    }),
    updateWeights: vi.fn(),
    updateTldBonuses: vi.fn(),
    get currentWeights() {
      return { intrinsic: 0.3, commercial: 0.3, market: 0.2, expiry: 0.2 };
    },
  } as unknown as ScoringEngine;
}

function createMockGate(): TrademarkGate {
  return {
    check: vi.fn().mockResolvedValue({
      domain: 'example.com',
      verdict: GateVerdict.Clear,
      verifiedSources: ['USPTO', 'EUIPO'],
    }),
  } as unknown as TrademarkGate;
}

function createBlockedGate(): TrademarkGate {
  return {
    check: vi.fn().mockResolvedValue({
      domain: 'apple.com',
      verdict: GateVerdict.Blocked,
      verifiedSources: [],
      matchedMark: 'APPLE',
      matchedOwner: 'Apple Inc.',
      matchSource: 'USPTO',
    }),
  } as unknown as TrademarkGate;
}

function createUnverifiedGate(): TrademarkGate {
  return {
    check: vi.fn().mockResolvedValue({
      domain: 'example.com',
      verdict: GateVerdict.Unverified,
      verifiedSources: [],
    }),
  } as unknown as TrademarkGate;
}

describe('ListingManager', () => {
  it('creates a listing for a domain', async () => {
    const { dbProvider } = createTestDb();
    const repo = new ListingRepository(dbProvider);
    const provider: ListingProvider = new ManualListingProvider(repo);
    const engine = createMockEngine();
    const gate = createMockGate();

    const manager = new ListingManager(provider, repo, engine, gate);
    const listing = await manager.listDomain('example.com', 'manual', 1500);

    expect(listing.domain).toBe('example.com');
    expect(listing.marketplace).toBe('manual');
    expect(listing.priceEur).toBe(1500);
    expect(listing.status).toBe('draft');
    expect(listing.id).toBeGreaterThan(0);
  });

  it('creates a listing with auto-priced from scoring engine', async () => {
    const { dbProvider } = createTestDb();
    const repo = new ListingRepository(dbProvider);
    const provider: ListingProvider = new ManualListingProvider(repo);
    const engine = createMockEngine();
    const gate = createMockGate();

    const manager = new ListingManager(provider, repo, engine, gate);
    const listing = await manager.listDomain('example.com', 'dan');

    expect(listing.priceEur).toBe(2000);
    expect(engine.score).toHaveBeenCalledWith({ domain: 'example.com', isCloseout: false });
  });

  it('returns existing listing when re-listing same domain+marketplace', async () => {
    const { dbProvider } = createTestDb();
    const repo = new ListingRepository(dbProvider);
    const provider: ListingProvider = new ManualListingProvider(repo);
    const engine = createMockEngine();
    const gate = createMockGate();

    const manager = new ListingManager(provider, repo, engine, gate);
    const first = await manager.listDomain('example.com', 'manual', 1000);
    const second = await manager.listDomain('example.com', 'manual', 2000);

    expect(second.id).toBe(first.id);
    expect(second.priceEur).toBe(1000);
  });

  it('updates a listing price and status', async () => {
    const { dbProvider } = createTestDb();
    const repo = new ListingRepository(dbProvider);
    const provider: ListingProvider = new ManualListingProvider(repo);
    const engine = createMockEngine();
    const gate = createMockGate();

    const manager = new ListingManager(provider, repo, engine, gate);
    const listing = await manager.listDomain('example.com', 'manual', 1000);

    const updated = await manager.updateListing(listing.id, { priceEur: 1200, status: 'paused' });
    expect(updated.priceEur).toBe(1200);
    expect(updated.status).toBe('paused');
  });

  it('deletes a listing', async () => {
    const { dbProvider } = createTestDb();
    const repo = new ListingRepository(dbProvider);
    const provider: ListingProvider = new ManualListingProvider(repo);
    const engine = createMockEngine();
    const gate = createMockGate();

    const manager = new ListingManager(provider, repo, engine, gate);
    const listing = await manager.listDomain('example.com', 'manual', 1000);

    await manager.deleteListing(listing.id);
    expect(await manager.getListing(listing.id)).toBeUndefined();
  });

  it('records an offer and updates listing status', async () => {
    const { dbProvider } = createTestDb();
    const repo = new ListingRepository(dbProvider);
    const provider: ListingProvider = new ManualListingProvider(repo);
    const engine = createMockEngine();
    const gate = createMockGate();

    const manager = new ListingManager(provider, repo, engine, gate);
    const listing = await manager.listDomain('example.com', 'manual', 1000);

    const offer = await manager.recordOffer(listing.id, 800, 'Buyer123');
    expect(offer.amountEur).toBe(800);
    expect(offer.buyer).toBe('Buyer123');
    expect(offer.status).toBe('pending');

    const updatedListing = await manager.getListing(listing.id);
    expect(updatedListing?.status).toBe('offer_received');
  });

  it('accepts an offer and marks listing as sold', async () => {
    const { dbProvider } = createTestDb();
    const repo = new ListingRepository(dbProvider);
    const provider: ListingProvider = new ManualListingProvider(repo);
    const engine = createMockEngine();
    const gate = createMockGate();

    const manager = new ListingManager(provider, repo, engine, gate);
    const listing = await manager.listDomain('example.com', 'manual', 1000);
    const offer = await manager.recordOffer(listing.id, 800, 'Buyer123');

    await manager.respondToOffer(offer.id, listing.id, 'accepted');
    const updatedListing = await manager.getListing(listing.id);
    expect(updatedListing?.status).toBe('sold');

    const offers = await manager.getOffers(listing.id);
    expect(offers[0]?.status).toBe('accepted');
  });

  it('declines an offer', async () => {
    const { dbProvider } = createTestDb();
    const repo = new ListingRepository(dbProvider);
    const provider: ListingProvider = new ManualListingProvider(repo);
    const engine = createMockEngine();
    const gate = createMockGate();

    const manager = new ListingManager(provider, repo, engine, gate);
    const listing = await manager.listDomain('example.com', 'manual', 1000);
    const offer = await manager.recordOffer(listing.id, 500, 'Lowballer');

    await manager.respondToOffer(offer.id, listing.id, 'declined');
    const offers = await manager.getOffers(listing.id);
    expect(offers[0]?.status).toBe('declined');
    expect((await manager.getListing(listing.id))?.status).toBe('offer_received');
  });

  it('lists all listings with optional filter', async () => {
    const { dbProvider } = createTestDb();
    const repo = new ListingRepository(dbProvider);
    const provider: ListingProvider = new ManualListingProvider(repo);
    const engine = createMockEngine();
    const gate = createMockGate();

    const manager = new ListingManager(provider, repo, engine, gate);
    await manager.listDomain('alpha.com', 'manual', 500);
    await manager.listDomain('beta.com', 'dan', 1000);

    const all = await manager.getListings();
    expect(all.length).toBe(2);

    const dan = await manager.getListings({ marketplace: 'dan' });
    expect(dan.length).toBe(1);
  });

  it('refuses to create a listing for a trademark-blocked domain', async () => {
    const { dbProvider } = createTestDb();
    const repo = new ListingRepository(dbProvider);
    const provider: ListingProvider = new ManualListingProvider(repo);

    const manager = new ListingManager(provider, repo, createMockEngine(), createBlockedGate());
    await expect(manager.listDomain('apple.com', 'manual', 1000)).rejects.toThrow(
      TrademarkGateError,
    );
    expect(await manager.getListings()).toHaveLength(0);
  });

  it('creates a draft but refuses publish when trademark is unverified', async () => {
    const { dbProvider } = createTestDb();
    const repo = new ListingRepository(dbProvider);
    const provider: ListingProvider = new ManualListingProvider(repo);

    const manager = new ListingManager(provider, repo, createMockEngine(), createUnverifiedGate());
    const listing = await manager.listDomain('example.com', 'manual', 1000);
    expect(listing.status).toBe('draft');

    await expect(manager.listOnMarketplace(listing.id)).rejects.toThrow(TrademarkGateError);
    expect((await manager.getListing(listing.id))?.status).toBe('draft');
  });

  it('refuses publish when a match appears after draft creation', async () => {
    const { dbProvider } = createTestDb();
    const repo = new ListingRepository(dbProvider);
    const provider: ListingProvider = new ManualListingProvider(repo);

    const manager = new ListingManager(provider, repo, createMockEngine(), createMockGate());
    const listing = await manager.listDomain('example.com', 'manual', 1000);

    const blockedManager = new ListingManager(
      provider,
      repo,
      createMockEngine(),
      createBlockedGate(),
    );
    await expect(blockedManager.listOnMarketplace(listing.id)).rejects.toThrow(TrademarkGateError);
  });

  it('publishes a manual draft via local update without a second insert', async () => {
    const { dbProvider } = createTestDb();
    const repo = new ListingRepository(dbProvider);
    const provider: ListingProvider = new ManualListingProvider(repo);

    const manager = new ListingManager(provider, repo, createMockEngine(), createMockGate());
    const listing = await manager.listDomain('example.com', 'manual', 1000);

    const published = await manager.listOnMarketplace(listing.id);
    expect(published.status).toBe('listed');
    expect(await manager.getListings()).toHaveLength(1);
  });

  it('refuses publish when the draft targets another active provider', async () => {
    const { dbProvider } = createTestDb();
    const repo = new ListingRepository(dbProvider);
    const remote: ListingProvider = {
      name: 'sedo',
      isAvailable: true,
      createListing: vi.fn(),
      updateListing: vi.fn(),
      cancelListing: vi.fn(),
      getListing: vi.fn(),
      getListings: vi.fn(),
      getOffers: vi.fn(),
      sync: vi.fn(),
    };

    const manager = new ListingManager(remote, repo, createMockEngine(), createMockGate());
    const listing = await manager.listDomain('example.com', 'dan', 1000);

    await expect(manager.listOnMarketplace(listing.id)).rejects.toMatchObject({
      code: 'LISTING_MARKETPLACE_MISMATCH',
    });
    expect(remote.createListing).not.toHaveBeenCalled();
  });

  it.each([0, -50, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects invalid offer amount %s',
    async (amount) => {
      const { dbProvider } = createTestDb();
      const repo = new ListingRepository(dbProvider);
      const provider: ListingProvider = new ManualListingProvider(repo);

      const manager = new ListingManager(provider, repo, createMockEngine(), createMockGate());
      const listing = await manager.listDomain('example.com', 'manual', 1000);

      await expect(manager.recordOffer(listing.id, amount, 'Buyer')).rejects.toThrow(
        'Invalid offer amount',
      );
    },
  );
});
