// SPDX-License-Identifier: AGPL-3.0-only
import 'dotenv/config';
import { existsSync } from 'node:fs';
import { z } from 'zod';
import { ConfigError } from './types/errors.js';

/**
 * Determines if the application is running in cloud mode (managed multi-tenant).
 * Cloud mode is inferred from DATABASE_URL (PostgreSQL) or AUTH_PROVIDER !== 'env'.
 * Community edition uses SQLite (no DATABASE_URL) and AUTH_PROVIDER=env.
 */
function detectCloudMode(env: Record<string, string | undefined>): boolean {
  return !!env.DATABASE_URL || (env.AUTH_PROVIDER !== undefined && env.AUTH_PROVIDER !== 'env');
}

/**
 * URL schema with a default that treats an empty string as unset.
 * Container runtimes (compose `${VAR:-}`, `docker -e VAR=`, k8s `value: ""`)
 * materialize an unset optional as an empty string, which a plain
 * `z.string().url()` rejects — crashing boot on a field the operator never
 * set. Empty means "no override": fall back to the default instead.
 */
function urlWithDefault(defaultUrl: string): z.ZodType<string, string | undefined> {
  return z
    .string()
    .url()
    .or(z.literal(''))
    .default(defaultUrl)
    .transform((v) => (v === '' ? defaultUrl : v));
}

const configSchema = z
  .object({
    DATABASE_PATH: z.string().min(1).default('./data/dominus.db'),

    /**
     * PostgreSQL connection string for the cloud edition.
     * When set, the application uses PostgreSQL instead of SQLite.
     * Format: postgresql://<user>@<host>:5432/<dbname> — when the database
     * requires a password, it follows the user, separated by a colon
     * (standard libpq URI syntax).
     * The community edition leaves this unset and uses DATABASE_PATH (SQLite).
     */
    DATABASE_URL: z.string().optional(),

    /**
     * SQLite busy timeout in milliseconds (default: 30000 = 30s).
     * Controls how long better-sqlite3 waits for a locked database before
     * throwing SQLITE_BUSY. Increase for bulk pipeline writes concurrent
     * with API reads; decrease to fail fast on contention (ADR-0023).
     */
    DATABASE_BUSY_TIMEOUT: z.coerce.number().int().min(0).max(120000).default(30000),

    /**
     * Per-stage SQLite busy timeout override for DNS prefilter stage bulk writes.
     * DNS stage does heavy bulk writes to provider_cache. Default: uses DATABASE_BUSY_TIMEOUT.
     * Set higher (e.g. 60000) if DNS bulk writes contend with API reads.
     */
    DNS_STAGE_BUSY_TIMEOUT_MS: z.coerce.number().int().min(0).max(120000).optional(),

    /**
     * Per-stage SQLite busy timeout override for RDAP confirmation stage bulk writes.
     * RDAP stage does bulk writes to provider_cache and rdap cache. Default: uses DATABASE_BUSY_TIMEOUT.
     * Set higher (e.g. 60000) if RDAP bulk writes contend with API reads.
     */
    RDAP_STAGE_BUSY_TIMEOUT_MS: z.coerce.number().int().min(0).max(120000).optional(),

    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    LOG_PRETTY: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(false),
    DROP_SCORE_THRESHOLD: z.coerce.number().min(0).max(100).default(25),
    DROP_RENEWAL_HORIZON_DAYS: z.coerce.number().int().min(1).default(60),
    DEFAULT_RENEWAL_COST_EUR: z.coerce.number().min(0).max(10_000).default(10),
    /**
     * Path to a real Keyword Planner export: an array of
     * { term, monthlySearchVolume, cpc, competition }.
     * No default: a synthetic fixture must never be used as measured demand
     * by a bare `dominus score`. When absent, the composite provider uses the
     * free NameBio RetailStats endpoint (real retail-sale counts, attributed).
     * Set this explicitly to the bundled examples/keywords-sample.json only
     * for the documented zero-infrastructure demo.
     */
    KEYWORD_DATA_PATH: z.string().default(''),
    /**
     * Keyword provider implementation to use. Default 'composite': a real
     * Keyword Planner export (KEYWORD_DATA_PATH) when present, otherwise the
     * free NameBio RetailStats endpoint (real retail sales, attributed).
     * 'google-suggest' remains available as an explicit, estimated-only
     * fallback and is never the default.
     * Adding a new provider (e.g. 'google-keyword-planner') requires:
     *   1. Creating a new implementation of KeywordProvider interface
     *   2. Adding the type to the union below
     *   3. Adding the factory case in src/providers/keyword/index.ts
     */
    KEYWORD_PROVIDER: z
      .enum(['manual', 'google-ads', 'google-suggest', 'namebio-retailstats', 'composite'])
      .default('composite'),
    /**
     * Google Ads OAuth2 client ID for the Keyword Planner API.
     * Required when KEYWORD_PROVIDER=google-ads.
     * Create credentials at https://console.cloud.google.com/apis/credentials
     */
    GOOGLE_ADS_CLIENT_ID: z.string().optional(),
    /**
     * Google Ads OAuth2 client secret.
     */
    GOOGLE_ADS_CLIENT_SECRET: z.string().optional(),
    /**
     * Google Ads OAuth2 refresh token.
     * Generated via the OAuth2 offline access flow.
     */
    GOOGLE_ADS_REFRESH_TOKEN: z.string().optional(),
    /**
     * Google Ads developer token.
     * Apply at https://developers.google.com/google-ads/api/docs/first-call/dev-token
     * Approval can take 1-4 weeks.
     */
    GOOGLE_ADS_DEVELOPER_TOKEN: z.string().optional(),
    /**
     * Google Ads customer ID (without hyphens).
     * Found in the Google Ads dashboard under Settings > Account > Account ID.
     * Format: 1234567890 (10 digits).
     */
    GOOGLE_ADS_CUSTOMER_ID: z.string().optional(),
    /**
     * Path to a CSV file of comparable domain sales.
     * Columns: domain,price,date,venue (optional currency column)
     * No default. Synthetic fixtures under examples/ are for the documented
     * zero-infrastructure demo only: they must be set explicitly. A Cloud
     * deployment refuses to boot on the sample file unless
     * ALLOW_SYNTHETIC_COMPS=true is set deliberately. When absent or pointing
     * to a non-existent file, ManualCompsProvider returns no comparables.
     */
    COMPS_DATA_PATH: z.string().default(''),
    /**
     * ISO 4217 currency declared for manual comparable-sales rows that carry
     * no `currency` column. Default: EUR (the sample fixture is synthetic EUR).
     */
    COMPS_CURRENCY: z
      .string()
      .regex(/^[A-Z]{3}$/u)
      .default('EUR'),
    /**
     * API key for the NameBio API (namebio.com/api).
     * When absent, NameBioProvider returns zero comparable sales (graceful degrade).
     */
    NAMEBIO_API_KEY: z.string().optional(),
    /**
     * Email on the NameBio account that owns NAMEBIO_API_KEY. Required by the
     * current NameBio Paid API. BYOK only: the operator is responsible for
     * NameBio's permission and attribution terms.
     */
    NAMEBIO_EMAIL: z.string().optional(),
    /**
     * Deliberate rehearsal opt-in for the bundled synthetic comparable sales
     * fixture. Never set this in a real deployment.
     */
    ALLOW_SYNTHETIC_COMPS: z.enum(['true', 'false']).default('false'),
    /**
     * Comparable-sales provider implementation to use.
     * Supported values: 'manual' (reads from COMPS_DATA_PATH CSV file),
     *                    'namebio' (uses the NameBio REST API).
     * Adding a new provider requires:
     *   1. Creating a new implementation of CompsProvider interface
     *   2. Adding the type to the union below
     *   3. Adding the factory case in src/providers/comps/index.ts
     */
    COMPS_PROVIDER: z.enum(['manual', 'namebio', 'public-reports']).default('manual'),
    /**
     * URL of a publicly reported sales CSV, read at runtime when
     * COMPS_PROVIDER=public-reports. No sales data is bundled in the repo.
     * Expected columns: domain,price,date,venue,currency (venue optional;
     * currency may instead be declared with PUBLIC_COMPS_CURRENCY).
     */
    PUBLIC_COMPS_URL: z.string().default(''),
    /** Attribution text required by the chosen public source. */
    PUBLIC_COMPS_ATTRIBUTION: z.string().default(''),
    /** Link to the report or terms of the chosen public source. */
    PUBLIC_COMPS_SOURCE_URL: z.string().default(''),
    /**
     * ISO 4217 currency for public-report rows without a `currency` column.
     * Empty by default: a report that declares no currency fails closed.
     */
    PUBLIC_COMPS_CURRENCY: z
      .string()
      .regex(/^([A-Z]{3})?$/u)
      .default(''),
    /**
     * Provenance declared for a public report. A public report is an estimate
     * by default; only an operator who has verified the report may declare it
     * measured (ADR-0120).
     */
    PUBLIC_COMPS_PROVENANCE: z.enum(['public-report', 'measured']).optional(),
    /**
     * USPTO public trademark search base URL (no API key required).
     * Default: the official US tmsearch.uspto.gov JSON backend.
     *
     * The `tmsearch.uspto.gov/tmsearch` Elasticsearch path was retired by
     * USPTO in 2026 and now serves static assets (HTTP 405). The search SPA
     * backs onto `tmsearch.uspto.gov/prod-stage-v1-0-0/tmsearch`, which is
     * the default below. The endpoint is not covered by a USPTO SLA and may
     * move again — override `USPTO_SEARCH_URL` when it does. A source that
     * cannot answer is an error, not an empty result set (ADR-0012).
     */
    /**
     * USPTO tmsearch backend endpoint. Accepts POST with an ES-style query
     * body; reads both the current `source` shape (wordmark, statusCode,
     * alive, ownerName, registrationId) and the legacy `_source` shape
     * (WM, ST, ON, SN, RN).
     */
    USPTO_SEARCH_URL: urlWithDefault('https://tmsearch.uspto.gov/prod-stage-v1-0-0/tmsearch'),
    /**
     * EUIPO OAuth2 credentials (free registration at https://euipo.europa.eu/ohimportal/en/open-data).
     * The same `EUIPO_CLIENT_ID` is reused as the `X-IBM-Client-Id` header on the
     * Trademark Search 1.1.0 API — the OAuth2 client_id and the IBM API gateway
     * client identifier are issued together.
     * When absent, EuipoProvider is treated as unavailable (graceful degrade).
     */
    EUIPO_CLIENT_ID: z.string().optional(),
    EUIPO_CLIENT_SECRET: z.string().optional(),
    /**
     * EUIPO OAuth2 token endpoint for the client_credentials grant.
     * Default: the verified TMview production endpoint. The operator can
     * switch to the sandbox
     * (`https://auth-sandbox.euipo.europa.eu/oidc/access_token`)
     * by overriding this variable. If EUIPO rotates the endpoint in the
     * future, check https://www.tmdn.org/ for the current URL.
     */
    EUIPO_AUTH_URL: urlWithDefault('https://auth.tmdn.org/oidc/access_token'),
    /**
     * EUIPO Trademark Search 1.1.0 endpoint (RSQL-based, `X-IBM-Client-Id` required).
     * The legacy COPLA endpoint (`copla/trademark/data-capture/V1/trademarks`) was
     * retired and silently returns zero hits; see ADR-0014 for the migration context.
     */
    EUIPO_API_URL: urlWithDefault('https://api.euipo.europa.eu/trademark-search/trademarks'),
    /**
     * Records requested per page from the EUIPO Trademark Search API
     * (default: 50; the API's own maximum is 100). Larger pages mean fewer
     * round-trips per term but a heavier single response.
     */
    EUIPO_PAGE_SIZE: z.coerce.number().int().min(1).max(100).default(50),
    /**
     * Upper bound on how many result pages a single EUIPO search fetches
     * (default: 10). A term matching more records than
     * EUIPO_PAGE_SIZE * EUIPO_MAX_PAGES is reported as
     * `EUIPO_RESULT_TRUNCATED`, which forces the trademark gate to
     * Unverified instead of Clear — a partly enumerated register cannot
     * support "no match found" (Principle 6, ADR-0014). Raise this before
     * concluding that a legitimate term is untrademarked.
     */
    EUIPO_MAX_PAGES: z.coerce.number().int().min(1).default(10),
    /**
     * Number of days that a cached trademark result remains valid.
     * Avoids re-hitting rate-limited free APIs on repeat pipeline runs.
     */
    TM_CACHE_TTL_DAYS: z.coerce.number().int().min(1).default(7),
    /**
     * TSDR (Trademark Status & Document Retrieval) fallback URL for the
     * USPTO trademark search. Used when the primary Elasticsearch backend
     * (`USPTO_SEARCH_URL`) is unreachable or WAF-blocked.
     * The TSDR data endpoint returns JSON but has a different response shape
     * from the ES backend. Defaults to the public TSDR search data endpoint.
     */
    USPTO_TSDR_SEARCH_URL: urlWithDefault('https://tsdr.uspto.gov/tsdr/tmsearch/data'),
    /**
     * Rate limiting: max tokens (burst capacity) for USPTO trademark requests.
     * Token bucket refills at USPTO_RATE_LIMIT_TOKENS per USPTO_RATE_LIMIT_INTERVAL_MS.
     * Default: 5 req/sec with burst up to 5.
     */
    USPTO_RATE_LIMIT_TOKENS: z.coerce.number().int().min(1).max(1000).default(5),
    /** Rate limiting: refill interval in ms for USPTO requests (default: 1000). */
    USPTO_RATE_LIMIT_INTERVAL_MS: z.coerce.number().int().min(100).max(60000).default(1000),
    /**
     * Rate limiting: max tokens (burst capacity) for EUIPO trademark requests.
     * Token bucket refills at EUIPO_RATE_LIMIT_TOKENS per EUIPO_RATE_LIMIT_INTERVAL_MS.
     * Default: 5 req/sec with burst up to 5.
     */
    EUIPO_RATE_LIMIT_TOKENS: z.coerce.number().int().min(1).max(1000).default(5),
    /** Rate limiting: refill interval in ms for EUIPO requests (default: 1000). */
    EUIPO_RATE_LIMIT_INTERVAL_MS: z.coerce.number().int().min(100).max(60000).default(1000),
    /**
     * Default TTL in days for generic provider cache entries (comps, keyword).
     * Each provider may override this individually. Default: 7.
     */
    PROVIDER_CACHE_TTL_DAYS: z.coerce.number().int().min(1).default(7),
    /**
     * Maximum number of entries in the in-memory provider cache (LRU).
     * Set to 0 to disable in-memory caching (DB-only cache).
     * Default: 1000 entries — enough for typical pipeline runs without
     * consuming significant heap. Each entry is ~few KB (JSON string).
     */
    PROVIDER_MEMORY_CACHE_SIZE: z.coerce.number().int().min(0).max(100000).default(1000),
    /**
     * TTL in seconds for in-memory provider cache entries.
     * After this time, entries are evicted and re-fetched from the DB cache
     * or live provider. Must be shorter than PROVIDER_CACHE_TTL_DAYS.
     * Default: 300 (5 minutes).
     */
    PROVIDER_MEMORY_CACHE_TTL_SECONDS: z.coerce.number().int().min(1).max(86400).default(300),
    /**
     * TTL in milliseconds for the public (anonymous) scoring cache.
     * Controls how long a scored domain stays cached before re-scoring.
     * Default: 300000 (5 minutes).
     */
    PUBLIC_CACHE_TTL_MS: z.coerce.number().int().min(1000).max(86400000).default(300000),
    /**
     * Anonymous (public) trademark-gate budget (ADR-0056). When enabled, the
     * public scoring namespace draws from a dedicated trademark-check budget
     * (ANON_TRADEMARK_RATE_LIMIT_TOKENS per
     * ANON_TRADEMARK_RATE_LIMIT_INTERVAL_MS) instead of the shared USPTO/EUIPO
     * buckets, so an anonymous valuation spike can never starve pipeline runs
     * of trademark capacity.
     * Fail-open: a valuation that cannot obtain a budget slot within
     * ANON_TRADEMARK_ACQUIRE_TIMEOUT_MS returns an 'unverified' verdict (buy
     * signal stripped) instead of waiting or erroring — quality degrades
     * gracefully while provider cost stays bounded.
     * Default: true in the Cloud (the anonymous namespace must never draw
     * from the capacity a paying tenant's pipeline gate needs), false in the
     * community edition (a single operator has no tenant to starve).
     */
    ANON_TRADEMARK_BUDGET_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(() => detectCloudMode(process.env)),
    /** Rate limiting: max burst of anonymous trademark checks per interval. */
    ANON_TRADEMARK_RATE_LIMIT_TOKENS: z.coerce.number().int().min(1).max(100).default(2),
    /** Rate limiting: refill interval in ms for the anonymous trademark budget. */
    ANON_TRADEMARK_RATE_LIMIT_INTERVAL_MS: z.coerce
      .number()
      .int()
      .min(100)
      .max(60000)
      .default(1000),
    /** Max wait in ms for an anonymous trademark budget slot before failing
     *  open to 'unverified' (must stay well below the provider deadline). */
    ANON_TRADEMARK_ACQUIRE_TIMEOUT_MS: z.coerce.number().int().min(100).max(15000).default(1000),
    /**
     * Absolute base URL of the public site (e.g. 'https://app.dominus.example').
     * Used as the origin for canonical URLs, Open Graph metadata, JSON-LD,
     * the robots.txt Sitemap directive, and the sitemap URLs on the
     * server-rendered public pages. When unset, the request origin
     * (protocol + Host header, honoring TRUST_PROXY_DEPTH) is used, which
     * is correct for self-hosted deployments behind a reverse proxy.
     */
    PUBLIC_APP_URL: z.string().url().optional(),
    /**
     * Optional comma-separated allowlist of hostnames accepted as the origin
     * for the public namespace when PUBLIC_APP_URL is unset (e.g.
     * 'domains.example.com,www.example.com'). Prevents Host-header-derived
     * canonical/OG/sitemap URL poisoning via cacheable public responses.
     * When unset, the request origin is used as before (self-hosted installs
     * behind a single reverse proxy). Set PUBLIC_ALLOWED_HOSTS or
     * PUBLIC_APP_URL for any deployment exposed over the internet.
     */
    PUBLIC_ALLOWED_HOSTS: z.string().optional(),
    /**
     * Optional path to a JSON file with operator-approved weight overrides.
     * When set, the scoring engine reads this file at startup and uses the
     * weights inside it instead of DEFAULT_WEIGHTS. The CLI's
     * `backtest suggest-weights --apply` writes this file; the operator
     * is the only one who can activate it (via .env). Per Principle 5
     * (conservatism), no auto-activation is permitted.
     */
    SCORING_WEIGHTS_OVERRIDE: z.string().optional(),
    /**
     * Maximum number of concurrent DNS resolution requests during bulk checks.
     * Defaults to 200. Lower it (e.g. 10) to avoid overwhelming the system
     * resolver or triggering rate-limiting by upstream DNS servers.
     */
    DNS_BULK_CONCURRENCY: z.coerce.number().int().min(1).max(500).default(200),

    /**
     * Per-domain DNS lookup timeout in milliseconds.
     * Each individual DNS resolution (A, AAAA, NS, SOA) has this timeout.
     * Increase for slow resolvers, decrease to fail fast on unresponsive NS.
     * Default: 1500ms (1.5 seconds).
     */
    DNS_LOOKUP_TIMEOUT_MS: z.coerce.number().int().min(500).max(30000).optional().default(1500),

    /**
     * Enable parking page detection for registered domains.
     * When `true`, registered domains whose A records resolve to known parking
     * IP ranges (GoDaddy, Sedo, Dan.com, etc.) are NOT filtered by the DNS
     * prefilter — they pass through with `dnsStatus: 'parked'`, allowing
     * RDAP confirmation and scoring to evaluate whether the domain is
     * available via the aftermarket.
     * Default: false (parked domains are filtered as Registered).
     */
    DNS_PARKING_CHECK_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(false),
    /**
     * Path to a JSON file containing known parking IP ranges for registrar
     * parking page detection. When absent, the bundled reference list at
     * src/providers/dns/parking-ips.json is used (ADR-0059): enabling
     * DNS_PARKING_CHECK_ENABLED works out of the box. An explicit path that
     * is missing also falls back to the bundled list. Operators with fresher
     * data point this at their own file.
     * Format: array of { name: string, cidr: string[] } objects.
     */
    DNS_PARKING_IPS_PATH: z.string().optional(),

    // ── Unbound Resolver (ADR-0072: Single Source of Truth) ──────────────
    /**
     * Enable the Unbound resolver as the single DNS source of truth.
     * When true (required), all DNS queries route through a local Unbound
     * recursive resolver (sidecar or host), providing full DNSSEC validation,
     * DoT/DoH upstream, and anycast-free resolution. This replaces the
     * multi-leg consensus architecture (DoH/DoT/tertiary) with one properly
     * configured resolver cluster.
     * ADR-0075: Unbound is mandatory; DNS_UNBOUND_ENABLED=false is no longer supported.
     * Default: true — the hardened architecture.
     */
    DNS_UNBOUND_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(true),
    /**
     * Comma-separated Unbound host(s) for the resolver.
     * Examples: '127.0.0.1,::1' (host), 'unbound:5300' (Docker service name),
     * '10.0.0.1:5300,[::1]:5300' (explicit ports).
     * Hostnames are resolved to IPs once at startup via the system resolver
     * (compose embedded DNS); node:dns setServers accepts IP literals only.
     * When DNS_UNBOUND_ENABLED=true, this is REQUIRED.
     * Default: '127.0.0.1' (localhost Unbound on standard port 53).
     */
    DNS_UNBOUND_HOSTS: z.string().default('127.0.0.1'),
    /**
     * Enable DNS-over-TLS between Unbound and its upstream recursive resolvers.
     * This controls `forward-tls-upstream: yes` in deploy/unbound/unbound.conf.
     * The application-to-Unbound hop (node:dns Resolver) ALWAYS uses plain DNS
     * over the container/host network — this setting does NOT affect that hop.
     * Default: true (encrypted upstream, ADR-0072 hardened architecture).
     */
    DNS_UNBOUND_UPSTREAM_TLS: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(true),
    /** @deprecated Use DNS_UNBOUND_UPSTREAM_TLS instead. Kept for backward compatibility. */
    DNS_UNBOUND_TLS: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(true)
      .optional(),
    /**
     * Per-query timeout in milliseconds for Unbound resolution.
     * Each individual DNS resolution (A, AAAA, NS, SOA) has this timeout.
     * Default: 1500ms (1.5 seconds).
     */
    DNS_UNBOUND_TIMEOUT_MS: z.coerce.number().int().min(500).max(30000).default(1500),
    /**
     * Enable health check for Unbound resolver at startup.
     * When true (default), the application validates that Unbound can resolve
     * a known-good domain (example.com) before accepting traffic. Set to false
     * to disable in test environments or when Unbound is not yet available.
     * Default: true.
     */
    DNS_UNBOUND_HEALTH_CHECK_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(true),
    /**
     * Maximum time in milliseconds to wait for Unbound resolver readiness at startup.
     * When DNS_UNBOUND_STRICT=true and DNS_UNBOUND_HEALTH_CHECK_ENABLED=true, the
     * application will wait up to this duration for the resolver to become healthy
     * and confirm DNSSEC validation (negative-control probe). If readiness is not
     * achieved within this timeout, startup fails with actionable error message.
     *
     * The default depends on the deployment mode, because the wait only ever
     * changes the outcome in one of the two:
     *
     * - Cloud (strict): the resolver must be there, and the app refuses to
     *   start without it. A long wait lets a sidecar that is still booting
     *   come up. 30 seconds.
     * - Community (non-strict): the resolver is optional. When it is absent,
     *   the Node fallback takes over (ADR-0076) and the wait changes nothing
     *   except the latency of every command. Five seconds is enough for a
     *   resolver that is starting; a machine with no resolver at all now
     *   starts in seconds instead of half a minute — the difference between
     *   a first run that feels broken and one that does not.
     *
     * Default: 30000 in cloud mode, 5000 in the community edition.
     */
    DNS_UNBOUND_READINESS_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1000)
      .max(300_000)
      .default(() => (detectCloudMode(process.env) ? 30_000 : 5_000)),
    /**
     * Skip the Unbound resolver readiness wait at startup (test-only).
     * When true, the application will not call waitForReady() and will proceed
     * after a single healthCheck(). FOR TEST USE ONLY — do not set in production.
     * Default: false.
     */
    DNS_UNBOUND_SKIP_READINESS: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(false),
    /**
     * Interval in milliseconds for periodic DNSSEC revalidation (default: 600000 = 10 min).
     * Set to 0 to disable periodic revalidation.
     */
    DNS_UNBOUND_REVALIDATION_INTERVAL_MS: z.coerce
      .number()
      .int()
      .min(0)
      .max(86_400_000)
      .default(600_000),
    /**
     * Maximum number of unhealthy hosts before considering the resolver degraded.
     * When >= this many hosts are unhealthy, the resolver is marked as degraded.
     * Set to 0 to disable (degraded only when ALL hosts unhealthy).
     * Default: 1.
     */
    DNS_UNBOUND_MAX_UNHEALTHY_BEFORE_DEGRADED: z.coerce.number().int().min(0).max(10).default(1),
    /**
     * Cooldown in ms before retrying an unhealthy host (default: 30000 = 30s).
     * After a host is marked unhealthy, it will not be selected for queries
     * until this cooldown expires.
     */
    DNS_UNBOUND_UNHEALTHY_COOLDOWN_MS: z.coerce
      .number()
      .int()
      .min(1000)
      .max(300_000)
      .default(30_000),
    /**
     * Minimum number of healthy Unbound hosts required for the resolver to be
     * considered operational (quorum). When the healthy host count drops below
     * this threshold, DNS lookups fail fast with Unknown instead of attempting
     * queries on the remaining hosts. This prevents split-brain scenarios where
     * a single remaining host could return stale or incorrect results.
     * Default: 1 (at least one healthy host). Set to 0 to disable quorum check
     * (not recommended for production). Maximum: number of configured hosts.
     */
    DNS_UNBOUND_MIN_HEALTHY_HOSTS: z.coerce.number().int().min(0).max(10).default(1),
    /**
     * Quorum mode for multi-host Unbound deployments (ADR-0078).
     * - 'simple': Uses DNS_UNBOUND_MIN_HEALTHY_HOSTS directly (legacy behavior).
     * - 'majority': Requires ceil(configuredHosts / 2) healthy hosts — true quorum.
     * - 'all': All configured hosts must be healthy.
     * Default: 'majority' — true quorum for production safety (ADR-0078).
     * Single-host deployments (community edition) are unaffected: ceil(1/2)=1.
     * Production deployments with 3+ Unbound hosts get automatic majority quorum.
     */
    DNS_UNBOUND_QUORUM_MODE: z.enum(['simple', 'majority', 'all']).default('majority'),
    /**
     * Enable automatic DNSSEC validation state persistence to database (ADR-0078).
     * When true, the resolver writes its proven DNSSEC validation state
     * (per-host) to provider_cache on every revalidation. On startup,
     * this state is loaded to avoid the "validation unknown" window
     * before the first healthCheck completes.
     * Default: true (hardened).
     */
    DNS_UNBOUND_PERSIST_DNSSEC_STATE: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(true),
    /**
     * Maximum age in milliseconds of persisted DNSSEC validation state before
     * it is considered stale and requires revalidation (ADR-0078).
     * Prevents trusting a validation state from a previous Unbound incarnation
     * that may have been reconfigured.
     * Default: 3600000 (1 hour).
     */
    DNS_UNBOUND_DNSSEC_STATE_MAX_AGE_MS: z.coerce
      .number()
      .int()
      .min(60_000)
      .max(86_400_000)
      .default(3_600_000),
    /**
     * Enable persistent cache purge on DNSSEC validation loss (ADR-0078).
     * When DNSSEC validation is lost on a host, purge ALL persistent
     * cache entries that were stamped with 'valid' DNSSEC from that host.
     * Conservative: better to re-resolve than serve potentially corrupted
     * Available verdicts. Default: true (conservative, ADR-0002).
     */
    DNS_UNBOUND_PURGE_CACHE_ON_DNSSEC_LOSS: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(true),
    /**
     * Strict Unbound mode (default: context-aware).
     * When true (production/hardened), UnboundResolver is the exclusive DNS provider.
     * DNSSEC validation is mandatory; startup fails if Unbound is unhealthy or
     * DNSSEC validation is not confirmed.
     * ADR-0075: Unbound is mandatory; there is no Node.js DNS fallback.
     * ADR-0076: Community edition defaults to false (allows NodeDnsFallback);
     * Cloud mode (DATABASE_URL or AUTH_PROVIDER !== 'env') defaults to true.
     * Explicit env var always wins over detected default.
     */
    DNS_UNBOUND_STRICT: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(() => detectCloudMode(process.env)),
    /**
     * DNSSEC validation mode for Available verdicts (default: 'strict').
     * - 'strict': Only 'valid' DNSSEC passes (conservative, ADR-0002).
     * - 'permissive': 'valid' OR 'insecure' (unsigned zones) pass.
     * - 'disabled': DNSSEC not required for Available verdicts.
     * Applies to DnsPreFilterStage when evaluating UnboundResolver results.
     */
    DNSSEC_MODE: z.enum(['strict', 'permissive', 'disabled']).default('strict'),
    /**
     * Comma-separated list of positive control domains for DNSSEC validation health checks.
     * These are known-good DNSSEC-signed zones used to verify that the resolver
     * can reach signed zones (proving the zone itself is reachable, so a
     * subsequent SERVFAIL on a sibling "sigfail" name can only mean the resolver
     * rejected a bad signature — not that the zone is simply unreachable).
     * Multiple controls provide geographic and topological diversity against
     * single-zone outages or routing issues.
     * Default: sigok.verteiltesysteme.net,dnssec.works,test.dnssec-tools.org
     */
    DNSSEC_POSITIVE_CONTROLS: z
      .string()
      .default('sigok.verteiltesysteme.net,dnssec.works,test.dnssec-tools.org'),
    /**
     * Enable parking page detection for registered domains via Unbound.
     * When true, registered domains whose A records resolve to known parking
     * IP ranges are NOT filtered — they pass through with `dnsStatus: 'parked'`,
     * allowing RDAP confirmation and scoring to evaluate aftermarket availability.
     * Default: false (parked domains are filtered as Registered).
     */

    /**
     * TTL for in-memory DNS result cache in seconds.
     * DNS records for domain availability are relatively stable (hours to days).
     * Default: 300 seconds (5 minutes). Increase to reduce redundant lookups
     * across pipeline batches; decrease to detect recent registrations faster.
     * Set to 0 to disable TTL expiry — entries then live until LRU eviction.
     */
    DNS_CACHE_TTL_SECONDS: z.coerce.number().int().min(0).max(86400).default(300),
    /**
     * Maximum number of entries in the in-memory DNS result cache.
     * When the cache exceeds this size, least-recently-used entries are evicted.
     * Default: 10000 — sufficient for most pipeline runs (50k candidates × 20% pass rate).
     * Set to 0 to disable the cache entirely.
     */
    DNS_CACHE_MAX_SIZE: z.coerce.number().int().min(0).max(1000000).default(10000),

    /**
     * Enable persistent DNS cache via the provider_cache database table.
     * When true, DNS lookup results are persisted across process restarts
     * with a TTL of DNS_PERSISTENT_CACHE_TTL_HOURS hours.
     * Default: true — avoids redundant lookups after pipeline restarts.
     * Set to false to use only the in-memory LRU cache.
     */
    DNS_PERSISTENT_CACHE_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(true),

    /**
     * TTL for persistent DNS cache entries in hours.
     * Default: 168 (7 days). DNS availability is relatively stable but not
     * immutable — domains can be registered or expire at any time. Lower this
     * to detect recent registrations faster at the cost of more redundant
     * lookups across pipeline restarts.
     * Unknown results are never persisted (transient resolver failures are
     * re-checked live; persistent rows older than 15 minutes are treated as
     * misses).
     */
    DNS_PERSISTENT_CACHE_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(168),
    /**
     * Persistent-cache Available rows older than this many hours are re-checked
     * live instead of served. Availability is the risky verdict — a false
     * positive produces a wasted buy recommendation — so it must not be frozen
     * for the full DNS_PERSISTENT_CACHE_TTL_HOURS like Registered rows are.
     * Default: 24 (1 day). Lower to detect recent registrations faster at the
     * cost of more re-checks of available domains; the Unknown-row window
     * (15 minutes) is unchanged.
     */
    DNS_PERSISTENT_AVAILABLE_STALE_HOURS: z.coerce.number().int().min(1).max(720).default(24),
    /**
     * Rate limiting: max tokens (burst capacity) for DNS resolution requests.
     * Token bucket refills at DNS_RATE_LIMIT_TOKENS per DNS_RATE_LIMIT_INTERVAL_MS.
     * DNS resolvers are typically permissive but bulk pipelines can still trigger
     * soft rate-limiting by authoritative NS. Default: 20 req/sec with burst up to 20.
     */
    DNS_RATE_LIMIT_TOKENS: z.coerce.number().int().min(1).max(1000).default(20),
    /** Rate limiting: refill interval in ms for DNS resolution requests (default: 1000). */
    DNS_RATE_LIMIT_INTERVAL_MS: z.coerce.number().int().min(100).max(60000).default(1000),
    /**
     * Per-tenant fair share (Cloud only, ADR-0041): max DNS tokens per tenant
     * per DNS_RATE_LIMIT_INTERVAL_MS, enforced on top of the shared platform
     * bucket when Redis is the rate limiter and PROVIDER_FAIR_SHARE_ENABLED is
     * on. Must be lower than or equal to DNS_RATE_LIMIT_TOKENS. Default: 5
     * req/sec per tenant — with 20 global req/sec, one tenant can at most hold
     * a quarter of the budget, never monopolise it.
     */
    DNS_RATE_LIMIT_PER_TENANT_TOKENS: z.coerce.number().int().min(1).max(1000).default(5),
    /** Per-tenant fair share: refill interval in ms for the DNS tenant window (default: 1000). */
    DNS_RATE_LIMIT_PER_TENANT_INTERVAL_MS: z.coerce
      .number()
      .int()
      .min(100)
      .max(60000)
      .default(1000),

    // ── DNS Fallback Resolver (ADR-0076) ────────────────────────────────

    /**
     * Enable DNS fallback resolver for graceful degradation when Unbound
     * loses quorum, DNSSEC validation, or becomes unreachable.
     * When enabled (default), a FallbackResolver wraps UnboundResolver and
     * delegates non-Available verdicts to a secondary provider (Node.js DNS,
     * Cloudflare DoH, Google DoH) when primary is degraded.
     * CRITICAL: The fallback is NEVER used for "Available" verdicts —
     * those require DNSSEC validation from Unbound (conservative, ADR-0002).
     * Default: true (enabled for resilience).
     */
    DNS_FALLBACK_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(true),
    /**
     * Fallback DNS provider type.
     * - 'node-dns': Node.js native DNS resolver (systemd-resolved, /etc/resolv.conf).
     *   The only implemented fallback. Works everywhere, no external dependency.
     * Default: 'node-dns'.
     */
    DNS_FALLBACK_PROVIDER: z.enum(['node-dns']).default('node-dns'),
    /**
     * Only use fallback for non-Available verdicts (SAFETY GATE).
     * When true (default), the fallback provider is ONLY consulted for
     * Registered/Unknown/Parked verdicts. If primary is degraded and returns
     * Available, we return Unknown instead of delegating to fallback.
     * This prevents false-positive Available verdicts from non-DNSSEC-validating resolvers.
     * Default: true (conservative, ADR-0002). Set to false ONLY for testing.
     */
    DNS_FALLBACK_ONLY_FOR_NON_AVAILABLE: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(true),

    /**
     * Maximum time (ms) to wait for a WHOIS port-43 response.
     * Increased to 10s to accommodate slow ccTLD WHOIS servers (.it, .de, .jp, .br
     * commonly respond in 4-8s). The WHOIS rescue budget (RDAP_WHOIS_BUDGET_MS)
     * controls how long we wait for rescue specifically. Must be <=
     * RDAP_WHOIS_BUDGET_MS to avoid race where rescue times out before the
     * WHOIS query completes.
     */
    WHOIS_LOOKUP_TIMEOUT: z.coerce.number().int().min(1000).max(60000).default(10_000),
    /**
     * Rate limiting: max tokens (burst capacity) for RDAP requests.
     * Token bucket refills at RDAP_RATE_LIMIT_TOKENS per RDAP_RATE_LIMIT_INTERVAL_MS.
     * Default: 10 req/sec with burst up to 10.
     */
    RDAP_RATE_LIMIT_TOKENS: z.coerce.number().int().min(1).max(1000).default(10),
    /** Rate limiting: refill interval in ms for RDAP requests (default: 1000). */
    RDAP_RATE_LIMIT_INTERVAL_MS: z.coerce.number().int().min(100).max(60000).default(1000),
    /**
     * Per-tenant fair share (Cloud only, ADR-0041): max RDAP tokens per tenant
     * per RDAP_RATE_LIMIT_INTERVAL_MS, enforced on top of the shared platform
     * bucket when Redis is the rate limiter and PROVIDER_FAIR_SHARE_ENABLED is
     * on. Must be lower than or equal to RDAP_RATE_LIMIT_TOKENS. Default: 3
     * req/sec per tenant against a 10 req/sec shared budget.
     */
    RDAP_RATE_LIMIT_PER_TENANT_TOKENS: z.coerce.number().int().min(1).max(1000).default(3),
    /** Per-tenant fair share: refill interval in ms for the RDAP tenant window (default: 1000). */
    RDAP_RATE_LIMIT_PER_TENANT_INTERVAL_MS: z.coerce
      .number()
      .int()
      .min(100)
      .max(60000)
      .default(1000),
    /**
     * Global kill-switch for distributed per-tenant fair share (ADR-0041).
     * When false, every caller shares the single global Redis bucket per
     * provider and per-tenant windows are not created. Only meaningful when
     * the Redis rate limiter is in use (Cloud topology); the community
     * SQLite/local limiter is single-user by design and never enforces it.
     * Default: true.
     */
    PROVIDER_FAIR_SHARE_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(true),
    /**
     * JSON array of RDAP bootstrap server entries for multi-provider failover.
     * When set, the IANA bootstrap resolution is skipped. Each entry is either
     * a plain URL string (treated as universal — authoritative for all TLDs)
     * or an object with an explicit per-TLD scope:
     *   ["https://rdap.org/domain/",
     *    {"url": "https://rdap.verisign.com/com/domain/", "tlds": ["com", "net"]}]
     * Scoped servers never report "available" for out-of-scope TLDs — a 404
     * from a server that is not authoritative for the domain's TLD is Unknown.
     */
    RDAP_BOOTSTRAP_URLS: z
      .string()
      .optional()
      .refine(
        (val) => {
          if (val === undefined) return true;
          try {
            const parsed = JSON.parse(val) as unknown;
            if (!Array.isArray(parsed)) return false;
            return parsed.every((u: unknown) => {
              if (typeof u === 'string') return u.startsWith('http');
              if (typeof u === 'object' && u !== null) {
                const o = u as { url?: unknown; tlds?: unknown };
                return (
                  typeof o.url === 'string' &&
                  o.url.startsWith('http') &&
                  (o.tlds === undefined ||
                    (Array.isArray(o.tlds) && o.tlds.every((t) => typeof t === 'string')))
                );
              }
              return false;
            });
          } catch {
            return false;
          }
        },
        {
          message:
            'Must be a JSON array of RDAP bootstrap URL strings or {url, tlds} objects, ' +
            'e.g. ["https://rdap.org/domain/", ' +
            '{"url": "https://rdap.verisign.com/com/domain/", "tlds": ["com"]}]',
        },
      ),
    /**
     * URL of the IANA RDAP bootstrap registry (RFC 7484) used to resolve the
     * authoritative RDAP server for each TLD. When unset or empty, resolution
     * falls back to rdap.org routing for all TLDs.
     * Example: https://data.iana.org/rdap/dns.json
     */
    RDAP_BOOTSTRAP_URL: z.string().url().or(z.literal('')).optional(),

    /**
     * Exponential backoff base for IANA bootstrap refresh retries (ADR-0058).
     * A failed bootstrap fetch no longer waits a full TTL before retrying:
     * the next attempt is scheduled at `base * 2^(failures-1)`, capped at
     * RDAP_BOOTSTRAP_RETRY_MAX_MS. Default: 300000 (5 minutes). Range: 1000
     * (1s) — 86400000 (24h).
     */
    RDAP_BOOTSTRAP_RETRY_BASE_MS: z.coerce
      .number()
      .int()
      .min(1000)
      .max(86_400_000)
      .default(300_000),

    /**
     * Upper cap for the IANA bootstrap backoff (ADR-0058): the retry delay
     * never exceeds this value, so a long outage polls at most once per cap.
     * Default: 86400000 (24h). Range: 1000 (1s) — 604800000 (7 days).
     */
    RDAP_BOOTSTRAP_RETRY_MAX_MS: z.coerce
      .number()
      .int()
      .min(1000)
      .max(604_800_000)
      .default(86_400_000),

    /**
     * Maximum keep-alive connections per RDAP origin for the shared undici
     * Agent pool (ADR-0049). Independent of DNS_DOH_MAX_CONNECTIONS and
     * DNS_DOT_POOL_MAX_QUEUED. Default: 32. Range: 1-512.
     */
    RDAP_MAX_CONNECTIONS: z.coerce.number().int().min(1).max(512).default(32),

    /**
     * Maximum acceptable RDAP response body size in bytes. A hostile or
     * misbehaving registry must not be able to feed the process an unbounded
     * body: the Content-Length header is pre-checked and the streamed read is
     * aborted past the cap (GA hardening). Default: 1048576 (1 MiB).
     * Range: 1024-10485760 (10 MiB).
     */
    RDAP_MAX_RESPONSE_BYTES: z.coerce.number().int().min(1024).max(10_485_760).default(1_048_576),

    /**
     * Enable the RDAP 2-of-2 consensus gate (ADR-0050, ADR-0058): every
     * Available verdict from the primary failover must be independently
     * confirmed by a dedicated second RDAP provider (rdap.org by default,
     * see RDAP_CONSENSUS_ENDPOINT). ON by default: the extra HTTP query per
     * Available is the price of the fail-closed guarantee. Disable explicitly
     * to trade safety for volume.
     */
    RDAP_CONSENSUS_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(true),

    /**
     * Opt-in WHOIS rescue leg for the RDAP 2-of-2 consensus gate (ADR-0051):
     * when the second RDAP leg cannot answer (error/timeout/Unknown), the
     * candidate's verdict is re-checked through the WHOIS port-43 channel
     * within the same bounded budget as the stage's enrichment race. WHOIS
     * "available" confirms the verdict; WHOIS "registered" vetoes it ("registered
     * wins", ADR-0002); a WHOIS timeout/error stays unverifiable and the
     * candidate is downgraded exactly as without the rescue. Rescue is NEVER
     * consulted on a definitive Registered from the second RDAP leg. Default:
     * true — the rescue leg is now enabled by default because the budget
     * (RDAP_WHOIS_BUDGET_MS=10000) is sufficient for it to work on problematic
     * ccTLDs. The per-TLD override (RDAP_CONSENSUS_RESCUE_WHOIS_TLDS) forces
     * rescue for known unstable ccTLDs (.it, .de, .jp, .br, .cn, .ru, .fr, .uk)
     * regardless of this flag. Set RDAP_CONSENSUS_RESCUE_WHOIS_TLDS=[] to disable.
     */
    RDAP_CONSENSUS_RESCUE_WHOIS_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(true),

    /**
     * Per-TLD override for WHOIS rescue leg (ADR-0051 extension).
     * For TLDs listed here, WHOIS rescue is FORCE-ENABLED regardless of
     * RDAP_CONSENSUS_RESCUE_WHOIS_ENABLED. This targets ccTLDs with historically
     * unstable RDAP (e.g., .it, .de, .jp, .br) where fail-closed RDAP consensus
     * would produce excessive false negatives.
     * Format: JSON array of TLD strings with leading dot, e.g. '[".it",".de",".jp",".br"]'.
     * Default: known problematic ccTLDs with unstable RDAP.
     */
    RDAP_CONSENSUS_RESCUE_WHOIS_TLDS: z
      .string()
      .transform((val) => {
        if (!val || val.trim() === '') return [];
        try {
          const parsed = JSON.parse(val);
          if (!Array.isArray(parsed)) return [];
          return parsed
            .filter((t): t is string => typeof t === 'string' && t.startsWith('.'))
            .map((t) => t.toLowerCase());
        } catch {
          return [];
        }
      })
      .default(['.it', '.de', '.jp', '.br', '.cn', '.ru', '.fr', '.uk']),

    /**
     * Endpoint of the dedicated second RDAP opinion (ADR-0050 §2, ADR-0058).
     * Defaults to the rdap.org universal router: the primary's per-TLD
     * authoritative servers are resolved from the IANA bootstrap, so the
     * universal router is the only single endpoint that is neutral for every
     * TLD. It is deliberately excluded from the origin-disjointness checks
     * (static and runtime) because it doubles as the default second leg —
     * the checks exist to catch a secondary pinned to a registry origin the
     * primary already queries (e.g. a Verisign server for .com while the
     * primary boots VRS/other failover mix). Your own private RDAP relay is
     * the strongest setup. Must be an https URL when set.
     */
    RDAP_CONSENSUS_ENDPOINT: z
      .string()
      .refine((v) => v === '' || v.startsWith('https://'), {
        message: 'RDAP_CONSENSUS_ENDPOINT must be an https URL or empty (empty = not configured)',
      })
      .default('https://rdap.org/'),

    /**
     * Optional per-TLD override for RDAP consensus secondary endpoint (ADR-0077).
     * When set, overrides the IANA bootstrap authoritative server for specific TLDs.
     * Format: JSON object mapping TLD (with leading dot) to HTTPS URL.
     * Example: '{"com":"https://rdap.verisign.com/com/domain/","net":"https://rdap.verisign.com/net/domain/"}'
     * If not set or empty, the IANA bootstrap authoritative servers are used for all TLDs.
     */
    RDAP_CONSENSUS_ENDPOINT_OVERRIDES: z
      .string()
      .optional()
      .refine(
        (val) => {
          if (val === undefined || val.trim() === '') return true;
          try {
            const parsed = JSON.parse(val) as Record<string, unknown>;
            return Object.entries(parsed).every(
              ([tld, url]) =>
                typeof tld === 'string' &&
                tld.startsWith('.') &&
                typeof url === 'string' &&
                url.startsWith('https://'),
            );
          } catch {
            return false;
          }
        },
        {
          message: 'Must be a JSON object mapping TLDs (e.g. ".com") to https URLs',
        },
      ),

    /**
     * Fraction of consensus-confirmed Available domains that may be unverifiable
     * before the run is flagged degraded (rdap-consensus-unverified, ADR-0039
     * pattern). Default: 0.5 (50%). Range: 0.01-1.
     */
    RDAP_CONSENSUS_DEGRADED_RATIO: z.coerce.number().min(0.01).max(1).default(0.5),

    /**
     * Minimum number of consensus-confirmed Available domains before a
     * degradation is ever considered. Protects small runs. Default: 10.
     */
    RDAP_CONSENSUS_DEGRADED_MIN: z.coerce.number().int().min(1).max(1000).default(10),

    /**
     * Rate limiting: token bucket for the second RDAP consensus leg
     * (ADR-0050). Dedicated budget in its own Redis namespace ('rdap-consensus') —
     * a heavy primary run must never starve the gate meant to fail it closed
     * (ADR-0044). Default: 5 req/sec (lower than the primary 10 req/sec).
     */
    RDAP_CONSENSUS_RATE_LIMIT_TOKENS: z.coerce.number().int().min(1).max(1000).default(5),
    /** Rate limiting: refill interval in ms for RDAP consensus requests (default: 1000). */
    RDAP_CONSENSUS_RATE_LIMIT_INTERVAL_MS: z.coerce
      .number()
      .int()
      .min(100)
      .max(60000)
      .default(1000),
    /**
     * Per-tenant fair share (Cloud only, ADR-0041): max RDAP consensus tokens
     * per tenant per interval, on top of the shared rdap-consensus bucket.
     * Default: 2 req/sec per tenant.
     */
    RDAP_CONSENSUS_RATE_LIMIT_PER_TENANT_TOKENS: z.coerce
      .number()
      .int()
      .min(1)
      .max(1000)
      .default(2),
    /** Per-tenant fair share: refill interval in ms for the RDAP consensus tenant window (default: 1000). */
    RDAP_CONSENSUS_RATE_LIMIT_PER_TENANT_INTERVAL_MS: z.coerce
      .number()
      .int()
      .min(100)
      .max(60000)
      .default(1000),

    /**
     * Concurrency ceiling for the RDAP consensus verification phase
     * (ADR-0050). Bounded independently of RDAP_BATCH_CONCURRENCY so a
     * verification stampede cannot multiply registry traffic. Default: 10.
     * Range: 1-50.
     */
    RDAP_CONSENSUS_BULK_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(10),

    /**
     * Timeout for a single RDAP consensus query on the second leg (ms).
     * Default: 10000. Range: 1000-30000.
     */
    RDAP_CONSENSUS_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30000).default(10000),
    /**
     * Timeout for the startup probe of the RDAP consensus second provider (ms).
     * Default: 15000 (15 seconds). Range: 1000-60000.
     * Separate from query timeout to allow longer startup validation.
     */
    RDAP_CONSENSUS_PROBE_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(15000),
    /**
     * Number of retry attempts for the RDAP consensus startup probe.
     * Default: 3. Set to 0 to disable retries (single attempt).
     */
    RDAP_CONSENSUS_PROBE_RETRY: z.coerce.number().int().min(0).max(10).default(3),
    /**
     * Backoff base in milliseconds for RDAP consensus probe retries.
     * Uses exponential backoff: baseMs * 2^(attempt-1).
     * Default: 5000ms (5 seconds).
     */
    RDAP_CONSENSUS_PROBE_BACKOFF_MS: z.coerce.number().int().min(100).max(60000).default(5000),
    /**
     * Fail-open behavior for RDAP consensus probe (ADR-0077).
     * When true, a failed probe at startup will log an error but NOT exit the process.
     * The 2-of-2 consensus gate will be disabled for this run, and a warning metric
     * will be emitted. When false, a failed probe causes the application to fail startup.
     * Default: context-aware — true in cloud mode (DATABASE_URL or AUTH_PROVIDER !== 'env'),
     * false in community edition. The 2-of-2 consensus gate is a safety-critical
     * guarantee (ADR-0050); silent degradation to single-leg RDAP defeats its purpose.
     * Cloud mode defaults to fail-open for operational resilience against rdap.org outages.
     */
    RDAP_CONSENSUS_PROBE_FAIL_OPEN: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(() => detectCloudMode(process.env)),

    /**
     * Enable an optional THIRD RDAP consensus opinion (tertiary leg).
     * When true, domains the second RDAP leg cannot answer (error/timeout/Unknown)
     * are re-queried against a third independent provider built from
     * RDAP_TERTIARY_ENDPOINT. A tertiary Available confirmation rescues the domain;
     * a tertiary Registered answer vetoes it. Default: false — the strict 2-of-2
     * gate already fails closed, so the third leg is only worth its extra query
     * when a genuinely independent resolver is available (e.g. a registry-authoritative
     * endpoint like rdap.verisign.com for .com/.net). The leg is dropped at
     * startup (with a warning) when its endpoint origin overlaps the primary's
     * authoritative origins or the secondary's origin, exactly like the
     * secondary-vs-primary disjointness rule.
     */
    RDAP_CONSENSUS_TERTIARY_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(false),
    /**
     * Endpoint of the dedicated third RDAP opinion (tertiary leg).
     * Should be an authoritative registry RDAP endpoint (e.g.
     * https://rdap.verisign.com/com/domain/ for .com/.net) to guarantee
     * operator independence from the primary (IANA bootstrap) and secondary
     * (rdap.org). Must be an https URL when set. When empty, the tertiary
     * leg is not configured even if RDAP_CONSENSUS_TERTIARY_ENABLED=true.
     */
    RDAP_TERTIARY_ENDPOINT: z
      .string()
      .refine((v) => v === '' || v.startsWith('https://'), {
        message: 'RDAP_TERTIARY_ENDPOINT must be an https URL or empty (empty = not configured)',
      })
      .default(''),
    /**
     * Rate limiting: token bucket for the third RDAP consensus leg.
     * Dedicated budget in its own Redis namespace ('rdap-consensus-tertiary') —
     * a heavy primary/secondary run must never starve the tertiary leg.
     * Default: 3 req/sec (lower than secondary 5 req/sec).
     */
    RDAP_TERTIARY_RATE_LIMIT_TOKENS: z.coerce.number().int().min(1).max(1000).default(3),
    /** Rate limiting: refill interval in ms for RDAP tertiary requests (default: 1000). */
    RDAP_TERTIARY_RATE_LIMIT_INTERVAL_MS: z.coerce.number().int().min(100).max(60000).default(1000),
    /**
     * Per-tenant fair share (Cloud only, ADR-0041): max RDAP tertiary tokens
     * per tenant per interval, on top of the shared rdap-consensus-tertiary bucket.
     * Default: 1 req/sec per tenant.
     */
    RDAP_TERTIARY_RATE_LIMIT_PER_TENANT_TOKENS: z.coerce.number().int().min(1).max(1000).default(1),
    /** Per-tenant fair share: refill interval in ms for the RDAP tertiary tenant window (default: 1000). */
    RDAP_TERTIARY_RATE_LIMIT_PER_TENANT_INTERVAL_MS: z.coerce
      .number()
      .int()
      .min(100)
      .max(60000)
      .default(1000),
    /**
     * Concurrency ceiling for the RDAP tertiary verification phase.
     * Bounded independently of RDAP_CONSENSUS_BULK_CONCURRENCY so a
     * verification stampede cannot multiply registry traffic. Default: 5.
     * Range: 1-50.
     */
    RDAP_TERTIARY_BULK_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(5),
    /**
     * Timeout for a single RDAP tertiary query (ms).
     * Default: 10000. Range: 1000-30000.
     */
    RDAP_TERTIARY_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30000).default(10000),

    /**
     * Dedicated WHOIS rate budget for RDAP consensus rescue leg (ADR-0051/ADR-0058).
     * When the secondary RDAP leg cannot answer, the rescue WHOIS query draws from
     * this independent budget instead of the shared WHOIS bucket, so a heavy
     * primary/secondary run never starves the rescue path. Default: 2 tokens
     * burst / 2000ms (1 req/sec sustained), matching the global WHOIS default.
     */
    RDAP_CONSENSUS_WHOIS_RESCUE_TOKENS: z.coerce.number().int().min(1).max(100).default(2),
    /** Rate limiting: refill interval in ms for the RDAP consensus WHOIS rescue budget (default: 2000). */
    RDAP_CONSENSUS_WHOIS_RESCUE_INTERVAL_MS: z.coerce
      .number()
      .int()
      .min(100)
      .max(60000)
      .default(2000),

    /**
     * Rate limiting: max tokens (burst capacity) for WHOIS port-43 requests.
     * WHOIS servers are generally more restrictive than RDAP.
     * Default: 2 tokens — burst allows 2 quick lookups, sustained at 1 req/sec
     * (refill: 2 tokens every 2000ms = 1 token/sec).
     */
    WHOIS_RATE_LIMIT_TOKENS: z.coerce.number().int().min(1).max(100).default(2),
    /** Rate limiting: refill interval in ms for WHOIS requests (default: 2000). */
    WHOIS_RATE_LIMIT_INTERVAL_MS: z.coerce.number().int().min(100).max(60000).default(2000),
    /**
     * Per-tenant fair share (Cloud only, ADR-0041): max WHOIS tokens per tenant
     * per WHOIS_RATE_LIMIT_PER_TENANT_INTERVAL_MS, enforced on top of the shared
     * platform WHOIS bucket when Redis is the rate limiter and
     * PROVIDER_FAIR_SHARE_ENABLED is on (ADR-0052). WHOIS is the most restrictive
     * channel in the stack (default 2 tokens / 2000ms): without an independent
     * tenant window, one tenant's run would starve every other tenant on the
     * shared bucket. Must be lower than or equal to WHOIS_RATE_LIMIT_TOKENS.
     * Default: 1 token per tenant against a 2-token shared budget.
     */
    WHOIS_RATE_LIMIT_PER_TENANT_TOKENS: z.coerce.number().int().min(1).max(100).default(1),
    /** Per-tenant fair share: refill interval in ms for the WHOIS tenant window (default: 2000). */
    WHOIS_RATE_LIMIT_PER_TENANT_INTERVAL_MS: z.coerce
      .number()
      .int()
      .min(100)
      .max(60000)
      .default(2000),
    /**
     * Optional JSON string mapping TLDs to per-registry WHOIS rate limiter configs.
     * Each entry overrides the global WHOIS_RATE_LIMIT_TOKENS/INTERVAL for that TLD.
     * Example:
     *   {"de":{"tokensPerInterval":1,"intervalMs":20000},"com":{"maxTokens":5,"tokensPerInterval":5,"intervalMs":1000}}
     *
     * Validated at startup — invalid JSON or structure causes a ConfigError.
     */
    WHOIS_RATE_LIMIT_OVERRIDES: z
      .string()
      .optional()
      .refine(
        (val) => {
          if (val === undefined) return true;
          try {
            const parsed = JSON.parse(val) as unknown;
            if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
              return false;
            for (const [tld, cfg] of Object.entries(parsed)) {
              if (typeof tld !== 'string' || !tld.startsWith('.')) return false;
              if (typeof cfg !== 'object' || cfg === null) return false;
              const c = cfg as Record<string, unknown>;
              if (
                typeof c.maxTokens !== 'undefined' &&
                (typeof c.maxTokens !== 'number' || c.maxTokens < 1)
              )
                return false;
              if (
                typeof c.tokensPerInterval !== 'undefined' &&
                (typeof c.tokensPerInterval !== 'number' || c.tokensPerInterval < 1)
              )
                return false;
              if (
                typeof c.intervalMs !== 'undefined' &&
                (typeof c.intervalMs !== 'number' || c.intervalMs < 100)
              )
                return false;
            }
            return true;
          } catch {
            return false;
          }
        },
        {
          message: 'Must be a valid JSON object mapping TLDs (e.g. ".com") to rate limiter configs',
        },
      ),
    /**
     * Absolute cap on suggestedBuyMax in EUR, applied AFTER the evidence
     * anchor and buyMaxRatio. The default 0 means NO cap: expectedValue is
     * anchored to the market signal's median comparable price when market
     * data exists (ADR-0055), so a fixed ceiling would flatten every
     * above-cap domain to the same recommendation. Set a positive value to
     * enforce a hard per-deal budget regardless of evidence.
     * Default: 0 (uncapped).
     */
    BUY_MAX_ABSOLUTE_CAP: z.coerce.number().min(0).default(0),
    /**
     * Number of years of renewal costs to subtract from the raw buy-max.
     * suggestedBuyMax = max(0, expectedValue × buyMaxRatio − renewalCost ×
     * holdingYears). A holding period of 3 means a €12/yr renewal reduces
     * buy-max by €36. Only applies when renewalCost is provided (portfolio
     * rescore). Default: 3.
     */
    SCORING_HOLDING_YEARS: z.coerce.number().int().min(1).max(20).default(3),

    // ── Scoring signal calibration (fork-friendly overrides) ──────────

    /** Ideal SLD length for intrinsic signal (default: 7). */
    SCORING_IDEAL_LENGTH: z.coerce.number().int().min(1).max(50).default(7),
    /** Maximum SLD length for intrinsic signal (default: 20). */
    SCORING_MAX_LENGTH: z.coerce.number().int().min(1).max(100).default(20),
    /** Maximum monthly search volume for commercial signal (default: 1,000,000). */
    SCORING_MAX_VOLUME: z.coerce.number().int().min(1).default(1_000_000),
    /** Maximum CPC for commercial signal (default: 50). */
    SCORING_MAX_CPC: z.coerce.number().min(0.01).default(50),
    /** Floor market value in EUR for market signal (default: 500). */
    SCORING_FLOOR_VALUE: z.coerce.number().min(0).default(500),
    /** High market value in EUR for market signal (default: 10,000). */
    SCORING_HIGH_VALUE: z.coerce.number().min(1).default(10_000),
    /** Maximum domain age in years for expiry signal (default: 20). */
    SCORING_MAX_AGE_YEARS: z.coerce.number().int().min(1).default(20),
    /** Maximum backlinks for expiry signal (default: 1000). */
    SCORING_MAX_BACKLINKS: z.coerce.number().int().min(1).default(1000),
    /** Maximum Wayback snapshots for expiry signal (default: 500). */
    SCORING_MAX_WAYBACK: z.coerce.number().int().min(1).default(500),
    /** Buy-max ratio: suggestedBuyMax = expectedValue * this (default: 0.5). */
    SCORING_BUY_MAX_RATIO: z.coerce.number().min(0).max(1).default(0.5),
    /** List price multiplier: suggestedListPrice = expectedValue * this (default: 2.5). */
    SCORING_LIST_PRICE_MULTIPLIER: z.coerce.number().min(1).default(2.5),
    /** Base market value in EUR for expected value calculation (default: 500). */
    SCORING_BASE_MARKET_VALUE: z.coerce.number().min(1).default(500),
    /** Confidence base for zero-signal fallback (default: 0.2). */
    SCORING_CONFIDENCE_BASE: z.coerce.number().min(0).max(1).default(0.2),
    /**
     * Influence of intrinsic quality score on confidence (default: 0.12).
     * 12% of the confidence range is reserved for intrinsic quality;
     * the remaining 88% is driven by the proportion of signal weight
     * covered by actual data. Set lower to reduce intrinsic bias,
     * higher to penalise short/pronounceable names more heavily.
     */
    SCORING_INTRINSIC_QUALITY_INFLUENCE: z.coerce.number().min(0).max(1).default(0.12),
    /** Absolute cap on confidence score (default: 0.8). */
    SCORING_CONFIDENCE_CAP: z.coerce.number().min(0).max(1).default(0.8),
    /**
     * Emit a run degradation when commercial signal has no data for a
     * significant portion of candidates (default: true). When enabled, if more
     * than 50% of scored candidates have commercial.dataAvailable=false, the
     * run is flagged with a 'commercial-signal-unavailable' degradation reason.
     * This surfaces the silent fallback to intrinsic-only scoring in observability.
     */
    COMMERCIAL_SIGNAL_DEGRADATION_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(true),

    /**
     * Optional path to a JSON file mapping TLDs to their multiplier bonuses.
     * Format: { ".com": 1.0, ".io": 0.85, ... }
     * Merged with defaults; unknown TLDs fall back to 0.3.
     */
    TLD_BONUSES_PATH: z.string().optional(),

    /** Default TLD appended to bare keywords in candidate generation (default: .com). */
    DEFAULT_KEYWORD_TLD: z.string().default('.com'),

    // ── Trademark matching calibration ─────────────────────────────────

    /** Minimum token length for Levenshtein fuzzy matching (default: 4). */
    TRADEMARK_MIN_TOKEN_LENGTH_FUZZY: z.coerce.number().int().min(1).default(4),
    /** Minimum mark token length for substring matching (default: 3). */
    TRADEMARK_MIN_MARK_TOKEN_LENGTH_SUBSTRING: z.coerce.number().int().min(1).default(3),
    /** Maximum Levenshtein distance for fuzzy matching (default: 1). */
    TRADEMARK_MAX_LEVENSHTEIN: z.coerce.number().int().min(0).default(1),
    /**
     * Per-provider deadline for trademark lookups inside the gate, in ms.
     * A hung USPTO/EUIPO call is bounded by this deadline and counts as a
     * provider failure (conservative, ADR-0012: strict-TLD domains become
     * Unverified instead of being cleared on one source alone).
     * Minimum 1000 ms. Default: 15000 ms.
     */
    TRADEMARK_PROVIDER_TIMEOUT_MS: z.coerce.number().int().min(1000).default(15000),
    // ── Wayback Machine CDX expiry data enrichment ─────────────────────

    /**
     * Enable Wayback Machine CDX API for automatic expiry data enrichment.
     * When enabled, the pipeline fetches domain age and capture count from
     * the Internet Archive for candidates without closeout metadata.
     * Completely free — no API key required.
     * Default: true.
     */
    WAYBACK_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(true),
    /**
     * Rate limiting: max tokens (burst capacity) for Wayback CDX requests.
     * Token bucket refills at WAYBACK_RATE_LIMIT_TOKENS per WAYBACK_RATE_LIMIT_INTERVAL_MS.
     * The CDX API has no documented rate limit but 5 req/12s is conservative.
     * Default: 5.
     */
    WAYBACK_RATE_LIMIT_TOKENS: z.coerce.number().int().min(1).max(100).default(5),
    /** Rate limiting: refill interval in ms for CDX requests (default: 12000). */
    WAYBACK_RATE_LIMIT_INTERVAL_MS: z.coerce.number().int().min(100).max(60000).default(12000),
    /**
     * Per-domain timeout in ms for a single CDX API call.
     * Wayback CDX can be slow for domains with millions of captures.
     * Default: 10000ms (10 seconds).
     */
    WAYBACK_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(10000),
    /**
     * Maximum number of concurrent Wayback enrichment lookups during
     * a pipeline stage run. Each lookup is one HTTP request to CDX.
     * Default: 3 (conservative — CDX has no documented rate limit).
     */
    WAYBACK_BATCH_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(3),
    /**
     * CDX API result limit per page. Higher values mean fewer pagination
     * cycles but larger response payloads. The API silently truncates
     * at 100000; we use 5000 for reasonable response sizes.
     * Default: 5000.
     */
    WAYBACK_CDX_PAGE_SIZE: z.coerce.number().int().min(100).max(100000).default(5000),

    /**
     * Network interface to bind the Express server to.
     * '127.0.0.1' listens on localhost only (safe default).
     * '0.0.0.0' exposes on all interfaces (use behind a reverse proxy).
     */
    HOST: z.string().default('127.0.0.1'),

    /**
     * Base path for the frontend SPA assets relative to process.cwd().
     * Default: './dist/web'. `npm run build` copies the compiled SPA from
     * `frontend/dist/` there, so the backend and the dashboard live in a
     * single build output that every distribution channel (source checkout,
     * npm tarball, Docker) can serve. Deployments with a custom frontend
     * build path should override this.
     */
    FRONTEND_DIST_PATH: z.string().default('./dist/web'),

    /**
     * URL base path for serving the SPA. When the application is behind a
     * reverse proxy that strips a prefix (e.g. /dominus/), set this so the
     * catch-all route only matches paths starting with the prefix.
     * Empty string means the SPA catch-all matches all non-API paths.
     */
    FRONTEND_BASE_PATH: z.string().default(''),

    // ── Renewal monitoring & notifier config ──────────────────────────

    RENEWAL_WARNING_DAYS: z.coerce.number().int().min(1).default(30),
    RENEWAL_CRITICAL_DAYS: z.coerce.number().int().min(1).default(7),

    /** Enable native desktop notifications via notify-send. */
    NOTIFIER_DESKTOP_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(false),

    /** Generic webhook URL for alert forwarding (e.g. Slack, Discord). */
    NOTIFIER_WEBHOOK_URL: z.string().url().optional(),

    /** Telegram bot token from @BotFather. Requires NOTIFIER_TELEGRAM_CHAT_ID. */
    NOTIFIER_TELEGRAM_BOT_TOKEN: z.string().optional(),

    /** Telegram chat/group ID to receive alerts. */
    NOTIFIER_TELEGRAM_CHAT_ID: z.string().optional(),

    /**
     * Outbound email (optional): SMTP connection URL, e.g.
     * smtp://user:pass@smtp.example.com:587 (smtps:// for implicit TLS).
     * Used for team invitations and the email alert channel. Unset = email is
     * disabled and invitations return a copyable link instead.
     */
    SMTP_URL: z.string().optional(),
    /** From header for outbound email. */
    SMTP_FROM: z.string().default('DOMINUS <noreply@localhost>'),
    /** Comma-separated recipients of renewal/system alerts on the email channel. */
    NOTIFIER_EMAIL_TO: z.string().optional(),

    /**
     * VAPID keys for Web Push (ADR-0116). Both are required to enable the
     * browser push channel; when either is absent the subscription routes
     * 404 and no push is attempted. Generate a pair with
     * `npx web-push generate-vapid-keys` and keep the private key secret.
     */
    VAPID_PUBLIC_KEY: z.string().optional(),
    VAPID_PRIVATE_KEY: z.string().optional(),
    /**
     * The `mailto:` subject presented to push services. Deployments MUST set
     * this to a `mailto:` address on the operator's real domain; the default
     * is deliberately non-public and is for local development only.
     */
    VAPID_SUBJECT: z.string().default('mailto:hello@localhost'),

    /**
     * Create a tenant (free plan, user as admin) the first time an OIDC user
     * with no team seat signs in. Opt-in: anyone who can authenticate with the
     * identity provider would otherwise get their own tenant, which a private
     * SSO deployment must not do. Without it such a user is rejected (403, the
     * session is not scoped to a tenant) until an admin invites them. Enable it
     * for a self-serve DOMINUS Cloud.
     */
    OIDC_AUTO_PROVISION_TENANTS: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(false),

    // ── Scheduler config ──────────────────────────────────────────────

    /** Enable the in-process scheduler when the API server starts. */
    SCHEDULER_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(false),

    /** Cron expression for daily renewal checks. Default: daily at 08:00. */
    SCHEDULER_RENEWAL_CHECK_CRON: z.string().default('0 8 * * *'),

    /** Cron expression for the monthly renewal digest. Default: 1st at 09:00. */
    SCHEDULER_RENEWAL_DIGEST_CRON: z.string().default('0 9 1 * *'),

    /** Cron expression for weekly portfolio rescore. Default: Monday 09:00. */
    SCHEDULER_RESCORE_CRON: z.string().default('0 9 * * 1'),

    /** Cloud only: the weekly renewal digest of the paid plans (ADR-0122). Default: Monday 09:00. */
    SCHEDULER_PRO_DIGEST_CRON: z.string().default('0 9 * * 1'),

    /** Cloud only: the daily portfolio rescore of the paid plans (ADR-0122). Default: 06:00. */
    SCHEDULER_PRO_RESCORE_CRON: z.string().default('0 6 * * *'),

    /** Cron expression for monthly data pruning. Default: 1st at 10:00. */
    SCHEDULER_PRUNE_CRON: z.string().default('0 10 1 * *'),

    /** Cron expression for watchlist RDAP polling. Default: every 6 hours. */
    SCHEDULER_WATCHLIST_CRON: z.string().default('0 */6 * * *'),

    /**
     * Cron expression for portfolio RDAP/WHOIS healthcheck.
     * Verifies renewal dates and detects registrar changes for portfolio domains.
     * Default: weekly on Sunday at 02:00 (off-peak).
     */
    SCHEDULER_PORTFOLIO_HEALTHCHECK_CRON: z.string().default('0 2 * * 0'),

    /**
     * Cron expression for ad-revenue ingestion (ADR-0083, M5). Ingestion
     * is a read: it records what the monetization provider reports and
     * never mutates external state. Default: daily at 07:00.
     */
    SCHEDULER_REVENUE_SYNC_CRON: z.string().default('0 7 * * *'),

    // ── Backup config ─────────────────────────────────────────────────

    /**
     * Directory for automatic database backups via VACUUM INTO.
     * Default: ./data/backup. Created automatically if it does not exist.
     */
    BACKUP_DIR: z.string().default('./data/backup'),

    /**
     * Number of days to retain database backups. Backups older than this
     * are pruned automatically by the scheduler's backup job.
     * Default: 30 days. Set to 0 to disable auto-prune.
     */
    BACKUP_RETENTION_DAYS: z.coerce.number().int().min(0).default(30),

    /**
     * Cron expression for automatic database backup.
     * Default: daily at 04:00 (off-peak hours).
     */
    SCHEDULER_BACKUP_CRON: z.string().default('0 4 * * *'),

    /**
     * Cron expression for executing drop verdicts. Registered only when
     * DROP_EXECUTION_ENABLED=true; otherwise the verdicts stay advisory.
     * Default: weekly, Monday 06:00, well after the renewal check.
     */
    SCHEDULER_DROP_EXECUTION_CRON: z.string().default('0 6 * * 1'),

    // ── Point-in-time recovery config (PostgreSQL only, ADR-0054) ──────

    /**
     * Cron expression for the pitr-health job. Verifies PostgreSQL WAL
     * archiving lag and base-backup freshness and feeds the
     * dominus_pitr_* Prometheus gauges. Registered only when the database
     * is PostgreSQL (no-op on the SQLite community edition).
     * Default: every 15 minutes.
     */
    SCHEDULER_PITR_HEALTH_CRON: z.string().default('*/15 * * * *'),

    /**
     * Maximum acceptable WAL archiving lag in bytes before pitr-health
     * reports degraded. WAL segments are 16MB; the default (64MB) tolerates
     * ~4 unarchived segments — far more than an idle archive_timeout cycle.
     */
    PITR_WAL_LAG_MAX_BYTES: z.coerce
      .number()
      .int()
      .positive()
      .default(64 * 1024 * 1024),

    /**
     * Maximum age in hours of the newest PostgreSQL base backup before
     * pitr-health reports degraded. Default 26h: base backups are expected
     * daily (base-backup cron on the host), 26h still covers a missed fire.
     */
    PITR_BASE_BACKUP_MAX_AGE_HOURS: z.coerce.number().int().positive().default(26),

    /**
     * Warmup delay in milliseconds before the scheduler starts its first job
     * after the HTTP server boots. Allows the database connection, provider
     * caches, and rate-limiters to stabilise before any scheduled task fires.
     * Default: 5000ms (5 seconds). Set to 0 to disable warmup (immediate start).
     */
    SCHEDULER_WARMUP_MS: z.coerce.number().int().min(0).max(300_000).default(5000),

    /** Hours since last check before a watchlist entry is re-polled. */
    WATCHLIST_POLL_INTERVAL_HOURS: z.coerce.number().int().min(1).default(6),

    /** Delay in ms between RDAP requests during watchlist polling (rate limiting). */
    WATCHLIST_RDAP_DELAY_MS: z.coerce.number().int().min(50).max(5000).default(200),

    /**
     * Maximum wall-clock time for a single pipeline run in milliseconds.
     * When exceeded, the orchestrator aborts all in-flight work and the
     * run is recorded with an error. Set to 0 to disable.
     * Default: 3_600_000 (1 hour) — enough for ~5000 domains at 10 RDAP/s.
     */
    PIPELINE_TIMEOUT_MS: z.coerce.number().int().min(0).max(86_400_000).default(3_600_000),

    /**
     * TTL for the pipeline advisory lock in milliseconds.
     * The lock is renewed periodically via heartbeat. A shorter TTL means
     * faster recovery after a crash but more frequent renewals.
     * Default: 120_000 (2 minutes).
     */
    PIPELINE_LOCK_TTL_MS: z.coerce
      .number()
      .int()
      .min(10_000)
      .max(600_000)
      .default(120_000)
      .optional(),

    /**
     * Heartbeat interval for pipeline lock renewal in milliseconds.
     * Must be significantly shorter than PIPELINE_LOCK_TTL_MS to ensure
     * the lock is renewed before expiry.
     * Default: 30_000 (30 seconds).
     */
    PIPELINE_LOCK_HEARTBEAT_MS: z.coerce
      .number()
      .int()
      .min(5_000)
      .max(300_000)
      .default(30_000)
      .optional(),

    /**
     * Persist per-stage pipeline checkpoints to the database so interrupted
     * runs resume from the last completed stage instead of restarting.
     * Uses the pipeline_checkpoints table (SQLite and PostgreSQL).
     * Default: true.
     */
    PIPELINE_CHECKPOINTS_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),

    /**
     * Optional intra-stage checkpoint batch size. When set to a positive
     * integer, the pipeline orchestrator saves a checkpoint after every
     * N candidates processed within a stage (in addition to the per-stage
     * checkpoint). This allows resuming large runs mid-stage instead of
     * re-processing the entire stage. Default: 500 (enabled — balances
     * checkpoint overhead with resume granularity).
     */
    PIPELINE_CHECKPOINT_BATCH_SIZE: z.coerce.number().int().min(0).max(10000).default(500),

    /** Maximum concurrent RDAP/WHOIS checks per pipeline stage run. Higher values
     *  speed up batch processing but may trigger rate limits. Default: 10. */
    RDAP_BATCH_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(10),

    /** Maximum concurrent trademark gate checks (USPTO/EUIPO) per pipeline stage run.
     *  These are rate-limited APIs so keep this moderate. Default: 5. */
    TRADEMARK_BATCH_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(5),

    /** Maximum concurrent WHOIS lookups per pipeline stage run. WHOIS opens a
     *  port-43 connection per domain, so keep this low. Default: 3. */
    WHOIS_BATCH_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(3),

    /**
     * Per-query timeout in milliseconds for WHOIS lookups.
     * WHOIS port-43 connections can hang on unresponsive servers; this timeout
     * prevents the pipeline from stalling on a single slow lookup.
     * Default: 10000 (10 seconds).
     */
    WHOIS_PER_QUERY_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(10000),

    /**
     * Maximum time in milliseconds a WHOIS answer may take before it is
     * discarded. RDAP is authoritative (ADR-0035): a WHOIS disagreement within
     * this budget still blocks conservatively, beyond the budget RDAP decides.
     * This keeps large batches moving even when WHOIS servers are slow.
     * Default: 10000 (10 seconds) — allows WHOIS rescue to actually work for
     * slow ccTLDs (.it, .de, .jp, .br, .cn, .ru, .fr, .uk) which commonly
     * respond in 4-8s. The per-TLD rescue list
     * (RDAP_CONSENSUS_RESCUE_WHOIS_TLDS) is enabled by default for these TLDs.
     * Must be >= WHOIS_LOOKUP_TIMEOUT to avoid race where rescue times out
     * before the WHOIS query completes.
     */
    RDAP_WHOIS_BUDGET_MS: z.coerce.number().int().min(50).max(20000).default(15_000),

    /**
     * Staleness window in hours after which a persisted RDAP "Available" row
     * is re-checked live instead of served from the provider cache. Mirrors
     * DNS_PERSISTENT_AVAILABLE_STALE_HOURS: availability is the risky verdict
     * (a false positive is a wasted buy recommendation) so it must not be
     * served blindly for the full PROVIDER_CACHE_TTL_DAYS. "Registered" rows
     * are served for the full TTL — the conservative outcome, and expirations
     * are the exception (ADR-0035).
     * Default: 24.
     */
    RDAP_PERSISTENT_AVAILABLE_STALE_HOURS: z.coerce.number().int().min(1).max(720).default(24),

    /**
     * Per-stage execution budget for the pipeline, scaled by the number of
     * candidates flowing into each stage (ADR-0037).
     * budget = STAGE_TIMEOUT_BASE_MS + candidates * STAGE_TIMEOUT_PER_CANDIDATE_MS,
     * capped at STAGE_TIMEOUT_CAP_MS. When a stage exceeds its budget it is
     * aborted and given STAGE_TIMEOUT_GRACE_MS to harvest partial results,
     * otherwise it degrades empty and the run is marked degraded.
     * Defaults: base 30s, 200ms/candidate, cap 1h, grace 15s.
     */
    STAGE_TIMEOUT_BASE_MS: z.coerce.number().int().min(0).max(86_400_000).default(30_000),
    STAGE_TIMEOUT_PER_CANDIDATE_MS: z.coerce.number().int().min(0).max(600_000).default(200),
    STAGE_TIMEOUT_CAP_MS: z.coerce.number().int().min(0).max(86_400_000).default(3_600_000),
    STAGE_TIMEOUT_GRACE_MS: z.coerce.number().int().min(0).max(300_000).default(15_000),

    /** Maximum concurrent domains to rescore in a single portfolio rescore operation.
     *  Each domain hits scoring engine + trademark gate. Default: 5. */
    RESCORE_BATCH_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(5),

    /** Maximum concurrent domains to score in a single ScoringStage batch.
     *  Each candidate triggers keyword + comps provider calls (if available),
     *  so higher concurrency may increase API concurrency pressure.
     *  Default: 10 — Fase 4 (parallel signal computation) halved per-candidate
     *  wall-clock, so we can safely double the batch size. */
    SCORING_BATCH_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(10),

    /** HTTP request timeout in milliseconds for Express routes.
     *  Set to 0 to disable. Default: 30000 (30s). */
    REQUEST_TIMEOUT_MS: z.coerce.number().int().min(0).max(300000).default(30000),

    // ── API hardening config ──────────────────────────────────────────

    /**
     * Comma-separated list of allowed CORS origins for the REST API.
     * Set to the URL(s) of your frontend (e.g. http://localhost:5173).
     * Default 'http://localhost:5173' matches the Vite dev server.
     * In production with same-origin SPA serving, add your public URL
     * or set to '*' only behind a trusted reverse proxy.
     * Multiple origins: http://localhost:5173,https://dominus.example.com
     */
    CORS_ORIGIN: z.string().default('http://localhost:5173'),

    /**
     * Number of reverse proxy hops to trust for client IP resolution.
     * Behind a single reverse proxy (K8s nginx-ingress, Cloudflare, Traefik),
     * set to 1 so req.ip reflects the client IP from X-Forwarded-For.
     * Without this, rate limiting keys on the proxy IP — all users share a bucket.
     * Default: 0. A direct deployment must never trust X-Forwarded-For:
     * with depth > 0 and no proxy in front, clients can spoof the header and
     * empty every per-IP rate limit (public namespace included).
     */
    TRUST_PROXY_DEPTH: z.coerce.number().int().min(0).max(10).default(0),

    /**
     * Rate limiting: window duration in milliseconds (default: 15 minutes).
     */
    RATE_LIMIT_WINDOW_MS: z.coerce
      .number()
      .int()
      .positive()
      .default(15 * 60 * 1000),

    /**
     * Rate limiting: max requests per window per IP (default: 100).
     * Set to 0 to disable rate limiting entirely.
     */
    RATE_LIMIT_MAX: z.coerce
      .number()
      .int()
      .nonnegative()
      .default(100)
      .refine((val) => val !== 0 || process.env.NODE_ENV === 'development', {
        message: 'RATE_LIMIT_MAX=0 disables rate limiting. Set NODE_ENV=development to allow this.',
      }),
    /**
     * Public (anonymous) per-IP rate limiting: window duration in milliseconds
     * (default: 60000 = 1 minute).
     */
    PUBLIC_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
    /**
     * Public (anonymous) per-IP rate limiting: max requests per window per IP
     * across the /public namespace (default: 30). Unauthenticated traffic is
     * the most exposed surface, so it stays conservative; tune upward only for
     * large self-hosted installs.
     */
    PUBLIC_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(30),
    /**
     * Per-domain public rate limiting: window duration in milliseconds
     * (default: 60000 = 1 minute).
     */
    PER_DOMAIN_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
    /**
     * Per-domain public rate limiting: max requests for the same domain per
     * window per IP (default: 5). Guards the expensive valuate call on
     * /public/domain/:domain from domain-scoped scraping.
     */
    PER_DOMAIN_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(5),
    /**
     * Public POST /public/scores rate limiting: window duration in milliseconds
     * (default: 60000 = 1 minute).
     */
    POST_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
    /**
     * Public POST /public/scores rate limiting: max score creations per window
     * per IP (default: 10).
     */
    POST_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10),
    /**
     * Public POST /public/scores rate limiting: maximum request body size in
     * bytes (default: 1000). Keeps anonymous submissions tiny and cheap.
     */
    POST_BODY_MAX_BYTES: z.coerce.number().int().positive().default(1000),

    // ── API Authentication ────────────────────────────────────────────

    /**
     * Comma-separated API keys for REST API authentication.
     * Format: `name=key` or just `key` (name defaults to 'default').
     * When empty or unset, authentication is disabled (backward-compatible).
     * Example: API_KEYS=admin=sk-admin-key,ro=sk-readonly
     *
     * WARNING: API keys in environment variables are visible in process
     * listings (/proc/self/environ). For production, prefer FILE_API_KEYS
     * which reads keys from a file with restricted permissions (0600).
     */
    API_KEYS: z.string().optional(),
    /**
     * Path to a file containing API keys (one per line in `name=key` format).
     * When set, this takes precedence over API_KEYS env var.
     * Recommended for production to avoid exposing keys in process env.
     * File should have permissions 0600.
     * Format: name=key (one per line), or just `key` to use 'default' as name.
     */
    FILE_API_KEYS: z.string().optional(),
    /**
     * Optional bearer token protecting the /api/v1/metrics/* router
     * (Prometheus scrape + run-history endpoints). When set, every metrics
     * request must carry `Authorization: Bearer <METRICS_TOKEN>`; requests
     * without it receive 401. Default: unset — metrics stay public (legacy
     * behaviour), relying on the reverse proxy to restrict access. Set this
     * when the API port is reachable externally or Prometheus run history
     * should not be readable from the public interface.
     */
    METRICS_TOKEN: z.string().optional(),
    /**
     * Platform operators (cross-tenant /api/v1/admin surface). Comma-separated
     * allowlist of OIDC/JWT subjects and/or DB API key ids written as
     * `key:<id>`. Only matching callers receive the `operator` role; the
     * `admin` role is scoped to the caller's own tenant. Unset = nobody can
     * reach the operator panel (fail closed).
     */
    OPERATOR_SUBJECTS: z.string().optional(),

    // ── Auto-weight-tuning config ────────────────────────────────────

    /**
     * Enable automatic weight tuning loop. When true, the AutoWeightTuner
     * runs on schedule and writes tuned weights to AUTO_TUNE_WEIGHTS_PATH.
     * The engine picks up auto-tuned weights automatically when no explicit
     * SCORING_WEIGHTS_OVERRIDE is set. Two-gate policy (ADR-0009) still
     * applies when SCORING_WEIGHTS_OVERRIDE is explicitly configured.
     * Default: false (conservative).
     */
    AUTO_TUNE_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(false),

    /**
     * Path where the AutoWeightTuner writes the tuned weights JSON file.
     * Only used when AUTO_TUNE_ENABLED=true. The engine loads from this path
     * automatically (no need to set SCORING_WEIGHTS_OVERRIDE).
     * Default: ./data/weights-override.json
     */
    AUTO_TUNE_WEIGHTS_PATH: z.string().default('./data/weights-override.json'),

    /**
     * Minimum number of sold outcomes in the backtest sample before the
     * auto-tuner considers a weight adjustment. Prevents over-fitting on
     * tiny samples. Default: 20.
     */
    AUTO_TUNE_MIN_SAMPLE: z.coerce.number().int().min(5).max(1000).default(20),

    /**
     * Maximum absolute delta per signal weight in a single tuning pass.
     * A signal weight cannot move more than this in one go (±5% default).
     * Prevents runaway weight changes from a single noisy batch. Default: 0.05.
     */
    AUTO_TUNE_MAX_DELTA: z.coerce.number().min(0.01).max(0.2).default(0.05),

    /**
     * Maximum total drift (sum of absolute per-signal deltas from DEFAULT_WEIGHTS)
     * before the auto-tuner refuses to apply. This guardrail prevents the weight
     * vector from drifting into operator-unapproved territory. Default: 0.20.
     */
    AUTO_TUNE_MAX_DRIFT: z.coerce.number().min(0.05).max(0.5).default(0.2),

    /**
     * When true, the auto-tuner runs through the full pipeline (validate, suggest,
     * record) but does NOT write the weight override file. Use for monitoring and
     * preview before enabling live tuning. Default: true (safe default).
     */
    AUTO_TUNE_DRY_RUN: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(true),

    /**
     * Cron expression for the auto-weight-tuning job in the scheduler.
     * Default: first day of each month at 06:00.
     */
    AUTO_TUNE_CRON: z.string().default('0 6 1 * *'),

    // ── Registrar / Purchase config ────────────────────────────────────

    /**
     * Active registrar provider name. Default: manual (no automation).
     */
    REGISTRAR_PROVIDER: z.string().default('manual'),

    /**
     * Auto-approval policy for domain purchases.
     * - 'never' — always require operator confirmation (CLI prompt or API flag)
     * - 'under_buy_max' — auto-approve when price <= suggestedBuyMax
     * - 'always' — auto-approve every purchase (use with caution)
     */
    PURCHASE_AUTO_APPROVAL: z.enum(['never', 'under_buy_max', 'always']).default('never'),

    // ── Credential Vault config (ADR-0085) ──────────────────────────────

    /**
     * Master encryption key for the tenant credential vault. When set,
     * per-tenant provider credentials (registrar tokens, parking API keys,
     * AdSense OAuth tokens, ...) are encrypted at rest with AES-256-GCM over
     * a scrypt-derived key. When unset (default), the vault is a no-op:
     * writes are refused and reads return null — providers degrade to their
     * existing env-based configuration (community edition, single-tenant).
     *
     * The key must be safeguarded outside the database (env file with 0600,
     * secret manager, etc.). Losing it means all stored credentials must be
     * re-set — there is no password recovery by design.
     */
    VAULT_ENCRYPTION_KEY: z.string().min(1).optional(),

    // ── Acquisition Funnel config ───────────────────────────────────────

    /**
     * Monthly budget cap for domain acquisition (EUR). The acquisition funnel
     * uses this to prioritise candidates and produce a buy-list that stays
     * within budget. Default: 500 EUR.
     */
    ACQUISITION_BUDGET_EUR: z.coerce.number().min(0).default(500),

    /**
     * Minimum confidence score (0-1) for a candidate to be included in the
     * acquisition funnel. Candidates below this threshold are filtered out
     * regardless of expected value. Default: 0.3.
     */
    ACQUISITION_MIN_CONFIDENCE: z.coerce.number().min(0).max(1).default(0.3),

    /**
     * Minimum suggestedBuyMax (EUR) for a candidate to be included in the
     * acquisition funnel. Candidates whose buy-max is below this threshold
     * are considered too low-value to pursue. Default: 20 EUR.
     */
    ACQUISITION_MIN_BUY_MAX: z.coerce.number().min(0).default(20),

    /**
     * Maximum number of entries in the acquisition funnel buy-list.
     * Zero means no limit (all passing candidates, budget-bound). Default: 0.
     */
    ACQUISITION_FUNNEL_MAX_ENTRIES: z.coerce.number().int().min(0).default(0),

    // ── Drop verdict / NPV config ──────────────────────────────────────

    /**
     * Drop verdict method: 'threshold' (legacy, score-based) or 'npv'
     * (net-present-value based). When 'npv', the drop verdict engine
     * computes NPV = sum(EV * conf / (1+r)^t) - sum(renewal / (1+r)^t)
     * over the horizon and drops domains with negative NPV.
     * Default: 'threshold' (backward-compatible).
     */
    DROP_METHOD: z.enum(['threshold', 'npv']).default('threshold'),

    /**
     * Annual discount rate for NPV calculation (decimal, e.g. 0.05 = 5%).
     * Used to discount future expected value and renewal costs. Higher
     * values make the engine more conservative (lower NPV). Default: 0.05.
     */
    DROP_NPV_DISCOUNT_RATE: z.coerce.number().min(0).max(1).default(0.05),

    /**
     * Number of years to project forward in NPV calculation.
     * Longer horizons increase the weight of renewal costs vs expected
     * value. Default: 5.
     */
    DROP_NPV_HORIZON_YEARS: z.coerce.number().int().min(1).max(20).default(5),

    /**
     * Kill switch for executing drop verdicts. The verdict engine still
     * recommends drops when this is false; only the executor is disabled.
     * Default: false — a human must opt in before any domain is dropped.
     */
    DROP_EXECUTION_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(false),
    /**
     * Dry-run for drop execution. The executor journals what it would do and
     * records no outcome. Default: true.
     */
    DROP_EXECUTION_DRY_RUN: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(true),
    /** Minimum days between two drop executions for the same domain. */
    DROP_EXECUTION_COOLDOWN_DAYS: z.coerce.number().int().min(1).default(30),
    /**
     * Hard-delete the portfolio row after a drop. Default false: keep the
     * entry with verdict 'drop' so the renewal savings can be audited.
     */
    DROP_EXECUTION_HARD_DELETE: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(false),

    /**
     * Optional path to a file containing registrar API keys in `key=value` format.
     * The file config is used as a fallback when the corresponding env var is not set.
     * File keys follow the pattern: `registrar_{provider}_{field}` (lowercase).
     * Example for Namecheap: `registrar_namecheap_api_key=sk-xxx`
     * More secure than env vars (not visible in /proc/self/environ).
     * File should have permissions 0600.
     */
    FILE_REGISTRAR_CONFIG: z.string().optional(),

    // ── Auth provider selection ────────────────────────────────────────

    /**
     * Auth provider implementation to use.
     * - 'env': Use API_KEYS env var / FILE_API_KEYS (community edition, default)
     * - 'auth0': Use Auth0 for JWT-based authentication (DOMINUS Cloud)
     */
    AUTH_PROVIDER: z.enum(['env', 'auth0', 'db']).default('env'),

    /**
     * How the self-serve signup treats the email address.
     *
     * - 'required' (default): the workspace is created INERT. No API key is
     *   issued before the owner proves the address by opening the emailed
     *   link. This is the only mode a public deployment may use: a key given
     *   to whoever typed an address is a key given to whoever typed it
     *   first.
     * - 'optional': the key is issued immediately and the address is proven
     *   later. The seat stays UNVERIFIED until then, so it can never be
     *   claimed through single sign-on. It exists for the deployments with
     *   no mail transport (a private beta, the acceptance stack).
     *
     * Signup refuses to create anything when the mode is 'required' and no
     * mail transport is configured: a workspace whose verification link can
     * never be delivered is a workspace nobody can use.
     */
    SIGNUP_EMAIL_VERIFICATION: z.enum(['required', 'optional']).default('required'),

    /** Lifetime of a signup verification link, in hours (default 24). */
    SIGNUP_VERIFICATION_TTL_HOURS: z.coerce.number().int().positive().default(24),

    /**
     * Whether a customer can ask for a new API key by mail (the key is
     * shown exactly once and cannot be read back from the database).
     */
    AUTH_RECOVERY_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(true),

    /**
     * Passwordless browser sign-in. A single-use link sent to a VERIFIED
     * email mints the same httpOnly session cookie as the SSO flow. API keys
     * remain the way to authenticate the CLI and automation.
     *
     * Enabling it requires SESSION_SECRET and an SMTP transport: a session
     * signed with an empty secret is forgeable, and a link the mailer cannot
     * deliver is worse than no link. The server refuses to boot otherwise.
     */
    MAGIC_LINK_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(false),

    /** Lifetime of a magic-link token, in minutes (default 15). */
    MAGIC_LINK_TTL_MINUTES: z.coerce.number().int().min(1).max(60).default(15),

    /**
     * HMAC secret for browser session JWTs when magic links are enabled
     * without Auth0. At least 32 characters; use a different value from
     * AUTH0_CLIENT_SECRET so the two login flows cannot sign for each other.
     */
    SESSION_SECRET: z.string().min(32).optional(),

    /**
     * Auth0 domain (e.g., 'dominus.eu.auth0.com').
     * Required when AUTH_PROVIDER=auth0.
     */
    AUTH0_DOMAIN: z.string().optional(),

    /**
     * Auth0 API audience (e.g., 'https://api.dominus.app').
     * Required when AUTH_PROVIDER=auth0. Must match the audience
     * configured in the Auth0 API definition.
     */
    AUTH0_AUDIENCE: z.string().optional(),

    /**
     * Auth0 JWKS URI for public key discovery.
     * Defaults to https://{AUTH0_DOMAIN}/.well-known/jwks.json.
     * Override only if using a custom JWKS endpoint.
     */
    AUTH0_JWKS_URI: z.string().url().optional(),

    /**
     * Auth0 application (client) ID for the interactive SSO login flow
     * (OIDC Authorization Code + PKCE, ADR-0062). Required together with
     * AUTH0_CLIENT_SECRET and AUTH0_CALLBACK_URL to enable the
     * /api/v1/auth/oidc endpoints. The existing bearer-token validation
     * (AUTH0_DOMAIN/AUDIENCE) works without these.
     */
    AUTH0_CLIENT_ID: z.string().optional(),

    /**
     * Auth0 application client secret. Used for the authorization-code
     * exchange and as the HMAC key (HKDF-derived) for the httpOnly session
     * cookie and the transient PKCE cookie. Never exposed to the frontend.
     */
    AUTH0_CLIENT_SECRET: z.string().optional(),

    /**
     * Absolute callback URL that Auth0 redirects to after the login prompt
     * (e.g. 'https://dominus.app/api/v1/auth/oidc/callback'). Must be
     * registered in the Auth0 application allowed callback URLs.
     */
    AUTH0_CALLBACK_URL: z.string().url().optional(),

    /**
     * Lifetime of the httpOnly session cookie minted after a successful SSO
     * login, in hours. The SPA holds no tokens; the session is revocable by
     * logout (or by rotating AUTH0_CLIENT_SECRET). Default: 8h.
     */
    AUTH0_SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(8),

    // ── Listing / Sales Pipeline config ────────────────────────────────

    /**
     * Listing provider implementation. Only 'manual' (local-only tracking, no
     * external API calls) is implemented; marketplace adapters were removed
     * until verified API access exists (see ADR-0004 for how to add one).
     */
    LISTING_PROVIDER: z.enum(['manual']).default('manual'),

    /**
     * Default marketplace for listings when none is specified.
     * Options: dan, afternic, sedo, godaddy, manual.
     * Default: manual (local tracking only).
     */
    LISTING_DEFAULT_MARKETPLACE: z
      .enum(['dan', 'afternic', 'sedo', 'godaddy', 'manual'])
      .default('manual'),

    /**
     * Default multiplier applied to the scoring engine's suggestedListPrice
     * when creating a listing without an explicit price.
     * A value of 1.0 uses the scoring engine price as-is.
     * Default: 1.0
     */
    LISTING_DEFAULT_PRICE_MULTIPLIER: z.coerce.number().min(0.1).max(10).default(1.0),

    // ── Post-acquisition automation config (ADR-0083) ─────────────────

    /**
     * Kill switch for the post-acquisition automation pipeline. When false
     * (default) the pipeline refuses to run and every trigger is audited
     * as `automation_disabled`. Steps that spend money or mutate DNS are
     * never executed while this is false.
     */
    AUTOMATION_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(false),

    /**
     * Dry-run mode for the post-acquisition automation pipeline. When true
     * (default) the pipeline still runs and journals every step, but
     * executors that would spend money or mutate DNS must skip and report
     * `dry_run` instead of acting. Set to false only after reviewing the
     * pipeline output of a dry-run pass.
     */
    AUTOMATION_DRY_RUN: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(true),

    /**
     * IndexNow ownership key used by the `indexing` step of the
     * post-acquisition pipeline. When set, DOMINUS serves the key file at
     * `https://<host>/<key>.txt` and submits published for-sale pages to
     * IndexNow (Bing/Yandex/Seznam). Unset = the step skips.
     * Generate with: openssl rand -hex 32
     */
    INDEXNOW_KEY: z.string().min(8).optional(),

    /**
     * Contact address published on for-sale pages (the `site` step).
     * When unset, the page links to the appraisal instead of an offer
     * mailto. No contact details are ever invented.
     */
    AUTOMATION_CONTACT_EMAIL: z.string().email().optional(),

    /**
     * Retention in days for the automation_audit trail (data-prune job).
     * Default: 90. Set to 0 to disable pruning of the audit trail.
     */
    AUTOMATION_AUDIT_RETENTION_DAYS: z.coerce.number().int().min(0).default(90),

    /**
     * Active DNS write provider for the `dns` step (ADR-0083, M3).
     * - 'manual' (default) — no automation: the step skips and records the
     *   instructions the operator must execute by hand.
     * - 'cloudflare' — writes zone records through the Cloudflare API
     *   (requires DNS_WRITE_CLOUDFLARE_API_TOKEN and the domain's zone
     *   managed in the same account).
     */
    DNS_WRITE_PROVIDER: z.enum(['manual', 'cloudflare']).default('manual'),

    /**
     * Cloudflare API token for DNS writes. Falls back to
     * REGISTRAR_CLOUDFLARE_API_TOKEN when unset. Needs `Zone.DNS:Edit`
     * on the zones DOMINUS manages.
     */
    DNS_WRITE_CLOUDFLARE_API_TOKEN: z.string().optional(),

    /**
     * Parking delegation target for the `dns` step: the record type
     * ('A' or 'CNAME') the domain must resolve through. Unset value =
     * the step skips with `target_not_configured` — nothing is delegated
     * before the operator says where to.
     */
    AUTOMATION_DNS_RECORD_TYPE: z.enum(['A', 'CNAME']).default('A'),

    /**
     * Parking delegation target value: the A-record IP or CNAME hostname
     * of the parking provider. When unset, the `dns` step skips with
     * `target_not_configured`.
     */
    AUTOMATION_DNS_RECORD_VALUE: z.string().optional(),

    /**
     * Record name the parking target is applied to. Default '@' (the zone
     * apex). Use a subdomain (e.g. 'www') to park only that host.
     */
    AUTOMATION_DNS_RECORD_NAME: z.string().default('@'),

    /**
     * Monetization provider for the `parking` step (ADR-0083, M3).
     * - 'manual' (default) — no revenue source is configured and the step
     *   skips honestly with `monetization_provider_unavailable`.
     * - 'csv' — reads a revenue export (columns `domain,date,amount_eur`)
     *   from MONETIZATION_REVENUE_PATH. The community edition ships this
     *   reader (zero paid API dependencies); provider API adapters land
     *   only with verified access (ADR-0082).
     */
    MONETIZATION_PROVIDER: z.enum(['csv', 'manual']).default('manual'),

    /**
     * Path to the revenue CSV for the `parking` step. Columns:
     * `domain,date,amount_eur` with a header line. Dates are ISO
     * (YYYY-MM-DD); amounts are EUR and may be negative corrections.
     */
    MONETIZATION_REVENUE_PATH: z.string().optional(),

    /**
     * Lookback window in days for the scheduled revenue ingestion
     * (ADR-0083, M5). Each run re-fetches this window; writes are
     * idempotent per (domain, date, source), so a repeated run corrects
     * figures instead of duplicating them. Default: 90 days.
     */
    REVENUE_SYNC_LOOKBACK_DAYS: z.coerce.number().int().min(1).max(3650).default(90),

    // ── Job Queue / Worker config (ADR-0023) ──────────────────────────

    /**
     * Enable the in-process job worker. When true, the worker thread polls the
     * job_queue table and executes handlers for queued jobs. Set WORKER_ENABLED=false
     * to run jobs synchronously (legacy mode, backward-compatible).
     * Default: true (async default execution, ADR-0023 Phase 2).
     */
    WORKER_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(true),

    /**
     * Maximum number of jobs processed concurrently by the worker.
     * Higher values increase throughput but may trigger SQLite write contention.
     * For community edition (SQLite), the safe default is 2.
     * For DOMINUS Cloud (PostgreSQL), increase to 4+.
     * Default: 2 (SQLite-safe conservative).
     */
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(2),

    /**
     * Poll interval in milliseconds for the job queue worker.
     * Lower values reduce latency but increase CPU usage.
     * Default: 1000ms (1 second).
     */
    JOB_QUEUE_POLL_INTERVAL_MS: z.coerce.number().int().min(100).max(60000).default(1000),

    /**
     * Maximum time a job can stay in 'running' status before being
     * auto-requeued by the worker (stuck-job recovery).
     * Default: 3600000ms (1 hour) — matches PIPELINE_TIMEOUT_MS to prevent
     * long-running pipeline jobs from being prematurely requeued and
     * dead-lettered (see ADR-0023 §4.6).
     */
    JOB_MAX_RUNNING_AGE_MS: z.coerce.number().int().min(10000).max(86400000).default(3600000),

    /**
     * How often the worker refreshes heartbeat_at for its currently running
     * jobs. Must be well below JOB_MAX_RUNNING_AGE_MS so a live job never
     * goes stale between heartbeats and gets falsely reaped.
     * Default: 15000ms (15 seconds).
     */
    JOB_HEARTBEAT_INTERVAL_MS: z.coerce.number().int().min(1000).max(300000).default(15000),

    /**
     * Maximum depth (queued jobs) allowed in the job queue before new
     * enqueue attempts are rejected. Prevents unbounded queue growth
     * when the worker cannot keep up with producers (ADR-0023 §4.7).
     * Set to 0 to disable the limit entirely.
     * Default: 1000
     */
    JOB_QUEUE_MAX_DEPTH: z.coerce.number().int().min(0).max(100000).default(1000),

    /**
     * Maximum number of PENDING jobs (queued + running) of a single tenant.
     *
     * The queue is shared by every customer: without a per-tenant cap, one
     * tenant can fill it and starve the others. Set to 0 to disable.
     * Default: 100
     */
    JOB_QUEUE_MAX_DEPTH_PER_TENANT: z.coerce.number().int().min(0).max(100000).default(100),

    /**
     * Maximum number of jobs of the same tenant running at the same time.
     *
     * Without the cap, one customer with a thousand queued jobs keeps every
     * worker busy and the other customers wait. Set to 0 to disable.
     * Default: 4
     */
    WORKER_MAX_RUNNING_PER_TENANT: z.coerce.number().int().min(0).max(100).default(4),

    // ── Usage Metering / Enforcement ─────────────────────────────────

    /**
     * Enforce plan usage limits on API requests. When enabled, every request
     * to the protected API atomically records one `api_calls` unit against the
     * tenant's monthly plan limit and rejects the request with HTTP 429
     * (USAGE_LIMIT_EXCEEDED) once the limit is exhausted. Free-tier tenants
     * use the limits seeded by migration 0045. When disabled, the middleware
     * is a no-op; clients may still meter usage explicitly via
     * POST /api/v1/usage/record.
     * Default: false (opt-in) for the community edition. Managed identity
     * (AUTH_PROVIDER=db/auth0) forces enforcement ON regardless of this flag
     * — a Cloud deploy must never charge for plans while metering nothing.
     * See isUsageEnforcementActive in src/app/auth-factory.ts.
     */
    USAGE_ENFORCEMENT_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(false),
    /**
     * Automatically create a free-plan subscription row for a tenant on its
     * first authenticated API request. Without this, usage enforcement
     * (USAGE_ENFORCEMENT_ENABLED) errors on tenants that have no subscription
     * row (e.g. signed up but never completed a Stripe checkout) instead of
     * falling back to the free plan. The managed Cloud sets this true; the
     * community edition defaults to false so the DB is never written on
     * request paths it did not write before.
     * Default: false.
     */
    AUTO_PROVISION_TENANTS: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(false),

    // ── Redis (DOMINUS Cloud) ──────────────────────────────────────────

    /**
     * Redis connection URL for distributed rate limiting, caching, and locking.
     * Format: redis://:password@host:6379/0
     * When set, the application uses Redis-backed implementations of rate limiters,
     * cache providers, and distributed locks. When unset (community edition),
     * all services fall back to in-memory implementations.
     * See ADR-0033 for the architecture.
     */
    REDIS_URL: z.string().optional(),

    /**
     * When true, REDIS_URL is required at startup and the application refuses
     * to start without it. Automatically enabled when DATABASE_URL is set
     * (cloud mode) — distributed rate limiting and locking are mandatory
     * in multi-process deployments. Can be explicitly overridden to false
     * for single-process cloud deployments (testing, staging).
     * Default: true when DATABASE_URL is set, false otherwise.
     */
    REDIS_REQUIRED: z
      .preprocess((v) => {
        if (v !== undefined) return v === 'true' || v === true;
        return undefined;
      }, z.boolean())
      .optional(),

    /**
     * Enable TLS for Redis connections (required for managed Redis services
     * like Upstash, Redis Cloud, or AWS ElastiCache with in-transit encryption).
     */
    REDIS_TLS_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(false),

    /**
     * Key prefix for all Redis keys to namespace multi-service Redis instances.
     * Default: 'dominus:'.
     */
    REDIS_KEY_PREFIX: z.string().default('dominus:'),

    /**
     * Maximum Redis connection retry attempts before permanent fallback.
     * Default: 10 (exponential backoff: 200ms, 400ms, …, ~3.4min total).
     */
    REDIS_MAX_RETRIES: z.coerce.number().int().min(0).max(100).default(10),

    /**
     * Base delay in ms for Redis connection retry exponential backoff.
     * Actual delay = min(REDIS_RETRY_BASE_MS * 2^(attempt-1), 30000).
     * Default: 200ms.
     */
    REDIS_RETRY_BASE_MS: z.coerce.number().int().min(50).max(10000).default(200),

    // ── Billing / Subscription (DOMINUS Cloud) ────────────────────────

    /**
     * Whether DOMINUS Cloud is actually on sale.
     *
     * This is deliberately separate from IS_CLOUD_MODE: a Cloud deployment
     * can exist to run the waitlist, the documentation and a private beta
     * while nothing is sold. Checkout, plan changes and self-serve signup
     * stay closed until this is true, and the paid clauses of the legal
     * documents stay dormant. Turning it on requires a registered business
     * identity and a complete LEGAL_* configuration: the server refuses to
     * boot otherwise.
     */
    CLOUD_PAID_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(false),

    /**
     * Open free self-service workspaces on a hosted instance while nothing is
     * sold (ADR-0120 validation instance). Checkout stays closed. Requires a
     * published operator identity: the privacy notice must name a controller.
     */
    CLOUD_FREE_SIGNUP_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v === 'true' : Boolean(v)), z.boolean())
      .default(false),

    /**
     * Public waitlist destination shown while CLOUD_PAID_ENABLED is false.
     * It may be an external form (the form must name its provider and link
     * its privacy notice) or a project page. When unset, the landing page
     * points at the repository instead.
     */
    CLOUD_WAITLIST_URL: z
      .string()
      .url()
      .refine((value) => /^https?:\/\//i.test(value), 'must be an http(s) URL')
      .optional(),

    /**
     * Stripe secret key for server-side API calls.
     * When set, billing features are enabled (DOMINUS Cloud).
     * When unset (community edition), the billing API returns
     * a free/community status without Stripe interaction.
     * Checkout still requires CLOUD_PAID_ENABLED=true.
     */
    STRIPE_SECRET_KEY: z.string().optional(),

    /**
     * Stripe publishable key for the frontend (Stripe Elements, Checkout).
     * Required when STRIPE_SECRET_KEY is set for client-side payment flows.
     */
    STRIPE_PUBLISHABLE_KEY: z.string().optional(),

    /**
     * Stripe webhook signing secret to verify incoming webhook events.
     * Configure this in your Stripe dashboard webhook settings.
     * Required to process subscription lifecycle events asynchronously.
     */
    STRIPE_WEBHOOK_SECRET: z.string().optional(),

    /**
     * Stripe Price ID for the monthly subscription plan (e.g. 'pro').
     * Create the price in Stripe Dashboard > Products.
     */
    STRIPE_PRICE_ID_MONTHLY: z.string().optional(),

    /**
     * Stripe Price ID for the annual subscription plan.
     * Create the price in Stripe Dashboard > Products.
     */
    STRIPE_PRICE_ID_YEARLY: z.string().optional(),

    /**
     * Stripe Price IDs for the pro plan, explicit per-interval.
     * When set, takes precedence over the legacy STRIPE_PRICE_ID_MONTHLY /
     * STRIPE_PRICE_ID_YEARLY aliases. When unset, the legacy aliases are used.
     */
    STRIPE_PRICE_ID_PRO_MONTHLY: z.string().optional(),
    STRIPE_PRICE_ID_PRO_YEARLY: z.string().optional(),

    /**
     * Stripe Price IDs for the legacy team plan (not sold self-service, ADR-0121). A pipeline run meters its candidate count (ADR-0038), so
     * run throughput is bounded by the monthly candidate budget — enforcement
     * is per calendar month, not per day.
     * Required to offer team checkout; when unset, team subscriptions are
     * handled outside self-service checkout.
     */
    STRIPE_PRICE_ID_TEAM_MONTHLY: z.string().optional(),
    STRIPE_PRICE_ID_TEAM_YEARLY: z.string().optional(),

    /**
     * Stripe Price IDs for the enterprise plan (custom pricing, dedicated
     * support). Required to offer enterprise checkout; when unset, enterprise
     * subscriptions are handled outside self-service checkout.
     */
    STRIPE_PRICE_ID_ENTERPRISE_MONTHLY: z.string().optional(),
    STRIPE_PRICE_ID_ENTERPRISE_YEARLY: z.string().optional(),

    /**
     * Default subscription plan for new tenants.
     * 'free' — community edition, no Stripe integration required.
     * 'pro' — DOMINUS Cloud with Stripe billing.
     * 'team' — DOMINUS Cloud with team seats and Slack support.
     * 'enterprise' — custom plan with dedicated support.
     */
    SUBSCRIPTION_DEFAULT_PLAN: z.enum(['free', 'pro', 'team', 'enterprise']).optional(),

    // ── Data retention ─────────────────────────────────────────────────

    PUBLIC_SCORES_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
    EVENTS_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(180),

    /**
     * Legal identity of the service operator.
     *
     * These are the fields art. 7 of Italian Legislative Decree 70/2003
     * requires a provider of an electronic service to publish, and the fields
     * a GDPR notice needs to name the controller. They are operator data, not
     * source code: the values are injected into the legal notice, the terms
     * of service and the privacy notice (src/services/legal-content.ts) and
     * into the footer of every server-rendered public page.
     *
     * They are optional because the community edition is operated by whoever
     * deploys it — that operator is the controller, not the DOMINUS authors.
     * In cloud mode they must be set: `npm run launch:check` refuses to
     * declare a deployment launchable while they are missing or still
     * hold a placeholder.
     */
    LEGAL_ENTITY_NAME: z.string().optional(),
    /**
     * Commercial name the operator trades under, when it differs from the
     * registered name (for example "DOMINUS" for a company whose registered
     * name is different). Optional: most operators do not need it.
     */
    LEGAL_TRADING_NAME: z.string().optional(),
    /**
     * The exact legal form, as it appears in the business register: "SRL",
     * "SRLS", "SPA", "SAS", "ditta individuale". Required for a business:
     * "company" is a category, not a legal form, and art. 7 of D.Lgs. 70/2003
     * requires the form itself.
     */
    LEGAL_LEGAL_FORM: z.string().optional(),
    /**
     * Share capital, for the entities that have one. Required for a company
     * (art. 2250 c.c. and art. 7 of D.Lgs. 70/2003). Example:
     * "EUR 10,000.00 fully paid".
     */
    LEGAL_SHARE_CAPITAL: z.string().optional(),
    /**
     * The legal form of the operator.
     *
     * - `individual`: a natural person running the project website and the
     *   waitlist before a business exists. No VAT number, REA or PEC is
     *   required, and the paid Cloud cannot be enabled.
     * - `sole_trader`: a registered ditta individuale. VAT, REA and PEC are
     *   required.
     * - `company`: a registered company. VAT, REA and PEC are required.
     */
    LEGAL_ENTITY_KIND: z.enum(['individual', 'sole_trader', 'company']).default('individual'),
    /** Registered address, as it must appear on the legal notice. */
    LEGAL_REGISTERED_ADDRESS: z.string().optional(),
    /** VAT identification number (Partita IVA). */
    LEGAL_VAT_ID: z.string().optional(),
    /** Business register number (REA) - business entities only. */
    LEGAL_REA_NUMBER: z.string().optional(),
    /** Register office, for example "Registro Imprese di Roma". */
    LEGAL_REGISTRO_IMPRESE: z.string().optional(),
    /** Certified electronic address (PEC) - business entities only. */
    LEGAL_PEC: z.string().optional(),
    /** VAT regime that the documents use to describe prices. */
    LEGAL_VAT_REGIME: z.enum(['ordinary', 'forfettario', 'none']).default('ordinary'),
    /** General contact address shown on the legal notice. */
    LEGAL_CONTACT_EMAIL: z.string().optional(),
    /** Address for data-subject requests shown in the privacy notice. */
    LEGAL_PRIVACY_EMAIL: z.string().optional(),
    /** Supervisory authority named in the privacy notice. */
    LEGAL_SUPERVISORY_AUTHORITY: z
      .string()
      .default('Garante per la protezione dei dati personali (Italy)'),

    /**
     * Contact published in `/.well-known/security.txt`.
     * Falls back to the legal contact and privacy addresses. When none is
     * set, the file is not served: an empty security contact is worse than
     * an honest 404.
     */
    SECURITY_CONTACT_EMAIL: z.string().email().optional(),

    /**
     * Where the corresponding source of the running version is published.
     *
     * Section 13 of the AGPL requires a network service to offer its users
     * the source of the version they are using. The legal notice, the terms
     * and every footer link this address. A fork or a Cloud build that
     * carries private patches must point it at the source of that build.
     */
    SOURCE_CODE_URL: z
      .string()
      .url()
      .refine((value) => /^https:\/\//i.test(value), 'must be an https URL')
      .default('https://github.com/AlessioBrillo/dominus'),

    /**
     * Public status page of a hosted deployment (incidents, maintenance).
     * Linked from every footer when set; launch:check warns when a Cloud
     * deployment has none.
     */
    STATUS_PAGE_URL: z
      .string()
      .url()
      .refine((value) => /^https:\/\//i.test(value), 'must be an https URL')
      .optional(),
  })
  .refine(
    (data) => {
      if (data.RDAP_CONSENSUS_TERTIARY_ENABLED === true) {
        return (
          data.RDAP_TERTIARY_ENDPOINT !== undefined &&
          data.RDAP_TERTIARY_ENDPOINT.trim() !== '' &&
          data.RDAP_TERTIARY_ENDPOINT.startsWith('https://')
        );
      }
      return true;
    },
    {
      message:
        'RDAP_CONSENSUS_TERTIARY_ENABLED=true requires RDAP_TERTIARY_ENDPOINT to be a valid https URL.',
      path: ['RDAP_CONSENSUS_TERTIARY_ENABLED'],
    },
  )
  .refine(
    (data) => {
      // WHOIS lookup timeout must not exceed the WHOIS rescue budget, otherwise
      // the rescue timeout fires before the WHOIS query can complete.
      return data.WHOIS_LOOKUP_TIMEOUT <= data.RDAP_WHOIS_BUDGET_MS;
    },
    {
      message:
        'WHOIS_LOOKUP_TIMEOUT must be <= RDAP_WHOIS_BUDGET_MS to avoid race condition where rescue timeout fires before WHOIS query completes.',
      path: ['WHOIS_LOOKUP_TIMEOUT'],
    },
  )
  .refine(
    (data) => {
      // DNS_UNBOUND_STRICT=true (hardened mode) requires:
      // 1. DNS_UNBOUND_HOSTS must be non-empty (enforced in buildDnsProvider but validate early)
      // 2. DNS_UNBOUND_HEALTH_CHECK_ENABLED must be true (otherwise no validation of DNSSEC)
      if (data.DNS_UNBOUND_STRICT === true) {
        const hosts =
          data.DNS_UNBOUND_HOSTS?.split(',')
            .map((s) => s.trim())
            .filter(Boolean) ?? [];
        if (hosts.length === 0) return false;
        if (data.DNS_UNBOUND_HEALTH_CHECK_ENABLED !== true) return false;
      }
      return true;
    },
    {
      message:
        'DNS_UNBOUND_STRICT=true requires DNS_UNBOUND_HOSTS to be set and DNS_UNBOUND_HEALTH_CHECK_ENABLED=true for DNSSEC validation proof.',
      path: ['DNS_UNBOUND_STRICT'],
    },
  )
  .refine(
    (data) => {
      // DNS_UNBOUND_STRICT + QUORUM_MODE validation:
      // When using 'majority' or 'all' quorum mode with strict mode, we need enough hosts
      // to actually achieve quorum. With 'majority', ceil(N/2) hosts must be healthy.
      // For production safety, require at least 3 configured hosts for majority/all modes
      // UNLESS it's a single-host deployment (community edition), where majority=1 is valid.
      if (data.DNS_UNBOUND_STRICT === true) {
        const quorumMode = data.DNS_UNBOUND_QUORUM_MODE;
        if (quorumMode === 'majority' || quorumMode === 'all') {
          const hosts =
            data.DNS_UNBOUND_HOSTS?.split(',')
              .map((s) => s.trim())
              .filter(Boolean) ?? [];
          // For majority quorum: ceil(N/2) healthy hosts required.
          // Single host (community): ceil(1/2)=1 — valid.
          // Two hosts: ceil(2/2)=1 — no failure tolerance, but mathematically valid.
          // Three+ hosts: ceil(3/2)=2 — tolerates 1 failure (production standard).
          // For 'all' quorum: all hosts must be healthy.
          // Single host: valid but no redundancy.
          // Two+ hosts: valid but any failure = total outage.
          if (quorumMode === 'all' && hosts.length < 2) {
            return false;
          }
          // Also validate MIN_HEALTHY_HOSTS is set appropriately for multi-host
          const minHealthy = data.DNS_UNBOUND_MIN_HEALTHY_HOSTS;
          if (hosts.length >= 3 && quorumMode === 'majority' && minHealthy < 2) {
            return false;
          }
        }
      }
      return true;
    },
    {
      message:
        'DNS_UNBOUND_STRICT with QUORUM_MODE=all requires at least 2 hosts. For QUORUM_MODE=majority with 3+ hosts, MIN_HEALTHY_HOSTS must be >= 2.',
      path: ['DNS_UNBOUND_QUORUM_MODE'],
    },
  )
  .refine((data) => !data.STRIPE_SECRET_KEY || Boolean(data.STRIPE_WEBHOOK_SECRET), {
    message:
      'STRIPE_SECRET_KEY requires STRIPE_WEBHOOK_SECRET, otherwise subscription events are acknowledged and dropped.',
    path: ['STRIPE_WEBHOOK_SECRET'],
  })
  .refine((data) => !data.CLOUD_FREE_SIGNUP_ENABLED || data.MAGIC_LINK_ENABLED, {
    message:
      'CLOUD_FREE_SIGNUP_ENABLED requires MAGIC_LINK_ENABLED=true, otherwise a verified user gets no session and cannot sign in.',
    path: ['MAGIC_LINK_ENABLED'],
  });

export type Config = z.infer<typeof configSchema> & {
  /** True when running in cloud mode (managed multi-tenant: PostgreSQL + managed auth). */
  readonly IS_CLOUD_MODE: boolean;
};

let _config: Config | null = null;

export function loadConfig(): Config {
  if (_config !== null) return _config;

  const result = configSchema.safeParse(process.env);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(', ');
    throw new ConfigError(`Invalid environment configuration: ${issues}`);
  }
  const parsed = result.data;
  const isCloudMode = detectCloudMode(process.env);

  // A hosted tenant must never be valued against the bundled synthetic
  // fixture. It is honest as a demo, not as market evidence. The opt-in
  // exists for rehearsals and tests that need a non-empty market signal.
  const compsPath = parsed.COMPS_DATA_PATH.replace(/\\/g, '/');
  if (
    isCloudMode &&
    compsPath.includes('examples/comps-sample.csv') &&
    parsed.ALLOW_SYNTHETIC_COMPS !== 'true'
  ) {
    throw new ConfigError(
      'COMPS_DATA_PATH points at the synthetic example file in Cloud mode. ' +
        'Provide real comparable sales or set ALLOW_SYNTHETIC_COMPS=true for a rehearsal.',
    );
  }

  _config = {
    ...parsed,
    IS_CLOUD_MODE: isCloudMode,
  } as Config;

  // Startup validation: warn if configured data file paths do not exist.
  // File-based providers (keyword, comps, weights, TLD bonuses) will fail
  // silently at runtime if the path is missing; catching it early prevents
  // silent scoring degradation. AUTO_TUNE_WEIGHTS_PATH is only consulted
  // when auto-tuning is enabled, so a missing default path is not a warning
  // on every cold start.
  const filePaths: { key: string; path: string | undefined; enabled?: boolean }[] = [
    { key: 'KEYWORD_DATA_PATH', path: _config.KEYWORD_DATA_PATH },
    { key: 'COMPS_DATA_PATH', path: _config.COMPS_DATA_PATH },
    { key: 'TLD_BONUSES_PATH', path: _config.TLD_BONUSES_PATH },
    { key: 'SCORING_WEIGHTS_OVERRIDE', path: _config.SCORING_WEIGHTS_OVERRIDE },
    {
      key: 'AUTO_TUNE_WEIGHTS_PATH',
      path: _config.AUTO_TUNE_WEIGHTS_PATH,
      enabled: _config.AUTO_TUNE_ENABLED === true,
    },
  ];
  for (const { key, path, enabled } of filePaths) {
    if (enabled !== false && path !== undefined && path !== '' && !existsSync(path)) {
      console.warn(`[config] ${key}=${path} — file not found, will use defaults`);
    }
  }

  return _config;
}

/**
 * True when the deployment can back a price with real comparable sales: a
 * NameBio key, a public sales report, or a local file that is not the bundled
 * synthetic sample. Without one, the engine answers "not calculable" for
 * money, which is honest but not what the front page may promise.
 */
export function hasRealCompsSource(c: Config): boolean {
  if (c.COMPS_PROVIDER === 'namebio') return Boolean(c.NAMEBIO_API_KEY);
  if (c.COMPS_PROVIDER === 'public-reports') return c.PUBLIC_COMPS_URL !== '';
  const path = c.COMPS_DATA_PATH.replace(/\\/g, '/');
  return path !== '' && !path.includes('examples/comps-sample.csv');
}

export function resetConfig(): void {
  _config = null;
}
