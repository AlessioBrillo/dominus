// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import express from 'express';
import request from 'supertest';
import {
  createPublicRouter,
  createIndexNowKeyHandler,
  createSecurityTxtHandler,
} from '../public-router.js';
import { errorHandler } from '../middleware/error-handler.js';
import { renderScorePage, renderDomainPage, renderComparePage } from '../views/index.js';
import { generateOgPng } from '../open-graph.js';
import { buildLegalContent } from '../../services/legal-content.js';
import { identityFromConfig } from '../../services/legal-identity.js';
import type { AnonScoringService } from '../../services/anon-scoring-service.js';
import type { ScoreResult } from '../../types/score.js';

beforeAll(async () => {
  // Pre-warm the native sharp module: the first dynamic import inside
  // generateOgPng can exceed the 5s default test timeout on a saturated
  // CI runner (and much more on Windows first load), so it must not run
  // inside a timed test. Hook timeout is 120s to survive cold native
  // loads in CI.
  await generateOgPng('warmup.example.com', {
    domain: 'warmup.example.com',
    expectedValue: 1,
    confidence: 0.5,
    weightedScore: 0.5,
    recommended: false,
    trademark: 'unverified',
  });
}, 120_000);

function makeScoreResult(overrides: Partial<ScoreResult> = {}): ScoreResult {
  return {
    domain: 'example.com',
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

function makeStubAnonScoring(): AnonScoringService {
  return {
    score: vi.fn().mockResolvedValue({
      domain: 'example.com',
      score: makeScoreResult(),
      trademark: { verdict: 'clear', verifiedSources: ['USPTO'] },
      scoredAt: new Date().toISOString(),
    }),
    valuate: vi.fn().mockResolvedValue({
      domain: 'example.com',
      score: makeScoreResult(),
      trademark: { verdict: 'clear', verifiedSources: ['USPTO'] },
      scoredAt: new Date().toISOString(),
    }),
    createScore: vi.fn().mockResolvedValue({
      slug: 'abc123def456',
      url: '/public/s/abc123def456',
      domain: 'example.com',
    }),
    getScoreBySlug: vi.fn().mockImplementation((slug: string) => {
      if (slug === 'abc123def456') {
        return Promise.resolve({
          slug: 'abc123def456',
          domain: 'example.com',
          score: makeScoreResult(),
          trademark: { verdict: 'clear', verifiedSources: ['USPTO'] },
          viewCount: 5,
          createdAt: '2025-01-15T00:00:00.000Z',
        });
      }
      return Promise.resolve(null);
    }),
    getCompareScores: vi.fn().mockImplementation((slug1: string, slug2: string) => {
      if (slug1 === 'abc123def456' && slug2 === 'xyz789def456') {
        return Promise.resolve({
          score1: {
            domain: 'example.com',
            score: makeScoreResult(),
            trademark: { verdict: 'clear', verifiedSources: ['USPTO'] },
          },
          score2: {
            domain: 'test.org',
            score: makeScoreResult({ domain: 'test.org', expectedValue: 50 }),
            trademark: null,
          },
        });
      }
      if (
        (slug1 === 'abc123def456' && slug2 === 'missingScore') ||
        (slug2 === 'abc123def456' && slug1 === 'missingScore')
      ) {
        return Promise.resolve(null);
      }
      return Promise.resolve(null);
    }),
    bumpViewCount: vi.fn(),
    listRecentScores: vi
      .fn()
      .mockResolvedValue([{ slug: 's1', domain: 'a.com', created_at: '2025-01-15T00:00:00.000Z' }]),
    findForOgImage: vi.fn().mockImplementation((slug: string) => {
      if (slug === 'abc123def456') {
        return Promise.resolve({
          slug: 'abc123def456',
          domain: 'example.com',
          score_json: JSON.stringify(makeScoreResult()),
          trademark_json: JSON.stringify({ verdict: 'clear', verifiedSources: ['USPTO'] }),
        });
      }
      return Promise.resolve(null);
    }),
    clearCache: vi.fn(),
  } as unknown as AnonScoringService;
}

function acceptJson(req: request.Test): request.Test {
  return req.set('Accept', 'application/json');
}

describe('Public Router — /public', () => {
  let anonScoring: AnonScoringService;

  beforeEach(() => {
    anonScoring = makeStubAnonScoring();
  });

  describe('POST /public/scores', () => {
    it('returns 201 with slug when creating a public score', async () => {
      const app = express();
      app.use(express.json());
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await request(app).post('/public/scores').send({ domain: 'example.com' });

      expect(res.status).toBe(201);
      expect(res.body).toHaveProperty('slug');
      expect(res.body).toHaveProperty('url');
      expect(res.body.url).toContain('/public/s/');
      expect(res.body.domain).toBe('example.com');
    });

    it('returns 400 for invalid domain', async () => {
      const app = express();
      app.use(express.json());
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await request(app).post('/public/scores').send({ domain: 'not-a-valid-domain' });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_DOMAIN');
    });

    it('returns 400 when domain is missing', async () => {
      const app = express();
      app.use(express.json());
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await request(app).post('/public/scores').send({});

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_DOMAIN');
    });

    it('calls createScore on the service', async () => {
      const app = express();
      app.use(express.json());
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      await request(app).post('/public/scores').send({ domain: 'example.com' });

      expect(anonScoring.createScore).toHaveBeenCalledWith('example.com');
    });
  });

  describe('GET /public/domain/:domain (JSON)', () => {
    it('returns 200 with score for a valid domain', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await acceptJson(request(app).get('/public/domain/example.com'));

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('domain', 'example.com');
      expect(res.body).toHaveProperty('score');
    });

    it('returns 400 for invalid domain', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await acceptJson(request(app).get('/public/domain/not-a-domain'));

      expect(res.status).toBe(400);
    });

    it('includes trademark data in result', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await acceptJson(request(app).get('/public/domain/example.com'));

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('trademark');
      expect(res.body.trademark.verdict).toBe('clear');
    });

    it('omits suggestedBuyMax from the score when trademark is not verified', async () => {
      anonScoring = makeStubAnonScoring();
      const score = makeScoreResult();
      const { suggestedBuyMax: _unused, ...scoreWithoutBuyMax } = score;
      vi.mocked(anonScoring.valuate).mockResolvedValue({
        domain: 'example.com',
        score: scoreWithoutBuyMax,
        trademark: { verdict: 'unverified', verifiedSources: [] },
        scoredAt: new Date().toISOString(),
      });

      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await acceptJson(request(app).get('/public/domain/example.com'));

      expect(res.status).toBe(200);
      expect(res.body.trademark.verdict).toBe('unverified');
      expect(res.body.score.suggestedBuyMax).toBeUndefined();
    });

    it('includes suggestedBuyMax in the score when trademark is verified', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await acceptJson(request(app).get('/public/domain/example.com'));

      expect(res.status).toBe(200);
      expect(res.body.trademark.verdict).toBe('clear');
      expect(res.body.score.suggestedBuyMax).toBe(50);
    });

    it('sets a Cache-Control header on JSON responses (CDN-cacheable)', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await acceptJson(request(app).get('/public/domain/example.com'));

      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toContain('max-age');
    });
  });

  it('does not let browsers keep a page whose demand is still being checked', async () => {
    const app = express();
    app.use('/public', createPublicRouter(anonScoring));
    const provisional = await anonScoring.valuate('example.com');
    vi.mocked(anonScoring.valuate).mockResolvedValue({
      ...provisional,
      score: {
        ...provisional.score,
        signalStatus: [{ name: 'commercial', available: false, pending: true }],
      },
    });
    for (const accept of ['text/html', 'application/json']) {
      const res = await request(app).get('/public/domain/example.com').set('Accept', accept);
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
    }
  });

  describe('GET /public/domain/:domain (HTML)', () => {
    it('returns HTML when client accepts text/html', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await request(app).get('/public/domain/example.com').set('Accept', 'text/html');

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('text/html');
    });

    it('offers a signup CTA carrying the domain in HTML', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await request(app).get('/public/domain/example.com').set('Accept', 'text/html');

      expect(res.status).toBe(200);
      expect(res.text).toContain('class="cta"');
      expect(res.text).toContain('/signup?domain=example.com');
    });

    it('hides the buy-max stat in HTML when trademark is not verified', async () => {
      anonScoring = makeStubAnonScoring();
      const score = makeScoreResult();
      const { suggestedBuyMax: _unused, ...scoreWithoutBuyMax } = score;
      vi.mocked(anonScoring.valuate).mockResolvedValue({
        domain: 'example.com',
        score: scoreWithoutBuyMax,
        trademark: { verdict: 'unverified', verifiedSources: [] },
        scoredAt: new Date().toISOString(),
      });

      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await request(app).get('/public/domain/example.com').set('Accept', 'text/html');

      expect(res.status).toBe(200);
      expect(res.text).not.toContain('Suggested Buy Max');
    });

    it('shows the buy-max stat in HTML when trademark is verified', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await request(app).get('/public/domain/example.com').set('Accept', 'text/html');

      expect(res.status).toBe(200);
      expect(res.text).toContain('Suggested Buy Max');
    });
  });

  describe('GET /public/s/:slug', () => {
    it('returns 400 for slug shorter than 8 chars', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await acceptJson(request(app).get('/public/s/abc'));

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_SLUG');
    });

    it('returns 404 for non-existent slug', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await acceptJson(request(app).get('/public/s/abcdef123456'));

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    });

    it('returns 200 with score data for existing slug', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await acceptJson(request(app).get('/public/s/abc123def456'));

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('slug', 'abc123def456');
      expect(res.body).toHaveProperty('domain', 'example.com');
      expect(res.body).toHaveProperty('score');
      expect(res.body).toHaveProperty('viewCount');
      expect(res.body.viewCount).toBe(6);
      expect(res.body.trademark).not.toBeNull();
    });

    it('bumps view count on access', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      await acceptJson(request(app).get('/public/s/abc123def456'));

      expect(anonScoring.bumpViewCount).toHaveBeenCalledWith('abc123def456');
    });

    it('hides the buy-max stat in HTML when trademark is not clear (defense-in-depth)', async () => {
      anonScoring = makeStubAnonScoring();
      vi.mocked(anonScoring.getScoreBySlug).mockResolvedValue({
        slug: 'abc123def456',
        domain: 'example.com',
        score: makeScoreResult(),
        trademark: { verdict: 'unverified', verifiedSources: [] },
        viewCount: 5,
        createdAt: '2025-01-15T00:00:00.000Z',
      });

      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await request(app).get('/public/s/abc123def456').set('Accept', 'text/html');

      expect(res.status).toBe(200);
      expect(res.text).not.toContain('Suggested Buy Max');
      expect(res.text).not.toContain('"@type":"Offer"');
    });

    it('omits suggestedBuyMax from JSON when trademark is not clear (defense-in-depth)', async () => {
      anonScoring = makeStubAnonScoring();
      vi.mocked(anonScoring.getScoreBySlug).mockResolvedValue({
        slug: 'abc123def456',
        domain: 'example.com',
        score: makeScoreResult(),
        trademark: { verdict: 'blocked', verifiedSources: ['USPTO'] },
        viewCount: 5,
        createdAt: '2025-01-15T00:00:00.000Z',
      });

      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await acceptJson(request(app).get('/public/s/abc123def456'));

      expect(res.status).toBe(200);
      expect(res.body.trademark.verdict).toBe('blocked');
      expect(res.body.score.suggestedBuyMax).toBeUndefined();
      expect(res.body.score.expectedValue).toBe(100);
    });

    it('shows the buy-max stat in HTML when trademark is clear', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await request(app).get('/public/s/abc123def456').set('Accept', 'text/html');

      expect(res.status).toBe(200);
      expect(res.text).toContain('Suggested Buy Max');
    });
  });

  describe('GET /public/compare/:slug1/:slug2', () => {
    it('returns 400 when slugs are too short', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await acceptJson(request(app).get('/public/compare/ab/abc'));

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_SLUG');
    });

    it('returns 404 when one or both slugs not found', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await acceptJson(request(app).get('/public/compare/abc123def456/missingScore'));

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    });

    it('returns 200 with both scores when found', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await acceptJson(request(app).get('/public/compare/abc123def456/xyz789def456'));

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('score1');
      expect(res.body).toHaveProperty('score2');
      expect(res.body.score1.domain).toBe('example.com');
      expect(res.body.score2.domain).toBe('test.org');
    });

    it('omits suggestedBuyMax from JSON per-score when trademark is not clear', async () => {
      anonScoring = makeStubAnonScoring();
      vi.mocked(anonScoring.getCompareScores).mockResolvedValue({
        score1: {
          domain: 'example.com',
          score: makeScoreResult(),
          trademark: { verdict: 'clear', verifiedSources: ['USPTO'] },
        },
        score2: {
          domain: 'test.org',
          score: makeScoreResult({ domain: 'test.org', expectedValue: 50 }),
          trademark: { verdict: 'unverified', verifiedSources: [] },
        },
      });

      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await acceptJson(request(app).get('/public/compare/abc123def456/xyz789def456'));

      expect(res.status).toBe(200);
      expect(res.body.score1.score.suggestedBuyMax).toBe(50);
      expect(res.body.score2.score.suggestedBuyMax).toBeUndefined();
    });
  });

  describe('GET /public/s/:slug/og.png', () => {
    it('returns 400 for short slug', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await acceptJson(request(app).get('/public/s/ab/og.png'));

      expect(res.status).toBe(400);
    });

    it('returns 404 for non-existent slug', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await acceptJson(request(app).get('/public/s/abcdef123456/og.png'));

      expect(res.status).toBe(404);
    });

    it('returns 200 with PNG for existing slug', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await request(app).get('/public/s/abc123def456/og.png');

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('image/png');
    });
  });

  describe('GET /public/methodology', () => {
    it('renders the limits of the engine without implying an appraisal', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await request(app).get('/public/methodology');

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('text/html');
      expect(res.text).toContain('not an appraisal');
      expect(res.text).toContain('screening');
      expect(res.text).toContain('/public/data-sources');
      expect(res.text).toContain('<link rel="canonical" href="/public/methodology">');
    });
  });

  describe('GET /public/sitemap.xml', () => {
    it('returns 200 with valid XML', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await request(app).get('/public/sitemap.xml');

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('xml');
    });

    it('caches the sitemap in-memory within TTL (single DB query)', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      await request(app).get('/public/sitemap.xml').set('Host', 'example.com');
      await request(app).get('/public/sitemap.xml').set('Host', 'example.com');

      expect(anonScoring.listRecentScores).toHaveBeenCalledTimes(1);
    });

    it('serves 304 when If-None-Match matches the ETag', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const first = await request(app).get('/public/sitemap.xml').set('Host', 'example.com');
      expect(first.status).toBe(200);
      expect(first.headers['etag']).toBeDefined();

      const second = await request(app)
        .get('/public/sitemap.xml')
        .set('Host', 'example.com')
        .set('If-None-Match', String(first.headers['etag']));

      expect(second.status).toBe(304);
    });
  });

  describe('CORS Headers', () => {
    it('does not set CORS headers directly (handled by global middleware)', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await request(app)
        .get('/public/sitemap.xml')
        .set('Origin', 'https://example.com');

      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    });
  });

  describe('Structured Data (JSON-LD) in rendered views', () => {
    it('renderScorePage describes a dataset, not a rated product', () => {
      const data = {
        slug: 'abcdef123456',
        domain: 'example.com',
        score: {
          expectedValue: 100,
          confidence: 0.65,
          suggestedBuyMax: 50,
          suggestedListPrice: 300,
          weightedScore: 0.567,
          recommended: true,
          scoredAt: '2025-01-15T00:00:00.000Z',
        },
        trademark: { verdict: 'clear', verifiedSources: ['USPTO', 'EUIPO'] },
        viewCount: 10,
        createdAt: '2025-01-15T00:00:00.000Z',
      };

      const html = renderScorePage(data, 'https://dominus.app');
      expect(html).toContain('application/ld+json');
      expect(html).toContain('"@type":"Dataset"');
      expect(html).toContain('"name":"Confidence"');
      expect(html).toContain('"@type":"BreadcrumbList"');
      expect(html).toContain('"@type":"Organization"');
      expect(html).toContain('example.com');
      expect(html).not.toContain('"@type":"AggregateRating"');
      expect(html).not.toContain('"@type":"Offer"');
      expect(html).not.toContain('"@type":"Review"');
    });

    it('renders monetary figures on the score page only with a comps-backed range', () => {
      const data = {
        slug: 'abcdef123456',
        domain: 'example.com',
        score: {
          expectedValue: 100,
          confidence: 0.65,
          suggestedBuyMax: 50,
          suggestedListPrice: 300,
          weightedScore: 0.567,
          recommended: true,
          scoredAt: '2025-01-15T00:00:00.000Z',
          valueRange: {
            basis: 'comps' as const,
            compsCount: 4,
            lowEur: 100,
            likelyEur: 200,
            highEur: 300,
          },
        },
        trademark: { verdict: 'clear', verifiedSources: ['USPTO'], partial: false },
        viewCount: 10,
        createdAt: '2025-01-15T00:00:00.000Z',
      };

      const withEvidence = renderScorePage(data, 'https://dominus.app');
      expect(withEvidence).toContain('Expected Value');
      expect(withEvidence).toContain('Suggested Buy Max');
      expect(withEvidence).toContain('Suggested List Price');
      expect(withEvidence).toContain('expected value €100');
      expect(withEvidence).toContain('"name":"Expected value"');

      const withoutEvidence = renderScorePage(
        {
          ...data,
          score: { ...data.score, valueRange: undefined },
        },
        'https://dominus.app',
      );
      expect(withoutEvidence).toContain('Comparable-sales range');
      expect(withoutEvidence).toContain('not calculable');
      expect(withoutEvidence).not.toContain('Expected Value');
      expect(withoutEvidence).not.toContain('Suggested Buy Max');
      expect(withoutEvidence).not.toContain('Suggested List Price');
      expect(withoutEvidence).not.toContain('€');
      expect(withoutEvidence).not.toContain('"name":"Expected value"');
      expect(withoutEvidence).toContain('"@type":"Dataset"');
    });

    it('never presents a partial trademark result as clear on the score page', () => {
      const html = renderScorePage(
        {
          slug: 'abcdef123456',
          domain: 'example.com',
          score: {
            expectedValue: 100,
            confidence: 0.65,
            suggestedBuyMax: 50,
            suggestedListPrice: 300,
            weightedScore: 0.567,
            recommended: true,
            scoredAt: '2025-01-15T00:00:00.000Z',
            valueRange: {
              basis: 'comps' as const,
              compsCount: 4,
              lowEur: 100,
              likelyEur: 200,
              highEur: 300,
            },
          },
          trademark: { verdict: 'clear', verifiedSources: ['USPTO'], partial: true },
          viewCount: 10,
          createdAt: '2025-01-15T00:00:00.000Z',
        },
        'https://dominus.app',
      );

      expect(html).toContain('not clear, buy not authorized');
      expect(html).not.toContain('Trademark: Clear');
      expect(html).toContain('Not Recommended');
      expect(html).not.toContain('Suggested Buy Max');
    });

    it('renderDomainPage includes Dataset + Organization and no fabricated rating', () => {
      const html = renderDomainPage(
        'example.com',
        {
          expectedValue: 100,
          confidence: 0.65,
          suggestedBuyMax: 50,
          suggestedListPrice: 300,
          weightedScore: 0.567,
          recommended: true,
          scoredAt: '2025-01-15T00:00:00.000Z',
        },
        { verdict: 'clear', verifiedSources: ['USPTO', 'EUIPO'] },
        'https://dominus.app',
      );

      expect(html).toContain('application/ld+json');
      expect(html).toContain('"@type":"Dataset"');
      expect(html).toContain('"@type":"Organization"');
      expect(html).toContain('not an offer to sell the domain');
      expect(html).not.toContain('"@type":"AggregateRating"');
      expect(html).not.toContain('"@type":"Offer"');
      expect(html).not.toContain('"@type":"Review"');
    });

    it('renderDomainPage publishes confidence as a measured variable, not a rating', () => {
      const html = renderDomainPage(
        'example.com',
        {
          expectedValue: 100,
          confidence: 0.65,
          suggestedBuyMax: 50,
          suggestedListPrice: 300,
          weightedScore: 0.567,
          recommended: true,
          scoredAt: '2025-01-15T00:00:00.000Z',
        },
        undefined,
        'https://dominus.app',
      );
      expect(html).toContain('"name":"Confidence","value":65,"unitText":"percent"');
      expect(html).not.toContain('"ratingValue"');
    });

    it('renderComparePage includes ItemList + Dataset + Organization + both domains', () => {
      const makeScore = (
        domain: string,
        ev: number,
        conf: number,
      ): {
        domain: string;
        score: {
          expectedValue: number;
          confidence: number;
          suggestedBuyMax: number;
          weightedScore: number;
          recommended: boolean;
          scoredAt: string;
        };
        trademark: null;
      } => ({
        domain,
        score: {
          expectedValue: ev,
          confidence: conf,
          suggestedBuyMax: Math.round(ev * conf),
          weightedScore: conf * 0.8,
          recommended: conf > 0.5,
          scoredAt: '2025-01-15T00:00:00.000Z',
        },
        trademark: null,
      });

      const html = renderComparePage(
        'example.com',
        makeScore('example.com', 100, 0.65),
        'testdomain.io',
        makeScore('testdomain.io', 200, 0.45),
        'https://dominus.app',
      );

      expect(html).toContain('application/ld+json');
      expect(html).toContain('"@type":"ItemList"');
      expect(html).toContain('"@type":"Dataset"');
      expect(html).toContain('"@type":"Organization"');
      expect(html).not.toContain('"@type":"AggregateRating"');
      expect(html).not.toContain('"@type":"Offer"');
      expect(html).toContain('example.com');
      expect(html).toContain('testdomain.io');
    });

    it('sitemap includes the static methodology and data-sources pages', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await request(app).get('/public/sitemap.xml');

      expect(res.text).toContain('/public/methodology');
      expect(res.text).toContain('/public/data-sources');
    });

    it('sitemap includes image namespace declaration', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await request(app).get('/public/sitemap.xml');

      expect(res.status).toBe(200);
      expect(res.text).toContain('xmlns:image');
    });

    it('score HTML via HTTP includes Link preload header for OG image', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await request(app).get('/public/s/abc123def456').set('Accept', 'text/html');

      expect(res.status).toBe(200);
      expect(res.headers['link']).toContain('rel=preload');
      expect(res.headers['link']).toContain('og.png');
    });
  });

  describe('SEO Metadata in HTML responses', () => {
    it('includes robots meta tag', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await request(app).get('/public/domain/example.com').set('Accept', 'text/html');

      expect(res.text).toContain('content="index,follow"');
    });

    it('includes canonical URL', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await request(app).get('/public/domain/example.com').set('Accept', 'text/html');

      expect(res.text).toContain('rel="canonical"');
    });

    it('includes JSON-LD structured data', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await request(app).get('/public/domain/example.com').set('Accept', 'text/html');

      expect(res.text).toContain('application/ld+json');
      expect(res.text).toContain('schema.org');
    });

    it('includes OG meta tags', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await request(app).get('/public/domain/example.com').set('Accept', 'text/html');

      expect(res.text).toContain('og:title');
      expect(res.text).toContain('og:description');
      expect(res.text).toContain('og:type');
      expect(res.text).toContain('og:site_name');
    });

    it('includes Twitter card meta tags', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await request(app).get('/public/domain/example.com').set('Accept', 'text/html');

      expect(res.text).toContain('twitter:card');
      // No social handle is published until the operator owns it.
      expect(res.text).not.toContain('twitter:site');
    });

    it('includes JSON-LD alternate link for content negotiation', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await request(app).get('/public/domain/example.com').set('Accept', 'text/html');

      expect(res.text).toContain('alternate');
      expect(res.text).toContain('application/json');
    });
  });

  describe('Site URL resolution (canonical/OG/robots)', () => {
    it('uses the configured PUBLIC_APP_URL for og:image, og:url, JSON-LD and footer', async () => {
      const app = express();
      app.use(
        '/public',
        createPublicRouter(anonScoring, undefined, { publicAppUrl: 'https://app.example.com' }),
      );
      app.use(errorHandler);

      const res = await request(app).get('/public/s/abc123def456').set('Accept', 'text/html');

      expect(res.status).toBe(200);
      expect(res.text).toContain('https://app.example.com/public/s/abc123def456/og.png');
      expect(res.text).toContain(
        'property="og:url" content="https://app.example.com/public/s/abc123def456"',
      );
      expect(res.text).toContain('"url":"https://app.example.com"');
      expect(res.text).toContain('href="https://app.example.com"');
      expect(res.text).not.toContain('dominus.app');
    });

    it('falls back to the request origin when PUBLIC_APP_URL is unset (self-hosted)', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await request(app)
        .get('/public/s/abc123def456')
        .set('Accept', 'text/html')
        .set('Host', 'selfhost.example.com');

      expect(res.status).toBe(200);
      expect(res.text).toContain('selfhost.example.com/public/s/abc123def456/og.png');
      expect(res.text).toContain(
        'property="og:url" content="http://selfhost.example.com/public/s/abc123def456"',
      );
    });

    it('uses the configured URL for the sitemap origin', async () => {
      const app = express();
      app.use(
        '/public',
        createPublicRouter(anonScoring, undefined, { publicAppUrl: 'https://app.example.com' }),
      );
      app.use(errorHandler);

      const res = await request(app).get('/public/sitemap.xml');

      expect(res.status).toBe(200);
      expect(res.text).toContain('<loc>https://app.example.com/public/s/');
    });

    it('serves robots.txt with the configured sitemap URL', async () => {
      const app = express();
      app.use(
        '/public',
        createPublicRouter(anonScoring, undefined, { publicAppUrl: 'https://app.example.com' }),
      );
      app.use(errorHandler);

      const res = await request(app).get('/public/robots.txt');

      expect(res.status).toBe(200);
      expect(res.text).toContain('User-agent: *');
      expect(res.text).toContain('Sitemap: https://app.example.com/public/sitemap.xml');
      expect(res.headers['cache-control']).toContain('public');
    });

    it('robots.txt Sitemap falls back to the request origin', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await request(app).get('/public/robots.txt').set('Host', 'selfhost.example.com');

      expect(res.text).toContain('Sitemap: http://selfhost.example.com/public/sitemap.xml');
    });

    it('serves security.txt with the configured contact and an expiry in the future', async () => {
      const app = express();
      app.get(
        '/.well-known/security.txt',
        createSecurityTxtHandler({
          publicAppUrl: 'https://app.example.com',
          securityContact: 'security@example.com',
        }),
      );

      const res = await request(app).get('/.well-known/security.txt');

      expect(res.status).toBe(200);
      expect(res.text).toContain('Contact: mailto:security@example.com');
      expect(res.text).toContain('Canonical: https://app.example.com/.well-known/security.txt');
      const expires = res.text.match(/^Expires: (.+)$/m)?.[1];
      expect(expires).toBeDefined();
      expect(new Date(expires as string).getTime()).toBeGreaterThan(Date.now());
    });

    it('returns 404 when no security contact is configured', async () => {
      const app = express();
      app.get('/.well-known/security.txt', createSecurityTxtHandler());

      const res = await request(app).get('/.well-known/security.txt');

      expect(res.status).toBe(404);
    });

    it('renderDomainPage footer and Organization JSON-LD use the configured site URL', () => {
      const html = renderDomainPage(
        'example.com',
        makeScoreResult(),
        { verdict: 'clear', verifiedSources: ['USPTO'] },
        'https://custom.app',
      );
      expect(html).toContain('href="https://custom.app"');
      expect(html).toContain('"url":"https://custom.app"');
      expect(html).not.toContain('dominus.app');
    });
  });

  describe('links opened from an email', () => {
    function appWith(options: Parameters<typeof createPublicRouter>[2]): express.Express {
      const app = express();
      app.use(express.json());
      app.use('/public', createPublicRouter(anonScoring, undefined, options));
      app.use(errorHandler);
      return app;
    }

    it('a mail scanner opening the unsubscribe link changes nothing; the button does', async () => {
      const unsubscribe = vi.fn().mockResolvedValue(true);
      const app = appWith({ unsubscribe });
      const url = '/public/unsubscribe?t=abcdefghijklmnopqrstuvwx&kind=digest';

      const page = await request(app).get(url);
      expect(page.status).toBe(200);
      expect(page.text).toContain('<form method="post"');
      expect(unsubscribe).not.toHaveBeenCalled();

      const done = await request(app).post(url).type('form').send('List-Unsubscribe=One-Click');
      expect(done.status).toBe(200);
      expect(unsubscribe).toHaveBeenCalledWith('abcdefghijklmnopqrstuvwx', 'digest');
    });

    it('serves the calendar of a known feed token and 404s any other', async () => {
      const app = appWith({
        calendarFeed: (token) =>
          Promise.resolve(token === 'abcdefghijklmnopqrstuvwx' ? 'BEGIN:VCALENDAR' : undefined),
      });
      const ok = await request(app).get('/public/calendar/abcdefghijklmnopqrstuvwx.ics');
      expect(ok.status).toBe(200);
      expect(ok.headers['content-type']).toContain('text/calendar');
      const unknown = await request(app).get('/public/calendar/zzzzzzzzzzzzzzzzzzzzzzzz.ics');
      expect(unknown.status).toBe(404);
    });

    it('an unknown unsubscribe token is a 404', async () => {
      const app = appWith({ unsubscribe: vi.fn().mockResolvedValue(false) });
      const res = await request(app).post(
        '/public/unsubscribe?t=abcdefghijklmnopqrstuvwx&kind=alerts',
      );
      expect(res.status).toBe(404);
    });

    it('opening the waitlist confirmation link does not confirm by itself', async () => {
      const confirm = vi.fn().mockResolvedValue(true);
      const withdraw = vi.fn().mockResolvedValue(true);
      const app = appWith({
        waitlistService: { canAccept: true, confirm, withdraw } as never,
      });
      const token = 'a'.repeat(32);

      await request(app).get(`/public/waitlist/confirm?token=${token}`);
      await request(app).get(`/public/waitlist/withdraw?token=${token}`);
      expect(confirm).not.toHaveBeenCalled();
      expect(withdraw).not.toHaveBeenCalled();

      const res = await request(app).post(`/public/waitlist/confirm?token=${token}`);
      expect(res.status).toBe(200);
      expect(confirm).toHaveBeenCalledWith(token);
    });
  });

  describe('Rate Limiting', () => {
    it('gives the 10-row renewal check a smaller budget than a single score', async () => {
      const app = express();
      app.use(express.json());
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);
      const body = { rows: [{ domain: 'example.com', renewalCost: 12 }] };

      for (let i = 0; i < 3; i++) {
        const ok = await request(app).post('/public/renewal-check').send(body);
        expect(ok.status).toBe(200);
      }
      const limited = await request(app).post('/public/renewal-check').send(body);
      expect(limited.status).toBe(429);
      // The single-score POST budget is untouched.
      const score = await request(app).post('/public/scores').send({ domain: 'example.com' });
      expect(score.status).toBe(201);
    });

    it('applies rate limiting headers', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await request(app).get('/public/sitemap.xml');

      expect(res.headers['ratelimit-limit']).toBeDefined();
      expect(res.headers['ratelimit-remaining']).toBeDefined();
    });

    it('honours a configured public per-IP cap (rateLimits.publicMax)', async () => {
      const app = express();
      app.use(
        '/public',
        createPublicRouter(anonScoring, undefined, {
          rateLimits: { publicWindowMs: 60_000, publicMax: 1 },
        }),
      );
      app.use(errorHandler);

      const first = await request(app).get('/public/sitemap.xml');
      expect(first.status).toBe(200);

      const second = await request(app).get('/public/sitemap.xml');
      expect(second.status).toBe(429);
    });

    it('honours a configured per-domain cap (rateLimits.perDomainMax)', async () => {
      const app = express();
      app.use(
        '/public',
        createPublicRouter(anonScoring, undefined, {
          rateLimits: { perDomainWindowMs: 60_000, perDomainMax: 1 },
        }),
      );
      app.use(errorHandler);

      const first = await request(app).get('/public/domain/example.com');
      expect(first.status).toBe(200);

      const second = await request(app).get('/public/domain/example.com');
      expect(second.status).toBe(429);
    });

    it('honours a configured POST cap (rateLimits.postMax)', async () => {
      const app = express();
      app.use(express.json());
      app.use(
        '/public',
        createPublicRouter(anonScoring, undefined, {
          rateLimits: { postWindowMs: 60_000, postMax: 1 },
        }),
      );
      app.use(errorHandler);

      const first = await request(app).post('/public/scores').send({ domain: 'example.com' });
      expect(first.status).toBe(201);

      const second = await request(app).post('/public/scores').send({ domain: 'other.com' });
      expect(second.status).toBe(429);
    });

    it('falls back to the default caps when no rateLimits are provided', async () => {
      const app = express();
      app.use(express.json());
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await request(app).post('/public/scores').send({ domain: 'example.com' });

      expect(res.status).toBe(201);
      expect(res.headers['ratelimit-limit']).toBeDefined();
    });
  });

  describe('GET /public/for-sale/:domain (ADR-0083 M2)', () => {
    function makeDomainSiteRepoStub(site: Record<string, unknown> | null): {
      findByDomainPublic: ReturnType<typeof vi.fn>;
      listForSitemap: ReturnType<typeof vi.fn>;
      upsert: ReturnType<typeof vi.fn>;
      delete: ReturnType<typeof vi.fn>;
    } {
      return {
        findByDomainPublic: vi.fn().mockResolvedValue(site),
        listForSitemap: vi.fn().mockResolvedValue(site ? [site] : []),
        upsert: vi.fn().mockResolvedValue(undefined),
        delete: vi.fn().mockResolvedValue(undefined),
      };
    }

    const publishedSite = {
      domain: 'vintagecoffee.com',
      headline: 'vintagecoffee.com is for sale',
      summary: 'Available for purchase. Asking price €1,200.',
      askingPriceEur: 1200,
      scoreJson: JSON.stringify({
        expectedValue: 400,
        confidence: 0.6,
        suggestedListPrice: 1200,
        weightedScore: 0.55,
      }),
      contact: 'owner@example.com',
      publishedAt: '2026-10-13 10:00:00',
      updatedAt: '2026-10-13 10:00:00',
    };

    it('renders the for-sale HTML page without claiming verified ownership', async () => {
      const app = express();
      app.use(
        '/public',
        createPublicRouter(anonScoring, undefined, {
          domainSiteRepo: makeDomainSiteRepoStub(publishedSite) as never,
        }),
      );
      app.use(errorHandler);

      const res = await request(app)
        .get('/public/for-sale/vintagecoffee.com')
        .set('Accept', 'text/html');

      expect(res.status).toBe(200);
      expect(res.text).toContain('vintagecoffee.com');
      expect(res.text).toContain('listed for sale through this deployment');
      expect(res.text).toContain('€1200');
      // No structured Offer: the deployment cannot prove title to the domain.
      expect(res.text).not.toContain('"@type":"Offer"');
      expect(res.text).toContain('mailto:owner%40example.com');
    });

    it('returns JSON when JSON is accepted', async () => {
      const app = express();
      app.use(
        '/public',
        createPublicRouter(anonScoring, undefined, {
          domainSiteRepo: makeDomainSiteRepoStub(publishedSite) as never,
        }),
      );
      app.use(errorHandler);

      const res = await acceptJson(request(app).get('/public/for-sale/vintagecoffee.com'));

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('askingPriceEur', 1200);
      expect(res.body).toHaveProperty('score');
    });

    it('returns 404 when no page is published for the domain', async () => {
      const app = express();
      app.use(
        '/public',
        createPublicRouter(anonScoring, undefined, {
          domainSiteRepo: makeDomainSiteRepoStub(null) as never,
        }),
      );
      app.use(errorHandler);

      const res = await acceptJson(request(app).get('/public/for-sale/other.com'));
      expect(res.status).toBe(404);
    });

    it('returns 404 when no site repository is configured', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await acceptJson(request(app).get('/public/for-sale/vintagecoffee.com'));
      expect(res.status).toBe(404);
    });

    it('includes for-sale pages in the sitemap', async () => {
      const app = express();
      app.use(
        '/public',
        createPublicRouter(anonScoring, undefined, {
          domainSiteRepo: makeDomainSiteRepoStub(publishedSite) as never,
        }),
      );
      app.use(errorHandler);

      const res = await request(app).get('/public/sitemap.xml');
      expect(res.status).toBe(200);
      expect(res.text).toContain('/public/for-sale/vintagecoffee.com');
    });
  });

  describe('IndexNow key file (ADR-0083 M2)', () => {
    it('serves the key as plain text at /<key>.txt', async () => {
      const handler = createIndexNowKeyHandler({ indexNowKey: 'abc123def456abc123def456' });
      const res = await request(express().get('/:key.txt', handler)).get(
        '/abc123def456abc123def456.txt',
      );

      expect(res.status).toBe(200);
      expect(res.text).toBe('abc123def456abc123def456');
      expect(res.headers['content-type']).toContain('text/plain');
    });

    it('returns 404 for a non-matching filename', async () => {
      const handler = createIndexNowKeyHandler({ indexNowKey: 'abc123def456abc123def456' });
      const res = await request(express().get('/:key.txt', handler)).get('/wrong.txt');

      expect(res.status).toBe(404);
    });

    it('returns 404 when no key is configured', async () => {
      const handler = createIndexNowKeyHandler({});
      const res = await request(express().get('/:key.txt', handler)).get('/abc123def456.txt');

      expect(res.status).toBe(404);
    });
  });

  describe('GET /public/legal', () => {
    const legalContent = buildLegalContent({
      identity: identityFromConfig({
        LEGAL_ENTITY_NAME: 'Example Operator SRL',
        LEGAL_ENTITY_KIND: 'company',
        LEGAL_REGISTERED_ADDRESS: 'Via Roma 1, 00100 Roma (RM), Italy',
        LEGAL_VAT_ID: 'IT12345678901',
        LEGAL_CONTACT_EMAIL: 'hello@example.it',
        LEGAL_PRIVACY_EMAIL: 'privacy@example.it',
      }),
      cloudMode: true,
    });

    it('serves the three documents without authentication', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring, undefined, { legalContent }));
      app.use(errorHandler);

      const res = await request(app).get('/public/legal');

      expect(res.status).toBe(200);
      expect(res.body.mode).toBe('cloud');
      expect(res.body.documents.map((d: { slug: string }) => d.slug)).toEqual([
        'legal-notice',
        'terms',
        'privacy',
      ]);
      expect(JSON.stringify(res.body)).toContain('IT12345678901');
    });

    it('returns 404 when no legal content is configured', async () => {
      const app = express();
      app.use('/public', createPublicRouter(anonScoring));
      app.use(errorHandler);

      const res = await request(app).get('/public/legal');

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    });
  });

  describe('attribution pages', () => {
    const app = express();
    app.use('/public', createPublicRouter(anonScoring));
    app.use(errorHandler);

    it('serves the data sources the legal notice promises', async () => {
      const res = await request(app).get('/public/data-sources');
      expect(res.status).toBe(200);
      expect(res.text).toContain('Data sources and attribution');
      expect(res.text).toContain('USPTO');
      expect(res.text).toContain('NameBio');
      expect(res.text).toContain('not appraisals, offers or investment advice');
    });

    it('serves the third-party notices from the shipped file', async () => {
      const res = await request(app).get('/public/third-party-notices');
      expect(res.status).toBe(200);
      expect(res.text).toContain('Third-Party Notices');
      expect(res.text).toContain('libvips');
    });

    it('serves the generated DPA when the operator identity is complete', async () => {
      const generatedApp = express();
      generatedApp.use(
        '/public',
        createPublicRouter(anonScoring, undefined, {
          legalContent: buildLegalContent({
            identity: identityFromConfig({
              LEGAL_ENTITY_NAME: 'Example Operator SRL',
              LEGAL_ENTITY_KIND: 'company',
              LEGAL_REGISTERED_ADDRESS: 'Via Roma 1, 00100 Roma (RM), Italy',
              LEGAL_VAT_ID: 'IT12345678901',
              LEGAL_CONTACT_EMAIL: 'hello@example.it',
              LEGAL_PRIVACY_EMAIL: 'privacy@example.it',
            }),
            cloudMode: true,
            paidService: true,
          }),
        }),
      );
      generatedApp.use(errorHandler);
      const res = await request(generatedApp).get('/public/dpa');
      expect(res.status).toBe(200);
      expect(res.text).toContain('Data processing agreement');
      expect(res.text).toContain('Example Operator SRL');
      expect(res.text).not.toContain('[●]');
    });

    it('does not publish an unfilled DPA template', async () => {
      const res = await request(app).get('/public/dpa');
      expect(res.status).toBe(404);
    });

    it('serves the AGPL text', async () => {
      const res = await request(app).get('/public/license');
      expect(res.status).toBe(200);
      expect(res.text).toContain('GNU AFFERO GENERAL PUBLIC LICENSE');
    });
  });
});
