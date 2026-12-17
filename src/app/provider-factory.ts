// SPDX-License-Identifier: AGPL-3.0-only
import { fileURLToPath } from 'node:url';
import type { Config } from '../config.js';
import type { Dispatcher } from 'undici';
import type { ProviderCacheRepository } from '../db/index.js';
import {
  createKeywordProvider,
  type KeywordProvider,
  type KeywordMetrics,
} from '../providers/keyword/index.js';
import { createCompsProvider, type CompsProvider } from '../providers/comps/index.js';
import type { ComparableSale } from '../providers/comps/comps-provider.js';
import { CachedProvider } from '../providers/cached-provider.js';
import {
  UnboundResolver,
  NodeDnsFallback,
  ParkingIpRegistry,
  DnsBreakerRegistry,
  FallbackResolver,
  createFallbackProvider,
  resolveUnboundHosts,
  type DnsBreakerRegistryLike,
  type DnsProvider,
  type UnboundHostDnssecResult,
} from '../providers/dns/index.js';
import { PriorityRateLimiter, type RateLimiterLike } from '../providers/rate-limiter.js';
import { buildLocalRateLimiter } from './rate-limiter-factory.js';
import { AnonBudgetGate } from '../providers/anon-budget-gate.js';
import {
  RedisRateLimiter,
  DistributedCircuitBreaker,
  type RedisClient,
} from '../providers/redis/index.js';
import type { RedisRateLimiterConfig } from '../providers/redis/redis-rate-limiter.js';
import {
  FailoverRdapProvider,
  RdapAgentPool,
  type RdapBootstrapUrlEntry,
  type RdapRequestTelemetry,
} from '../providers/rdap/index.js';
import { IanaRdapBootstrap, IANA_RDAP_BOOTSTRAP_URL } from '../providers/rdap/rdap-bootstrap.js';
import { rdapUrlOrigin } from '../providers/rdap/rdap-consensus-validator.js';
import { type RdapProvider } from '../providers/rdap/rdap-provider.js';
import { DomainStatus, type RdapResult } from '../types/domain-status.js';
import {
  NodeWhoisProviderWithIanaFallback,
  buildPerTldWhoisRateLimiters,
} from '../providers/whois/index.js';
import { RetryingWhoisProvider, WHOIS_CIRCUIT_BREAKER } from './retrying-whois-provider.js';
import type { WhoisProvider as WhoisProviderInterface } from '../providers/whois/whois-provider.js';
import { RetryingRdapProvider } from './retrying-rdap-provider.js';
import {
  CircuitBreaker,
  RDAP_CIRCUIT_BREAKER,
  RDAP_PER_SERVER_CIRCUIT_BREAKER,
  type ICircuitBreaker,
  type CircuitBreakerPolicy,
} from '../providers/circuit-breaker.js';
import { CdxWaybackProvider } from '../providers/wayback/index.js';
import type { WaybackProvider } from '../providers/wayback/wayback-provider.js';
import { getLogger } from '../logger.js';

export function buildKeywordProvider(
  config: Config,
  providerCacheRepo: ProviderCacheRepository,
): { raw: KeywordProvider; cached: KeywordProvider } {
  const raw = createKeywordProvider(
    config.KEYWORD_PROVIDER,
    {
      dataFilePath: config.KEYWORD_DATA_PATH,
      googleAdsClientId: config.GOOGLE_ADS_CLIENT_ID,
      googleAdsClientSecret: config.GOOGLE_ADS_CLIENT_SECRET,
      googleAdsRefreshToken: config.GOOGLE_ADS_REFRESH_TOKEN,
      googleAdsDeveloperToken: config.GOOGLE_ADS_DEVELOPER_TOKEN,
      googleAdsCustomerId: config.GOOGLE_ADS_CUSTOMER_ID,
    },
    providerCacheRepo,
  );

  const cache = CachedProvider.createJson<KeywordMetrics>(
    (term, signal) => raw.getMetrics(term, signal),
    providerCacheRepo,
    'keyword',
    config.PROVIDER_CACHE_TTL_DAYS ?? 7,
    config.PROVIDER_MEMORY_CACHE_SIZE,
    config.PROVIDER_MEMORY_CACHE_TTL_SECONDS,
  );
  const cached: KeywordProvider & { clearCache: () => void; pruneCache: () => void } = {
    getMetrics: (term: string, signal?: AbortSignal) => cache.get(term, signal),
    clearCache: () => cache.clearCache(),
    pruneCache: () => cache.pruneCache(),
  };

  return { raw, cached: cached as KeywordProvider };
}

export function buildCompsProvider(
  config: Config,
  providerCacheRepo: ProviderCacheRepository,
): { raw: CompsProvider; cached: CompsProvider } {
  const raw = createCompsProvider(config.COMPS_PROVIDER, {
    csvFilePath: config.COMPS_DATA_PATH,
    manualCurrency: config.COMPS_CURRENCY,
    namebioApiKey: config.NAMEBIO_API_KEY,
    namebioEmail: config.NAMEBIO_EMAIL,
    publicCompsUrl: config.PUBLIC_COMPS_URL,
    publicCompsAttribution: config.PUBLIC_COMPS_ATTRIBUTION,
    publicCompsSourceUrl: config.PUBLIC_COMPS_SOURCE_URL,
    publicCompsProvenance: config.PUBLIC_COMPS_PROVENANCE,
    publicCompsCurrency: config.PUBLIC_COMPS_CURRENCY,
  });

  const cache = CachedProvider.createJson<ComparableSale[]>(
    (term, signal) => raw.getSales(term, signal),
    providerCacheRepo,
    'comps',
    config.PROVIDER_CACHE_TTL_DAYS ?? 7,
    config.PROVIDER_MEMORY_CACHE_SIZE,
    config.PROVIDER_MEMORY_CACHE_TTL_SECONDS,
  );
  const cached: CompsProvider & { clearCache: () => void; pruneCache: () => void } = {
    getSales: (term: string, signal?: AbortSignal) => cache.get(term, signal),
    source: raw.source,
    ...(raw.provenance !== undefined ? { provenance: raw.provenance } : {}),
    ...(raw.attribution !== undefined ? { attribution: raw.attribution } : {}),
    ...(raw.sourceUrl !== undefined ? { sourceUrl: raw.sourceUrl } : {}),
    clearCache: () => cache.clearCache(),
    pruneCache: () => cache.pruneCache(),
  };

  return { raw, cached: cached as CompsProvider };
}

export interface BuiltRdapProviders {
  raw: RdapProvider;
  withRetry: RdapProvider;
  cached: RdapProvider;
  fresh: RdapProvider;
  ianaBootstrap: IanaRdapBootstrap;
}

export function isRdapResultCacheable(result: RdapResult): boolean {
  return result.status !== 'unknown' && result.status !== 'error';
}

export function isRdapResultStale(result: RdapResult, staleHours: number): boolean {
  if (result.status !== DomainStatus.Available) return false;
  const checkedAtMs = Date.parse(result.checkedAt);
  if (Number.isNaN(checkedAtMs)) return false;
  return Date.now() - checkedAtMs > staleHours * 3_600_000;
}

export function parseRdapBootstrapUrls(raw: string | undefined): RdapBootstrapUrlEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const entries: RdapBootstrapUrlEntry[] = [];
    for (const item of parsed) {
      if (typeof item === 'string') {
        entries.push({ url: item });
      } else if (typeof item === 'object' && item !== null) {
        const candidate = item as { url?: unknown; tlds?: unknown };
        if (typeof candidate.url !== 'string') return [];
        const tlds = Array.isArray(candidate.tlds)
          ? candidate.tlds.filter((t): t is string => typeof t === 'string')
          : undefined;
        if (tlds === undefined || tlds.length === 0) {
          entries.push({ url: candidate.url });
        } else {
          entries.push({ url: candidate.url, tlds });
        }
      } else {
        return [];
      }
    }
    return entries;
  } catch {
    return [];
  }
}

/** Parse per-TLD RDAP consensus endpoint overrides (ADR-0077). */
export function parseRdapConsensusEndpointOverrides(raw: string | undefined): Map<string, string> {
  const overrides = new Map<string, string>();
  if (!raw || raw.trim() === '') return overrides;
  try {
    const parsed = JSON.parse(raw) as Record<string, string>;
    for (const [tld, url] of Object.entries(parsed)) {
      if (
        typeof tld === 'string' &&
        tld.startsWith('.') &&
        typeof url === 'string' &&
        url.startsWith('https://')
      ) {
        overrides.set(tld.toLowerCase(), url);
      }
    }
  } catch {
    // Invalid JSON or structure — return empty map
  }
  return overrides;
}

export function buildRdapCircuitBreakers(redisClient?: RedisClient): {
  global: ICircuitBreaker;
  perServer: (name: string, policy: Partial<CircuitBreakerPolicy>) => ICircuitBreaker;
} {
  if (redisClient?.isConnected) {
    const name = 'rdap-global';
    return {
      global: new DistributedCircuitBreaker(name, RDAP_CIRCUIT_BREAKER, redisClient),
      perServer: (serverName, policy) =>
        new DistributedCircuitBreaker(
          `rdap-server:${serverName}`,
          { ...RDAP_PER_SERVER_CIRCUIT_BREAKER, ...policy },
          redisClient,
        ),
    };
  }
  return {
    global: new CircuitBreaker(RDAP_CIRCUIT_BREAKER),
    perServer: (_serverName, policy) =>
      new CircuitBreaker({
        ...RDAP_PER_SERVER_CIRCUIT_BREAKER,
        ...policy,
      }),
  };
}

export function buildDnsBreakers(
  _config: Config,
  redisClient?: RedisClient,
): DnsBreakerRegistryLike | undefined {
  // ADR-0075: Simplified circuit breaker for UnboundResolver hosts.
  // Uses fixed conservative defaults since per-endpoint breaker config
  // (DoH/DoT/native) is no longer applicable with single Unbound source.
  return new DnsBreakerRegistry(
    {
      failureThreshold: 5,
      windowMs: 60_000,
      cooldownMs: 120_000,
    },
    redisClient,
  );
}

export function buildRdapProviders(
  config: Config,
  rdapRateLimiter: RateLimiterLike,
  providerCacheRepo: ProviderCacheRepository,
  redisClient?: RedisClient,
  onRequestResult?: RdapRequestTelemetry,
): BuiltRdapProviders {
  const rdapBootstrapUrls = parseRdapBootstrapUrls(config.RDAP_BOOTSTRAP_URLS);
  const breakers = buildRdapCircuitBreakers(redisClient);
  const rdapAgentPool = new RdapAgentPool({
    maxConnections: config.RDAP_MAX_CONNECTIONS,
  });

  const ianaBootstrap = new IanaRdapBootstrap(
    config.RDAP_BOOTSTRAP_URL?.trim() || IANA_RDAP_BOOTSTRAP_URL,
    undefined,
    {
      getDispatcher: (): Promise<Dispatcher> => rdapAgentPool.getDispatcher(),
      retryBaseMs: config.RDAP_BOOTSTRAP_RETRY_BASE_MS,
      retryMaxMs: config.RDAP_BOOTSTRAP_RETRY_MAX_MS,
    },
  );
  ianaBootstrap.warm();

  const raw: RdapProvider =
    rdapBootstrapUrls.length > 0
      ? FailoverRdapProvider.fromConfig(
          rdapBootstrapUrls,
          rdapRateLimiter,
          undefined,
          breakers.perServer,
          rdapAgentPool,
          undefined,
          config.RDAP_MAX_RESPONSE_BYTES,
          onRequestResult,
        )
      : FailoverRdapProvider.withDefaults(
          rdapRateLimiter,
          undefined,
          ianaBootstrap,
          breakers.perServer,
          rdapAgentPool,
          config.RDAP_MAX_RESPONSE_BYTES,
          onRequestResult,
        );

  const withRetryProvider = new RetryingRdapProvider(raw, {}, breakers.global);

  const rdapCache = CachedProvider.createJson<RdapResult>(
    (domain, signal) => withRetryProvider.confirm(domain, signal),
    providerCacheRepo,
    'rdap',
    config.PROVIDER_CACHE_TTL_DAYS ?? 7,
    config.PROVIDER_MEMORY_CACHE_SIZE,
    config.PROVIDER_MEMORY_CACHE_TTL_SECONDS,
    isRdapResultCacheable,
    (result) => isRdapResultStale(result, config.RDAP_PERSISTENT_AVAILABLE_STALE_HOURS),
  );
  const cached: RdapProvider = {
    name: `${withRetryProvider.name}(cache)`,
    confirm: (domain: string, signal?: AbortSignal) => rdapCache.get(domain, signal),
  };
  const fresh: RdapProvider = {
    name: `${withRetryProvider.name}(fresh)`,
    confirm: (domain: string, signal?: AbortSignal) =>
      rdapCache.get(domain, signal, { forceRecheck: true }),
  };

  return { raw, withRetry: withRetryProvider, cached, fresh, ianaBootstrap };
}

export async function buildDnsProvider(
  config: Config,
  providerCacheRepo?: ProviderCacheRepository,
  rateLimiter?: RateLimiterLike,
  breakers?: DnsBreakerRegistryLike,
  metrics?: {
    recordUnboundResolution: (stats: {
      durationMs: number;
      status: 'registered' | 'available' | 'unknown';
      dnssec: 'valid' | 'unchecked' | 'bogus';
      fromCache: boolean;
      host?: string;
    }) => void;
    recordUnboundHostDnssecChange?: (host: string, validating: boolean) => void;
    recordUnboundHealthyHosts?: (count: number) => void;
    recordUnboundAllHostsUnhealthy?: (hosts: UnboundHostDnssecResult[]) => void;
    recordFallbackActive?: (active: boolean) => void;
    // ADR-0078 metrics
    recordUnboundDnssecStateRestored?: (host: string, ageMs: number) => void;
    recordUnboundCachePurged?: (entryCount: number) => void;
    recordUnboundQuorumEvaluated?: (
      quorumMet: boolean,
      healthyHosts: number,
      requiredHosts: number,
      mode: string,
    ) => void;
    // Fallback metrics
    recordDnsFallbackActive?: (active: boolean, reason?: string) => void;
  },
): Promise<DnsProvider> {
  // ADR-0075: UnboundResolver is the single DNS source of truth.
  // DNS_UNBOUND_ENABLED=false is no longer supported.
  // DNS_UNBOUND_STRICT=false enables graceful degradation with fallback (community onboarding).
  const unboundHosts = config.DNS_UNBOUND_HOSTS.split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (unboundHosts.length === 0) {
    throw new Error(
      'DNS_UNBOUND_HOSTS must be set (e.g. "127.0.0.1,::1" or "unbound:5300"). ' +
        'Run an Unbound resolver locally (Docker or host) — see deploy/unbound/.',
    );
  }

  // Hostnames (e.g. the compose service name `unbound`) are resolved to IPs
  // here: node:dns setServers accepts IP literals only and throws
  // ERR_INVALID_IP_ADDRESS at construction otherwise. Resolution happens
  // once at startup via the system resolver (compose embedded DNS).
  const resolvedUnboundHosts = await resolveUnboundHosts(unboundHosts);

  const parkingRegistry = ParkingIpRegistry.load(
    config.DNS_PARKING_IPS_PATH,
    fileURLToPath(new URL('../providers/dns/parking-ips.json', import.meta.url)),
  );

  // Parse distributed positive controls for DNSSEC health checks
  const positiveControls = config.DNSSEC_POSITIVE_CONTROLS.split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  // Fallback configuration (ADR-0076: DNS community fallback)
  const fallbackEnabled = config.DNS_FALLBACK_ENABLED ?? true;
  const fallbackProviderType = config.DNS_FALLBACK_PROVIDER ?? 'node-dns';
  const fallbackOnlyForNonAvailable = config.DNS_FALLBACK_ONLY_FOR_NON_AVAILABLE ?? true;

  const createUnboundResolver = (): UnboundResolver => {
    const resolver = new UnboundResolver({
      unboundHosts: resolvedUnboundHosts,
      lookupTimeoutMs: config.DNS_UNBOUND_TIMEOUT_MS,
      cacheTtlMs: config.DNS_CACHE_TTL_SECONDS * 1000,
      maxSize: config.DNS_CACHE_MAX_SIZE,
      bulkConcurrency: config.DNS_BULK_CONCURRENCY,
      parkingEnabled: config.DNS_PARKING_CHECK_ENABLED,
      parkingRegistry,
      rateLimiter: rateLimiter as RateLimiterLike,
      retryPolicy: { maxAttempts: 2, baseDelayMs: 100, maxDelayMs: 500 },
      persistentCache:
        config.DNS_PERSISTENT_CACHE_ENABLED && providerCacheRepo !== undefined
          ? providerCacheRepo
          : undefined,
      persistentCacheTtlHours: config.DNS_PERSISTENT_CACHE_TTL_HOURS,
      persistentAvailableStaleMs: config.DNS_PERSISTENT_AVAILABLE_STALE_HOURS * 60 * 60_000,
      breakers,
      dnssecValidationEnabled: true,
      dnssecMode: 'strict',
      onResolution: metrics?.recordUnboundResolution,
      onHostDnssecValidationChange: metrics?.recordUnboundHostDnssecChange,
      onDnssecValidationChange: (validating: boolean): void => {
        if (metrics?.recordUnboundHealthyHosts) {
          metrics.recordUnboundHealthyHosts(validating ? resolver.getHealthyHostCount() : 0);
        }
      },
      dnssecRevalidationIntervalMs: config.DNS_UNBOUND_REVALIDATION_INTERVAL_MS,
      maxUnhealthyBeforeFallback: config.DNS_UNBOUND_MAX_UNHEALTHY_BEFORE_DEGRADED,
      unhealthyCooldownMs: config.DNS_UNBOUND_UNHEALTHY_COOLDOWN_MS,
      positiveControls,
      minHealthyHosts: config.DNS_UNBOUND_MIN_HEALTHY_HOSTS,
      readinessTimeoutMs: config.DNS_UNBOUND_READINESS_TIMEOUT_MS,
      skipSocketCheck: config.DNS_UNBOUND_SKIP_READINESS,
      // ADR-0078: Quorum, DNSSEC state persistence, cache purge
      quorumMode: config.DNS_UNBOUND_QUORUM_MODE,
      persistDnssecState: config.DNS_UNBOUND_PERSIST_DNSSEC_STATE,
      dnssecStateMaxAgeMs: config.DNS_UNBOUND_DNSSEC_STATE_MAX_AGE_MS,
      purgeCacheOnDnssecLoss: config.DNS_UNBOUND_PURGE_CACHE_ON_DNSSEC_LOSS,
      onAllHostsUnhealthy: (hosts: UnboundHostDnssecResult[]): void => {
        getLogger().error(
          { hosts, timestamp: new Date().toISOString() },
          'ALERT: All Unbound hosts unhealthy — DNS resolution degraded',
        );
        metrics?.recordUnboundAllHostsUnhealthy?.(hosts);
      },
      // ADR-0078: DNSSEC state persistence & cache purge metrics
      onDnssecStateRestored: (host: string, ageMs: number): void => {
        metrics?.recordUnboundDnssecStateRestored?.(host, ageMs);
      },
      onCachePurged: (entryCount: number): void => {
        metrics?.recordUnboundCachePurged?.(entryCount);
      },
      onQuorumEvaluated: (
        quorumMet: boolean,
        healthyHosts: number,
        requiredHosts: number,
        mode: string,
      ): void => {
        metrics?.recordUnboundQuorumEvaluated?.(quorumMet, healthyHosts, requiredHosts, mode);
      },
    });
    return resolver;
  };

  // Create the primary UnboundResolver
  const resolver = createUnboundResolver();

  // Load persisted DNSSEC state BEFORE healthCheck (ADR-0078).
  // This avoids the cold-start window where we must re-prove validation.
  await resolver.loadDnssecState();

  // Wait for resolver readiness (health + DNSSEC validation) with retries and backoff.
  // This replaces the single healthCheck() call with a more robust readiness gate
  // that handles transient startup delays (e.g., Unbound sidecar still initializing).
  // Skip in test environments via DNS_UNBOUND_SKIP_READINESS.
  // eslint-disable-next-line no-useless-assignment
  let primaryHealthy = false;
  // eslint-disable-next-line no-useless-assignment
  let primaryDnssecValid = false;

  if (config.DNS_UNBOUND_HEALTH_CHECK_ENABLED && !config.DNS_UNBOUND_SKIP_READINESS) {
    try {
      await resolver.waitForReady(config.DNS_UNBOUND_READINESS_TIMEOUT_MS);

      // Validate Unbound configuration (validator module, val-permissive-mode, etc.)
      if (typeof resolver.validateUnboundConfig === 'function') {
        try {
          const validation = await resolver.validateUnboundConfig();
          if (!validation.valid) {
            throw new Error(
              `Unbound configuration validation failed: ${validation.reason}. ` +
                `Details: ${JSON.stringify(validation.details)}. ` +
                'Fix unbound.conf: ensure validator: yes, val-permissive-mode: no, and forward-tls-upstream: yes.',
            );
          }
        } catch (validationErr) {
          if (
            validationErr instanceof Error &&
            validationErr.message.includes('Unbound configuration validation failed')
          ) {
            throw validationErr;
          }
          // Control interface not accessible - log warning but continue
          getLogger().warn(
            {
              err: validationErr instanceof Error ? validationErr.message : String(validationErr),
            },
            'Unbound config validation skipped (control interface not accessible)',
          );
        }
      }

      // Check health after waitForReady
      const health = await resolver.healthCheck();
      primaryHealthy = health.healthy;
      primaryDnssecValid = health.dnssecValid;
    } catch (err) {
      // In strict mode, fail fast. In non-strict mode, we'll wrap with fallback.
      if (config.DNS_UNBOUND_STRICT) {
        throw new Error(
          `Unbound resolver readiness check failed: ${err instanceof Error ? err.message : String(err)}. ` +
            'Check: 1) Unbound sidecar/container is running and reachable at DNS_UNBOUND_HOSTS. ' +
            '2) unbound.conf has validator module and val-permissive-mode: no. ' +
            '3) Network policy allows UDP/TCP 53 to Unbound. ' +
            '4) Upstream DNS (forward-zone) is reachable and DNSSEC-capable.',
          { cause: err },
        );
      }
      getLogger().warn(
        { err: err instanceof Error ? err.message : String(err) },
        'Unbound resolver readiness check failed — will use fallback if enabled',
      );
      primaryHealthy = false;
      primaryDnssecValid = false;
    }
  } else if (config.DNS_UNBOUND_HEALTH_CHECK_ENABLED) {
    // Health check only (no readiness wait) - for test environments
    try {
      const health = await resolver.healthCheck();
      primaryHealthy = health.healthy;
      primaryDnssecValid = health.dnssecValid;
      getLogger().debug({ primaryHealthy, primaryDnssecValid }, 'Unbound health check result');

      if (!health.healthy) {
        getLogger().warn(
          'Unbound resolver health check failed: no healthy Unbound hosts. ' +
            'Check DNS_UNBOUND_HOSTS and ensure Unbound sidecar/container is running and reachable.',
        );
        if (config.DNS_UNBOUND_STRICT) {
          throw new Error(
            'Unbound resolver health check failed: no healthy Unbound hosts. ' +
              'Check DNS_UNBOUND_HOSTS and ensure Unbound sidecar/container is running and reachable. ' +
              'Set DNS_UNBOUND_HEALTH_CHECK_ENABLED=false to skip (not recommended for production).',
          );
        }
      }
      if (!health.dnssecValid) {
        getLogger().warn(
          'Unbound resolver reachable but DNSSEC validation is not confirmed active on any host: ' +
            `${health.details}. Verdicts depend on authenticated NXDOMAIN denial-of-existence — ` +
            'without proven validation a misconfigured Unbound (e.g. val-permissive-mode: yes) ' +
            'silently accepts forged answers. Fix the Unbound config (validator module + ' +
            'val-permissive-mode: no), or set DNS_UNBOUND_HEALTH_CHECK_ENABLED=false to bypass.',
        );
        if (config.DNS_UNBOUND_STRICT) {
          throw new Error(
            'Unbound resolver reachable but DNSSEC validation is not confirmed active on any host: ' +
              `${health.details}. Verdicts depend on authenticated NXDOMAIN denial-of-existence — ` +
              'without proven validation a misconfigured Unbound (e.g. val-permissive-mode: yes) ' +
              'silently accepts forged answers. Fix the Unbound config (validator module + ' +
              'val-permissive-mode: no), or set DNS_UNBOUND_HEALTH_CHECK_ENABLED=false to bypass ' +
              '(not recommended for production).',
          );
        }
      }
    } catch (err) {
      if (config.DNS_UNBOUND_STRICT) {
        throw new Error(
          `Unbound resolver health check failed: ${err instanceof Error ? err.message : String(err)}. ` +
            'Check: 1) Unbound sidecar/container is running and reachable at DNS_UNBOUND_HOSTS. ' +
            '2) unbound.conf has validator module and val-permissive-mode: no. ' +
            '3) Network policy allows UDP/TCP 53 to Unbound. ' +
            '4) Upstream DNS (forward-zone) is reachable and DNSSEC-capable.',
          { cause: err },
        );
      }
      getLogger().warn({ err }, 'Unbound health check error');
      primaryHealthy = false;
      primaryDnssecValid = false;
    }
  } else {
    // Health check disabled — assume Unbound might not be available
    getLogger().warn(
      'DNS_UNBOUND_HEALTH_CHECK_ENABLED=false — skipping Unbound health check, fallback will handle degradation',
    );
    primaryHealthy = false;
    primaryDnssecValid = false;
  }

  // Create fallback provider if enabled
  let fallbackProvider: DnsProvider | undefined;
  if (fallbackEnabled) {
    const fallbackOptions: {
      rateLimiter?: RateLimiterLike;
      breakers?: DnsBreakerRegistryLike;
      lookupTimeoutMs?: number;
      cacheTtlMs?: number;
      maxSize?: number;
    } = {
      rateLimiter: rateLimiter as RateLimiterLike,
      lookupTimeoutMs: config.DNS_UNBOUND_TIMEOUT_MS,
      cacheTtlMs: config.DNS_CACHE_TTL_SECONDS * 1000,
      maxSize: config.DNS_CACHE_MAX_SIZE,
    };
    if (breakers !== undefined) {
      fallbackOptions.breakers = breakers;
    }
    fallbackProvider = await createFallbackProvider(fallbackProviderType, fallbackOptions);
  }

  // Wrap with FallbackResolver for graceful degradation
  // In strict mode, we still wrap but the fallback is only for non-Available verdicts
  // when primary loses quorum/DNSSEC validation at runtime
  const fallbackResolverOptions: {
    primary: DnsProvider & {
      isHealthy?: () => boolean;
      getHealthStatus?: () => {
        healthy: boolean;
        dnssecValid: boolean;
        quorumMet: boolean;
        hosts: Array<{ healthy: boolean; dnssecValid: boolean }>;
      };
    };
    fallback: DnsProvider;
    enabled: boolean;
    onlyForNonAvailable: boolean;
    fallbackRateLimiter?: RateLimiterLike;
    breakers?: DnsBreakerRegistryLike;
    onFallbackActive?: (active: boolean, reason: string) => void;
  } = {
    primary: resolver,
    fallback:
      fallbackProvider ??
      new NodeDnsFallback({
        lookupTimeoutMs: config.DNS_UNBOUND_TIMEOUT_MS,
        cacheTtlMs: config.DNS_CACHE_TTL_SECONDS * 1000,
        maxSize: config.DNS_CACHE_MAX_SIZE,
        bulkConcurrency: config.DNS_BULK_CONCURRENCY,
        parkingEnabled: config.DNS_PARKING_CHECK_ENABLED,
        parkingRegistry,
        rateLimiter: rateLimiter as RateLimiterLike,
        retryPolicy: { maxAttempts: 2, baseDelayMs: 100, maxDelayMs: 500 },
        persistentCache:
          config.DNS_PERSISTENT_CACHE_ENABLED && providerCacheRepo !== undefined
            ? providerCacheRepo
            : undefined,
        persistentCacheTtlHours: config.DNS_PERSISTENT_CACHE_TTL_HOURS,
        persistentAvailableStaleMs: config.DNS_PERSISTENT_AVAILABLE_STALE_HOURS * 60 * 60_000,
        onResolution: (stats): void => {
          metrics?.recordUnboundResolution?.({
            ...stats,
            host: 'node-dns-fallback',
          });
        },
      }),
    enabled: fallbackEnabled,
    onlyForNonAvailable: fallbackOnlyForNonAvailable,
    fallbackRateLimiter: rateLimiter as RateLimiterLike,
    onFallbackActive: (active, reason) => {
      getLogger().info({ active, reason }, 'DNS fallback mode changed');
      metrics?.recordFallbackActive?.(active);
      metrics?.recordDnsFallbackActive?.(active, reason);
    },
  };
  if (breakers !== undefined) {
    fallbackResolverOptions.breakers = breakers;
  }
  const fallbackResolver = new FallbackResolver(fallbackResolverOptions);

  // Start periodic revalidation on the primary resolver
  resolver.startPeriodicRevalidation();

  // Log startup mode
  if (config.DNS_UNBOUND_STRICT) {
    getLogger().info(
      { fallbackEnabled, fallbackProvider: fallbackProviderType, strict: true },
      'DNS: UnboundResolver in STRICT mode with FallbackResolver wrapper (ADR-0076)',
    );
  } else {
    getLogger().info(
      {
        fallbackEnabled,
        fallbackProvider: fallbackProviderType,
        strict: false,
        primaryHealthy,
        primaryDnsValidated: primaryDnssecValid,
      },
      'DNS: UnboundResolver in NON-STRICT mode with FallbackResolver (ADR-0076)',
    );
  }

  return fallbackResolver;
}

export function buildWhoisProviders(
  config: Config,
  redisClient?: RedisClient,
): {
  raw: WhoisProviderInterface;
  withRetry: WhoisProviderInterface;
  rescue: WhoisProviderInterface;
} {
  const defaultConfig = {
    maxTokens: config.WHOIS_RATE_LIMIT_TOKENS,
    tokensPerInterval: config.WHOIS_RATE_LIMIT_TOKENS,
    intervalMs: config.WHOIS_RATE_LIMIT_INTERVAL_MS,
  };
  const raw = new NodeWhoisProviderWithIanaFallback({
    timeoutMs: config.WHOIS_LOOKUP_TIMEOUT,
    perTldRateLimiters: buildPerTldWhoisRateLimiters(
      config.WHOIS_RATE_LIMIT_OVERRIDES,
      defaultConfig,
    ),
  });

  const breaker = redisClient?.isConnected
    ? new DistributedCircuitBreaker('whois', WHOIS_CIRCUIT_BREAKER, redisClient)
    : new CircuitBreaker(WHOIS_CIRCUIT_BREAKER);

  const withRetry = new RetryingWhoisProvider(raw, {}, breaker);

  // Dedicated WHOIS provider for RDAP consensus rescue (ADR-0051/ADR-0058).
  // Uses a separate rate limiter namespace to avoid head-of-line blocking
  // on slow ccTLD WHOIS servers (.it, .de, .jp, .br) by the main WHOIS traffic.
  const rescueRateLimiter = redisClient?.isConnected
    ? new RedisRateLimiter({
        tokens: config.RDAP_CONSENSUS_WHOIS_RESCUE_TOKENS,
        intervalMs: config.RDAP_CONSENSUS_WHOIS_RESCUE_INTERVAL_MS,
        namespace: 'dominus:rdap-consensus-whois-rescue:',
      })
    : new PriorityRateLimiter(
        {
          maxTokens: config.RDAP_CONSENSUS_WHOIS_RESCUE_TOKENS,
          tokensPerInterval: config.RDAP_CONSENSUS_WHOIS_RESCUE_TOKENS,
          intervalMs: config.RDAP_CONSENSUS_WHOIS_RESCUE_INTERVAL_MS,
        },
        0,
      );

  // Per-TLD rate limiters for rescue: apply WHOIS_RATE_LIMIT_OVERRIDES
  // merged with rescue defaults so ccTLD-specific limits work for rescue too.
  const rescueDefaultConfig = {
    maxTokens: config.RDAP_CONSENSUS_WHOIS_RESCUE_TOKENS,
    tokensPerInterval: config.RDAP_CONSENSUS_WHOIS_RESCUE_TOKENS,
    intervalMs: config.RDAP_CONSENSUS_WHOIS_RESCUE_INTERVAL_MS,
  };
  const rescuePerTldLimiters = buildPerTldWhoisRateLimiters(
    config.WHOIS_RATE_LIMIT_OVERRIDES,
    rescueDefaultConfig,
  );

  const rawRescue = new NodeWhoisProviderWithIanaFallback({
    timeoutMs: config.WHOIS_LOOKUP_TIMEOUT,
    defaultRateLimiter: rescueRateLimiter,
    perTldRateLimiters: rescuePerTldLimiters,
  });

  const rescueBreaker = redisClient?.isConnected
    ? new DistributedCircuitBreaker(
        'rdap-consensus-whois-rescue',
        WHOIS_CIRCUIT_BREAKER,
        redisClient,
      )
    : new CircuitBreaker(WHOIS_CIRCUIT_BREAKER);

  const rescue = new RetryingWhoisProvider(rawRescue, {}, rescueBreaker);

  return { raw, withRetry, rescue };
}

export function buildWaybackProvider(
  config: Config,
  _providerCacheRepo?: ProviderCacheRepository,
): WaybackProvider | undefined {
  if (!config.WAYBACK_ENABLED) return undefined;
  const rateLimiter = new PriorityRateLimiter(
    {
      maxTokens: config.WAYBACK_RATE_LIMIT_TOKENS,
      tokensPerInterval: config.WAYBACK_RATE_LIMIT_TOKENS,
      intervalMs: config.WAYBACK_RATE_LIMIT_INTERVAL_MS,
    },
    0,
  );
  return new CdxWaybackProvider(undefined, rateLimiter, config.WAYBACK_TIMEOUT_MS);
}

export function buildRateLimiters(
  config: Config,
  redisClient?: RedisClient,
): {
  rdap: RateLimiterLike;
  uspto: RateLimiterLike;
  euipo: RateLimiterLike;
  dns: RateLimiterLike;
  rdapConsensus: RateLimiterLike;
} {
  const build = (tokens: number, intervalMs: number, namespace: string): RateLimiterLike => {
    if (redisClient?.isConnected) {
      return new RedisRateLimiter({
        tokens,
        intervalMs,
        namespace: `dominus:${namespace}:`,
      } as RedisRateLimiterConfig);
    }
    return buildLocalRateLimiter(tokens, intervalMs);
  };

  return {
    rdap: build(config.RDAP_RATE_LIMIT_TOKENS, config.RDAP_RATE_LIMIT_INTERVAL_MS, 'rdap'),
    uspto: build(config.USPTO_RATE_LIMIT_TOKENS, config.USPTO_RATE_LIMIT_INTERVAL_MS, 'uspto'),
    euipo: build(config.EUIPO_RATE_LIMIT_TOKENS, config.EUIPO_RATE_LIMIT_INTERVAL_MS, 'euipo'),
    dns: build(config.DNS_RATE_LIMIT_TOKENS, config.DNS_RATE_LIMIT_INTERVAL_MS, 'dns'),
    rdapConsensus: build(
      config.RDAP_CONSENSUS_RATE_LIMIT_TOKENS,
      config.RDAP_CONSENSUS_RATE_LIMIT_INTERVAL_MS,
      'rdap:consensus',
    ),
  };
}

export function buildAnonBudgetGate(config: Config, redisClient?: RedisClient): AnonBudgetGate {
  const tokens = config.ANON_TRADEMARK_RATE_LIMIT_TOKENS;
  const intervalMs = config.ANON_TRADEMARK_RATE_LIMIT_INTERVAL_MS;
  const timeoutMs = config.ANON_TRADEMARK_ACQUIRE_TIMEOUT_MS;

  const limiter = redisClient?.isConnected
    ? new RedisRateLimiter({
        tokens,
        intervalMs,
        namespace: 'dominus:anon-trademark:',
      } as RedisRateLimiterConfig)
    : new PriorityRateLimiter({ maxTokens: tokens, tokensPerInterval: tokens, intervalMs }, 0);

  return new AnonBudgetGate(limiter, {
    enabled: config.ANON_TRADEMARK_BUDGET_ENABLED,
    acquireTimeoutMs: timeoutMs,
  });
}

export interface RdapConsensusConfig {
  /** Per-TLD secondary RDAP providers for authoritative consensus (ADR-0077). */
  secondaryProviders: Map<string, RdapProvider>;
  /** Per-TLD secondary origin URLs for provenance. */
  secondaryOrigins: Map<string, string>;
  /** Legacy single secondary provider (fallback for backward compat). */
  secondaryProvider?: RdapProvider;
  /** Legacy single secondary origin (fallback for backward compat). */
  secondaryOrigin?: string;
  degradedRatio?: number;
  degradedMin?: number;
  consensusConcurrency?: number;
  rescueWhoisEnabled?: boolean;
  rescueWhoisTlds?: Set<string>;
  tldOriginsResolver?: (tld: string) => Promise<string[]>;
  /** Optional tertiary RDAP provider for 3-leg consensus (ADR-0050 extension). */
  tertiaryProvider?: RdapProvider;
  tertiaryOrigin?: string;
  /** Dedicated WHOIS rate limiter for consensus rescue (ADR-0051/ADR-0058). */
  whoisRescueRateLimiter?: RateLimiterLike;
}

function buildRdapConsensusRateLimiter(config: Config, redisClient?: RedisClient): RateLimiterLike {
  const fairShare = config.PROVIDER_FAIR_SHARE_ENABLED;
  if (redisClient?.isConnected) {
    return new RedisRateLimiter(
      {
        tokens: config.RDAP_CONSENSUS_RATE_LIMIT_TOKENS,
        intervalMs: config.RDAP_CONSENSUS_RATE_LIMIT_INTERVAL_MS,
        namespace: 'rdap-consensus',
        fairShare,
        perTenantTokens: config.RDAP_CONSENSUS_RATE_LIMIT_PER_TENANT_TOKENS,
        ...(fairShare &&
        config.RDAP_CONSENSUS_RATE_LIMIT_PER_TENANT_INTERVAL_MS !==
          config.RDAP_CONSENSUS_RATE_LIMIT_INTERVAL_MS
          ? { perTenantIntervalMs: config.RDAP_CONSENSUS_RATE_LIMIT_PER_TENANT_INTERVAL_MS }
          : {}),
      },
      redisClient,
    );
  }
  return new PriorityRateLimiter(
    {
      maxTokens: config.RDAP_CONSENSUS_RATE_LIMIT_TOKENS,
      tokensPerInterval: config.RDAP_CONSENSUS_RATE_LIMIT_TOKENS,
      intervalMs: config.RDAP_CONSENSUS_RATE_LIMIT_INTERVAL_MS,
    },
    0,
  );
}

function buildRdapConsensusWhoisRescueRateLimiter(
  config: Config,
  redisClient?: RedisClient,
): RateLimiterLike {
  const fairShare = config.PROVIDER_FAIR_SHARE_ENABLED;
  if (redisClient?.isConnected) {
    return new RedisRateLimiter(
      {
        tokens: config.RDAP_CONSENSUS_WHOIS_RESCUE_TOKENS,
        intervalMs: config.RDAP_CONSENSUS_WHOIS_RESCUE_INTERVAL_MS,
        namespace: 'rdap-consensus-whois-rescue',
        fairShare,
        perTenantTokens: 1, // minimal per-tenant share for rescue
      },
      redisClient,
    );
  }
  return new PriorityRateLimiter(
    {
      maxTokens: config.RDAP_CONSENSUS_WHOIS_RESCUE_TOKENS,
      tokensPerInterval: config.RDAP_CONSENSUS_WHOIS_RESCUE_TOKENS,
      intervalMs: config.RDAP_CONSENSUS_WHOIS_RESCUE_INTERVAL_MS,
    },
    0,
  );
}

/** Build per-TLD secondary RDAP providers for consensus (ADR-0077). */
async function buildPerTldSecondaryProviders(
  config: Config,
  rateLimiter: RateLimiterLike,
  _redisClient: RedisClient | undefined,
  rdapAgentPool: RdapAgentPool,
  breakers: {
    global: ICircuitBreaker;
    perServer: (name: string, policy: Partial<CircuitBreakerPolicy>) => ICircuitBreaker;
  },
  overrides: Map<string, string>,
): Promise<{ providers: Map<string, RdapProvider>; origins: Map<string, string> }> {
  const providers = new Map<string, RdapProvider>();
  const origins = new Map<string, string>();

  // Better approach: Create a single provider that wraps the IANA bootstrap
  // and applies overrides per-TLD.
  const { IanaRdapBootstrap } = await import('../providers/rdap/rdap-bootstrap.js');
  const bootstrap = new IanaRdapBootstrap(
    config.RDAP_BOOTSTRAP_URL?.trim() || 'https://data.iana.org/rdap/dns.json',
    undefined,
    {
      getDispatcher: (): Promise<Dispatcher> => rdapAgentPool.getDispatcher(),
      retryBaseMs: config.RDAP_BOOTSTRAP_RETRY_BASE_MS,
      retryMaxMs: config.RDAP_BOOTSTRAP_RETRY_MAX_MS,
    },
  );

  // Custom provider that uses IANA bootstrap + overrides per TLD
  class PerTldConsensusProvider implements RdapProvider {
    readonly name = 'PerTldConsensusProvider';

    constructor(
      private readonly bootstrap: IanaRdapBootstrap,
      private readonly overrides: Map<string, string>,
      private readonly rateLimiter: RateLimiterLike,
      private readonly breakers: {
        perServer: (name: string, policy: Partial<CircuitBreakerPolicy>) => ICircuitBreaker;
      },
      private readonly agentPool: RdapAgentPool,
      private readonly timeoutMs: number,
      private readonly maxResponseBytes: number,
    ) {}

    async confirm(domain: string, signal?: AbortSignal): Promise<RdapResult> {
      const tld = domain.split('.').pop()?.toLowerCase() ?? '';
      const tldKey = `.${tld}`;

      // Check for override
      if (this.overrides.has(tldKey)) {
        const overrideUrl = this.overrides.get(tldKey)!;
        // Create a one-off provider for this override
        const overrideProvider = FailoverRdapProvider.fromConfig(
          [{ url: overrideUrl }],
          this.rateLimiter,
          undefined,
          this.breakers.perServer,
          this.agentPool,
          this.timeoutMs,
          this.maxResponseBytes,
        );
        return overrideProvider.confirm(domain, signal);
      }

      // Use IANA bootstrap to get authoritative servers for this TLD
      const servers = await this.bootstrap.getServers(tld);
      if (servers.length === 0) {
        throw new Error(`No RDAP servers found for TLD: ${tld}`);
      }

      const failoverProvider = FailoverRdapProvider.fromConfig(
        servers.map((s) => ({ url: s.baseUrl })),
        this.rateLimiter,
        undefined,
        this.breakers.perServer,
        this.agentPool,
        this.timeoutMs,
        this.maxResponseBytes,
      );
      return failoverProvider.confirm(domain, signal);
    }

    /** Get the origin URL for a given domain (for provenance). */
    async getOrigin(domain: string): Promise<string> {
      const tld = domain.split('.').pop()?.toLowerCase() ?? '';
      const tldKey = `.${tld}`;

      if (this.overrides.has(tldKey)) {
        return this.overrides.get(tldKey)!;
      }

      const servers = await this.bootstrap.getServers(tld);
      return servers[0]?.baseUrl ?? `https://rdap.org/${tld}/domain/`;
    }
  }

  const perTldProvider = new PerTldConsensusProvider(
    bootstrap,
    overrides,
    rateLimiter,
    breakers,
    rdapAgentPool,
    config.RDAP_CONSENSUS_TIMEOUT_MS,
    config.RDAP_MAX_RESPONSE_BYTES,
  );

  // Return a map with a single provider that handles all TLDs
  // The provider internally routes to the correct authoritative server per TLD
  providers.set('*', perTldProvider);

  // Pre-resolve origins for default TLDs for logging/provenance
  const defaultTlds = ['com', 'net', 'org', 'io', 'ai', 'app', 'dev', 'co', 'xyz', 'online'];
  for (const tld of defaultTlds) {
    try {
      const origin = await perTldProvider.getOrigin(`example.${tld}`);
      origins.set(`.${tld}`, origin);
    } catch {
      // Ignore resolution errors for provenance
    }
  }

  return { providers, origins };
}

export async function createRdapConsensusConfig(
  config: Config,
  rdapConsensusRateLimiter?: RateLimiterLike,
  redisClient?: RedisClient,
  tldOriginsResolver?: (tld: string) => Promise<string[]>,
): Promise<RdapConsensusConfig | undefined> {
  if (!config.RDAP_CONSENSUS_ENABLED) return undefined;
  const logger = getLogger();

  // Parse per-TLD endpoint overrides (ADR-0077)
  const endpointOverrides = parseRdapConsensusEndpointOverrides(
    config.RDAP_CONSENSUS_ENDPOINT_OVERRIDES,
  );

  const rateLimiter =
    rdapConsensusRateLimiter ?? buildRdapConsensusRateLimiter(config, redisClient);
  const breakers = buildRdapCircuitBreakers(redisClient);
  const rdapAgentPool = new RdapAgentPool({
    maxConnections: config.RDAP_MAX_CONNECTIONS,
  });

  // Build per-TLD secondary providers
  const { providers, origins } = await buildPerTldSecondaryProviders(
    config,
    rateLimiter,
    redisClient,
    rdapAgentPool,
    breakers,
    endpointOverrides,
  );

  // Dedicated WHOIS rescue rate limiter for consensus (independent budget, ADR-0051/ADR-0058)
  const whoisRescueRateLimiter = buildRdapConsensusWhoisRescueRateLimiter(config, redisClient);

  // Static disjointness validation: check if secondary endpoint overlaps primary authoritative origins
  // For per-TLD providers, we check a sample of TLDs
  if (tldOriginsResolver !== undefined && endpointOverrides.size === 0) {
    // Only validate if no overrides (overrides are explicitly chosen by operator)
    try {
      const sampleTlds = ['com', 'net', 'org', 'io', 'ai', 'app', 'dev'];
      let totalOverlap = 0;
      let totalAuthoritative = 0;
      for (const tld of sampleTlds) {
        try {
          const primaryOrigins = await tldOriginsResolver(tld);
          // Get secondary origin for this TLD
          const secondaryOrigin = origins.get(`.${tld}`);
          if (!secondaryOrigin) continue;

          for (const origin of primaryOrigins) {
            totalAuthoritative++;
            if (rdapUrlOrigin(origin) === rdapUrlOrigin(secondaryOrigin)) {
              totalOverlap++;
              break;
            }
          }
        } catch {
          // Resolver error, skip this TLD
        }
      }

      if (totalAuthoritative > 0) {
        const overlapRatio = totalOverlap / totalAuthoritative;
        if (overlapRatio > 0.5) {
          logger.warn(
            {
              overlapRatio,
              overlappingOrigins: totalOverlap,
              totalAuthoritative,
            },
            'RDAP: consensus secondary overlaps with primary authoritative origins for majority of sampled TLDs — 2-of-2 gate may be a rubber stamp',
          );
        }
      }
    } catch (err) {
      logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'RDAP: static disjointness validation failed — continuing without overlap check',
      );
    }
  }

  // Optional tertiary leg (ADR-0050 extension): independent third opinion for rescue
  let tertiaryProvider: RdapProvider | undefined;
  let tertiaryOrigin: string | undefined;
  if (config.RDAP_CONSENSUS_TERTIARY_ENABLED && config.RDAP_TERTIARY_ENDPOINT.trim() !== '') {
    const tertiaryEndpoint = config.RDAP_TERTIARY_ENDPOINT.trim();

    // Validate disjointness: tertiary must not overlap primary authoritative origins or secondary
    let tertiaryValid = true;
    if (tldOriginsResolver !== undefined) {
      try {
        const tertiaryUrl = new URL(tertiaryEndpoint);
        const tertiaryHostname = tertiaryUrl.hostname;
        const { default: dns } = await import('node:dns/promises');
        const tertiaryIps = new Set<string>();
        for (const record of await Promise.allSettled([
          dns.resolve4(tertiaryHostname),
          dns.resolve6(tertiaryHostname),
        ])) {
          if (record.status === 'fulfilled') {
            for (const ip of record.value) tertiaryIps.add(ip);
          }
        }

        // Check against primary authoritative origins
        const sampleTlds = ['com', 'net', 'org', 'io', 'ai', 'app', 'dev'];
        let tertiaryOverlapPrimary = 0;
        let tertiaryAuthoritativePrimary = 0;
        for (const tld of sampleTlds) {
          try {
            const primaryOrigins = await tldOriginsResolver(tld);
            for (const origin of primaryOrigins) {
              tertiaryAuthoritativePrimary++;
              try {
                const primaryUrl = new URL(origin);
                const primaryHostname = primaryUrl.hostname;
                const primaryIps = new Set<string>();
                for (const record of await Promise.allSettled([
                  dns.resolve4(primaryHostname),
                  dns.resolve6(primaryHostname),
                ])) {
                  if (record.status === 'fulfilled') {
                    for (const ip of record.value) primaryIps.add(ip);
                  }
                }
                for (const ip of tertiaryIps) {
                  if (primaryIps.has(ip)) {
                    tertiaryOverlapPrimary++;
                    break;
                  }
                }
              } catch {
                // Invalid origin URL, skip
              }
            }
          } catch {
            // Resolver error, skip this TLD
          }
        }

        if (tertiaryAuthoritativePrimary > 0) {
          const overlapRatio = tertiaryOverlapPrimary / tertiaryAuthoritativePrimary;
          if (overlapRatio > 0.5) {
            logger.warn(
              {
                tertiaryEndpoint,
                overlapRatio,
                overlappingOrigins: tertiaryOverlapPrimary,
                totalAuthoritative: tertiaryAuthoritativePrimary,
              },
              'RDAP: tertiary endpoint overlaps with primary authoritative origins — tertiary leg disabled',
            );
            tertiaryValid = false;
          }
        }

        // Check against secondary origins (per-TLD)
        if (tertiaryValid) {
          for (const [tldKey, secondaryOrigin] of origins) {
            if (rdapUrlOrigin(tertiaryEndpoint) === rdapUrlOrigin(secondaryOrigin)) {
              logger.warn(
                { tertiaryEndpoint, secondaryOrigin, tld: tldKey },
                'RDAP: tertiary endpoint overlaps with secondary origin for TLD — tertiary leg disabled',
              );
              tertiaryValid = false;
              break;
            }
          }
        }
      } catch (err) {
        logger.warn(
          { err: err instanceof Error ? err.message : String(err) },
          'RDAP: tertiary disjointness validation failed — continuing without overlap check',
        );
      }
    }

    if (tertiaryValid) {
      const tertiaryRateLimiter = redisClient?.isConnected
        ? new RedisRateLimiter(
            {
              tokens: config.RDAP_TERTIARY_RATE_LIMIT_TOKENS,
              intervalMs: config.RDAP_TERTIARY_RATE_LIMIT_INTERVAL_MS,
              namespace: 'rdap-consensus-tertiary',
              fairShare: config.PROVIDER_FAIR_SHARE_ENABLED,
              perTenantTokens: config.RDAP_TERTIARY_RATE_LIMIT_PER_TENANT_TOKENS,
              ...(config.PROVIDER_FAIR_SHARE_ENABLED &&
              config.RDAP_TERTIARY_RATE_LIMIT_PER_TENANT_INTERVAL_MS !==
                config.RDAP_TERTIARY_RATE_LIMIT_INTERVAL_MS
                ? { perTenantIntervalMs: config.RDAP_TERTIARY_RATE_LIMIT_PER_TENANT_INTERVAL_MS }
                : {}),
            },
            redisClient,
          )
        : new PriorityRateLimiter(
            {
              maxTokens: config.RDAP_TERTIARY_RATE_LIMIT_TOKENS,
              tokensPerInterval: config.RDAP_TERTIARY_RATE_LIMIT_TOKENS,
              intervalMs: config.RDAP_TERTIARY_RATE_LIMIT_INTERVAL_MS,
            },
            0,
          );

      const tertiaryBreakers = buildRdapCircuitBreakers(redisClient);
      const tertiaryAgentPool = new RdapAgentPool({
        maxConnections: config.RDAP_MAX_CONNECTIONS,
      });

      tertiaryProvider = FailoverRdapProvider.fromConfig(
        [{ url: tertiaryEndpoint }],
        tertiaryRateLimiter,
        undefined,
        tertiaryBreakers.perServer,
        tertiaryAgentPool,
        config.RDAP_TERTIARY_TIMEOUT_MS,
        config.RDAP_MAX_RESPONSE_BYTES,
      );
      tertiaryOrigin = tertiaryEndpoint;

      logger.info(
        { tertiaryEndpoint },
        'RDAP: 3-leg consensus enabled — tertiary leg rescues unverifiable verdicts from secondary',
      );
    } else {
      logger.warn(
        { tertiaryEndpoint: config.RDAP_TERTIARY_ENDPOINT },
        'RDAP: tertiary leg configured but disabled due to overlap or missing endpoint',
      );
    }
  }

  // For backward compatibility, also provide a single legacy secondary provider
  // using the old RDAP_CONSENSUS_ENDPOINT (if set and not default rdap.org)
  let legacySecondaryProvider: RdapProvider | undefined;
  let legacySecondaryOrigin: string | undefined;
  const legacyEndpoint = config.RDAP_CONSENSUS_ENDPOINT.trim();
  if (legacyEndpoint && legacyEndpoint !== 'https://rdap.org/') {
    legacySecondaryProvider = FailoverRdapProvider.fromConfig(
      [{ url: legacyEndpoint }],
      rateLimiter,
      undefined,
      breakers.perServer,
      rdapAgentPool,
      config.RDAP_CONSENSUS_TIMEOUT_MS,
      config.RDAP_MAX_RESPONSE_BYTES,
    );
    legacySecondaryOrigin = legacyEndpoint;
    logger.info(
      { legacyEndpoint },
      'RDAP: legacy single-endpoint consensus mode also available as fallback',
    );
  }

  logger.info(
    { overrideCount: endpointOverrides.size, defaultTlds: 10 },
    'RDAP: 2-of-2 consensus enabled with per-TLD authoritative secondary providers (ADR-0077)',
  );
  if (config.RDAP_CONSENSUS_RESCUE_WHOIS_ENABLED) {
    logger.warn(
      'RDAP: WHOIS rescue leg enabled (ADR-0051) — verdicts the second RDAP leg cannot ' +
        'answer are re-checked through WHOIS within the stage budget. Unverifiable verdicts ' +
        'are no longer strictly fail-closed for the rescue-enabled class.',
    );
  }
  if (config.RDAP_CONSENSUS_RESCUE_WHOIS_TLDS.length > 0) {
    logger.info(
      { tlds: config.RDAP_CONSENSUS_RESCUE_WHOIS_TLDS },
      'RDAP: Per-TLD WHOIS rescue forced for listed TLDs (ADR-0051 extension)',
    );
  }
  const rescueWhoisTlds = new Set<string>(
    config.RDAP_CONSENSUS_RESCUE_WHOIS_TLDS.map((t) => t.toLowerCase()),
  );

  return {
    secondaryProviders: providers,
    secondaryOrigins: origins,
    ...(legacySecondaryProvider !== undefined
      ? { secondaryProvider: legacySecondaryProvider }
      : {}),
    ...(legacySecondaryOrigin !== undefined ? { secondaryOrigin: legacySecondaryOrigin } : {}),
    degradedRatio: config.RDAP_CONSENSUS_DEGRADED_RATIO,
    degradedMin: config.RDAP_CONSENSUS_DEGRADED_MIN,
    consensusConcurrency: config.RDAP_CONSENSUS_BULK_CONCURRENCY,
    rescueWhoisEnabled: config.RDAP_CONSENSUS_RESCUE_WHOIS_ENABLED,
    rescueWhoisTlds,
    whoisRescueRateLimiter,
    ...(tertiaryProvider !== undefined ? { tertiaryProvider } : {}),
    ...(tertiaryOrigin !== undefined ? { tertiaryOrigin } : {}),
    ...(tldOriginsResolver !== undefined ? { tldOriginsResolver } : {}),
  };
}

export interface RdapConsensusProbeResult {
  success: boolean;
  wasFailOpen: boolean;
  attempts: number;
  probedTlds: string[];
}

export async function probeRdapConsensusEndpoint(
  config: Config,
  consensusConfig: RdapConsensusConfig,
): Promise<RdapConsensusProbeResult> {
  if (!config.RDAP_CONSENSUS_ENABLED)
    return { success: true, wasFailOpen: false, attempts: 0, probedTlds: [] };
  const logger = getLogger();
  const timeoutMs = config.RDAP_CONSENSUS_PROBE_TIMEOUT_MS ?? config.RDAP_CONSENSUS_TIMEOUT_MS;
  const maxRetries = config.RDAP_CONSENSUS_PROBE_RETRY ?? 3;
  const backoffMs = config.RDAP_CONSENSUS_PROBE_BACKOFF_MS ?? 5000;
  const failOpen = config.RDAP_CONSENSUS_PROBE_FAIL_OPEN ?? false;

  // Probe a sample of TLDs to verify the consensus infrastructure
  const sampleTlds = ['com', 'net', 'org', 'io'];
  const primaryProvider = consensusConfig.secondaryProviders?.get('*');
  const legacyProvider = consensusConfig.secondaryProvider;

  const providerToProbe = primaryProvider ?? legacyProvider;
  if (!providerToProbe) {
    logger.error('RDAP: no consensus secondary provider available for probe');
    return { success: false, wasFailOpen: false, attempts: 0, probedTlds: [] };
  }

  logger.warn(
    { timeoutMs, maxRetries, backoffMs, failOpen, sampleTlds },
    'RDAP: probing consensus second provider at startup (per-TLD)',
  );

  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    let allSucceeded = true;
    const probedTlds: string[] = [];

    for (const tld of sampleTlds) {
      const probeSignal = AbortSignal.timeout(timeoutMs);
      try {
        await providerToProbe.confirm(`example.${tld}`, probeSignal);
        probedTlds.push(tld);
      } catch (err) {
        allSucceeded = false;
        const message = err instanceof Error ? err.message : String(err);
        logger.warn({ err: message, tld, attempt }, `RDAP: consensus probe failed for .${tld}`);
      }
    }

    if (allSucceeded) {
      logger.info(
        { sampleTlds: probedTlds, attempt },
        'RDAP: consensus second provider probe succeeded for all sampled TLDs',
      );
      return { success: true, wasFailOpen: false, attempts: attempt, probedTlds };
    }

    const isLastAttempt = attempt > maxRetries;

    if (isLastAttempt) {
      logger.error(
        { probedTlds, attempts: attempt - 1, maxRetries, failOpen },
        'RDAP: consensus second provider unreachable for one or more TLDs at startup — the fail-closed 2-of-2 ' +
          'gate will downgrade unconfirmable Available verdicts. Verify egress to the ' +
          'consensus endpoints or disable the gate (RDAP_CONSENSUS_ENABLED=false).',
      );

      if (failOpen) {
        logger.warn(
          { probedTlds, attempts: attempt - 1, maxRetries },
          'RDAP: RDAP_CONSENSUS_PROBE_FAIL_OPEN=true — continuing startup with consensus gate DISABLED. ' +
            'The 2-of-2 RDAP consensus will be skipped for this run; Available verdicts will not be independently verified. ' +
            'Set RDAP_CONSENSUS_ENABLED=false to persist this behavior.',
        );
        return { success: true, wasFailOpen: true, attempts: attempt, probedTlds };
      }

      return { success: false, wasFailOpen: false, attempts: attempt, probedTlds };
    }

    // Exponential backoff with jitter
    const delay = backoffMs * Math.pow(2, attempt - 1);
    const jitter = delay * (0.8 + Math.random() * 0.4);

    logger.warn(
      { probedTlds, attempt, nextRetryInMs: Math.round(jitter) },
      `RDAP: consensus probe attempt ${attempt} partially failed — retrying`,
    );

    await new Promise((resolve) => setTimeout(resolve, jitter));
  }

  return { success: false, wasFailOpen: false, attempts: maxRetries + 1, probedTlds: [] };
}
