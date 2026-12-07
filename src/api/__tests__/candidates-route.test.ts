// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, beforeEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import Database from 'better-sqlite3';
import { runMigrations } from '../../db/migrator.js';
import { SqliteProvider } from '../../db/provider/sqlite-adapter.js';
import { CandidateRepository } from '../../db/repositories/candidate-repository.js';
import { CandidateSource, CandidateStatus } from '../../types/candidate.js';
import type { CloseoutEntry } from '../../types/candidate.js';
import { ScoringRepository } from '../../db/repositories/scoring-repository.js';
import { createCandidatesRouter } from '../routes/candidates.js';
import { errorHandler } from '../middleware/error-handler.js';
import type { PipelineRunService } from '../../app/pipeline-run-service.js';

function openTestDb(): SqliteProvider {
  const provider = new SqliteProvider(new Database(':memory:'));
  provider.rawDb.pragma('journal_mode = WAL');
  provider.rawDb.pragma('foreign_keys = ON');
  runMigrations(provider.rawDb);
  return provider;
}

function makeStubRunService(): PipelineRunService {
  return {
    runSync: vi.fn().mockResolvedValue({
      runId: 'stub',
      recommended: [],
      scored: [],
      allCandidates: [],
      stageSummary: {},
      totalDurationMs: 0,
      persistence: { candidatesPersisted: 0, scoresPersisted: 0 },
    }),
  } as unknown as PipelineRunService;
}

function buildApp(provider: SqliteProvider): express.Express {
  const candidateRepo = new CandidateRepository(provider);
  candidateRepo.insert({
    domain: 'alpha.com',
    tld: '.com',
    source: CandidateSource.KeywordCombo,
    status: CandidateStatus.Recommended,
    isPremium: false,
    pipelineRunId: 'run-1',
  });
  candidateRepo.insert({
    domain: 'beta.io',
    tld: '.io',
    source: CandidateSource.KeywordCombo,
    status: CandidateStatus.Recommended,
    isPremium: false,
    pipelineRunId: 'run-2',
  });

  const app = express();
  app.use(express.json());
  app.use(
    '/api/v1/candidates',
    createCandidatesRouter(
      makeStubRunService(),
      candidateRepo,
      provider,
      new ScoringRepository(provider),
    ),
  );
  app.use(errorHandler);
  return app;
}

describe('Candidates API', () => {
  let provider: SqliteProvider;

  beforeEach(() => {
    provider = openTestDb();
  });

  describe('POST /api/v1/candidates/run', () => {
    it('forwards closeoutEntries to the run service', async () => {
      const runService = makeStubRunService();
      const app = express();
      app.use(express.json());
      app.use(
        '/api/v1/candidates',
        createCandidatesRouter(runService, new CandidateRepository(provider)),
      );
      app.use(errorHandler);

      const entries: CloseoutEntry[] = [
        { domain: 'expired.com', domainAge: 10, backlinks: 500, waybackSnapshots: 100 },
        { domain: 'aged.org', domainAge: 15 },
      ];

      await request(app).post('/api/v1/candidates/run').send({ closeoutEntries: entries });

      expect(runService.runSync).toHaveBeenCalledWith(
        expect.objectContaining({ closeoutEntries: entries }),
      );
    });

    it('forwards keywords, brandableNames, and closeoutDomains', async () => {
      const runService = makeStubRunService();
      const app = express();
      app.use(express.json());
      app.use(
        '/api/v1/candidates',
        createCandidatesRouter(runService, new CandidateRepository(provider)),
      );
      app.use(errorHandler);

      await request(app)
        .post('/api/v1/candidates/run')
        .send({
          keywords: ['cloud', 'saas'],
          brandableNames: ['getnova.com'],
          closeoutDomains: ['lastchance.net'],
        });

      expect(runService.runSync).toHaveBeenCalledWith({
        keywords: ['cloud', 'saas'],
        brandableNames: ['getnova.com'],
        closeoutDomains: ['lastchance.net'],
        closeoutEntries: undefined,
      });
    });
  });

  describe('GET /api/v1/candidates', () => {
    it('returns 400 with a clear error when runId is missing', async () => {
      const app = buildApp(provider);
      const res = await request(app).get('/api/v1/candidates');
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('BAD_REQUEST');
      expect(res.body.error.message).toMatch(/runId/);
    });

    it('returns the candidates for the requested runId', async () => {
      const app = buildApp(provider);
      const res = await request(app).get('/api/v1/candidates?runId=run-1');
      expect(res.status).toBe(200);
      expect(res.body.candidates).toHaveLength(1);
      expect(res.body.candidates[0].domain).toBe('alpha.com');
    });

    it('returns an empty array for an unknown runId', async () => {
      const app = buildApp(provider);
      const res = await request(app).get('/api/v1/candidates?runId=does-not-exist');
      expect(res.status).toBe(200);
      expect(res.body.candidates).toEqual([]);
    });
  });

  describe('POST /api/v1/candidates/:domain/pass', () => {
    it('records the pass decision as a first-party event', async () => {
      const app = buildApp(provider);
      const res = await request(app).post('/api/v1/candidates/alpha.com/pass');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true, domain: 'alpha.com' });

      const row = provider.rawDb
        .prepare("SELECT type, props FROM events WHERE type = 'candidate_passed'")
        .get() as { type: string; props: string } | undefined;
      expect(row?.type).toBe('candidate_passed');
      expect(JSON.parse(row?.props ?? '{}')).toEqual({ domain: 'alpha.com' });
    });

    it('refuses an invalid domain', async () => {
      const app = buildApp(provider);
      const res = await request(app).post('/api/v1/candidates/not-a-domain/pass');
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_DOMAIN');
    });
  });
});

describe('GET /api/v1/candidates scores', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async function listWith(valueRange: unknown): Promise<Record<string, any>> {
    const provider = openTestDb();
    const app = buildApp(provider);
    const candidate = (await new CandidateRepository(provider).findByRunId('run-1'))[0]!;
    await new ScoringRepository(provider).insert(candidate.id!, 'run-1', {
      expectedValue: 800,
      confidence: 0.7,
      suggestedBuyMax: 90,
      suggestedListPrice: 1500,
      weightedScore: 0.7,
      recommended: true,
      breakdown: {
        intrinsic: { score: 0.8, weight: 1 },
        commercial: { score: 0.6, weight: 1 },
        market: { score: 0.7, weight: 1 },
        expiry: { score: 0, weight: 0 },
      },
      valueRange,
    } as never);
    const res = await request(app).get('/api/v1/candidates?runId=run-1');
    return res.body.candidates[0].scoreResult;
  }

  it('returns the stored score with its comparable-sales range', async () => {
    const score = await listWith({
      basis: 'comps',
      compsCount: 5,
      lowEur: 100,
      likelyEur: 800,
      highEur: 1500,
    });
    expect(score.valueRange.compsCount).toBe(5);
    expect(score.suggestedBuyMax).toBe(90);
  });

  it('strips the money of a score stored without a range', async () => {
    const score = await listWith(undefined);
    expect(score.confidence).toBe(0.7);
    expect(score.suggestedBuyMax).toBeUndefined();
    expect(score.expectedValue).toBeUndefined();
  });
});
