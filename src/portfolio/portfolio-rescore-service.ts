// SPDX-License-Identifier: AGPL-3.0-only
import type { FxRateProvider } from '../providers/fx/ecb-fx-rate-provider.js';
import { loadRenewalToEur } from './renewal-cost.js';
import { randomUUID } from 'node:crypto';
import { toBatches } from '../utils/array.js';
import type { PortfolioEntry } from '../types/portfolio.js';
import type { ScoringEngine } from '../scoring/scoring-engine.js';
import {
  hasMarketEvidence,
  hasMonetaryEvidence,
  isTrademarkClear,
} from '../scoring/decision-contract.js';
import { GateVerdict, type TrademarkGate } from '../trademark/trademark-gate.js';
import type { CandidateRepository } from '../db/repositories/candidate-repository.js';
import type { ScoringRepository } from '../db/repositories/scoring-repository.js';
import { CandidateSource, CandidateStatus } from '../types/candidate.js';
import { getLogger } from '../logger.js';

export interface RescoreOutcome {
  domain: string;
  weightedScore: number;
  calibratedScore: number;
  suggestedListPrice: number;
  hasMarketEvidence?: boolean;
  expectedValue: number;
  confidence: number;
  trademarkClear: boolean;
  trademarkPartial?: boolean;
  trademarkVerdict: GateVerdict;
  verifiedSources: string[];
  matchedMark?: string | undefined;
  error?: string | undefined;
}

export interface RescoreSummary {
  results: RescoreOutcome[];
  totalDurationMs: number;
}

export const RESCORE_RUN_ID_PREFIX = 'portfolio-rescore-';

/** Default retention: rescore entries older than this are pruned. */
export const RESCORE_RETENTION_DAYS = 180;

export class PortfolioRescoreService {
  constructor(
    private readonly engine: ScoringEngine,
    private readonly gate: TrademarkGate,
    private readonly candidateRepo: CandidateRepository,
    private readonly scoringRepo: ScoringRepository,
    private readonly concurrency: number = 5,
    private readonly retentionDays: number = RESCORE_RETENTION_DAYS,
    private readonly fx?: FxRateProvider,
  ) {}

  /**
   * `onBatch` receives each batch as soon as it is done: hundreds of domains
   * take hours at the demand source's pace, too long to keep only in memory.
   */
  async rescore(
    entries: PortfolioEntry[],
    onBatch?: (results: RescoreOutcome[]) => Promise<void>,
  ): Promise<RescoreSummary> {
    const start = Date.now();
    const results: RescoreOutcome[] = [];
    const runId = `${RESCORE_RUN_ID_PREFIX}${randomUUID()}`;

    const batches = toBatches(entries, this.concurrency);
    for (const batch of batches) {
      const entryByIndex = new Map<number, PortfolioEntry>();
      const promises = batch.map((entry, idx) => {
        entryByIndex.set(idx, entry);
        return this.rescoreOne(entry, runId);
      });
      const settled = await Promise.allSettled(promises);
      const done = results.length;

      for (let idx = 0; idx < settled.length; idx++) {
        const result = settled[idx]!;
        if (result.status === 'fulfilled') {
          results.push(result.value);
        } else {
          const errMsg =
            result.reason instanceof Error ? result.reason.message : String(result.reason);
          const entry = entryByIndex.get(idx);
          if (entry !== undefined) {
            results.push({
              domain: entry.domain,
              weightedScore: 0,
              calibratedScore: 0,
              suggestedListPrice: 0,
              expectedValue: 0,
              confidence: 0,
              trademarkClear: false,
              trademarkVerdict: GateVerdict.Unverified,
              verifiedSources: [],
              error: errMsg,
            });
          }
        }
      }
      await onBatch?.(results.slice(done));
    }

    return { results, totalDurationMs: Date.now() - start };
  }

  /**
   * Prune scoring_runs rows older than the configured retention window
   * whose run_id starts with the rescore prefix. Called on scheduler or
   * explicitly via CLI maintenance.
   */
  async pruneRetention(): Promise<number> {
    const cutoff = new Date(Date.now() - this.retentionDays * 24 * 60 * 60 * 1000).toISOString();
    const prefix = `${RESCORE_RUN_ID_PREFIX}%`;
    const pruned = await this.scoringRepo.pruneByRunIdPrefix(prefix, cutoff);
    getLogger().info(
      { pruned, retentionDays: this.retentionDays },
      'Pruned stale rescore scoring_runs',
    );
    return pruned;
  }

  private async rescoreOne(entry: PortfolioEntry, runId: string): Promise<RescoreOutcome> {
    try {
      const renewal = (await loadRenewalToEur([entry], this.fx))(entry);
      const score = await this.engine.score({
        domain: entry.domain,
        isCloseout: false,
        renewalCost: renewal?.eur,
        waitForDemand: true,
      });

      // Collect provider errors from signal status for observability
      const providerErrors = score.signalStatus
        .filter((s) => !s.available && s.error !== undefined)
        .map((s) => `${s.name}: ${s.error}`);

      const gate = await this.gate.check(entry.domain);

      const candidateId = await this.ensureRescoreCandidate(entry, runId);
      await this.scoringRepo.insert(candidateId, runId, score);

      return {
        domain: entry.domain,
        weightedScore: score.weightedScore,
        calibratedScore: Math.round(score.weightedScore * 100),
        // Persisted only with a comparable-sales range (0 = no evidence).
        suggestedListPrice: hasMonetaryEvidence(score) ? score.suggestedListPrice : 0,
        hasMarketEvidence: hasMarketEvidence(score),
        expectedValue: hasMonetaryEvidence(score) ? score.expectedValue : 0,
        confidence: score.confidence,
        trademarkClear: isTrademarkClear(gate),
        trademarkPartial: gate.partial === true,
        trademarkVerdict: gate.verdict,
        verifiedSources: gate.verifiedSources,
        matchedMark: gate.matchedMark,
        ...(providerErrors.length > 0 ? { error: providerErrors.join('; ') } : {}),
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        domain: entry.domain,
        weightedScore: 0,
        calibratedScore: 0,
        suggestedListPrice: 0,
        expectedValue: 0,
        confidence: 0,
        trademarkClear: false,
        trademarkVerdict: GateVerdict.Unverified,
        verifiedSources: [],
        error: message,
      };
    }
  }

  private async ensureRescoreCandidate(entry: PortfolioEntry, runId: string): Promise<number> {
    await this.candidateRepo.upsert({
      domain: entry.domain,
      tld: entry.tld,
      source: CandidateSource.PortfolioRescore,
      status: CandidateStatus.Scored,
      isPremium: false,
      pipelineRunId: runId,
    });
    const row = await this.candidateRepo.findByDomain(entry.domain);
    if (row === null || row.id === undefined) {
      throw new Error(
        `Failed to upsert rescore candidate for ${entry.domain} — upsert succeeded but no row found`,
      );
    }
    return row.id;
  }
}
