// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { PostgresAdapter } from '../../provider/postgres-adapter.js';
import { MetricsRepository } from '../metrics-repository.js';
import { PipelineRunsRepository } from '../pipeline-runs-repository.js';
import { PruneHandler } from '../../../jobs/handlers/prune-handler.js';
import { runWithTenant } from '../../../utils/tenant-context.js';

const PG_URL = process.env.DATABASE_URL ?? '';

// The strict RLS policy (migration 0070) rejects the column DEFAULT, so an
// INSERT that does not name tenant_id fails on PostgreSQL only: every
// Cloud pipeline run failed after it had finished, and PRUNE never ran.
describe.runIf(PG_URL)('Cloud writes under strict RLS', () => {
  let adapter: PostgresAdapter;

  beforeEach(async () => {
    adapter = await PostgresAdapter.create(PG_URL);
  });

  afterEach(async () => {
    if (adapter?.isOpen()) await adapter.close();
  });

  it('stores the stage metrics of a run under the tenant context', async () => {
    const runId = `rls-metrics-${Date.now()}`;
    await runWithTenant('tenant-metrics', async () => {
      await new PipelineRunsRepository(adapter).insert({
        runId,
        startedAt: new Date().toISOString(),
        hostVersion: 'test',
        retainedUntil: new Date(Date.now() + 86400000).toISOString(),
      });
      const stored = await new MetricsRepository(adapter).insertBatch(runId, [
        { stageName: 'ScoringStage', passed: 1, filtered: 0, durationMs: 5, error: false },
      ]);
      expect(stored).toBe(1);
    });
  });

  it('prunes offers without comparing text to a timestamp', async () => {
    const handler = new PruneHandler({
      candidateRepo: { pruneRescoreCandidates: async () => 0 },
      scoringRepo: { pruneByRunIdPrefix: async () => 0 },
      pipelineRunsRepo: { pruneBefore: async () => 0 },
      providerCacheRepo: { pruneExpired: async () => 0 },
      jobQueueRepo: { deleteCompleted: async () => 0 },
      db: null,
      provider: adapter,
      publicScoresRetentionDays: 90,
      eventsRetentionDays: 180,
    } as never);
    await runWithTenant('tenant-prune', async () => {
      await expect(handler.handle({ maxAgeDays: 30 })).resolves.toBeDefined();
    });
  });
});
