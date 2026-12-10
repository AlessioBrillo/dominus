// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import type {
  MetricsSnapshot,
  StageMetrics,
  ProviderMetrics,
  ProviderErrorMetric,
  TrademarkGateVerdict,
  HistogramSample,
} from '../types/metrics.js';
import type { DnsBreakerStats } from '../providers/dns/dns-breaker.js';
import type { UnboundHostDnssecResult } from '../providers/dns/unbound-resolver.js';

/**
 * Default latency buckets (ms) for the SLO histograms (ADR-0064): span the
 * DNS lookup timeout default (1500 ms) and the RDAP timeout default
 * (10 s), leaving headroom for configured timeouts.
 */
export const DEFAULT_HISTOGRAM_BUCKETS_MS = [
  5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10_000, 30_000,
];

/** Stable key for a histogram sample: name + sorted, escaped labels. */
function histogramKey(name: string, labels: Record<string, string>): string {
  const entries = Object.entries(labels).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const escaped = entries
    .map(
      ([k, v]) => `${k}="${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`,
    )
    .join(',');
  return `${name}{${escaped}}`;
}

function readVersion(): string {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const pkgPath = join(here, '..', '..', 'package.json');
    const raw = readFileSync(pkgPath, 'utf-8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    return typeof parsed.version === 'string' ? parsed.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export class MetricsCollector {
  #stageMetrics: Map<string, StageMetrics> = new Map();
  #providerMetrics: Map<string, ProviderMetrics> = new Map();
  #totalRuns = 0;
  #totalCandidatesEvaluated = 0;
  #totalRecommended = 0;
  #lastRunAt: string | null = null;
  #lastRunDurationMs: number | null = null;
  #dnsBreakerOpen = 0;
  #dnsBreakerClosed = 0;
  #dnsBreakerHalfOpen = 0;
  #dnsBreakerTotal = 0;
  #dnsBreakersObserved = false;
  /** Boot-time disjointness checks that ran without full DoH IP resolution
   *  (ADR-0065): the strongest overlap check silently degrades to the
   *  hostname/operator hints when the system resolver is slow at boot. */
  #dnsDisjointnessResolutionPartial = 0;
  #dnsDisjointnessObserved = false;
  /** DNS operator map version (for staleness alerting). */
  #dnsOperatorMapVersion: string | null = null;
  /** DNS operator map source (embedded/registry). */
  #dnsOperatorMapSource: string | null = null;
  #rdapConsensusVerified = 0;
  #rdapConsensusDisagreed = 0;
  #rdapConsensusUnverifiable = 0;
  #rdapConsensusWhoisRescued = 0;
  #rdapConsensusOriginOverlap = 0;
  #rdapConsensusOriginGuardUnavailable = 0;
  #rdapConsensusDegradedRuns = 0;
  #rdapConsensusLastDegraded = false;
  #rdapConsensusObserved = false;
  #rdapBootstrapOk: boolean | null = null;
  #rdapBootstrapFailures = 0;
  #rdapBootstrapLastSuccessAtMs: number | null = null;
  #rdapBootstrapNextRetryAtMs: number | null = null;
  #rdapBootstrapObserved = false;
  #tmGateClear = 0;
  #tmGateBlocked = 0;
  #tmGateUnverified = 0;
  #tmGatePartial = 0;
  #tmGateUsptoFailures = 0;
  #tmGateEuipoFailures = 0;
  #tmGateObserved = false;
  /** Unbound DNSSEC validation loss events (ADR-0072). */
  #unboundDnssecValidationLost = 0;
  #unboundDnssecValidationRecovered = 0;
  /** Unbound all hosts unhealthy events (ADR-0075 multi-host failover). */
  #unboundAllHostsUnhealthy = 0;
  /** Unbound DNSSEC state restored from persistent cache at startup (ADR-0078). */
  #unboundDnssecStateRestored = 0;
  /** Unbound persistent cache purges on DNSSEC validation loss (ADR-0078). */
  #unboundCachePurged = 0;
  /** Unbound quorum evaluations (ADR-0078). */
  #unboundQuorumEvaluated = 0;
  /** USPTO WAF block rate (exposed as gauge for alerting). */
  #usptoWafBlockRate = 0;
  /** USPTO total request count. */
  #usptoRequestCount = 0;
  /** USPTO WAF block count. */
  #usptoWafBlockCount = 0;
  /** Unbound resolver metrics (ADR-0072). */
  #unboundTotalQueries = 0;
  #unboundTotalDurationMs = 0;
  #unboundRegistered = 0;
  #unboundAvailable = 0;
  #unboundUnknown = 0;
  #unboundDnssecValid = 0;
  #unboundDnssecBogus = 0;
  #unboundCacheHits = 0;
  #unboundObserved = false;
  /** Pipeline run degradation counter (for alerting). */
  #pipelineDegradedRuns = 0;
  /** Stage timeout and run counters per stage (for timeout rate alerting). */
  #stageTimeouts: Map<string, number> = new Map();
  #stageRuns: Map<string, number> = new Map();
  #backupLastSuccessAtMs: number | null = null;
  #pitrWalLagBytes: number | null = null;
  #pitrBaseBackupAgeHours: number | null = null;
  #pitrArchivingActive: boolean | null = null;
  #pitrCheckedAtMs: number | null = null;
  #anonTrademarkHits = 0;
  #anonTrademarkBlocked = 0;
  #anonTrademarkObserved = false;
  #histograms: Map<string, HistogramSample> = new Map();

  /** Record one observation into a latency histogram (SLO observability,
   *  ADR-0064). Non-finite or negative samples are dropped; labels must be
   *  low-cardinality (transport/endpoint/verdict/role, server names). */
  recordHistogram(
    name: string,
    valueMs: number,
    labels: Record<string, string>,
    bucketsMs: number[] = DEFAULT_HISTOGRAM_BUCKETS_MS,
  ): void {
    if (!Number.isFinite(valueMs) || valueMs < 0) return;
    const key = histogramKey(name, labels);
    const existing =
      this.#histograms.get(key) ??
      ({
        name,
        labels: { ...labels },
        bucketCounts: new Array(bucketsMs.length).fill(0),
        bucketsMs: [...bucketsMs],
        count: 0,
        sum: 0,
      } as HistogramSample);
    existing.count++;
    existing.sum += valueMs;
    for (let i = 0; i < existing.bucketCounts.length; i++) {
      if (valueMs <= (existing.bucketsMs[i] ?? Infinity)) {
        existing.bucketCounts[i] = (existing.bucketCounts[i] ?? 0) + 1;
      }
    }
    this.#histograms.set(key, existing);
  }

  recordStage(
    stageName: string,
    passed: number,
    filtered: number,
    durationMs: number,
    error: boolean,
    retries?: number,
    _errorCodes?: string[],
  ): void {
    const existing = this.#stageMetrics.get(stageName) ?? {
      stageName,
      totalDurationMs: 0,
      totalPassed: 0,
      totalFiltered: 0,
      runCount: 0,
      lastRunAt: null,
      errorCount: 0,
      totalRetries: 0,
    };
    existing.totalDurationMs += durationMs;
    existing.totalPassed += passed;
    existing.totalFiltered += filtered;
    existing.runCount++;
    existing.lastRunAt = new Date().toISOString();
    if (error) existing.errorCount++;
    if (retries) existing.totalRetries = (existing.totalRetries ?? 0) + retries;
    this.#stageMetrics.set(stageName, existing);
  }

  recordPipelineRun(totalCandidates: number, recommended: number, durationMs: number): void {
    this.#totalRuns++;
    this.#totalCandidatesEvaluated += totalCandidates;
    this.#totalRecommended += recommended;
    this.#lastRunAt = new Date().toISOString();
    this.#lastRunDurationMs = durationMs;
  }

  /** Record the current DNS circuit-breaker state counts (fed by the shared
   *  registry's onChange hook, wired in the composition root, ADR-0059).
   *  Snapshot-based, not cumulative: each interaction overwrites the counts. */
  recordDnsBreakers(stats: DnsBreakerStats): void {
    this.#dnsBreakerOpen = stats.open;
    this.#dnsBreakerClosed = stats.closed;
    this.#dnsBreakerHalfOpen = stats.halfOpen;
    this.#dnsBreakerTotal = stats.total;
    this.#dnsBreakersObserved = true;
  }

  /** Record per-run 2-of-2 RDAP consensus tallies (fed by the pipeline
   *  orchestrator from the stage's rdapConsensusStats, ADR-0058). */
  recordRdapConsensus(stats: {
    verified: number;
    disagreed: number;
    unverifiable: number;
    degraded: boolean;
    whoisRescued?: number;
    originOverlap?: number;
    originGuardUnavailable?: number;
  }): void {
    this.#rdapConsensusVerified += stats.verified;
    this.#rdapConsensusDisagreed += stats.disagreed;
    this.#rdapConsensusUnverifiable += stats.unverifiable;
    this.#rdapConsensusWhoisRescued += stats.whoisRescued ?? 0;
    this.#rdapConsensusOriginOverlap += stats.originOverlap ?? 0;
    this.#rdapConsensusOriginGuardUnavailable += stats.originGuardUnavailable ?? 0;
    this.#rdapConsensusObserved = true;
    this.#rdapConsensusLastDegraded = stats.degraded;
    if (stats.degraded) this.#rdapConsensusDegradedRuns++;
  }

  /** Record the outcome of the RDAP consensus probe at startup (ADR-0077).
   *  Called when the consensus second provider is probed for readiness. */
  recordRdapConsensusProbe(stats: {
    success: boolean;
    failOpen: boolean;
    probedTlds: string[];
  }): void {
    this.recordHistogram(
      'dominus_rdap_consensus_probe_total',
      1,
      {
        success: String(stats.success),
        fail_open: String(stats.failOpen),
      },
      [1],
    );
    for (const tld of stats.probedTlds) {
      this.recordHistogram('dominus_rdap_consensus_probe_tld_total', 1, { tld }, [1]);
    }
  }

  /** Record the latest IANA RDAP bootstrap refresh outcome (fed by the
   *  bootstrap's subscribeStatus listener, ADR-0058). */
  recordRdapBootstrap(status: {
    ok: boolean;
    consecutiveFailures: number;
    lastSuccessAtMs: number | null;
    nextRetryAtMs: number | null;
  }): void {
    this.#rdapBootstrapObserved = true;
    this.#rdapBootstrapOk = status.ok;
    this.#rdapBootstrapFailures = status.consecutiveFailures;
    this.#rdapBootstrapLastSuccessAtMs = status.lastSuccessAtMs;
    this.#rdapBootstrapNextRetryAtMs = status.nextRetryAtMs;
  }

  /** Record the outcome of a single trademark-gate check (fed by the gate's
   *  onResult telemetry callback, wired in the composition root). */
  recordTrademarkGate(stats: {
    verdict: TrademarkGateVerdict;
    partial?: boolean | undefined;
    usptoOk: boolean;
    euipoOk: boolean;
  }): void {
    this.#tmGateObserved = true;
    // A partial screen is not clear: it is counted only under partial.
    if (stats.verdict === 'clear' && stats.partial) {
      this.#tmGatePartial++;
    } else if (stats.verdict === 'clear') {
      this.#tmGateClear++;
    } else if (stats.verdict === 'blocked') {
      this.#tmGateBlocked++;
    } else {
      this.#tmGateUnverified++;
    }
    if (!stats.usptoOk) this.#tmGateUsptoFailures++;
    if (!stats.euipoOk) this.#tmGateEuipoFailures++;
  }

  recordProviderError(providerName: string, method: string, errorCode: string): void {
    const existing = this.#providerMetrics.get(providerName) ?? {
      providerName,
      totalCalls: 0,
      totalErrors: 0,
      lastCallDurationMs: null,
      lastErrorAt: null,
      currentErrors: [],
    };
    existing.totalErrors++;
    existing.lastErrorAt = new Date().toISOString();
    const errorMetric: ProviderErrorMetric = {
      providerName,
      method,
      errorCode,
      lastErrorAt: existing.lastErrorAt,
    };
    existing.currentErrors.push(errorMetric);
    if (existing.currentErrors.length > 10) {
      existing.currentErrors = existing.currentErrors.slice(-10);
    }
    this.#providerMetrics.set(providerName, existing);
  }

  recordProviderCall(providerName: string, durationMs: number): void {
    const existing = this.#providerMetrics.get(providerName) ?? {
      providerName,
      totalCalls: 0,
      totalErrors: 0,
      lastCallDurationMs: null,
      lastErrorAt: null,
      currentErrors: [],
    };
    existing.totalCalls++;
    existing.lastCallDurationMs = durationMs;
    this.#providerMetrics.set(providerName, existing);
  }

  /** Record a boot-time disjointness check that could not resolve every DoH
   *  hostname (ADR-0065). The check is fail-open by design (ADR-0063), so the
   *  operator must be able to see how often the resolved-IP overlap proof
   *  silently degrades to hostname/operator hints. */
  recordDisjointnessResolutionPartial(): void {
    this.#dnsDisjointnessResolutionPartial++;
    this.#dnsDisjointnessObserved = true;
  }

  /** Record a successful database backup (fed by BackupService.onSuccess). */
  recordBackupSuccess(timestampMs: number): void {
    this.#backupLastSuccessAtMs = timestampMs;
  }

  /** Record the outcome of a pitr-health check (fed by PitrHealthService). */
  recordPitrCheck(metrics: {
    walLagBytes: number | null;
    baseBackupAgeHours: number | null;
    archivingActive: boolean;
    checkedAtMs: number;
  }): void {
    this.#pitrWalLagBytes = metrics.walLagBytes;
    this.#pitrBaseBackupAgeHours = metrics.baseBackupAgeHours;
    this.#pitrArchivingActive = metrics.archivingActive;
    this.#pitrCheckedAtMs = metrics.checkedAtMs;
  }

  /** Record an anonymous trademark budget outcome (ADR-0056): whether the
   *  public scoring namespace obtained a budget slot (true) or failed open
   *  to an 'unverified' verdict (false). */
  recordAnonTrademarkBudget(granted: boolean): void {
    this.#anonTrademarkObserved = true;
    if (granted) this.#anonTrademarkHits++;
    else this.#anonTrademarkBlocked++;
  }

  /** Record commercial signal data availability for observability.
   *  Called from computeCommercialScore when metrics collector is available. */
  recordCommercialSignal(stats: { dataAvailable: boolean; provider: string }): void {
    if (stats.dataAvailable) {
      this.recordHistogram(
        'dominus_commercial_signal_data_available_total',
        1,
        { provider: stats.provider },
        [1],
      );
    } else {
      this.recordHistogram(
        'dominus_commercial_signal_data_unavailable_total',
        1,
        { provider: stats.provider },
        [1],
      );
    }
  }

  /** Record USPTO WAF stats for alerting (gauge). Called periodically to
   *  expose current block rate to Prometheus. */
  recordUsptoWafStats(stats: {
    wafBlockCount: number;
    requestCount: number;
    wafBlockRate: number;
  }): void {
    this.#usptoWafBlockCount = stats.wafBlockCount;
    this.#usptoRequestCount = stats.requestCount;
    this.#usptoWafBlockRate = Number.isFinite(stats.wafBlockRate) ? stats.wafBlockRate : 0;
  }

  /** Record a distributed lock fallback event (Redis → Database).
   *  Used to alert on split-brain risk when Redis becomes unavailable. */
  recordLockFallback(from: string, to: string): void {
    this.recordHistogram('dominus_lock_fallback_total', 1, { from, to }, [1]);
  }

  /** Record DNS resolution metrics for the Unbound resolver (ADR-0072).
   *  Called from UnboundResolver for each checkAvailability/checkBulk. */
  recordUnboundResolution(stats: {
    durationMs: number;
    status: 'registered' | 'available' | 'unknown';
    dnssec: 'valid' | 'unchecked' | 'bogus';
    fromCache: boolean;
  }): void {
    this.#unboundObserved = true;
    this.#unboundTotalQueries++;
    this.#unboundTotalDurationMs += stats.durationMs;
    if (stats.status === 'registered') this.#unboundRegistered++;
    else if (stats.status === 'available') this.#unboundAvailable++;
    else this.#unboundUnknown++;
    if (stats.dnssec === 'valid') this.#unboundDnssecValid++;
    else if (stats.dnssec === 'bogus') this.#unboundDnssecBogus++;
    if (stats.fromCache) this.#unboundCacheHits++;
  }

  /** Record a DNSSEC validation loss event for the Unbound resolver (ADR-0072).
   *  Called when periodic revalidation detects validation was lost (e.g., val-permissive-mode).
   *  Emits a counter metric for Prometheus alerting. */
  recordUnboundDnssecValidationLost(): void {
    this.#unboundDnssecValidationLost++;
  }

  /** Record a DNSSEC validation recovery event for the Unbound resolver (ADR-0072).
   *  Called when periodic revalidation detects validation was regained after being lost.
   *  Emits a counter metric for Prometheus alerting. */
  recordUnboundDnssecValidationRecovered(): void {
    this.#unboundDnssecValidationRecovered++;
  }

  /** Record per-host DNSSEC validation state change for the Unbound resolver (ADR-0072).
   *  Called when a specific host's DNSSEC validation state changes.
   *  Emits a gauge metric for Prometheus alerting. */
  recordUnboundHostDnssecChange(host: string, validating: boolean): void {
    this.recordHistogram('dominus_unbound_host_dnssec_valid', validating ? 1 : 0, { host }, [0, 1]);
  }

  /** Record the current count of healthy Unbound hosts (ADR-0072).
   *  Called when global DNSSEC validation state changes.
   *  Emits a gauge metric for Prometheus alerting. */
  recordUnboundHealthyHosts(count: number): void {
    this.recordHistogram('dominus_unbound_healthy_hosts', count, {}, [0, 1, 2, 3, 4, 5, 10]);
  }

  /** Record an "all Unbound hosts unhealthy" event (ADR-0075 multi-host failover).
   *  Called when quorum is lost and no healthy hosts remain.
   *  Emits a counter metric for Prometheus alerting. */
  recordUnboundAllHostsUnhealthy(hosts: UnboundHostDnssecResult[]): void {
    this.#unboundAllHostsUnhealthy++;
    // Could also emit per-host details via labels if needed
    for (const host of hosts) {
      this.recordHistogram('dominus_unbound_host_unhealthy_total', 1, { host: host.host }, [1]);
    }
  }

  /** Record a DNSSEC state restoration from persistent cache at startup (ADR-0078).
   *  Called when UnboundResolver.loadDnssecState() successfully restores a host's
   *  validation state from the provider_cache. Emits a counter metric for audit trail. */
  recordUnboundDnssecStateRestored(host: string, ageMs: number): void {
    this.#unboundDnssecStateRestored++;
    this.recordHistogram(
      'dominus_unbound_dnssec_state_restored_ms',
      ageMs,
      { host },
      [100, 500, 1000, 5000, 10_000, 60_000, 300_000, 3_600_000],
    );
  }

  /** Record a persistent cache purge on DNSSEC validation loss (ADR-0078).
   *  Called when UnboundResolver.revalidateDnssecValidation() detects global
   *  validation loss and purges the provider_cache. Emits a counter metric for
   *  alerting — this should remain 0 in steady state. */
  recordUnboundCachePurged(entryCount: number): void {
    this.#unboundCachePurged++;
    this.recordHistogram(
      'dominus_unbound_cache_purged_total',
      entryCount,
      {},
      [1, 10, 100, 1000, 10_000],
    );
  }

  /** Record a quorum evaluation (ADR-0078).
   *  Called periodically to track quorum health. Emits a gauge-like counter. */
  recordUnboundQuorumEvaluated(
    quorumMet: boolean,
    healthyHosts: number,
    requiredHosts: number,
    mode: string,
  ): void {
    this.#unboundQuorumEvaluated++;
    this.recordHistogram(
      'dominus_unbound_quorum_evaluated_total',
      1,
      {
        quorum_met: String(quorumMet),
        mode,
        healthy: String(healthyHosts),
        required: String(requiredHosts),
      },
      [1],
    );
  }

  /** Record whether DNS fallback mode is active (ADR-0075 completion).
   *  When true, NodeDnsFallback is in use instead of UnboundResolver.
   *  Emits a gauge metric for Prometheus alerting. */
  recordDnsFallbackActive(active: boolean): void {
    this.recordHistogram('dominus_dns_fallback_active', active ? 1 : 0, {}, [0, 1]);
  }

  /** Record a pipeline run completed in degraded mode (for alerting). */
  recordPipelineDegraded(): void {
    this.#pipelineDegradedRuns++;
  }

  /** Record a stage execution (for timeout rate alerting). */
  recordStageRun(stageName: string): void {
    const current = this.#stageRuns.get(stageName) ?? 0;
    this.#stageRuns.set(stageName, current + 1);
  }

  /** Record a stage timeout (for timeout rate alerting). */
  recordStageTimeout(stageName: string): void {
    const current = this.#stageTimeouts.get(stageName) ?? 0;
    this.#stageTimeouts.set(stageName, current + 1);
  }

  /** Record DNS operator map version and source for staleness alerting.
   *  Called at startup after operator map initialization. */
  recordDnsOperatorMapInfo(version: string, source: 'embedded' | 'registry'): void {
    this.#dnsOperatorMapVersion = version;
    this.#dnsOperatorMapSource = source;
  }

  snapshot(): MetricsSnapshot {
    const stageMetrics: Record<string, StageMetrics> = {};
    for (const [key, value] of this.#stageMetrics) {
      stageMetrics[key] = { ...value };
    }
    const providerMetrics: Record<string, ProviderMetrics> = {};
    for (const [key, value] of this.#providerMetrics) {
      providerMetrics[key] = { ...value, currentErrors: [...value.currentErrors] };
    }
    const mem = process.memoryUsage();

    const histograms: Record<string, HistogramSample> = {};
    for (const [key, sample] of this.#histograms) {
      histograms[key] = {
        ...sample,
        labels: { ...sample.labels },
        bucketCounts: [...sample.bucketCounts],
        bucketsMs: [...sample.bucketsMs],
      };
    }

    return {
      pipeline: {
        totalRuns: this.#totalRuns,
        totalCandidatesEvaluated: this.#totalCandidatesEvaluated,
        totalRecommended: this.#totalRecommended,
        stageMetrics,
        lastRunAt: this.#lastRunAt,
        lastRunDurationMs: this.#lastRunDurationMs,
        providerMetrics,
        rdapConsensus: {
          verifiedTotal: this.#rdapConsensusVerified,
          disagreedTotal: this.#rdapConsensusDisagreed,
          unverifiableTotal: this.#rdapConsensusUnverifiable,
          whoisRescuedTotal: this.#rdapConsensusWhoisRescued,
          originOverlapTotal: this.#rdapConsensusOriginOverlap,
          originGuardUnavailableTotal: this.#rdapConsensusOriginGuardUnavailable,
          degradedRunsTotal: this.#rdapConsensusDegradedRuns,
          lastRunDegraded: this.#rdapConsensusLastDegraded,
          observed: this.#rdapConsensusObserved,
        },
        trademarkGate: {
          clearTotal: this.#tmGateClear,
          blockedTotal: this.#tmGateBlocked,
          unverifiedTotal: this.#tmGateUnverified,
          partialTotal: this.#tmGatePartial,
          usptoFailuresTotal: this.#tmGateUsptoFailures,
          euipoFailuresTotal: this.#tmGateEuipoFailures,
          usptoWafBlockRate: this.#usptoWafBlockRate,
          usptoWafBlockCount: this.#usptoWafBlockCount,
          usptoRequestCount: this.#usptoRequestCount,
          observed: this.#tmGateObserved,
        },
        dnsBreakers: {
          open: this.#dnsBreakerOpen,
          closed: this.#dnsBreakerClosed,
          halfOpen: this.#dnsBreakerHalfOpen,
          total: this.#dnsBreakerTotal,
          observed: this.#dnsBreakersObserved,
        },
        dnsDisjointness: {
          resolutionPartialTotal: this.#dnsDisjointnessResolutionPartial,
          observed: this.#dnsDisjointnessObserved,
        },
        dnsOperatorMap: {
          version: this.#dnsOperatorMapVersion,
          source: this.#dnsOperatorMapSource,
          observed: this.#dnsOperatorMapVersion !== null,
        },
        pipelineDegraded: {
          degradedRunsTotal: this.#pipelineDegradedRuns,
        },
        stageTimeouts: Object.fromEntries(this.#stageTimeouts),
        stageRuns: Object.fromEntries(this.#stageRuns),
      },
      system: {
        uptimeSeconds: Math.floor(process.uptime()),
        memoryUsageMb: Math.round((mem.heapUsed / 1024 / 1024) * 100) / 100,
        pid: process.pid,
        version: readVersion(),
        timestamp: new Date().toISOString(),
      },
      backup: {
        lastSuccessAtMs: this.#backupLastSuccessAtMs,
        pitrWalLagBytes: this.#pitrWalLagBytes,
        pitrBaseBackupAgeHours: this.#pitrBaseBackupAgeHours,
        pitrArchivingActive: this.#pitrArchivingActive,
        pitrCheckedAtMs: this.#pitrCheckedAtMs,
      },
      anonTrademark: {
        hitsTotal: this.#anonTrademarkHits,
        blockedTotal: this.#anonTrademarkBlocked,
        observed: this.#anonTrademarkObserved,
      },
      unbound: {
        totalQueries: this.#unboundTotalQueries,
        totalDurationMs: this.#unboundTotalDurationMs,
        registeredTotal: this.#unboundRegistered,
        availableTotal: this.#unboundAvailable,
        unknownTotal: this.#unboundUnknown,
        dnssecValidTotal: this.#unboundDnssecValid,
        dnssecBogusTotal: this.#unboundDnssecBogus,
        dnssecValidationLostTotal: this.#unboundDnssecValidationLost,
        dnssecValidationRecoveredTotal: this.#unboundDnssecValidationRecovered,
        allHostsUnhealthyTotal: this.#unboundAllHostsUnhealthy,
        dnssecStateRestoredTotal: this.#unboundDnssecStateRestored,
        cachePurgedTotal: this.#unboundCachePurged,
        quorumEvaluatedTotal: this.#unboundQuorumEvaluated,
        cacheHitsTotal: this.#unboundCacheHits,
        avgDurationMs:
          this.#unboundTotalQueries > 0
            ? this.#unboundTotalDurationMs / this.#unboundTotalQueries
            : 0,
        observed: this.#unboundObserved,
      },
      histograms,
      rdapBootstrap: {
        ok: this.#rdapBootstrapOk,
        consecutiveFailures: this.#rdapBootstrapFailures,
        lastSuccessAtMs: this.#rdapBootstrapLastSuccessAtMs,
        nextRetryAtMs: this.#rdapBootstrapNextRetryAtMs,
        observed: this.#rdapBootstrapObserved,
      },
    };
  }

  reset(): void {
    this.#stageMetrics.clear();
    this.#providerMetrics.clear();
    this.#totalRuns = 0;
    this.#totalCandidatesEvaluated = 0;
    this.#totalRecommended = 0;
    this.#lastRunAt = null;
    this.#lastRunDurationMs = null;
    this.#dnsBreakerOpen = 0;
    this.#dnsBreakerClosed = 0;
    this.#dnsBreakerHalfOpen = 0;
    this.#dnsBreakerTotal = 0;
    this.#dnsBreakersObserved = false;
    this.#dnsDisjointnessResolutionPartial = 0;
    this.#dnsDisjointnessObserved = false;
    this.#dnsOperatorMapVersion = null;
    this.#dnsOperatorMapSource = null;
    this.#rdapConsensusVerified = 0;
    this.#rdapConsensusDisagreed = 0;
    this.#rdapConsensusUnverifiable = 0;
    this.#rdapConsensusWhoisRescued = 0;
    this.#rdapConsensusOriginOverlap = 0;
    this.#rdapConsensusOriginGuardUnavailable = 0;
    this.#rdapConsensusDegradedRuns = 0;
    this.#rdapConsensusLastDegraded = false;
    this.#rdapConsensusObserved = false;
    this.#rdapBootstrapOk = null;
    this.#rdapBootstrapFailures = 0;
    this.#rdapBootstrapLastSuccessAtMs = null;
    this.#rdapBootstrapNextRetryAtMs = null;
    this.#rdapBootstrapObserved = false;
    this.#tmGateClear = 0;
    this.#tmGateBlocked = 0;
    this.#tmGateUnverified = 0;
    this.#tmGatePartial = 0;
    this.#tmGateUsptoFailures = 0;
    this.#tmGateEuipoFailures = 0;
    this.#tmGateObserved = false;
    this.#backupLastSuccessAtMs = null;
    this.#pitrWalLagBytes = null;
    this.#pitrBaseBackupAgeHours = null;
    this.#pitrArchivingActive = null;
    this.#pitrCheckedAtMs = null;
    this.#anonTrademarkHits = 0;
    this.#anonTrademarkBlocked = 0;
    this.#anonTrademarkObserved = false;
    this.#unboundTotalQueries = 0;
    this.#unboundTotalDurationMs = 0;
    this.#unboundRegistered = 0;
    this.#unboundAvailable = 0;
    this.#unboundUnknown = 0;
    this.#unboundDnssecValid = 0;
    this.#unboundDnssecBogus = 0;
    this.#unboundAllHostsUnhealthy = 0;
    this.#unboundDnssecStateRestored = 0;
    this.#unboundCachePurged = 0;
    this.#unboundQuorumEvaluated = 0;
    this.#unboundCacheHits = 0;
    this.#unboundObserved = false;
    this.#histograms.clear();
  }
}
