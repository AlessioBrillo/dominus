// SPDX-License-Identifier: AGPL-3.0-only
import type Database from 'better-sqlite3';
import type { Config } from '../config.js';
import type { JobHandler, JobPayload, JobResult } from '../types/job-queue.js';
import type { DatabaseProvider } from '../db/provider/interface.js';
import { ensureSchemaUpToDate } from '../db/migrator.js';
import { getLogger } from '../logger.js';
import { openDatabase, createDatabaseProvider, createSqliteProvider } from '../db/index.js';
import {
  CandidateRepository,
  ScoringRepository,
  PortfolioRepository,
  TrademarkRepository,
  ProviderCacheRepository,
  OutcomeRepository,
  RenewalAlertRepository,
  PipelineRunsRepository,
  WatchlistRepository,
  BacktestSignalsRepository,
  WeightSnapshotRepository,
  SchedulerJobRepository,
  SubscriptionRepository,
  MetricsRepository,
  JobQueueRepository,
  PublicScoreRepository,
  MobileDeviceRepository,
  PushSubscriptionRepository,
} from '../db/index.js';
import { ManualKeywordProvider, type KeywordProvider } from '../providers/keyword/index.js';
import { ManualCompsProvider, type CompsProvider } from '../providers/comps/index.js';
import { ProviderHealthCheck } from '../providers/provider-health.js';
import type { WhoisProvider } from '../providers/whois/whois-provider.js';
import { AutoWeightTuner, type ScoringEngine, type ScoringWeights } from '../scoring/index.js';
import { BacktestEngine, WeightSuggester } from '../scoring/backtest/index.js';
import { GateVerdict } from '../trademark/index.js';
import type { TrademarkGate } from '../trademark/trademark-gate.js';
import {
  PipelineOrchestrator,
  CandidateGenerationStage,
  DnsPreFilterStage,
  RdapConfirmationStage,
  ScoringStage,
  TrademarkGateStage,
  DbCheckpointStore,
} from '../pipeline/index.js';
import {
  PortfolioManager,
  DropExecutor,
  RenewalAlertEngine,
  PortfolioReportService,
  PnlService,
} from '../portfolio/index.js';
import { PortfolioRescoreService } from '../portfolio/portfolio-rescore-service.js';
import { buildNotifiers, WebPushNotifier } from '../notifiers/index.js';
import type { Notifier } from '../notifiers/notifier.js';
import { SchedulerService, BackupService, PitrHealthService } from '../scheduler/index.js';
import { WatchlistService } from '../watchlist/watchlist-service.js';
import { PredictionAccuracyAnalyzer } from '../analytics/index.js';
import {
  PipelineRunService,
  CachedTrademarkProvider,
  warnEuipoIfMissing,
  MetricsCollector,
  PipelineProgressService,
} from './index.js';
import { buildTrademarkGate, buildTrademarkSources } from './trademark-stack.js';
import { type RateLimiterLike } from '../providers/rate-limiter.js';
import {
  RedisLock,
  CompositeLockProvider,
  DistributedCircuitBreaker,
  getRedisClient,
  type RedisClient,
} from '../providers/redis/index.js';
import type { LockProvider } from '../types/lock.js';
import type { AuthProvider } from '../providers/auth/auth-provider.js';
import {
  buildAuthProvider,
  isUsageEnforcementActive,
  isMultiTenantAuth,
  buildOidcDeps,
  buildSessionJwt,
} from './auth-factory.js';
import {
  CircuitBreaker,
  USPTO_CIRCUIT_BREAKER,
  EUIPO_CIRCUIT_BREAKER,
  type ICircuitBreaker,
} from '../providers/circuit-breaker.js';
import { buildRegistrarProvider, buildPurchaseService } from './registrar-factory.js';
import {
  buildKeywordProvider,
  buildCompsProvider,
  buildRdapProviders,
  buildDnsProvider,
  buildDnsBreakers,
  buildWhoisProviders,
  buildRateLimiters,
  buildAnonBudgetGate,
  buildWaybackProvider,
  createRdapConsensusConfig,
  probeRdapConsensusEndpoint,
  type RdapConsensusProbeResult,
} from './provider-factory.js';
import { DnsBreakerRegistry } from '../providers/dns/dns-breaker.js';
import type { RdapRequestSample, RdapRequestTelemetry } from '../providers/rdap/index.js';
import { RDAP_ORG_UNIVERSAL } from '../providers/rdap/rdap-bootstrap.js';
import { rdapUrlOrigin } from '../providers/rdap/rdap-consensus-validator.js';
import type { DnsProvider } from '../providers/dns/dns-provider.js';
import { buildScoringEngine } from './scoring-factory.js';
import { EcbFxRateProvider } from '../providers/fx/ecb-fx-rate-provider.js';
import type { PurchaseService as PurchaseServiceType } from '../services/purchase-service.js';
import { AcquisitionRepository } from '../db/repositories/acquisition-repository.js';
import { AcquisitionService } from '../services/acquisition-service.js';
import { BillingService } from '../services/billing-service.js';
import { AdminService } from '../services/admin-service.js';
import { AdminRepository } from '../db/repositories/admin-repository.js';
import { EventRepository } from '../db/repositories/event-repository.js';
import { TeamSeatsRepository } from '../db/repositories/team-seats-repository.js';
import { TeamService } from '../services/team-service.js';
import { WebhookEventsRepository } from '../db/repositories/webhook-events-repository.js';
import { CustomPriceRepository } from '../db/repositories/custom-price-repository.js';
import { UsageRepository } from '../db/repositories/usage-repository.js';
import { UsageMeterService } from '../services/usage-meter-service.js';
import { resolveTenantId } from '../utils/tenant-context.js';
import { TenantProvisioningService } from '../services/tenant-provisioning-service.js';
import { IdentityTenantResolver } from '../services/identity-tenant-resolver.js';
import { TeamInvitationsRepository } from '../db/repositories/team-invitations-repository.js';
import { SignupVerificationRepository } from '../db/repositories/signup-verification-repository.js';
import { MagicLinkTokenRepository } from '../db/repositories/magic-link-token-repository.js';
import { MagicLinkService, type MagicLinkSessionClaims } from '../services/magic-link-service.js';
import { LifecycleMailer } from '../services/lifecycle-mailer.js';
import { RenewalDigestService } from '../services/renewal-digest-service.js';
import { RenewalSavingsService } from '../services/renewal-savings-service.js';
import { TenantNotificationSettingsRepository } from '../db/repositories/tenant-notification-settings-repository.js';
import { EmailVerificationService } from '../services/email-verification-service.js';
import { TenantNotificationService } from '../services/tenant-notification-service.js';
import { createSecretBox } from '../utils/secret-box.js';
import { createMailer } from '../providers/email/index.js';
import type { SubscriptionPlan } from '../types/subscription.js';
import { PipelineUsageEnforcer } from '../services/pipeline-usage-enforcer.js';
import { AcquisitionFunnelService } from '../services/acquisition-funnel-service.js';
import { FunnelRepository } from '../db/repositories/funnel-repository.js';
import { AnonScoringService } from '../services/anon-scoring-service.js';
import { TenantCredentialRepository } from '../db/repositories/tenant-credential-repository.js';
import { CredentialVaultService } from '../services/credential-vault-service.js';
import { RegistrarCatalogService } from '../services/registrar-catalog-service.js';
import { ListingRepository } from '../db/repositories/listing-repository.js';
import { ApiKeyRepository } from '../db/repositories/api-key-repository.js';
import { AutoListingRepository } from '../db/repositories/auto-listing-repository.js';
import { PostAcquisitionRepository } from '../db/repositories/post-acquisition-repository.js';
import { AutomationAuditRepository } from '../db/repositories/automation-audit-repository.js';
import { TenantAutomationSettingsRepository } from '../db/repositories/tenant-automation-settings-repository.js';
import { MonetizationRevenueRepository } from '../db/repositories/monetization-revenue-repository.js';
import { TenantListingSettingsRepository } from '../db/repositories/tenant-listing-settings-repository.js';
import { DomainSiteRepository } from '../db/repositories/domain-site-repository.js';
import { ListingManager } from '../listing/listing-manager.js';
import { createListingProvider, type ListingProviderType } from '../providers/listing/index.js';
import { AutoListingService, type AutoListEnqueuer } from '../services/auto-listing-service.js';
import {
  PostAcquisitionService,
  type PostAcquisitionTrigger,
} from '../services/post-acquisition-service.js';
import { ListingStepExecutor } from '../services/post-acquisition-listing-executor.js';
import { SiteService } from '../services/site-service.js';
import { SiteStepExecutor } from '../services/post-acquisition-site-executor.js';
import { IndexingService } from '../services/indexing-service.js';
import { IndexingStepExecutor } from '../services/post-acquisition-indexing-executor.js';
import { DnsWriteGate } from '../services/dns-write-gate.js';
import { DnsStepExecutor } from '../services/post-acquisition-dns-executor.js';
import { RevenueIngestionService } from '../services/revenue-ingestion-service.js';
import { ParkingStepExecutor } from '../services/post-acquisition-parking-executor.js';
import { PortfolioSustainabilityService } from '../services/portfolio-sustainability-service.js';
import { CsvMonetizationProvider } from '../providers/monetization/csv-monetization-provider.js';
import { CloudflareDnsWriteProvider } from '../providers/dns/cloudflare-dns-write-provider.js';
import { ManualDnsWriteProvider } from '../providers/dns/manual-dns-write-provider.js';
import { NodeDelegationReader } from '../providers/dns/node-delegation-reader.js';
import { resolveCloudflareApiToken } from './registrar-factory.js';
import { createJobQueueService } from './job-queue-service.js';
import {
  JobWorker,
  PipelineRunHandler,
  PortfolioRescoreHandler,
  BacktestBuildHandler,
  BackupHandler,
  PruneHandler,
  WatchlistPollHandler,
  RenewalCheckHandler,
  WeightTuneHandler,
  PortfolioHealthcheckHandler,
  AutoListHandler,
  PostAcquisitionHandler,
  RevenueSyncHandler,
  HANDLERS,
} from '../jobs/index.js';
import { PortfolioRdapService } from '../portfolio/portfolio-rdap-service.js';
import { DnsMonitor } from '../services/dns-monitor.js';

const logger = getLogger();

export interface DominusDependencies {
  db: Database.Database | null;
  provider: DatabaseProvider;
  /** Read-optimized provider for API lookups (ADR-0080). Tracked for shutdown lifecycle. */
  readProvider: DatabaseProvider;
  /** Single write-optimized provider for all bulk writes (ADR-0080). Tracked for shutdown lifecycle. */
  writeProvider: DatabaseProvider;
  config: Config;

  candidateRepo: CandidateRepository;
  scoringRepo: ScoringRepository;
  trademarkRepo: TrademarkRepository;
  outcomeRepo: OutcomeRepository;
  portfolioRepo: PortfolioRepository;
  alertRepo: RenewalAlertRepository;
  /** Control-plane device credentials (ADR-0116). */
  mobileDeviceRepo: MobileDeviceRepository;
  /** Tenant-scoped push subscriptions (ADR-0116). */
  pushSubscriptionRepo: PushSubscriptionRepository;
  pipelineRunsRepo: PipelineRunsRepository;
  providerCacheRepo: ProviderCacheRepository;
  jobQueueRepo: JobQueueRepository;
  listingRepo: ListingRepository;
  apiKeyRepo: ApiKeyRepository;
  subscriptionRepo: SubscriptionRepository;
  teamSeatsRepo: TeamSeatsRepository;

  billingService: BillingService;
  usageService: UsageMeterService;
  usageEnforcer: PipelineUsageEnforcer;
  adminService: AdminService;
  watchlistRepo: WatchlistRepository;
  adminRepo: AdminRepository;
  /** First-party product events for the operator funnel (ADR-0112). */
  eventRepo: EventRepository;
  teamService: TeamService;
  /** Maps an OIDC sign-in to a tenant/role via team seats (F4). */
  identityResolver: IdentityTenantResolver;

  keywordProvider: KeywordProvider;
  compsProvider: CompsProvider;
  whoisProvider: WhoisProvider;
  dnsProvider: DnsProvider;
  dnsMonitor: DnsMonitor;

  currentWeights: ScoringWeights;
  engine: ScoringEngine;
  /** Local-only engine for the synthetic onboarding sample (no network). */
  sampleEngine: ScoringEngine;
  trademarkGate: TrademarkGate;

  orchestrator: PipelineOrchestrator;
  runService: PipelineRunService;
  healthCheck: ProviderHealthCheck;

  portfolioManager: PortfolioManager;
  /** Executes confirmed drop verdicts; disabled by default (opt-in). */
  dropExecutor: DropExecutor;

  notifiers: Notifier[];
  alertEngine: RenewalAlertEngine;
  /** The notification channels of each tenant (ADR-0107). */
  tenantNotificationService: TenantNotificationService;
  /** The signup verification and the key recovery (ADR-0107). */
  verificationService: EmailVerificationService;

  watchlistService: WatchlistService;
  scheduler: SchedulerService | undefined;

  autoTuner: AutoWeightTuner | undefined;
  purchaseService: PurchaseServiceType;
  postAcquisitionService: PostAcquisitionService;
  siteService: SiteService;
  indexingService: IndexingService;
  reportService: PortfolioReportService;
  metrics: MetricsCollector;
  metricsRepo: MetricsRepository;
  progressService: PipelineProgressService;
  accuracyAnalyzer: PredictionAccuracyAnalyzer;
  acquisitionService: AcquisitionService;
  funnelService: AcquisitionFunnelService;
  pnlService: PnlService;
  listingManager: ListingManager;
  autoListingService: AutoListingService;
  tenantListingSettingsRepo: TenantListingSettingsRepository;
  revenueIngestionService: RevenueIngestionService;
  sustainabilityService: PortfolioSustainabilityService;
  /** Tenant credential vault (ADR-0085). Undefined when VAULT_ENCRYPTION_KEY is not set. */
  credentialVault: CredentialVaultService;
  /** Registrar catalog service (ADR-0086): price matrix and TCO comparison. */
  registrarCatalog: RegistrarCatalogService;

  jobQueueService: ReturnType<typeof createJobQueueService>;
  worker: JobWorker | undefined;
  /**
   * Deprecated alias for writeProvider (ADR-0080). Retained for one release
   * to avoid breaking external consumers. New code must use writeProvider.
   */
  bulkWriteProvider: DatabaseProvider | undefined;
  authProvider: AuthProvider;
  anonScoringService: AnonScoringService;
  publicScoreRepo: PublicScoreRepository;
  domainSiteRepo: DomainSiteRepository;
  /** Undefined in the community edition (env API keys): self-serve signup
   *  exists only where tenants are managed (ADR-0032). */
  provisioningService: TenantProvisioningService | undefined;
  /** Passwordless browser sign-in. Undefined unless MAGIC_LINK_ENABLED and a
   *  mail transport are configured; the /auth/magic-link routes are then not
   *  mounted (fail-closed). */
  magicLinkService: MagicLinkService | undefined;
  /** Interactive SSO login flow (OIDC PKCE, ADR-0062). Undefined when
   *  AUTH_PROVIDER=auth0 is not fully configured — the /oidc endpoints are
   *  not mounted in that case (fail-closed). */
  oidcDeps: ReturnType<typeof buildOidcDeps>;
  /** Session cookie JWT minter/verifier. Present whenever auth0 mode is
   *  configured; the middleware only consults it when oidcDeps exists. */
  sessionJwt: ReturnType<typeof buildSessionJwt>;
  /** Undefined when REDIS_URL is unset (community edition, in-memory fallbacks). */
  redisClient: RedisClient | undefined;
}

interface BuiltRepositories {
  provider: DatabaseProvider;
  candidateRepo: CandidateRepository;
  scoringRepo: ScoringRepository;
  trademarkRepo: TrademarkRepository;
  providerCacheRepo: ProviderCacheRepository;
  outcomeRepo: OutcomeRepository;
  portfolioRepo: PortfolioRepository;
  alertRepo: RenewalAlertRepository;
  /** Control-plane device credentials (ADR-0116). */
  mobileDeviceRepo: MobileDeviceRepository;
  /** Tenant-scoped push subscriptions (ADR-0116). */
  pushSubscriptionRepo: PushSubscriptionRepository;
  pipelineRunsRepo: PipelineRunsRepository;
  metricsRepo: MetricsRepository;
  jobQueueRepo: JobQueueRepository;
  watchlistRepo: WatchlistRepository;
  acquisitionRepo: AcquisitionRepository;
  listingRepo: ListingRepository;
  postAcquisitionRepo: PostAcquisitionRepository;
  automationAuditRepo: AutomationAuditRepository;
  tenantAutomationSettingsRepo: TenantAutomationSettingsRepository;
  monetizationRevenueRepo: MonetizationRevenueRepository;
  tenantListingSettingsRepo: TenantListingSettingsRepository;
  domainSiteRepo: DomainSiteRepository;
  tenantCredentialRepo: TenantCredentialRepository;
  signupVerificationRepo: SignupVerificationRepository;
  magicLinkTokenRepo: MagicLinkTokenRepository;
  tenantNotificationSettingsRepo: TenantNotificationSettingsRepository;
  apiKeyRepo: ApiKeyRepository;
  subscriptionRepo: SubscriptionRepository;
  teamSeatsRepo: TeamSeatsRepository;
  teamInvitationsRepo: TeamInvitationsRepository;
  usageRepo: UsageRepository;
  adminRepo: AdminRepository;
  publicScoreRepo: PublicScoreRepository;
  webhookEventsRepo: WebhookEventsRepository;
  customPriceRepo: CustomPriceRepository;
}

/** Build repositories for read-optimized paths (API lookups, candidate/scoring/portfolio reads). */
function buildReadRepositories(
  readProvider: DatabaseProvider,
): Pick<
  BuiltRepositories,
  | 'candidateRepo'
  | 'scoringRepo'
  | 'trademarkRepo'
  | 'outcomeRepo'
  | 'portfolioRepo'
  | 'alertRepo'
  | 'watchlistRepo'
  | 'acquisitionRepo'
  | 'listingRepo'
  | 'subscriptionRepo'
  | 'teamSeatsRepo'
  | 'teamInvitationsRepo'
  | 'publicScoreRepo'
  | 'customPriceRepo'
> {
  return {
    candidateRepo: new CandidateRepository(readProvider),
    scoringRepo: new ScoringRepository(readProvider),
    trademarkRepo: new TrademarkRepository(readProvider),
    outcomeRepo: new OutcomeRepository(readProvider),
    portfolioRepo: new PortfolioRepository(readProvider),
    alertRepo: new RenewalAlertRepository(readProvider),
    watchlistRepo: new WatchlistRepository(readProvider),
    acquisitionRepo: new AcquisitionRepository(readProvider),
    listingRepo: new ListingRepository(readProvider),
    subscriptionRepo: new SubscriptionRepository(readProvider),
    teamSeatsRepo: new TeamSeatsRepository(readProvider),
    teamInvitationsRepo: new TeamInvitationsRepository(readProvider),
    publicScoreRepo: new PublicScoreRepository(readProvider),
    customPriceRepo: new CustomPriceRepository(readProvider),
  };
}

/** Build repositories for write-optimized paths (pipeline persistence, provider_cache, job queue). */
function buildWriteRepositories(
  writeProvider: DatabaseProvider,
): Pick<
  BuiltRepositories,
  'providerCacheRepo' | 'pipelineRunsRepo' | 'metricsRepo' | 'jobQueueRepo' | 'webhookEventsRepo'
> {
  return {
    providerCacheRepo: new ProviderCacheRepository(writeProvider),
    pipelineRunsRepo: new PipelineRunsRepository(writeProvider),
    metricsRepo: new MetricsRepository(writeProvider),
    jobQueueRepo: new JobQueueRepository(writeProvider),
    webhookEventsRepo: new WebhookEventsRepository(writeProvider),
  };
}

/** Build repositories that use the main provider (admin, usage, api keys, automation). */
function buildMainRepositories(
  provider: DatabaseProvider,
): Pick<
  BuiltRepositories,
  | 'apiKeyRepo'
  | 'usageRepo'
  | 'adminRepo'
  | 'postAcquisitionRepo'
  | 'automationAuditRepo'
  | 'tenantAutomationSettingsRepo'
  | 'monetizationRevenueRepo'
  | 'tenantListingSettingsRepo'
  | 'domainSiteRepo'
  | 'tenantCredentialRepo'
  | 'signupVerificationRepo'
  | 'magicLinkTokenRepo'
  | 'tenantNotificationSettingsRepo'
> {
  return {
    apiKeyRepo: new ApiKeyRepository(provider),
    usageRepo: new UsageRepository(provider),
    adminRepo: new AdminRepository(provider),
    postAcquisitionRepo: new PostAcquisitionRepository(provider),
    automationAuditRepo: new AutomationAuditRepository(provider),
    tenantAutomationSettingsRepo: new TenantAutomationSettingsRepository(provider),
    monetizationRevenueRepo: new MonetizationRevenueRepository(provider),
    tenantListingSettingsRepo: new TenantListingSettingsRepository(provider),
    domainSiteRepo: new DomainSiteRepository(provider),
    tenantCredentialRepo: new TenantCredentialRepository(provider),
    signupVerificationRepo: new SignupVerificationRepository(provider),
    magicLinkTokenRepo: new MagicLinkTokenRepository(provider),
    tenantNotificationSettingsRepo: new TenantNotificationSettingsRepository(provider),
  };
}

function buildTrademarkProviderStack(
  config: Config,
  providerCacheRepo: ProviderCacheRepository,
  usptoRateLimiter: RateLimiterLike,
  euipoRateLimiter: RateLimiterLike,
  redisClient: RedisClient | undefined,
  metrics: MetricsCollector,
): {
  usptoTmProvider: CachedTrademarkProvider;
  euipoTmProvider: CachedTrademarkProvider;
  trademarkGate: TrademarkGate;
  usptoWafStats: () => { wafBlockCount: number; requestCount: number; wafBlockRate: number };
} {
  // The shared breaker is the Redis one when Redis is connected: the
  // breaker state belongs to the deployment, not to the process.
  const usptoCircuitBreaker: ICircuitBreaker = redisClient?.isConnected
    ? new DistributedCircuitBreaker('uspto', USPTO_CIRCUIT_BREAKER, redisClient)
    : new CircuitBreaker(USPTO_CIRCUIT_BREAKER);

  const euipoCircuitBreaker: ICircuitBreaker = redisClient?.isConnected
    ? new DistributedCircuitBreaker('euipo', EUIPO_CIRCUIT_BREAKER, redisClient)
    : new CircuitBreaker(EUIPO_CIRCUIT_BREAKER);

  // The provider stack itself (USPTO with its TSDR fallback, EUIPO, each
  // behind a retry policy and a breaker) is built in one place, so the
  // server and the decision path cannot drift apart.
  const sources = buildTrademarkSources(config, {
    usptoRateLimiter,
    euipoRateLimiter,
    usptoBreaker: usptoCircuitBreaker,
    euipoBreaker: euipoCircuitBreaker,
  });

  // The server caches the answers in the database; the decision path does
  // not (a one-shot command has no second call to cache for).
  const usptoTmProvider = new CachedTrademarkProvider(
    sources.uspto,
    providerCacheRepo,
    'USPTO',
    config.TM_CACHE_TTL_DAYS,
    config.PROVIDER_MEMORY_CACHE_SIZE,
    config.PROVIDER_MEMORY_CACHE_TTL_SECONDS,
  );

  const euipoTmProvider = new CachedTrademarkProvider(
    sources.euipo,
    providerCacheRepo,
    'EUIPO',
    config.TM_CACHE_TTL_DAYS,
    config.PROVIDER_MEMORY_CACHE_SIZE,
    config.PROVIDER_MEMORY_CACHE_TTL_SECONDS,
  );

  const trademarkGate = buildTrademarkGate(
    config,
    usptoTmProvider,
    euipoTmProvider,
    (stats): void => {
      metrics.recordTrademarkGate({
        verdict:
          stats.verdict === GateVerdict.Blocked
            ? 'blocked'
            : stats.verdict === GateVerdict.Unverified
              ? 'unverified'
              : 'clear',
        partial: stats.partial,
        usptoOk: stats.usptoOk,
        euipoOk: stats.euipoOk,
      });
    },
  );

  // The WAF counters live on the raw USPTO provider, which the stack owns.
  const rawUsptoProvider = sources.rawUspto;

  return {
    usptoTmProvider,
    euipoTmProvider,
    trademarkGate,
    usptoWafStats: () => ({
      wafBlockCount: rawUsptoProvider.wafBlockCount,
      requestCount: rawUsptoProvider.requestCount,
      wafBlockRate: rawUsptoProvider.wafBlockRate,
    }),
  };
}

/** Dependencies required to construct the job handlers the worker registers. */
export interface JobHandlerDeps {
  config: Config;
  db: Database.Database | null;
  provider: DatabaseProvider;
  runService: PipelineRunService;
  portfolioManager: PortfolioManager;
  scoringRepo: ScoringRepository;
  currentWeights: ScoringWeights;
  outcomeRepo: OutcomeRepository;
  backupService: BackupService;
  candidateRepo: CandidateRepository;
  pipelineRunsRepo: PipelineRunsRepository;
  providerCacheRepo: ProviderCacheRepository;
  jobQueueRepo: JobQueueRepository;
  watchlistService: WatchlistService;
  alertEngine: RenewalAlertEngine;
  autoTuner: AutoWeightTuner | undefined;
  portfolioHealthcheckService: PortfolioRdapService;
  autoListingService: AutoListingService;
  postAcquisitionService: PostAcquisitionService;
  automationAuditRepo: AutomationAuditRepository;
  signupVerificationRepo: SignupVerificationRepository;
  revenueIngestionService: RevenueIngestionService;
}

/**
 * Build every job handler. Extracted from the worker wiring so a test can
 * assert that the registered set matches REQUIRED_JOB_TYPES — the
 * AUTO_LIST dead-letter defect (ADR-0083) happened precisely because a
 * handler existed but was never registered.
 */
export function buildJobHandlers(deps: JobHandlerDeps): JobHandler<JobPayload, JobResult>[] {
  const { config } = deps;

  const pipelineRunHandler = new PipelineRunHandler({ runService: deps.runService });
  const portfolioRescoreHandler = new PortfolioRescoreHandler({
    portfolioManager: deps.portfolioManager,
    rescoreService: deps.portfolioManager.getRescoreService()!,
  });
  const backtestSignalsRepo = new BacktestSignalsRepository(deps.provider);
  const backtestEngine = new BacktestEngine(deps.provider, deps.outcomeRepo, backtestSignalsRepo);
  const weightSuggester = new WeightSuggester(
    deps.provider,
    backtestSignalsRepo,
    deps.scoringRepo,
    deps.currentWeights,
  );
  const backtestHandler = new BacktestBuildHandler({
    backtestEngine,
    weightSuggester,
    currentWeights: deps.currentWeights,
  });
  const backupHandler = new BackupHandler({ backupService: deps.backupService });
  const pruneHandler = new PruneHandler({
    candidateRepo: deps.candidateRepo,
    scoringRepo: deps.scoringRepo,
    pipelineRunsRepo: deps.pipelineRunsRepo,
    providerCacheRepo: deps.providerCacheRepo,
    jobQueueRepo: deps.jobQueueRepo,
    automationAuditRepo: deps.automationAuditRepo,
    signupVerificationRepo: deps.signupVerificationRepo,
    db: deps.db,
    provider: deps.provider,
    publicScoresRetentionDays: config.PUBLIC_SCORES_RETENTION_DAYS,
    eventsRetentionDays: config.EVENTS_RETENTION_DAYS,
    automationAuditRetentionDays: config.AUTOMATION_AUDIT_RETENTION_DAYS,
  });
  const watchlistHandler = new WatchlistPollHandler({ watchlistService: deps.watchlistService });
  const renewalHandler = new RenewalCheckHandler({ alertEngine: deps.alertEngine });
  const weightTuneHandler = deps.autoTuner
    ? new WeightTuneHandler({ autoTuner: deps.autoTuner })
    : undefined;
  const portfolioHealthcheckHandler = new PortfolioHealthcheckHandler({
    healthcheckService: deps.portfolioHealthcheckService,
  });
  const autoListHandler = new AutoListHandler({ autoListingService: deps.autoListingService });
  const postAcquisitionHandler = new PostAcquisitionHandler({
    postAcquisitionService: deps.postAcquisitionService,
  });
  const revenueSyncHandler = new RevenueSyncHandler({
    revenueIngestionService: deps.revenueIngestionService,
    multiTenant: config.IS_CLOUD_MODE,
  });

  return [
    pipelineRunHandler,
    portfolioRescoreHandler,
    backtestHandler,
    backupHandler,
    pruneHandler,
    watchlistHandler,
    renewalHandler,
    portfolioHealthcheckHandler,
    autoListHandler,
    postAcquisitionHandler,
    revenueSyncHandler,
    ...(weightTuneHandler ? [weightTuneHandler] : []),
  ];
}

function buildWorkerIfEnabled(
  config: Config,
  provider: DatabaseProvider,
  handlerDeps: Omit<JobHandlerDeps, 'config'>,
): JobWorker | undefined {
  if (!config.WORKER_ENABLED) return undefined;

  const handlers = buildJobHandlers({ config, ...handlerDeps });
  for (const handler of handlers) {
    HANDLERS.set(handler.jobType, handler);
  }
  const worker = new JobWorker(provider, HANDLERS, {
    concurrency: config.WORKER_CONCURRENCY,
    pollIntervalMs: config.JOB_QUEUE_POLL_INTERVAL_MS,
    maxRunningAgeMs: config.JOB_MAX_RUNNING_AGE_MS,
    heartbeatIntervalMs: config.JOB_HEARTBEAT_INTERVAL_MS,
    maxRunningPerTenant: config.WORKER_MAX_RUNNING_PER_TENANT,
  });
  worker.start();
  return worker;
}

/**
 * Job types the worker must always register. Exported (and asserted by a
 * test) because a handler that exists but is never registered silently
 * dead-letters its jobs — exactly the AUTO_LIST defect fixed in ADR-0083:
 * purchases enqueued AUTO_LIST jobs for months while the worker had no
 * handler for them. Adding a job type here without registering it must
 * fail CI, not production.
 *
 * WEIGHT_TUNE is deliberately absent: it is conditional on
 * AUTO_TUNE_ENABLED and registered only when the tuner is configured.
 */
export const REQUIRED_JOB_TYPES = [
  'PIPELINE_RUN',
  'PORTFOLIO_RESCORE',
  'BACKTEST_BUILD',
  'BACKUP',
  'PRUNE',
  'WATCHLIST_POLL',
  'RENEWAL_CHECK',
  'PORTFOLIO_HEALTHCHECK',
  'AUTO_LIST',
  'POST_ACQUISITION',
  'REVENUE_SYNC',
] as const;

/** Job types registered only when their feature is enabled in config. */
export const CONDITIONAL_JOB_TYPES = ['WEIGHT_TUNE'] as const;

function buildSchedulerIfEnabled(
  config: Config,
  provider: DatabaseProvider,
  alertEngine: RenewalAlertEngine,
  portfolioManager: PortfolioManager,
  dropExecutor: DropExecutor | undefined,
  trademarkRepo: TrademarkRepository,
  providerCacheRepo: ProviderCacheRepository,
  pipelineRunsRepo: PipelineRunsRepository,
  watchlistService: WatchlistService,
  backupService: BackupService,
  jobQueueService: ReturnType<typeof createJobQueueService>,
  autoTuner: AutoWeightTuner | undefined,
  portfolioHealthcheckService: PortfolioRdapService,
  lockProvider: LockProvider | undefined,
  metrics: MetricsCollector,
  revenueIngestionService: RevenueIngestionService,
  adminRepo: AdminRepository,
  renewalDigestService: RenewalDigestService,
  planOf?: (tenantId: string) => Promise<string>,
): SchedulerService | undefined {
  if (!config.SCHEDULER_ENABLED) return undefined;

  // PITR is a PostgreSQL concept (ADR-0054): on the SQLite community
  // edition there is no WAL archiving to observe, so no pitr-health job.
  const pitrHealthService =
    provider.dialect === 'postgres'
      ? new PitrHealthService({
          provider,
          walLagMaxBytes: config.PITR_WAL_LAG_MAX_BYTES,
          baseBackupMaxAgeHours: config.PITR_BASE_BACKUP_MAX_AGE_HOURS,
          onCheck: (result): void =>
            metrics.recordPitrCheck({
              walLagBytes: result.walLagBytes,
              baseBackupAgeHours: result.baseBackupAgeHours,
              archivingActive: result.archivingActive,
              checkedAtMs: Date.now(),
            }),
        })
      : undefined;

  return new SchedulerService({
    config,
    alertEngine,
    portfolioManager,
    ...(dropExecutor ? { dropExecutor } : {}),
    trademarkRepo,
    providerCacheRepo,
    runsRepo: pipelineRunsRepo,
    watchlistService,
    backupService,
    jobRepo: new SchedulerJobRepository(provider),
    jobQueueService,
    portfolioHealthcheckService,
    // The tenant-scoped jobs run once per tenant, inside the tenant
    // context. Without the enumerator they would write to the 'default'
    // tenant and the automation of every customer would be a no-op.
    //
    // In the community edition the enumerator is NOT installed: there is
    // one tenant, nobody ever wrote a subscription row for it, and
    // enumerating would run the job for nobody at all — the very bug this
    // fixes, moved to the single-tenant install. `#runForEachTenant` falls
    // back to one run when the enumerator is absent.
    ...(isMultiTenantAuth(config) ? { tenantEnumerator: () => adminRepo.listTenantIds() } : {}),
    ...(pitrHealthService ? { pitrHealthService } : {}),
    ...(lockProvider ? { lock: lockProvider } : {}),
    ...(autoTuner ? { autoTuner } : {}),
    revenueIngestionService,
    renewalDigestService,
    ...(planOf ? { planOf } : {}),
  });
}

export async function createDependencies(config: Config): Promise<DominusDependencies> {
  const provider = config.DATABASE_URL
    ? await createDatabaseProvider(config)
    : createSqliteProvider(config);

  // Schema compatibility preflight + migration run (migration gate): the
  // applied migration set must be a strict prefix of this image's manifest.
  // A database ahead of the image (downgrade deploy, auto-rollback onto a
  // migrated schema) or with unknown migrations fails closed BEFORE any
  // migration runs, so old code can never boot against a schema it does not
  // understand. Restore from a PITR backup instead
  // (docs/releases/migration-policy.md). Same path as the standalone
  // migrate CLI (migrate-before-roll, ADR-0061).
  //
  // On SQLite (community edition) api, worker and scheduler share one file.
  // The migration gate now takes a cross-process lock and takes a
  // pre-migration VACUUM INTO backup before running DDL, so a concurrent
  // boot never corrupts the schema and a failed migration is always
  // restorable (ADR-0080 read/write separation keeps the lock hot path
  // short).
  await ensureSchemaUpToDate(provider, {
    backupDir: config.BACKUP_DIR,
    retentionDays: config.BACKUP_RETENTION_DAYS,
    lockPath: config.DATABASE_PATH,
  });

  // Open raw SQLite connection for SQLite-specific consumers (CLI maintenance, health check).
  // When using PostgreSQL (DATABASE_URL set), rawDb is undefined — these consumers
  // gracefully handle the absence or are scoped to SQLite-only CLI commands.
  // Raw SQLite connection for consumers that still need it (CLI maintenance, health check, prune).
  // null when using PostgreSQL — those consumers handle null gracefully.
  const db: Database.Database | null = config.DATABASE_URL
    ? null
    : openDatabase(config.DATABASE_PATH, config.DATABASE_BUSY_TIMEOUT);

  warnEuipoIfMissing(config);

  // --- Read/Write Provider Separation (ADR-0080) ---
  // Create read-optimized and write-optimized connections to reduce contention.
  // - Read provider: busy_timeout=5s (SQLite) / pool=10 (PG) — fast fail for API reads
  // - Write provider: busy_timeout=60s (SQLite) / pool=3 (PG) — wait for locks on bulk writes
  // Single writer: writeProvider serves both orchestrator busy-timeout policy
  // AND run-service persistence. No separate bulkWrite pool.
  if (typeof provider.createReadReplica !== 'function') {
    throw new Error(
      'DatabaseProvider.createReadReplica() is required (ADR-0080). ' +
        'The configured provider does not implement it.',
    );
  }
  if (typeof provider.createWriteConnection !== 'function') {
    throw new Error(
      'DatabaseProvider.createWriteConnection() is required (ADR-0080). ' +
        'The configured provider does not implement it.',
    );
  }
  const [readProvider, writeProvider] = await Promise.all([
    provider.createReadReplica(),
    provider.createWriteConnection(),
  ]);

  // --- Database & Repositories ---
  // Split repositories by access pattern to minimize write contention on read paths.
  const readRepos = buildReadRepositories(readProvider);
  const writeRepos = buildWriteRepositories(writeProvider);
  const mainRepos = buildMainRepositories(provider);
  // Mobile credentials and push subscriptions (ADR-0116). The device repo is
  // control-plane because it authenticates before a tenant context exists;
  // the push repo is tenant-scoped and RLS-protected on PostgreSQL.
  const mobileDeviceRepo = new MobileDeviceRepository(provider);
  const pushSubscriptionRepo = new PushSubscriptionRepository(provider);

  const repos: BuiltRepositories = {
    provider,
    ...readRepos,
    ...writeRepos,
    ...mainRepos,
    mobileDeviceRepo,
    pushSubscriptionRepo,
  };

  // --- Credential Vault (ADR-0085) ---
  // Per-tenant encrypted provider credentials. Fail-closed when
  // VAULT_ENCRYPTION_KEY is unset: writes refuse, reads return null.
  const tenantCredentialRepo = new TenantCredentialRepository(repos.provider);
  const credentialVault = new CredentialVaultService(
    config.VAULT_ENCRYPTION_KEY,
    tenantCredentialRepo,
  );

  // --- Auth Provider ---
  // Selected via AUTH_PROVIDER (env/db/auth0) — see ADR-0032.
  const authProvider = buildAuthProvider(config, repos.apiKeyRepo, repos.mobileDeviceRepo);

  // Interactive SSO login flow (OIDC PKCE, ADR-0062). Undefined unless auth0
  // mode is fully configured with client credentials — the /oidc endpoints
  // are not mounted then (fail-closed).
  const oidcDeps = buildOidcDeps(config);
  const sessionJwt = buildSessionJwt(config);

  // Self-serve signup (POST /api/v1/auth/register): only in managed
  // (multi-tenant) identity mode, where tenants and API keys are real
  // rows. The community edition has no tenant concept and no route.
  const keyManager = authProvider.asKeyManager();
  const tenantProvisioner = new TenantProvisioningService(
    repos.subscriptionRepo,
    repos.teamSeatsRepo,
    keyManager,
  );
  const provisioningService =
    isMultiTenantAuth(config) && keyManager ? tenantProvisioner : undefined;

  // OIDC sign-in → tenant. Needs no API key manager: SSO users authenticate
  // with the session cookie, not a key.
  const identityResolver = new IdentityTenantResolver(
    repos.teamSeatsRepo,
    tenantProvisioner,
    config.OIDC_AUTO_PROVISION_TENANTS,
  );

  // The workspace owner's address: the admin seat that signed up with an
  // email, else any seat with one. Billing, alerts and the digest share it.
  const ownerEmailOf = async (tenantId: string): Promise<string | undefined> => {
    const seats = await repos.teamSeatsRepo.findByTenantId(tenantId);
    const byEmail = (seat: { userId: string }): boolean => seat.userId.includes('@');
    const owner =
      seats.find((seat) => byEmail(seat) && seat.role === 'admin') ?? seats.find(byEmail);
    return owner?.userId;
  };
  const mailer = createMailer(config);
  // Billing state changes are invisible to the customer unless someone tells
  // them: a past_due row is a silent loss of paid capacity (ADR-0053).
  const lifecycleMailer = new LifecycleMailer({
    mailer,
    ownerEmail: ownerEmailOf,
  });
  const billingService = new BillingService(
    config,
    repos.subscriptionRepo,
    repos.webhookEventsRepo,
    repos.customPriceRepo,
    lifecycleMailer,
  );
  const usageService = new UsageMeterService(repos.usageRepo, repos.subscriptionRepo, {
    // Auto-provision a free plan on first request for managed (Cloud) setups:
    // DATABASE_URL implies a hosted multi-tenant deployment, AUTH_PROVIDER
    // db/auth0 implies managed identity. Self-hosted community stays strict.
    autoProvisionTenants:
      config.AUTO_PROVISION_TENANTS || !!config.DATABASE_URL || config.AUTH_PROVIDER !== 'env',
    // Operator plan overrides (ADR-0057) win over subscription-derived plans.
    planOverrideProvider: (tenantId: string): Promise<SubscriptionPlan | null> =>
      repos.adminRepo.getAdminFlag(tenantId).then((flag) => flag?.planOverride ?? null),
    // `domains_tracked` is the live size of the portfolio + watchlist (ADR-0121).
    trackedCounter: async (tenantId: string): Promise<number> => {
      const row = await repos.provider.queryOne<{ n: number | string }>(
        `SELECT (SELECT COUNT(*) FROM portfolio_entries WHERE tenant_id = ?) +
                (SELECT COUNT(*) FROM watchlist_entries WHERE tenant_id = ?) AS n`,
        [tenantId, tenantId],
      );
      return Number(row?.n ?? 0);
    },
  });

  // Platform admin read model + tenant lifecycle (ADR-0057): cross-tenant
  // subscriptions, API key counts, metered usage and operator
  // suspend/unsuspend/plan-override for the operator panel (Cloud).
  const eventRepo = new EventRepository(repos.provider);
  const adminService = new AdminService(
    repos.adminRepo,
    repos.usageRepo,
    repos.customPriceRepo,
    eventRepo,
  );
  // Same plan-override source as UsageMeterService above: an operator grant
  // must raise seat limits exactly like usage limits (ADR-0057).
  const teamService = new TeamService(repos.teamSeatsRepo, repos.subscriptionRepo, {
    invitations: { repo: repos.teamInvitationsRepo, mailer, appUrl: config.PUBLIC_APP_URL },
    planOverrideProvider: (tenantId: string): Promise<SubscriptionPlan | null> =>
      repos.adminRepo.getAdminFlag(tenantId).then((flag) => flag?.planOverride ?? null),
  });

  // Entry-point usage guard shared by the job queue chokepoint, the sync
  // pipeline path, and the portfolio/watchlist add flows (ADR-0038).
  // The admin repo wires the suspended-tenant gate for those chokepoints
  // (ADR-0057); community installs pass none and stay unaffected.
  // Fail-closed in Cloud mode: managed identity implies billing, so
  // enforcement is on even when the operator forgets the env var.
  const usageEnforcer = new PipelineUsageEnforcer(
    usageService,
    isUsageEnforcementActive(config),
    repos.adminRepo,
  );
  // The scheduled jobs watch the plan allowance only (ADR-0122): a
  // downgraded workspace keeps its rows but not the monitoring of all of them.
  if (isUsageEnforcementActive(config)) {
    repos.portfolioRepo.setMonitoredLimit(async () => {
      const usage = await usageService.getUsageForPeriod(
        resolveTenantId(),
        'domains_tracked',
        UsageMeterService.periodStart(new Date().toISOString()),
      );
      return usage.limitValue ?? undefined;
    });
  }

  // The per-tenant services are built here so that the routes, the worker
  // and the scheduler all share the same instances (and the same tables).
  // Web push is opt-in by configuration: both VAPID keys must be present.
  // Without them the push channel is absent, not a broken subscription API.
  const pushNotifier =
    config.VAPID_PUBLIC_KEY && config.VAPID_PRIVATE_KEY
      ? new WebPushNotifier(repos.pushSubscriptionRepo, {
          publicKey: config.VAPID_PUBLIC_KEY,
          privateKey: config.VAPID_PRIVATE_KEY,
          subject: config.VAPID_SUBJECT,
        })
      : undefined;

  const tenantNotificationService = new TenantNotificationService({
    repo: repos.tenantNotificationSettingsRepo,
    secretBox: config.VAULT_ENCRYPTION_KEY
      ? createSecretBox(config.VAULT_ENCRYPTION_KEY)
      : undefined,
    mailer,
    telegramBotToken: config.NOTIFIER_TELEGRAM_BOT_TOKEN,
    pushNotifier,
    ownerEmail: ownerEmailOf,
    publicUrl: config.PUBLIC_APP_URL,
  });

  // Email verification of the self-serve signup (ADR-0107): no API key is
  // issued before the owner of the mailbox proves the address.
  const verificationService = new EmailVerificationService({
    verifications: repos.signupVerificationRepo,
    seats: repos.teamSeatsRepo,
    keyManager,
    mailer,
    appUrl: config.PUBLIC_APP_URL,
    signupTtlHours: config.SIGNUP_VERIFICATION_TTL_HOURS,
  });

  // Passwordless browser sign-in: the same session JWT as SSO, but the
  // identity is proven by a link sent to a verified seat's mailbox.
  const magicLinkService = config.MAGIC_LINK_ENABLED
    ? new MagicLinkService({
        tokens: repos.magicLinkTokenRepo,
        seats: repos.teamSeatsRepo,
        resolver: identityResolver,
        mailer,
        appUrl: config.PUBLIC_APP_URL ?? '',
        ttlMinutes: config.MAGIC_LINK_TTL_MINUTES,
        mintSession: async (claims: MagicLinkSessionClaims): Promise<string> =>
          sessionJwt.mint(claims),
      })
    : undefined;

  // Single write provider (ADR-0080): orchestrator busy-timeout policy and
  // run-service persistence share writeProvider. The legacy bulkWriteProvider
  // field is retained as a deprecated alias below.
  const bulkWriteProvider = writeProvider;

  // --- Redis (distributed rate limiting, caching, locking) ---
  // When REDIS_URL is configured, create a shared Redis client and pass it
  // to the provider factory so rate limiters and locks are coordinated
  // across all processes (api, worker, scheduler). Without Redis, all
  // services fall back to in-memory implementations (community edition).
  // See ADR-0033 for the architecture decision.
  //
  // In cloud mode (DATABASE_URL set or AUTH_PROVIDER !== 'env'), Redis is
  // required: in-memory fallbacks are per-process and cannot coordinate
  // across api/worker/scheduler containers, leading to split-brain rate
  // limiting and circuit breaker state. Enforced via REDIS_REQUIRED.
  const isCloudMode = !!config.DATABASE_URL || config.AUTH_PROVIDER !== 'env';
  const redisExplicitlySet = config.REDIS_REQUIRED !== undefined;
  const redisRequired = redisExplicitlySet ? config.REDIS_REQUIRED : isCloudMode;
  let redisClient: RedisClient | undefined;
  if (config.REDIS_URL) {
    redisClient = getRedisClient({
      url: config.REDIS_URL,
      tlsEnabled: config.REDIS_TLS_ENABLED,
      keyPrefix: config.REDIS_KEY_PREFIX,
      maxRetries: config.REDIS_MAX_RETRIES,
      retryBaseMs: config.REDIS_RETRY_BASE_MS,
    });
  } else if (redisRequired) {
    logger.fatal(
      'REDIS_URL is required in cloud mode (DATABASE_URL set or AUTH_PROVIDER !== env). ' +
        'Set REDIS_URL in your environment or configure REDIS_REQUIRED=false for single-process deployments.',
    );
    throw new Error('Redis is required in cloud mode');
  } else if (isCloudMode && redisExplicitlySet && !config.REDIS_REQUIRED) {
    // Cloud mode with explicit REDIS_REQUIRED=false — warn about split-brain risk
    logger.warn(
      'Running in cloud mode (DATABASE_URL or AUTH_PROVIDER) with REDIS_REQUIRED=false. ' +
        'Distributed rate limiting, circuit breakers, and advisory locks are DISABLED. ' +
        'This causes split-brain across api/worker/scheduler processes. ' +
        'Only use for single-process deployments (testing/staging).',
    );
  }

  // --- Rate Limiters ---
  const {
    rdap: rdapRateLimiter,
    uspto: usptoRateLimiter,
    euipo: euipoRateLimiter,
    dns: dnsRateLimiter,
    rdapConsensus: rdapConsensusRateLimiter,
  } = buildRateLimiters(config, redisClient);

  // --- Metrics (created before the providers so RDAP telemetry
  //     can feed its histograms; all other consumers read it later) ---
  const metrics = new MetricsCollector();

  // SLO latency telemetry (ADR-0064): per-server RDAP request times land in Prometheus histograms.
  const rdapRequestTelemetry: RdapRequestTelemetry = (t: RdapRequestSample): void => {
    metrics.recordHistogram('dominus_rdap_request_duration_ms', t.durationMs, {
      server: t.server,
      outcome: t.outcome,
    });
  };

  // --- Providers ---
  const { cached: cachedKeywordProvider } = buildKeywordProvider(config, repos.providerCacheRepo);
  const { cached: cachedCompsProvider } = buildCompsProvider(config, repos.providerCacheRepo);
  const {
    raw: rawRdapProvider,
    cached: cachedRdapProvider,
    fresh: freshRdapProvider,
    ianaBootstrap,
  } = buildRdapProviders(
    config,
    rdapRateLimiter,
    repos.providerCacheRepo,
    redisClient,
    rdapRequestTelemetry,
  );
  // Shared per-endpoint DNS circuit breaker registry (ADR-0059): primary,
  // secondary, and tertiary consensus providers all consult the same
  // circuits, so a failing endpoint is skipped for every leg that uses it.
  const dnsBreakers = buildDnsBreakers(config, redisClient);

  // Load persisted DNS breaker state to avoid query storms on known-bad endpoints (ADR-0059)
  if (dnsBreakers instanceof DnsBreakerRegistry) {
    await dnsBreakers.loadState(repos.providerCacheRepo);
  }

  const dnsMonitor = new DnsMonitor();

  const dnsProvider = await buildDnsProvider(
    config,
    repos.providerCacheRepo,
    dnsRateLimiter,
    dnsBreakers,
    {
      recordUnboundResolution: (stats) => {
        metrics.recordUnboundResolution(stats);
        const errType =
          stats.dnssec === 'bogus'
            ? 'dnssec_bogus'
            : stats.status === 'unknown'
              ? 'unknown_status'
              : undefined;
        dnsMonitor.recordProbe({
          durationMs: stats.durationMs,
          success: stats.status !== 'unknown' && stats.dnssec !== 'bogus',
          ...(errType !== undefined ? { errorType: errType } : {}),
        });
      },
      recordUnboundHostDnssecChange: (host, validating) =>
        metrics.recordUnboundHostDnssecChange(host, validating),
      recordUnboundHealthyHosts: (count) => metrics.recordUnboundHealthyHosts(count),
      recordFallbackActive: (active) => metrics.recordDnsFallbackActive(active),
      recordDnsFallbackActive: (active, reason) => {
        metrics.recordDnsFallbackActive(active);
        getLogger().info({ active, reason }, 'DNS fallback mode changed (composition-root)');
      },
    },
  );
  // Log explicit readiness confirmation for observability
  if (config.DNS_UNBOUND_ENABLED && config.DNS_UNBOUND_STRICT) {
    getLogger().info(
      { hosts: config.DNS_UNBOUND_HOSTS },
      'Unbound resolver ready — accepting traffic',
    );
  }
  // Periodic DNSSEC revalidation for UnboundResolver is now started inside buildDnsProvider
  // with the configured interval (DNS_UNBOUND_REVALIDATION_INTERVAL_MS).
  // The metrics callbacks are wired above.
  const { withRetry: whoisProvider, rescue: whoisRescueProvider } = buildWhoisProviders(
    config,
    redisClient,
  );

  // --- Wayback Machine (expiry data enrichment) ---
  const waybackProvider = buildWaybackProvider(config, repos.providerCacheRepo);

  // DNS breaker circuits feed the process-lifetime metrics: every transition
  // (open/half-open/closed) is reflected in the dominus_dns_breaker_* series.
  // Also persist state on change (ADR-0059).
  if (dnsBreakers instanceof DnsBreakerRegistry) {
    dnsBreakers.onChange = async (stats): Promise<void> => {
      metrics.recordDnsBreakers(stats);
      await dnsBreakers.saveState(repos.providerCacheRepo).catch(() => {});
    };
  }

  // RDAP bootstrap health feeds the process-lifetime metrics (ADR-0058).
  ianaBootstrap.subscribeStatus((status) => {
    metrics.recordRdapBootstrap({
      ok: status.ok,
      consecutiveFailures: status.consecutiveFailures,
      lastSuccessAtMs: status.lastSuccessAt !== null ? Date.parse(status.lastSuccessAt) : null,
      nextRetryAtMs: status.nextRetryAt,
    });
  });

  // --- Trademark Gate ---
  const { usptoTmProvider, euipoTmProvider, trademarkGate, usptoWafStats } =
    buildTrademarkProviderStack(
      config,
      repos.providerCacheRepo,
      usptoRateLimiter,
      euipoRateLimiter,
      redisClient,
      metrics,
    );

  // --- Scoring ---
  // One source of dated euro rates for comparables and renewals (ADR-0123).
  const fxProvider = new EcbFxRateProvider();
  const { currentWeights, engine } = buildScoringEngine(
    cachedKeywordProvider,
    cachedCompsProvider,
    config,
    metrics,
    fxProvider,
  );

  // The onboarding sample must never call a rate-limited third-party API:
  // three sample domains would otherwise wait 30+ seconds behind the
  // RetailStats queue. A local-only engine keeps the wizard instant.
  const { engine: sampleEngine } = buildScoringEngine(
    new ManualKeywordProvider(),
    new ManualCompsProvider(),
    config,
  );

  // --- File watcher for SCORING_WEIGHTS_OVERRIDE hot-reload ---
  // When the operator updates weights via `dominus backtest suggest-weights --apply`,
  // the file is rewritten. We watch for changes and hot-reload the engine without
  // requiring a process restart (critical for worker/scheduler/API running in
  // separate containers in cloud mode).
  if (config.SCORING_WEIGHTS_OVERRIDE !== undefined) {
    const weightsPath = config.SCORING_WEIGHTS_OVERRIDE;
    try {
      const { watchFile } = await import('node:fs');
      const { reloadWeights } = await import('../scoring/weights-loader.js');
      watchFile(weightsPath, { persistent: true, interval: 5000 }, () => {
        try {
          const newWeights = reloadWeights(weightsPath);
          engine.updateWeights(newWeights);
          logger.info({ path: weightsPath }, 'Scoring weights hot-reloaded from file');
        } catch (err) {
          logger.error({ err, path: weightsPath }, 'Failed to hot-reload scoring weights');
        }
      });
      logger.info({ path: weightsPath }, 'Watching scoring weights override file for hot-reload');
    } catch (err) {
      logger.warn(
        { err, path: weightsPath },
        'Could not set up file watcher for weights override (platform limitation)',
      );
    }
  }

  // --- Anonymous Scoring Service ---
  // The public namespace draws trademark-gate budget from its own dedicated
  // allowance (ADR-0056): an anonymous valuation spike can never starve
  // pipeline runs of USPTO/EUIPO capacity. Denials fail open to an
  // 'unverified' verdict, and every grant/denial feeds gate telemetry.
  const anonBudgetGate = buildAnonBudgetGate(config, redisClient);
  const anonScoringService = new AnonScoringService(
    engine,
    trademarkGate,
    config.PUBLIC_CACHE_TTL_MS,
    500,
    repos.publicScoreRepo,
    anonBudgetGate,
    (granted: boolean): void => metrics.recordAnonTrademarkBudget(granted),
  );

  // --- Health ---
  const healthCheck = new ProviderHealthCheck(
    usptoTmProvider,
    euipoTmProvider,
    rawRdapProvider,
    whoisProvider,
    cachedKeywordProvider,
    {
      dnsProvider,
      compsProvider: cachedCompsProvider,
      ...(waybackProvider !== undefined ? { waybackProvider } : {}),
      usptoWafStats,
    },
  );

  // Periodic USPTO WAF stats recording for Prometheus alerting
  // (ADR-0065: USPTO WAF block rate should be observable for SLO alerting).
  void setInterval(() => {
    metrics.recordUsptoWafStats(usptoWafStats());
  }, 30_000).unref();

  // --- Metrics & Pipeline ---
  // When Redis is available, use CompositeLockProvider with Redis primary
  // and database-based advisory lock as fallback. This handles the case
  // where Redis goes down mid-operation — the lock falls back to the DB
  // with a clear warning instead of failing all pipeline acquisitions.
  // Without Redis, uses only the database-based advisory lock.
  const lockProvider: LockProvider | undefined = redisClient
    ? new CompositeLockProvider(
        [
          { name: 'RedisLock', provider: new RedisLock(redisClient) },
          { name: 'DatabaseLock', provider },
        ],
        redisClient,
        {
          onFallback: (from, to): void => {
            logger.warn({ from, to }, 'Distributed lock fallback — split-brain risk!');
            metrics.recordLockFallback(from, to);
          },
        },
      )
    : undefined;

  // DNS: Unbound is the single source of truth (ADR-0072).
  // When DNS_UNBOUND_ENABLED=true (default), UnboundResolver provides full DNSSEC
  // validation, DoT/DoH upstream, and anycast-free resolution without the
  // complexity of multi-leg consensus.
  if (config.DNS_UNBOUND_ENABLED) {
    getLogger().info('DNS: Unbound resolver active (ADR-0072)');
  }

  // 2-of-2 RDAP consensus (ADR-0050): a dedicated second RDAP provider on the
  // independent RDAP_CONSENSUS_ENDPOINT re-confirms every Available verdict
  // from the primary leg. Fail-closed — the gate downgrades any candidate the
  // second leg cannot independently confirm. Default on (ADR-0058): the
  // second leg is rdap.org and the primary draws its authoritative per-TLD
  // servers from IANA, so the two legs stay independent. The second leg
  // draws from its own rdapConsensus rate-limit budget (ADR-0044 pattern).
  let rdapConsensusConfig = await createRdapConsensusConfig(
    config,
    rdapConsensusRateLimiter,
    redisClient,
    // ADR-0058 origin-overlap guard: authoritative per-TLD origins for the
    // second leg's disjointness check. rdap.org is deliberately excluded —
    // it doubles as the default second leg, mirroring the static
    // disjointness semantics of rdap-consensus-validator.ts.
    // Defensive: on any resolver error, return empty array (no known
    // authoritative origins = no overlap possible) instead of throwing,
    // which would trigger fail-closed downgrade (ADR-0060).
    async (tld: string): Promise<string[]> => {
      try {
        const servers = await ianaBootstrap.getServers(tld);
        return servers
          .map((server) => server.baseUrl)
          .filter((url) => rdapUrlOrigin(url) !== rdapUrlOrigin(RDAP_ORG_UNIVERSAL.baseUrl));
      } catch (err) {
        getLogger().warn(
          { err, tld },
          'RDAP: authoritative origins resolver failed — treating as no overlap (fail-open for guard)',
        );
        return [];
      }
    },
  );
  if (rdapConsensusConfig !== undefined) {
    // Startup probe of the consensus second leg (ADR-0077): with the
    // fail-closed 2-of-2 gate a dead endpoint downgrades every unconfirmable
    // Available verdict, so surface egress problems at boot. Fail-open is the
    // default in cloud mode (RDAP_CONSENSUS_PROBE_FAIL_OPEN defaults to true
    // when DATABASE_URL or AUTH_PROVIDER !== 'env') to survive transient
    // rdap.org outages without manual intervention.
    const probeResult: RdapConsensusProbeResult = await probeRdapConsensusEndpoint(
      config,
      rdapConsensusConfig,
    );
    if (!probeResult.success) {
      // In cloud mode with fail-open default, this path should not be reached
      // because probe returns success=true with wasFailOpen=true.
      // This only triggers if failOpen=false explicitly set.
      logger.fatal(
        'RDAP consensus second provider probe failed at startup after ' +
          probeResult.attempts +
          ' attempts. ' +
          'Set RDAP_CONSENSUS_ENABLED=false or fix consensus endpoint egress.',
      );
      process.exit(1);
    }
    if (probeResult.wasFailOpen) {
      // Fail-open: consensus gate disabled for this run
      logger.warn(
        { probedTlds: probeResult.probedTlds, attempts: probeResult.attempts },
        'RDAP: consensus gate DISABLED for this run due to fail-open. ' +
          'Available verdicts will not be independently verified by the second RDAP provider.',
      );
      metrics.recordRdapConsensusProbe?.({
        success: false,
        failOpen: true,
        probedTlds: probeResult.probedTlds,
      });
      rdapConsensusConfig = undefined;
    } else {
      metrics.recordRdapConsensusProbe?.({
        success: true,
        failOpen: false,
        probedTlds: probeResult.probedTlds,
      });
    }
  }

  const orchestrator = new PipelineOrchestrator(
    new CandidateGenerationStage(config.DEFAULT_KEYWORD_TLD),
    new DnsPreFilterStage(
      dnsProvider,
      config.DNS_BULK_CONCURRENCY,
      [], // No sources skipped — closeout CSV candidates now go through DNS with forceRecheck
      config.DNSSEC_MODE,
      dnsMonitor,
    ),
    new RdapConfirmationStage(
      cachedRdapProvider,
      whoisProvider,
      config.RDAP_BATCH_CONCURRENCY,
      config.WHOIS_PER_QUERY_TIMEOUT_MS,
      config.RDAP_WHOIS_BUDGET_MS,
      freshRdapProvider,
      rdapConsensusConfig,
      whoisRescueProvider,
      // Cloud never reports "available" on a single source. A fail-open
      // consensus probe keeps the service up, but the verdict is downgraded
      // to Unknown (ADR-0112).
      isCloudMode,
    ),
    new ScoringStage(engine, config.SCORING_BATCH_CONCURRENCY, waybackProvider),
    new TrademarkGateStage(trademarkGate, config.TRADEMARK_BATCH_CONCURRENCY),
    config.PIPELINE_TIMEOUT_MS,
    metrics,
    // db (8th param): used as fallback lock when lockProvider is undefined (no Redis).
    // provider implements tryLock/renewLock/unlock via pipeline_locks table.
    provider,
    // lockProvider (9th param): Redis-backed distributed lock when configured
    lockProvider,
    // checkpointStore (10th param): optional durable run checkpoints
    config.PIPELINE_CHECKPOINTS_ENABLED ? new DbCheckpointStore(provider) : undefined,
    // stageBudget (11th param): candidate-scaled per-stage execution budget (ADR-0037)
    {
      baseMs: config.STAGE_TIMEOUT_BASE_MS,
      perCandidateMs: config.STAGE_TIMEOUT_PER_CANDIDATE_MS,
      capMs: config.STAGE_TIMEOUT_CAP_MS,
      graceMs: config.STAGE_TIMEOUT_GRACE_MS,
    },
    // stageBusyTimeouts (12th param): stage-specific SQLite busy timeout overrides
    // These are applied via writeProvider.setBusyTimeout() for bulk write stages.
    {
      DnsPreFilter: config.DNS_STAGE_BUSY_TIMEOUT_MS ?? 60_000,
      RdapConfirmation: config.RDAP_STAGE_BUSY_TIMEOUT_MS ?? 60_000,
    },
    // writeProvider (13th param): write-optimized provider for bulk-write stages
    // (DnsPreFilter, RdapConfirmation) to isolate write contention from API reads.
    writeProvider,
    // checkpointBatchSize (14th param): intra-stage checkpoint batch size (0 = disabled)
    config.PIPELINE_CHECKPOINT_BATCH_SIZE,
    // lockTtlMs (15th param): pipeline advisory lock TTL
    config.PIPELINE_LOCK_TTL_MS,
    // lockHeartbeatMs (16th param): pipeline lock heartbeat interval
    config.PIPELINE_LOCK_HEARTBEAT_MS,
  );

  const progressService = new PipelineProgressService();

  // Evict expired entries from in-memory caches before each pipeline run.
  // TTL-based expiry handles freshness; prune avoids the nuclear clearCache().
  orchestrator.setOnRunStart(() => {
    dnsProvider.pruneCache();
    // Clear the RDAP intra-run cache (60s TTL) so a fresh run cannot reuse a
    // verdict resolved by a previous run a moment before.
    (rawRdapProvider as { clearCache?: () => void }).clearCache?.();
    (
      cachedKeywordProvider as unknown as {
        clearCache: () => void;
        pruneCache: () => void;
      }
    ).pruneCache();
    (
      cachedCompsProvider as unknown as {
        clearCache: () => void;
        pruneCache: () => void;
      }
    ).pruneCache();
    usptoTmProvider.pruneCache();
    euipoTmProvider.pruneCache();
  });

  // --- Listing / Sales Pipeline (needed before runService for auto-list hook) ---
  const listingProvider = createListingProvider(config.LISTING_PROVIDER as ListingProviderType, {
    listingRepo: repos.listingRepo,
  });
  const listingManager = new ListingManager(
    listingProvider,
    repos.listingRepo,
    engine,
    trademarkGate,
    repos.tenantListingSettingsRepo,
    repos.outcomeRepo,
    repos.portfolioRepo,
    fxProvider,
  );
  const autoListingRepo = new AutoListingRepository(repos.provider);
  const autoListingService = new AutoListingService(
    listingManager,
    autoListingRepo,
    repos.tenantListingSettingsRepo,
  );

  // --- Post-acquisition automation pipeline (ADR-0083) ---
  // Kill switch + dry-run come from config (operator brake); the tenant's
  // own opt-in lives in tenant_automation_settings and is resolved per
  // run by the service. Steps without a registered executor are skipped
  // by the orchestrator, so milestones can add executors (dns, parking)
  // without touching this wiring.
  const postAcquisitionService = new PostAcquisitionService(
    repos.postAcquisitionRepo,
    repos.automationAuditRepo,
    [new ListingStepExecutor(autoListingService)],
    {
      enabled: config.AUTOMATION_ENABLED,
      dryRun: config.AUTOMATION_DRY_RUN,
      settingsRepo: repos.tenantAutomationSettingsRepo,
    },
  );

  // --- M2: for-sale site + indexing (ADR-0083) ---
  const siteService = new SiteService(repos.domainSiteRepo, {
    engine,
    ...(config.AUTOMATION_CONTACT_EMAIL !== undefined
      ? { contact: config.AUTOMATION_CONTACT_EMAIL }
      : {}),
  });
  const indexingService = new IndexingService({
    ...(config.INDEXNOW_KEY !== undefined ? { indexNowKey: config.INDEXNOW_KEY } : {}),
  });
  postAcquisitionService.registerExecutor(new SiteStepExecutor(siteService));
  postAcquisitionService.registerExecutor(
    new IndexingStepExecutor(indexingService, {
      ...(config.PUBLIC_APP_URL !== undefined ? { publicAppUrl: config.PUBLIC_APP_URL } : {}),
    }),
  );

  // --- M3: DNS delegation step (ADR-0083) ---
  // Fail-closed write gate: the provider is the write leg, the public
  // delegation reader the independent corroboration leg, the parking
  // target comes from configuration. Nothing is delegated before the
  // operator configures both provider and target.
  const dnsWriteProvider =
    config.DNS_WRITE_PROVIDER === 'cloudflare'
      ? new CloudflareDnsWriteProvider(resolveCloudflareApiToken(config) ?? '')
      : new ManualDnsWriteProvider();
  const dnsWriteGate = new DnsWriteGate({
    writeProvider: dnsWriteProvider,
    reader: new NodeDelegationReader(),
    ...(config.AUTOMATION_DNS_RECORD_VALUE !== undefined
      ? {
          target: {
            type: config.AUTOMATION_DNS_RECORD_TYPE,
            value: config.AUTOMATION_DNS_RECORD_VALUE,
            recordName: config.AUTOMATION_DNS_RECORD_NAME,
          },
        }
      : {}),
  });
  postAcquisitionService.registerExecutor(new DnsStepExecutor(dnsWriteGate));

  // --- M3: parking / monetization step (ADR-0083) ---
  // Revenue ingestion is a read: the CSV provider reads an operator
  // export (zero paid API dependencies); provider API adapters land only
  // with verified access (ADR-0082). No provider = the step skips.
  const monetizationProvider =
    config.MONETIZATION_PROVIDER === 'csv'
      ? new CsvMonetizationProvider(config.MONETIZATION_REVENUE_PATH)
      : undefined;
  const revenueIngestion = new RevenueIngestionService({
    provider: monetizationProvider,
    repo: repos.monetizationRevenueRepo,
  });
  postAcquisitionService.registerExecutor(new ParkingStepExecutor(revenueIngestion));

  // --- M5: sustainability signal into the drop engine ---
  // The carry-cost verdict can only ever refine a Keep into a Reprice —
  // it never drops a domain on its own (the drop keeps its human gate).
  // The signal is attached below, once the PortfolioManager exists.
  const sustainabilityService = new PortfolioSustainabilityService({
    portfolioRepo: repos.portfolioRepo,
    revenueRepo: repos.monetizationRevenueRepo,
    fx: fxProvider,
  });

  const jobQueueService = createJobQueueService(provider, {
    usageEnforcer,
    maxQueueDepth: config.JOB_QUEUE_MAX_DEPTH,
    maxQueueDepthPerTenant: config.JOB_QUEUE_MAX_DEPTH_PER_TENANT,
  });

  const autoListEnqueuer: AutoListEnqueuer = {
    async enqueue(domain: string, source: string, scoreJson?: string | null): Promise<string> {
      const domains = [{ domain, scoreJson: scoreJson ?? null }];
      return jobQueueService.enqueueAutoList(domains, 'purchase', source);
    },
  };

  // Entry point used by purchase/auction completion: async job when the
  // worker is enabled, inline run otherwise (community edition may run
  // with WORKER_ENABLED=false).
  const postAcquisitionTrigger: PostAcquisitionTrigger = {
    async trigger(
      domain: string,
      source: 'purchase' | 'acquisition' | 'manual' | 'pipeline_run',
      pipelineRunId?: string | null,
    ): Promise<string> {
      if (config.WORKER_ENABLED) {
        return jobQueueService.enqueuePostAcquisition(domain, source, pipelineRunId ?? null);
      }
      await postAcquisitionService.run(domain, source, {
        ...(pipelineRunId != null ? { pipelineRunId } : {}),
      });
      return 'inline';
    },
  };

  const runService = new PipelineRunService(
    repos.provider,
    orchestrator,
    repos.candidateRepo,
    repos.scoringRepo,
    repos.pipelineRunsRepo,
    undefined,
    undefined,
    repos.metricsRepo,
    progressService,
    jobQueueService,
    config.WORKER_ENABLED,
    bulkWriteProvider,
    usageEnforcer,
    config.PIPELINE_LOCK_TTL_MS,
    config.PIPELINE_LOCK_HEARTBEAT_MS,
  );
  runService.setOnRunComplete(async (result, options) => {
    if (!options?.autoList) return;
    const recommended = result.recommended;
    if (recommended.length === 0) return;

    const domains = recommended.map((c) => ({
      domain: c.domain,
      score: c.scoreResult,
    }));

    const { listed, skipped } = await autoListingService.autoListBatch(
      domains,
      'pipeline_run',
      result.runRowId,
      undefined,
      options?.signal,
    );

    logger.info(
      { runId: result.runRowId, listed: listed.length, skipped: skipped.length },
      'PipelineRunService: auto-list post-run complete',
    );
  });

  // --- Portfolio ---
  const portfolioManager = new PortfolioManager(
    repos.portfolioRepo,
    config.DROP_SCORE_THRESHOLD,
    config.DROP_RENEWAL_HORIZON_DAYS,
    {
      method: config.DROP_METHOD,
      npvDiscountRate: config.DROP_NPV_DISCOUNT_RATE,
      npvHorizonYears: config.DROP_NPV_HORIZON_YEARS,
    },
    usageEnforcer,
  );
  portfolioManager.setFxProvider(fxProvider);

  // The monthly digest reports realised savings only. It is the recurring
  // touchpoint that turns a one-off import into a renewal habit (ADR-0120).
  const renewalSavingsService = new RenewalSavingsService(repos.outcomeRepo, repos.portfolioRepo);
  const renewalDigestService = new RenewalDigestService({
    portfolioManager,
    savings: renewalSavingsService,
    mailer,
    events: new EventRepository(repos.provider),
    recipient: (tenantId: string): ReturnType<TenantNotificationService['emailRecipient']> =>
      tenantNotificationService.emailRecipient(tenantId, 'digest'),
    appUrl: config.PUBLIC_APP_URL,
    sender: config.LEGAL_ENTITY_NAME,
  });

  portfolioManager.setRescoreService(
    new PortfolioRescoreService(
      engine,
      trademarkGate,
      repos.candidateRepo,
      repos.scoringRepo,
      config.RESCORE_BATCH_CONCURRENCY,
      undefined,
      fxProvider,
    ),
  );
  // Carry-cost signal (M5): refine Keep verdicts into Reprice when the ad
  // revenue of a domain does not cover its renewal. Never auto-drops.
  portfolioManager.setCarryCostSignal(sustainabilityService);

  // The notifier chain is tenant-scoped ONLY in a multi-tenant deployment:
  // in the community edition the operator IS the customer, and their
  // webhook and Telegram chat are the channels of their domains. In the
  // Cloud the alerts of a customer go to that customer, and the operator's
  // channels stay silent (ADR-0107).
  const notifiers = buildNotifiers(
    config,
    isMultiTenantAuth(config) ? tenantNotificationService : undefined,
    pushNotifier,
  );
  const alertEngine = new RenewalAlertEngine(
    repos.portfolioRepo,
    repos.alertRepo,
    config,
    notifiers,
  );

  // DropExecutor was previously orphaned: verdicts said "drop" but nothing
  // ever executed them. It is now wired, but stays behind two gates — the
  // scheduler job is registered only with DROP_EXECUTION_ENABLED=true and
  // execution is dry-run while DROP_EXECUTION_DRY_RUN=true. The CLI can be
  // used deliberately with `dominus portfolio execute-drops --apply`.
  const dropExecutor = new DropExecutor(
    repos.portfolioRepo,
    repos.outcomeRepo,
    notifiers,
    {
      dryRun: config.DROP_EXECUTION_DRY_RUN,
      hardDelete: config.DROP_EXECUTION_HARD_DELETE,
      cooldownDays: config.DROP_EXECUTION_COOLDOWN_DAYS,
    },
    fxProvider,
  );
  const accuracyAnalyzer = new PredictionAccuracyAnalyzer(repos.provider, repos.outcomeRepo);
  const reportService = new PortfolioReportService(
    repos.portfolioRepo,
    repos.outcomeRepo,
    config.DROP_SCORE_THRESHOLD,
    config.RENEWAL_WARNING_DAYS,
    fxProvider,
  );

  // --- Watchlist ---
  const watchlistService = new WatchlistService(
    repos.watchlistRepo,
    dnsProvider,
    rawRdapProvider,
    notifiers,
    config,
    usageEnforcer,
  );

  // --- Portfolio RDAP Healthcheck --- (verifies renewal dates against live RDAP/WHOIS)
  const portfolioHealthcheckService = new PortfolioRdapService(
    cachedRdapProvider,
    whoisProvider,
    repos.portfolioRepo,
  );

  // --- Auto-Tuner ---
  let autoTuner: AutoWeightTuner | undefined;
  if (config.AUTO_TUNE_ENABLED) {
    const backtestSignalsRepo = new BacktestSignalsRepository(repos.provider);
    const backtestEngine = new BacktestEngine(
      repos.provider,
      repos.outcomeRepo,
      backtestSignalsRepo,
    );
    const weightSuggester = new WeightSuggester(
      repos.provider,
      backtestSignalsRepo,
      repos.scoringRepo,
      currentWeights,
    );
    const weightSnapshotRepo = new WeightSnapshotRepository(repos.provider);
    autoTuner = new AutoWeightTuner(
      backtestEngine,
      weightSuggester,
      weightSnapshotRepo,
      currentWeights,
      {
        enabled: config.AUTO_TUNE_ENABLED,
        minSampleSize: config.AUTO_TUNE_MIN_SAMPLE,
        maxDeltaPerSignal: config.AUTO_TUNE_MAX_DELTA,
        maxTotalDriftFromDefaults: config.AUTO_TUNE_MAX_DRIFT,
        dryRun: config.AUTO_TUNE_DRY_RUN,
      },
      config.AUTO_TUNE_WEIGHTS_PATH,
      notifiers,
    );
  }

  // --- Purchase ---
  const registrarProvider = buildRegistrarProvider(config);
  const registrarCatalog = new RegistrarCatalogService(registrarProvider);
  const purchaseService = buildPurchaseService(
    registrarProvider,
    portfolioManager,
    repos.outcomeRepo,
    engine,
    trademarkGate,
    config,
    autoListingService,
    autoListEnqueuer,
    postAcquisitionTrigger,
  );

  // --- Acquisition ---
  const acquisitionService = new AcquisitionService(
    repos.acquisitionRepo,
    portfolioManager,
    repos.outcomeRepo,
    provider,
    engine,
    trademarkGate,
    autoListingService,
    autoListEnqueuer,
    10,
    postAcquisitionTrigger,
  );

  // --- Acquisition Funnel ---
  const funnelRepo = new FunnelRepository(provider);
  const funnelService = new AcquisitionFunnelService(
    funnelRepo,
    repos.candidateRepo,
    repos.scoringRepo,
    repos.pipelineRunsRepo,
    {
      budgetEur: config.ACQUISITION_BUDGET_EUR,
      minConfidence: config.ACQUISITION_MIN_CONFIDENCE,
      minBuyMaxEur: config.ACQUISITION_MIN_BUY_MAX,
      maxEntries: config.ACQUISITION_FUNNEL_MAX_ENTRIES,
    },
  );

  // --- P&L ---
  // The outcomes are read per request, inside the tenant context of the
  // request: a snapshot taken at boot belongs to no customer (and, under the
  // strict row-level-security policies, to nobody at all).
  const pnlService = new PnlService(
    repos.portfolioRepo,
    () => repos.outcomeRepo.findAll(),
    fxProvider,
  );

  // --- Backup (ADR-0054: onSuccess feeds the BackupStale alert metric) ---
  const backupService = new BackupService({
    provider,
    backupDir: config.BACKUP_DIR,
    retentionDays: config.BACKUP_RETENTION_DAYS,
    onSuccess: (): void => metrics.recordBackupSuccess(Date.now()),
  });

  // --- Worker ---
  const worker = buildWorkerIfEnabled(config, repos.provider, {
    db,
    provider: repos.provider,
    runService,
    portfolioManager,
    scoringRepo: repos.scoringRepo,
    currentWeights,
    outcomeRepo: repos.outcomeRepo,
    backupService,
    candidateRepo: repos.candidateRepo,
    pipelineRunsRepo: repos.pipelineRunsRepo,
    providerCacheRepo: repos.providerCacheRepo,
    jobQueueRepo: repos.jobQueueRepo,
    watchlistService,
    alertEngine,
    autoTuner,
    portfolioHealthcheckService,
    autoListingService,
    postAcquisitionService,
    automationAuditRepo: repos.automationAuditRepo,
    signupVerificationRepo: repos.signupVerificationRepo,
    revenueIngestionService: revenueIngestion,
  });

  // --- Scheduler ---
  const scheduler = buildSchedulerIfEnabled(
    config,
    repos.provider,
    alertEngine,
    portfolioManager,
    config.DROP_EXECUTION_ENABLED ? dropExecutor : undefined,
    repos.trademarkRepo,
    repos.providerCacheRepo,
    repos.pipelineRunsRepo,
    watchlistService,
    backupService,
    jobQueueService,
    autoTuner,
    portfolioHealthcheckService,
    lockProvider,
    metrics,
    revenueIngestion,
    repos.adminRepo,
    renewalDigestService,
    isUsageEnforcementActive(config)
      ? (tenantId: string): Promise<string> => usageService.effectivePlan(tenantId)
      : undefined,
  );

  return {
    db,
    config,
    ...repos,
    readProvider,
    writeProvider,
    dnsProvider,
    dnsMonitor,
    keywordProvider: cachedKeywordProvider,
    compsProvider: cachedCompsProvider,
    whoisProvider,
    currentWeights,
    engine,
    sampleEngine,
    trademarkGate,
    orchestrator,
    runService,
    healthCheck,
    bulkWriteProvider,
    portfolioManager,
    dropExecutor,
    notifiers,
    alertEngine,
    watchlistService,
    scheduler,
    autoTuner,
    purchaseService,
    postAcquisitionService,
    siteService,
    indexingService,
    reportService,
    metrics,
    progressService,
    accuracyAnalyzer,
    acquisitionService,
    funnelService,
    pnlService,
    listingManager,
    autoListingService,
    revenueIngestionService: revenueIngestion,
    sustainabilityService,
    credentialVault,
    registrarCatalog,
    jobQueueService,
    worker,
    authProvider,
    provisioningService,
    tenantNotificationService,
    verificationService,
    magicLinkService,
    oidcDeps,
    sessionJwt,
    anonScoringService,
    redisClient,
    billingService,
    usageService,
    usageEnforcer,
    adminService,
    eventRepo,
    teamService,
    identityResolver,
  };
}
