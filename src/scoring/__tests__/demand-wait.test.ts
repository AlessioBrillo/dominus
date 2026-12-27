// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildKeywordProvider } from '../../app/provider-factory.js';
import type { Config } from '../../config.js';
import type { ProviderCacheRepository } from '../../db/repositories/provider-cache-repository.js';
import type { CompsProvider } from '../../providers/comps/comps-provider.js';
import { ScoringEngine } from '../scoring-engine.js';
import type { ScoreResult, SignalStatusItem } from '../../types/score.js';

const SLOT_MS = 15_000;
const NAMES = ['silverpeak.com', 'oakharbor.com', 'redlantern.com', 'blueorchard.com'];

const mockFetch = vi.fn();
const answer = (sales: number): Response =>
  new Response(JSON.stringify({ data: { exact: { sale_count: sales, price_avg: 900 } } }));

function build(): { engine: ScoringEngine; rows: Map<string, string> } {
  const rows = new Map<string, string>();
  const repo = {
    get: (key: string) => Promise.resolve(rows.get(key) ?? null),
    set: (key: string, _name: string, value: string) => {
      rows.set(key, value);
      return Promise.resolve();
    },
  } as unknown as ProviderCacheRepository;
  const { cached } = buildKeywordProvider(
    { KEYWORD_PROVIDER: 'namebio-retailstats', PROVIDER_MEMORY_CACHE_SIZE: 0 } as Config,
    repo,
  );
  const comps = { getSales: () => Promise.resolve([]) } as unknown as CompsProvider;
  return { engine: new ScoringEngine(cached, comps), rows };
}

const demand = (score: ScoreResult): SignalStatusItem | undefined =>
  score.signalStatus.find((s) => s.name === 'commercial');

/** NameBio allows one lookup every 15 seconds: nobody waits for that queue. */
describe('waiting for measured demand', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', mockFetch);
    mockFetch.mockReset().mockImplementation(() => Promise.resolve(answer(40)));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('answers four visitors at once within seconds and says demand is pending', async () => {
    const { engine } = build();
    const done: ScoreResult[] = [];
    for (const domain of NAMES) {
      void engine.score({ domain, isCloseout: false }).then((score) => done.push(score));
    }
    await vi.advanceTimersByTimeAsync(3_000);

    expect(done).toHaveLength(4);
    expect(done.filter((score) => demand(score)?.available)).toHaveLength(1);
    expect(done.filter((score) => demand(score)?.pending)).toHaveLength(3);
  });

  it('keeps the lookup running, so the next visit has the measurement', async () => {
    const { engine } = build();
    await Promise.all([
      vi.advanceTimersByTimeAsync(3_000),
      ...NAMES.map((domain) => engine.score({ domain, isCloseout: false })),
    ]);
    await vi.advanceTimersByTimeAsync(4 * SLOT_MS);

    const again = await engine.score({ domain: NAMES[3]!, isCloseout: false });
    expect(demand(again)).toMatchObject({ available: true });
    expect(demand(again)?.pending).toBeUndefined();
    expect(mockFetch).toHaveBeenCalledTimes(4);
  });

  it('waits for the measurement when the caller is a background job', async () => {
    const { engine } = build();
    const scores = Promise.all(
      NAMES.map((domain) => engine.score({ domain, isCloseout: false, waitForDemand: true })),
    );
    await vi.advanceTimersByTimeAsync(4 * SLOT_MS);
    for (const score of await scores) expect(demand(score)).toMatchObject({ available: true });
  });

  it('does not remember an outage: the next lookup asks again', async () => {
    const { engine, rows } = build();
    mockFetch.mockImplementationOnce(() => Promise.resolve(new Response('', { status: 503 })));
    await engine.score({ domain: NAMES[0]!, isCloseout: false });
    expect(rows.size).toBe(0);

    await vi.advanceTimersByTimeAsync(SLOT_MS);
    const again = await engine.score({ domain: NAMES[0]!, isCloseout: false });
    expect(demand(again)).toMatchObject({ available: true });
  });
});
