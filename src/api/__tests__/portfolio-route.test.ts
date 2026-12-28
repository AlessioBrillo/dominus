// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, beforeEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import Database from 'better-sqlite3';
import { runMigrations } from '../../db/migrator.js';
import { SqliteProvider } from '../../db/provider/sqlite-adapter.js';
import { PortfolioRepository } from '../../db/repositories/portfolio-repository.js';
import { OutcomeRepository } from '../../db/repositories/outcome-repository.js';
import { UsageRepository } from '../../db/repositories/usage-repository.js';
import { SubscriptionRepository } from '../../db/repositories/subscription-repository.js';
import { UsageMeterService } from '../../services/usage-meter-service.js';
import { PipelineUsageEnforcer } from '../../services/pipeline-usage-enforcer.js';
import { GateVerdict } from '../../trademark/trademark-gate.js';
import {
  makeFakeRescoreDeps,
  makeServiceFromFakes,
} from '../../portfolio/__tests__/rescore-test-helpers.js';
import { Verdict } from '../../types/portfolio.js';
import { PortfolioManager } from '../../portfolio/portfolio-manager.js';
import { RenewalSavingsService } from '../../services/renewal-savings-service.js';
import { createPortfolioRouter } from '../routes/portfolio.js';
import { errorHandler } from '../middleware/error-handler.js';
import type { EventRepository } from '../../db/repositories/event-repository.js';

function openTestDb(): SqliteProvider {
  const provider = new SqliteProvider(new Database(':memory:'));
  provider.rawDb.pragma('journal_mode = WAL');
  provider.rawDb.pragma('foreign_keys = ON');
  runMigrations(provider.rawDb);
  return provider;
}

function buildApp(
  provider: SqliteProvider,
  eventRepo?: EventRepository,
): {
  app: express.Express;
  outcomeRepo: OutcomeRepository;
  manager: PortfolioManager;
} {
  const outcomeRepo = new OutcomeRepository(provider);
  const manager = new PortfolioManager(new PortfolioRepository(provider), 25, 60);
  const deps = makeFakeRescoreDeps(provider);
  const { service } = makeServiceFromFakes(deps);
  manager.setRescoreService(service);

  const app = express();
  app.use(express.json());
  app.use('/api/v1/portfolio', createPortfolioRouter(manager, outcomeRepo, undefined, eventRepo));
  app.use(errorHandler);
  return { app, outcomeRepo, manager };
}

describe('Portfolio API', () => {
  let provider: SqliteProvider;

  beforeEach(() => {
    provider = openTestDb();
  });

  describe('GET /api/v1/portfolio', () => {
    it('returns an empty array on a fresh database', async () => {
      const { app } = buildApp(provider);
      const res = await request(app).get('/api/v1/portfolio');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ portfolio: [] });
    });
  });

  describe('POST /api/v1/portfolio/import', () => {
    it('imports registrar renewal dates and records the activation milestone', async () => {
      const recordOnce = vi.fn().mockResolvedValue(true);
      const eventRepo = { recordOnce } as unknown as EventRepository;
      const { app } = buildApp(provider, eventRepo);
      const res = await request(app)
        .post('/api/v1/portfolio/import')
        .send({
          domains: [
            { domain: 'alpha.com', renewalDate: '2027-04-12', renewalCost: 10 },
            { domain: 'beta.io', renewalDate: '2027-09-01', renewalCost: 42 },
          ],
        });

      expect(res.status).toBe(201);
      expect(res.body.imported).toBe(2);
      expect(res.body.errors).toEqual([]);
      expect(recordOnce).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'portfolio_import' }),
      );
      const listed = await request(app).get('/api/v1/portfolio');
      expect(listed.body.portfolio).toHaveLength(2);
      expect(JSON.stringify(listed.body.portfolio)).toContain('2027-04-12');
    });

    it('updates the renewal when the same list is imported again', async () => {
      const { app } = buildApp(provider);
      const send = (renewalDate: string): request.Test =>
        request(app)
          .post('/api/v1/portfolio/import')
          .send({ domains: [{ domain: 'alpha.com', renewalDate, renewalCost: 10 }] });
      await send('2027-04-12');
      const again = await send('2028-04-12');
      expect(again.body).toMatchObject({ imported: 0, updated: 1, errors: [] });
    });

    it('says how many domains fit when the list is too long', async () => {
      const { app } = buildApp(provider);
      const domains = Array.from({ length: 2501 }, () => ({
        domain: 'a.com',
        renewalDate: '2027-04-12',
        renewalCost: 1,
      }));
      const res = await request(express().use(express.json({ limit: '2mb' }), app))
        .post('/api/v1/portfolio/import')
        .send({ domains });
      expect(res.status).toBe(400);
      expect(res.body.error.message).toContain('at most 2500 domains');
    });

    it('answers 409 to a renewal the registry does not show, and archives a lapsed one', async () => {
      const { app } = buildApp(provider);
      await request(app)
        .post('/api/v1/portfolio/import')
        .send({ domains: [{ domain: 'alpha.com', renewalDate: '2025-04-12', renewalCost: 10 }] });
      const answer = (renewed: boolean): request.Test =>
        request(app).post('/api/v1/portfolio/alpha.com/renewal').send({ renewed });
      expect((await answer(true)).status).toBe(409);
      expect((await answer(false)).status).toBe(200);
      const listed = await request(app).get('/api/v1/portfolio');
      expect(listed.body.portfolio[0].entry.closedAs).toBe('expired');
    });

    it('refuses an impossible renewal date instead of creating a guessed entry', async () => {
      const { app } = buildApp(provider);
      const res = await request(app)
        .post('/api/v1/portfolio/import')
        .send({
          domains: [{ domain: 'alpha.com', renewalDate: '2027-02-31', renewalCost: 10 }],
        });

      expect(res.status).toBe(400);
      const listed = await request(app).get('/api/v1/portfolio');
      expect(listed.body.portfolio).toEqual([]);
    });
  });

  describe('POST /api/v1/portfolio/import/preview', () => {
    it('normalises a registrar export without writing anything', async () => {
      const { app } = buildApp(provider);
      const res = await request(app).post('/api/v1/portfolio/import/preview').send({
        csv: 'Domain Name,Expires\nalpha.com,12-Apr-2027',
        registrar: 'namecheap',
        defaultRenewalCost: 10,
      });

      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
      expect(res.body.rows).toEqual([
        {
          domain: 'alpha.com',
          renewalDate: '2027-04-12',
          renewalCost: 10,
          renewalCurrency: 'EUR',
          registrar: 'namecheap',
          costIsDefault: true,
        },
      ]);
      expect(res.body.comparison).toMatchObject({ added: 1, changed: [], missing: [] });
      const listed = await request(app).get('/api/v1/portfolio');
      expect(listed.body.portfolio).toEqual([]);
    });

    it('reports a bad date in the preview instead of importing it', async () => {
      const { app } = buildApp(provider);
      const res = await request(app).post('/api/v1/portfolio/import/preview').send({
        csv: 'alpha.com,2027-02-31',
        registrar: 'canonical',
        defaultRenewalCost: 10,
      });

      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(false);
      expect(res.body.error).toContain('renewal date');
    });
  });

  describe('POST /api/v1/portfolio', () => {
    it('creates a portfolio entry', async () => {
      const { app } = buildApp(provider);
      const res = await request(app).post('/api/v1/portfolio').send({
        domain: 'alpha.com',
        tld: '.com',
        acquiredAt: '2025-01-01T00:00:00.000Z',
        renewalDate: '2026-01-01T00:00:00.000Z',
        acquisitionCost: 12,
        renewalCost: 12,
        registrar: 'namecheap',
      });
      expect(res.status).toBe(201);
      expect(res.body.entry.domain).toBe('alpha.com');
    });

    it('returns structured 429 when the domains_tracked allowance is exhausted', async () => {
      const usageRepo = new UsageRepository(provider);
      const subRepo = new SubscriptionRepository(provider);
      await subRepo.ensureDefault('default');
      // domains_tracked is a stock: the free plan allows 15 live domains.
      const usageService = new UsageMeterService(usageRepo, subRepo, {
        trackedCounter: (): Promise<number> => Promise.resolve(15),
      });

      const enforcer = new PipelineUsageEnforcer(usageService, true);
      const manager = new PortfolioManager(new PortfolioRepository(provider), 50, 60, {}, enforcer);
      const deps = makeFakeRescoreDeps(provider);
      manager.setRescoreService(makeServiceFromFakes(deps).service);

      const app = express();
      app.use(express.json());
      app.use('/api/v1/portfolio', createPortfolioRouter(manager, new OutcomeRepository(provider)));
      app.use(errorHandler);

      const res = await request(app).post('/api/v1/portfolio').send({
        domain: 'alpha.com',
        tld: '.com',
        acquiredAt: '2025-01-01T00:00:00.000Z',
        renewalDate: '2026-01-01T00:00:00.000Z',
        acquisitionCost: 12,
        renewalCost: 12,
        registrar: 'namecheap',
      });
      expect(res.status).toBe(429);
      expect(res.body.error.code).toBe('USAGE_LIMIT_EXCEEDED');
      expect(res.body.usage.feature).toBe('domains_tracked');
      expect(res.body.usage.limitValue).toBe(15);
    });
  });

  describe('POST /api/v1/portfolio/verdicts', () => {
    it('refreshes verdicts on a non-empty portfolio', async () => {
      const { app, manager } = buildApp(provider);
      await manager.add({
        domain: 'alpha.com',
        tld: '.com',
        acquiredAt: '2025-01-01T00:00:00.000Z',
        renewalDate: '2026-12-31T00:00:00.000Z',
        acquisitionCost: 12,
        renewalCost: 12,
        registrar: 'namecheap',
      });

      const res = await request(app).post('/api/v1/portfolio/verdicts');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true });
    });

    it('returns ok on an empty portfolio', async () => {
      const { app } = buildApp(provider);
      const res = await request(app).post('/api/v1/portfolio/verdicts');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true });
    });
  });

  describe('PATCH /api/v1/portfolio/:domain/verdict', () => {
    it('records the first real keep/drop decision as an activation milestone', async () => {
      const recordOnce = vi.fn().mockResolvedValue(true);
      const eventRepo = {
        recordOnce,
        record: vi.fn().mockResolvedValue(undefined),
      } as unknown as EventRepository;
      const { app, manager } = buildApp(provider, eventRepo);
      await manager.add({
        domain: 'alpha.com',
        tld: '.com',
        acquiredAt: '2025-01-01T00:00:00.000Z',
        renewalDate: '2026-12-31T00:00:00.000Z',
        acquisitionCost: 12,
        renewalCost: 12,
        registrar: 'namecheap',
      });

      const res = await request(app)
        .patch('/api/v1/portfolio/alpha.com/verdict')
        .send({ verdict: 'drop', notes: 'Renewal cost doubled this year' });

      expect(res.status).toBe(200);
      expect(recordOnce).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'first_keep_drop',
          props: { domain: 'alpha.com', verdict: 'drop' },
        }),
      );
    });

    it('refuses an unexplained disagreement with the engine verdict', async () => {
      const { app, manager } = buildApp(provider);
      await manager.add({
        domain: 'alpha.com',
        tld: '.com',
        acquiredAt: '2025-01-01T00:00:00.000Z',
        renewalDate: '2026-12-31T00:00:00.000Z',
        acquisitionCost: 12,
        renewalCost: 12,
        registrar: 'namecheap',
      });

      await new PortfolioRepository(provider).updateVerdict('alpha.com', Verdict.Keep);
      const res = await request(app)
        .patch('/api/v1/portfolio/alpha.com/verdict')
        .send({ verdict: 'drop' });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('DISAGREEMENT_REASON_REQUIRED');
    });
  });

  it('saves and clears the asking price, and asks no reason when the verdict is "your call"', async () => {
    const { app, manager } = buildApp(provider);
    await request(app)
      .post('/api/v1/portfolio/import')
      .send({ domains: [{ domain: 'alpha.com', renewalDate: '2030-04-12', renewalCost: 10 }] });
    const patch = (askingPriceEur: unknown): request.Test =>
      request(app).patch('/api/v1/portfolio/alpha.com').send({ askingPriceEur });

    expect((await patch(1500)).status).toBe(200);
    expect((await manager.find('alpha.com'))?.askingPriceEur).toBe(1500);
    expect((await patch(0)).status).toBe(400);
    expect((await patch(null)).status).toBe(200);
    expect((await manager.find('alpha.com'))?.askingPriceEur).toBeUndefined();

    const decided = await request(app)
      .patch('/api/v1/portfolio/alpha.com/verdict')
      .send({ verdict: 'keep' });
    expect(decided.status).toBe(200);
    expect((await manager.find('alpha.com'))?.decision).toBe('keep');
  });

  it('decides for a group with one reason, undoes it, and archives the confirmed drops', async () => {
    const record = vi.fn().mockResolvedValue(undefined);
    const recordOnce = vi.fn().mockResolvedValue(true);
    const { app, manager, outcomeRepo } = buildApp(provider, {
      record,
      recordOnce,
    } as unknown as EventRepository);
    const domains = ['alpha.com', 'beta.com', 'gamma.com'];
    await request(app)
      .post('/api/v1/portfolio/import')
      .send({
        domains: domains.map((domain) => ({ domain, renewalDate: '2030-04-12', renewalCost: 10 })),
      });
    await new PortfolioRepository(provider).updateVerdict('beta.com', Verdict.Keep);
    const post = (path: string, body: object): request.Test =>
      request(app).post(`/api/v1/portfolio/decisions${path}`).send(body);
    const decisions = async (): Promise<unknown[]> =>
      Promise.all(domains.map(async (domain) => (await manager.find(domain))?.decision));

    // One disagreement is enough to need a reason, and nothing is saved without it.
    const refused = await post('', { domains, decision: 'drop' });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatchObject({
      code: 'DISAGREEMENT_REASON_REQUIRED',
      domains: ['beta.com'],
    });
    expect((await post('', { domains: [...domains, 'nope.com'], decision: 'keep' })).status).toBe(
      404,
    );
    expect((await post('', { domains: [], decision: 'keep' })).status).toBe(400);
    expect(
      (
        await post('', {
          domains: Array.from({ length: 501 }, (_, i) => `d${String(i)}.com`),
          decision: 'keep',
        })
      ).status,
    ).toBe(400);
    expect(await decisions()).toEqual([undefined, undefined, undefined]);

    const saved = await post('', { domains, decision: 'drop', reason: 'Leaving this niche' });
    expect(saved.body).toEqual({ decided: 3 });
    expect(await decisions()).toEqual(['drop', 'drop', 'drop']);
    expect((await manager.find('alpha.com'))?.decisionReason).toBe('Leaving this niche');
    expect(record).toHaveBeenCalledTimes(3);

    expect((await post('', { domains: ['gamma.com'], decision: null })).status).toBe(200);
    expect(await decisions()).toEqual(['drop', 'drop', undefined]);

    // Only decided drops are recorded, and a retry records nothing twice.
    const confirmed = await post('/confirm-drops', { domains });
    expect([...confirmed.body.dropped].sort()).toEqual(['alpha.com', 'beta.com']);
    expect((await post('/confirm-drops', { domains })).body.dropped).toEqual([]);
    expect(await outcomeRepo.findByDomain('alpha.com')).toMatchObject([
      { type: 'dropped', renewalCostNative: 10 },
    ]);
    expect((await manager.find('alpha.com'))?.closedAs).toBe('dropped');
  });

  describe('POST /api/v1/portfolio/rescore', () => {
    it('returns a per-domain summary for a non-empty portfolio', async () => {
      const { app, manager } = buildApp(provider);
      await manager.add({
        domain: 'alpha.com',
        tld: '.com',
        acquiredAt: '2025-01-01T00:00:00.000Z',
        renewalDate: '2026-12-31T00:00:00.000Z',
        acquisitionCost: 12,
        renewalCost: 12,
        registrar: 'namecheap',
      });

      const res = await request(app).post('/api/v1/portfolio/rescore');
      expect(res.status).toBe(200);
      expect(res.body.results).toHaveLength(1);
      expect(res.body.results[0].domain).toBe('alpha.com');
      expect(res.body.results[0].calibratedScore).toBeGreaterThanOrEqual(0);
      expect(res.body.results[0].trademarkVerdict).toBe(GateVerdict.Clear);
    });

    it('returns an empty result list on a fresh portfolio', async () => {
      const { app } = buildApp(provider);
      const res = await request(app).post('/api/v1/portfolio/rescore');
      expect(res.status).toBe(200);
      expect(res.body.results).toEqual([]);
    });
  });

  describe('GET /api/v1/portfolio/:domain/outcomes', () => {
    it('returns an empty array when no outcomes exist', async () => {
      const { app } = buildApp(provider);
      const res = await request(app).get('/api/v1/portfolio/alpha.com/outcomes');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ outcomes: [] });
    });
  });

  describe('POST /api/v1/portfolio/:domain/outcomes', () => {
    it('records an outcome and returns 201 with the stored row', async () => {
      const { app, manager, outcomeRepo } = buildApp(provider);
      await manager.add({
        domain: 'alpha.com',
        tld: '.com',
        acquiredAt: '2025-01-01T00:00:00.000Z',
        renewalDate: '2026-12-31T00:00:00.000Z',
        acquisitionCost: 12,
        renewalCost: 12,
        registrar: 'namecheap',
      });

      const res = await request(app).post('/api/v1/portfolio/alpha.com/outcomes').send({
        type: 'sold',
        occurredAt: '2026-04-15T00:00:00.000Z',
        salePriceEur: 1500,
        venue: 'sedo',
      });

      expect(res.status).toBe(201);
      expect(res.body.outcome.domain).toBe('alpha.com');
      expect(res.body.outcome.type).toBe('sold');
      expect(res.body.outcome.salePriceEur).toBe(1500);

      const stored = await outcomeRepo.findByDomain('alpha.com');
      expect(stored).toHaveLength(1);
    });

    it('rejects an unknown type with 400 and a clear error', async () => {
      const { app, manager } = buildApp(provider);
      await manager.add({
        domain: 'alpha.com',
        tld: '.com',
        acquiredAt: '2025-01-01T00:00:00.000Z',
        renewalDate: '2026-12-31T00:00:00.000Z',
        acquisitionCost: 12,
        renewalCost: 12,
        registrar: 'namecheap',
      });

      const res = await request(app)
        .post('/api/v1/portfolio/alpha.com/outcomes')
        .send({ type: 'parachuted', occurredAt: '2026-04-15T00:00:00.000Z' });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('returns 404 when the domain is not in the portfolio', async () => {
      const { app } = buildApp(provider);
      const res = await request(app)
        .post('/api/v1/portfolio/ghost.com/outcomes')
        .send({ type: 'sold', occurredAt: '2026-04-15T00:00:00.000Z' });

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('DOMAIN_NOT_FOUND');
    });
  });

  describe('GET /api/v1/portfolio/:domain/outcomes/stats', () => {
    it('returns aggregate counts and realised revenue', async () => {
      const { app, manager, outcomeRepo } = buildApp(provider);
      await manager.add({
        domain: 'alpha.com',
        tld: '.com',
        acquiredAt: '2025-01-01T00:00:00.000Z',
        renewalDate: '2026-12-31T00:00:00.000Z',
        acquisitionCost: 12,
        renewalCost: 12,
        registrar: 'namecheap',
      });
      await outcomeRepo.insert({
        domain: 'alpha.com',
        type: 'sold',
        occurredAt: '2026-04-01T00:00:00.000Z',
        salePriceEur: 800,
      });
      await outcomeRepo.insert({
        domain: 'alpha.com',
        type: 'sold',
        occurredAt: '2026-05-01T00:00:00.000Z',
        salePriceEur: 1200,
      });
      await outcomeRepo.insert({
        domain: 'alpha.com',
        type: 'renewed',
        occurredAt: '2025-12-01T00:00:00.000Z',
      });

      const res = await request(app).get('/api/v1/portfolio/alpha.com/outcomes/stats');
      expect(res.status).toBe(200);
      expect(res.body.domain).toBe('alpha.com');
      expect(res.body.stats.sold).toBe(2);
      expect(res.body.stats.renewed).toBe(1);
      expect(res.body.stats.totalRealisedEur).toBe(2000);
    });
  });

  describe('PATCH /api/v1/portfolio/:domain — renewal date', () => {
    it('persists a real renewal date', async () => {
      const { app, manager } = buildApp(provider);
      await manager.add({
        domain: 'alpha.com',
        tld: '.com',
        acquiredAt: '2025-01-01T00:00:00.000Z',
        renewalDate: '2026-01-01T00:00:00.000Z',
        acquisitionCost: 12,
        renewalCost: 12,
        registrar: 'namecheap',
      });

      const res = await request(app)
        .patch('/api/v1/portfolio/alpha.com')
        .send({ renewalDate: '2027-04-10' });

      expect(res.status).toBe(200);
      const list = await request(app).get('/api/v1/portfolio');
      expect(list.body.portfolio[0].entry.renewalDate).toBe('2027-04-10');
    });

    it('refuses a date that is not a real calendar date', async () => {
      const { app, manager } = buildApp(provider);
      await manager.add({
        domain: 'alpha.com',
        tld: '.com',
        acquiredAt: '2025-01-01T00:00:00.000Z',
        renewalDate: '2026-01-01T00:00:00.000Z',
        acquisitionCost: 12,
        renewalCost: 12,
        registrar: 'namecheap',
      });

      const res = await request(app)
        .patch('/api/v1/portfolio/alpha.com')
        .send({ renewalDate: '2026-13-45' });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });
  });

  describe('GET /api/v1/portfolio/renewal-savings', () => {
    it('reports only realised savings', async () => {
      const { manager, outcomeRepo } = buildApp(provider);
      await manager.add({
        domain: 'alpha.com',
        tld: '.com',
        acquiredAt: '2025-01-01T00:00:00.000Z',
        renewalDate: '2027-01-01T00:00:00.000Z',
        acquisitionCost: 12,
        renewalCost: 18,
        registrar: 'namecheap',
      });
      await outcomeRepo.insert({
        domain: 'alpha.com',
        type: 'dropped',
        occurredAt: '2026-05-01T00:00:00.000Z',
      });
      const savings = new RenewalSavingsService(
        new OutcomeRepository(provider),
        new PortfolioRepository(provider),
      );
      const withService = express();
      withService.use(express.json());
      withService.use('/api/v1/portfolio', createPortfolioRouter(manager, outcomeRepo, savings));
      withService.use(errorHandler);

      const res = await request(withService).get('/api/v1/portfolio/renewal-savings');
      expect(res.status).toBe(200);
      expect(res.body.realisedAvoidedRenewalEur).toBe(18);
      expect(res.body.count).toBe(1);
      expect(res.body.available).toBe(true);
    });

    it('reports unavailable rather than inventing a number', async () => {
      const { app: appWithoutSavings } = buildApp(provider);
      const res = await request(appWithoutSavings).get('/api/v1/portfolio/renewal-savings');
      expect(res.status).toBe(200);
      expect(res.body.realisedAvoidedRenewalEur).toBe(0);
      expect(res.body.available).toBe(false);
    });
  });
});
