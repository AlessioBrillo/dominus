// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createScoreRouter } from '../routes/score.js';
import { errorHandler } from '../middleware/error-handler.js';
import type { ScoringEngine } from '../../scoring/scoring-engine.js';
import type { TrademarkGate } from '../../trademark/trademark-gate.js';
import type { ScoreResult } from '../../types/score.js';
import { GateVerdict } from '../../trademark/trademark-gate.js';
import type { EventRepository } from '../../db/repositories/event-repository.js';

function makeScoreResult(overrides: Partial<ScoreResult> = {}): ScoreResult {
  return {
    domain: 'test.com',
    expectedValue: 100,
    confidence: 0.65,
    suggestedBuyMax: 50,
    suggestedListPrice: 300,
    weightedScore: 0.567,
    recommended: true,
    breakdown: {
      intrinsic: { score: 0.8, weight: 0.3, details: {} },
      commercial: {
        score: 0.5,
        weight: 0.35,
        details: { monthlySearchVolume: 10000, cpc: 2.5, volumeScore: 0.01, cpcScore: 0.05 },
      },
      market: { score: 0.3, weight: 0.25, details: { comparables: 5, medianSalePrice: 2000 } },
      expiry: { score: 0, weight: 0.1, details: { isCloseout: false } },
    },
    scoredAt: new Date().toISOString(),
    signalStatus: [],
    bidRange: { conservative: 25, aggressive: 50 },
    effectiveWeights: { intrinsic: 0.3, commercial: 0.35, market: 0.25, expiry: 0.1 },
    effectiveRecommendThreshold: 0.4,
    effectiveConfidenceThreshold: 0.3,
    valueRange: { basis: 'comps', compsCount: 4, lowEur: 100, likelyEur: 200, highEur: 300 },
    ...overrides,
  } as ScoreResult;
}

function makeStubEngine(): ScoringEngine {
  return {
    score: vi.fn().mockResolvedValue(makeScoreResult()),
  } as unknown as ScoringEngine;
}

function makeStubGate(): TrademarkGate {
  return {
    check: vi.fn().mockResolvedValue({
      domain: 'test.com',
      verdict: GateVerdict.Clear,
      verifiedSources: ['USPTO', 'EUIPO'],
      partial: false,
      usptoFailed: false,
    }),
  } as unknown as TrademarkGate;
}

describe('GET /api/v1/score/:domain', () => {
  it('returns 200 with score result for a valid domain', async () => {
    const app = express();
    app.use('/api/v1/score', createScoreRouter(makeStubEngine()));
    app.use(errorHandler);

    const res = await request(app).get('/api/v1/score/example.com');
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('domain', 'example.com');
    expect(res.body).toHaveProperty('score');
    expect(res.body.score).toHaveProperty('expectedValue');
    expect(res.body.score).toHaveProperty('confidence');
    expect(res.body.score).toHaveProperty('recommended');
  });

  it('omits every monetary figure when there is no comparable-sales range', async () => {
    const internal = makeScoreResult({
      valueRange: { basis: 'unavailable', compsCount: 2, lowEur: 0, likelyEur: 0, highEur: 0 },
    });
    const engine = { score: vi.fn().mockResolvedValue(internal) } as unknown as ScoringEngine;
    const app = express();
    app.use('/api/v1/score', createScoreRouter(engine));
    app.use(errorHandler);

    const res = await request(app).get('/api/v1/score/example.com');

    expect(res.status).toBe(200);
    expect(res.body.score).not.toHaveProperty('expectedValue');
    expect(res.body.score).not.toHaveProperty('suggestedBuyMax');
    expect(res.body.score).not.toHaveProperty('suggestedListPrice');
    expect(res.body.score).not.toHaveProperty('bidRange');
    expect(res.body.score).toHaveProperty('confidence');
    expect(res.body.score).toHaveProperty('valueRange');
    // Analytics keep the internal ScoreResult; only the response is stripped.
    expect(internal.expectedValue).toBe(100);
    expect(internal.bidRange).toEqual({ conservative: 25, aggressive: 50 });
  });

  it('omits the buy signal when the trademark gate does not clear', async () => {
    const gate = {
      check: vi.fn().mockResolvedValue({
        domain: 'test.com',
        verdict: GateVerdict.Blocked,
        verifiedSources: ['USPTO'],
        partial: false,
      }),
    } as unknown as TrademarkGate;
    const app = express();
    app.use('/api/v1/score', createScoreRouter(makeStubEngine(), gate));
    app.use(errorHandler);

    const res = await request(app).get('/api/v1/score/example.com');

    expect(res.status).toBe(200);
    expect(res.body.score).not.toHaveProperty('suggestedBuyMax');
    expect(res.body.score).toHaveProperty('expectedValue');
  });

  it('returns 400 for an invalid domain', async () => {
    const app = express();
    app.use('/api/v1/score', createScoreRouter(makeStubEngine()));
    app.use(errorHandler);

    const res = await request(app).get('/api/v1/score/not-a-domain');
    expect(res.status).toBe(400);
    expect(res.body.error).toHaveProperty('code', 'INVALID_DOMAIN');
  });

  it('records a first_receipt milestone only when the score has evidence-backed comps', async () => {
    const recordOnce = vi.fn().mockResolvedValue(true);
    const eventRepo = {
      recordOnce,
    } as unknown as EventRepository;
    const engineWithoutEvidence = {
      score: vi.fn().mockResolvedValue(makeScoreResult({ valueRange: undefined })),
    } as unknown as ScoringEngine;
    const app = express();
    app.use('/api/v1/score', createScoreRouter(engineWithoutEvidence, undefined, eventRepo));
    app.use(errorHandler);

    await request(app).get('/api/v1/score/example.com');
    expect(recordOnce).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'first_receipt' }));

    const engine = {
      score: vi.fn().mockResolvedValue(
        makeScoreResult({
          valueRange: { basis: 'comps', compsCount: 4, lowEur: 100, likelyEur: 200, highEur: 300 },
        }),
      ),
    } as unknown as ScoringEngine;
    const withComps = express();
    withComps.use('/api/v1/score', createScoreRouter(engine, undefined, eventRepo));
    withComps.use(errorHandler);

    await request(withComps).get('/api/v1/score/example.com');
    expect(recordOnce).toHaveBeenCalledWith(expect.objectContaining({ type: 'first_receipt' }));
  });

  it('passes closeout query params to the engine', async () => {
    const engine = makeStubEngine();
    const app = express();
    app.use('/api/v1/score', createScoreRouter(engine));
    app.use(errorHandler);

    await request(app).get(
      '/api/v1/score/expired.com?closeout=true&age=5&backlinks=100&wayback=200',
    );
    expect(engine.score).toHaveBeenCalledWith(
      expect.objectContaining({
        isCloseout: true,
        domainAge: 5,
        backlinks: 100,
        waybackSnapshots: 200,
      }),
    );
  });

  it('includes trademark gate result when gate is provided', async () => {
    const gate = makeStubGate();
    const app = express();
    app.use('/api/v1/score', createScoreRouter(makeStubEngine(), gate));
    app.use(errorHandler);

    const res = await request(app).get('/api/v1/score/example.com');
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('trademark');
    expect(res.body.trademark).toHaveProperty('verdict', 'clear');
    expect(res.body.trademark).toHaveProperty('verifiedSources');
  });

  it('returns unverified trademark when gate errors', async () => {
    const gate = {
      check: vi.fn().mockRejectedValue(new Error('Service unavailable')),
    } as unknown as TrademarkGate;
    const app = express();
    app.use('/api/v1/score', createScoreRouter(makeStubEngine(), gate));
    app.use(errorHandler);

    const res = await request(app).get('/api/v1/score/example.com');
    expect(res.status).toBe(200);
    expect(res.body.trademark).toHaveProperty('verdict', 'unverified');
    expect(res.body.score.recommended).toBe(false);
    expect(res.body.trademarkBuyBlocked).toBe(true);
  });

  it('forces recommended to false when trademark is Blocked', async () => {
    const gate = {
      check: vi.fn().mockResolvedValue({
        domain: 'test.com',
        verdict: GateVerdict.Blocked,
        verifiedSources: ['USPTO'],
        matchedMark: 'TESTMARK',
        matchSource: 'USPTO',
        partial: false,
        usptoFailed: false,
      }),
    } as unknown as TrademarkGate;
    const app = express();
    app.use('/api/v1/score', createScoreRouter(makeStubEngine(), gate));
    app.use(errorHandler);

    const res = await request(app).get('/api/v1/score/example.com');
    expect(res.status).toBe(200);
    // engine recommends, but TM blocks -> recommended forced false
    expect(res.body.score.recommended).toBe(false);
    expect(res.body.trademarkBuyBlocked).toBe(true);
  });

  it('keeps recommended true when trademark is Clear', async () => {
    const gate = makeStubGate();
    const app = express();
    app.use('/api/v1/score', createScoreRouter(makeStubEngine(), gate));
    app.use(errorHandler);

    const res = await request(app).get('/api/v1/score/example.com');
    expect(res.status).toBe(200);
    expect(res.body.score.recommended).toBe(true);
    expect(res.body.trademarkBuyBlocked).toBe(false);
  });

  it('recommended is false when no gate is provided', async () => {
    const app = express();
    app.use('/api/v1/score', createScoreRouter(makeStubEngine()));
    app.use(errorHandler);

    const res = await request(app).get('/api/v1/score/example.com');
    expect(res.status).toBe(200);
    expect(res.body.trademark).toBeUndefined();
    // An unchecked domain is never a buy, even when the heuristic says yes
    // (ADR-0006). The structured decision agrees with the score.
    expect(res.body.score.recommended).toBe(false);
    expect(res.body.score).not.toHaveProperty('suggestedBuyMax');
    expect(res.body.decision.verdict).toBe('PASS');
    expect(res.body.trademarkBuyBlocked).toBe(true);
  });

  it('exposes one structured decision with money gated by comps and trademark', async () => {
    const engine = {
      score: vi.fn().mockResolvedValue(makeScoreResult({ valueRange: undefined })),
    } as unknown as ScoringEngine;
    const app = express();
    app.use('/api/v1/score', createScoreRouter(engine, makeStubGate()));
    app.use(errorHandler);

    const res = await request(app).get('/api/v1/score/example.com');

    expect(res.body.decision.monetaryFiguresAllowed).toBe(false);
    expect(res.body.decision.expectedValue).toBeNull();
    expect(res.body.decision.suggestedBuyMax).toBeNull();
    expect(res.body.decision.rangeText).toContain('not calculable');
  });
});
