// SPDX-License-Identifier: AGPL-3.0-only
import { withCanonicalHead } from './api/views/spa-head.js';
import { createFeedbackRouter } from './api/routes/feedback.js';
import { DEFAULT_DROP_VERDICT_CONFIG } from './portfolio/drop-verdict-engine.js';
import express from 'express';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { hasRealCompsSource, loadConfig } from './config.js';
import { getLogger } from './logger.js';
import { createDependencies } from './app/composition-root.js';
import { closeDatabase } from './db/database.js';
import { JobQueueRepository } from './db/repositories/job-queue-repository.js';
import type { PublicRouterOptions } from './api/index.js';
import { createAuthMiddleware, parseOperatorSubjects } from './api/middleware/auth.js';
import { buildIdentityRateLimitKey } from './api/middleware/rate-limit-identity.js';
import { sessionRoleFor } from './services/identity-tenant-resolver.js';
import { isStripeSignatureError } from './services/billing-service.js';
import { buildLegalContent } from './services/legal-content.js';
import {
  identityFromConfig,
  missingIdentityFields,
  validateIdentity,
} from './services/legal-identity.js';
import { ContractService, setContractService } from './services/contract-service.js';
import { ContractAcceptanceRepository } from './db/repositories/contract-acceptance-repository.js';
import { WaitlistService } from './services/waitlist-service.js';
import { RenewalSavingsService } from './services/renewal-savings-service.js';
import { WaitlistSignupRepository } from './db/repositories/waitlist-signup-repository.js';
import { createMailer } from './providers/email/index.js';
import { TenantDataService } from './services/tenant-data-service.js';
import { setLegalFooterContext } from './api/views/legal-footer.js';
import { createTenantStatusMiddleware } from './api/middleware/tenant-status.js';
import { requireRole } from './api/middleware/require-role.js';
import { createUsageEnforcementMiddleware } from './api/middleware/usage-enforcement.js';
import { isMultiTenantAuth, isUsageEnforcementActive } from './app/auth-factory.js';
import { securityHeaders } from './api/middleware/security-headers.js';
import { checkTrustProxyGuard } from './api/boot-guards.js';
import { requestContext } from './api/middleware/request-context.js';
import { requestTimeout } from './api/middleware/timeout.js';
import { serverTimeoutConfig } from './utils/server-timeouts.js';
import { runWithTenant } from './utils/tenant-context.js';
import { portfolioToIcs } from './portfolio/renewal-calendar.js';
import {
  createUsageRouter,
  createBillingRouter,
  createAdminRouter,
  createTeamRouter,
  createMeRouter,
  createCandidatesRouter,
  createPortfolioRouter,
  createRunsRouter,
  createHealthRouter,
  createScoreRouter,
  createBacktestRouter,
  createProvidersRouter,
  createOutcomesRouter,
  createAuthRouter,
  createMagicLinkRouter,
  createOidcRouter,
  createKeyManagementRouter,
  createAlertsRouter,
  createMobileRouter,
  createSchedulerRouter,
  createWatchlistRouter,
  createPurchaseRouter,
  createAutomationRouter,
  createBidsRouter,
  createFunnelRouter,
  createReportRouter,
  createRegistrarCatalogRouter,
  createMetricsRouter,
  createAnalyticsRouter,
  createListingsRouter,
  createSustainabilityRouter,
  createOnboardingRouter,
  createDocsRouter,
  createWorkerRouter,
  createTenantNotificationsRouter,
  createTenantDataRouter,
  createPublicRouter,
  createRobotsTxtHandler,
  createIndexNowKeyHandler,
  createSecurityTxtHandler,
  errorHandler,
  createRequestLogger,
  responseCache,
} from './api/index.js';

/** Build the public router options, omitting the URL when it is unset. */
function publicAppUrlOption(config: {
  PUBLIC_APP_URL?: string | undefined;
  PUBLIC_ALLOWED_HOSTS?: string | undefined;
  PUBLIC_RATE_LIMIT_WINDOW_MS: number;
  PUBLIC_RATE_LIMIT_MAX: number;
  PER_DOMAIN_RATE_LIMIT_WINDOW_MS: number;
  PER_DOMAIN_RATE_LIMIT_MAX: number;
  POST_RATE_LIMIT_WINDOW_MS: number;
  POST_RATE_LIMIT_MAX: number;
  POST_BODY_MAX_BYTES: number;
}): PublicRouterOptions {
  return {
    ...(config.PUBLIC_APP_URL ? { publicAppUrl: config.PUBLIC_APP_URL } : {}),
    ...(config.PUBLIC_ALLOWED_HOSTS
      ? {
          allowedHosts: config.PUBLIC_ALLOWED_HOSTS.split(',')
            .map((h) => h.trim())
            .filter(Boolean),
        }
      : {}),
    rateLimits: {
      publicWindowMs: config.PUBLIC_RATE_LIMIT_WINDOW_MS,
      publicMax: config.PUBLIC_RATE_LIMIT_MAX,
      perDomainWindowMs: config.PER_DOMAIN_RATE_LIMIT_WINDOW_MS,
      perDomainMax: config.PER_DOMAIN_RATE_LIMIT_MAX,
      postWindowMs: config.POST_RATE_LIMIT_WINDOW_MS,
      postMax: config.POST_RATE_LIMIT_MAX,
      postBodyMaxBytes: config.POST_BODY_MAX_BYTES,
    },
  };
}

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = getLogger();
  const deps = await createDependencies(config);

  // The legal surface: identity, terms of service, privacy notice. Built
  // once at boot from the configuration and served at /public/legal; the same
  // identity is injected into the footer of every server-rendered page.
  const securityContact =
    config.SECURITY_CONTACT_EMAIL ??
    config.LEGAL_PRIVACY_EMAIL ??
    config.LEGAL_CONTACT_EMAIL ??
    undefined;
  const legalContent = buildLegalContent({
    identity: identityFromConfig(config),
    cloudMode: config.IS_CLOUD_MODE,
    paidService: config.CLOUD_PAID_ENABLED,
    freeSignup: config.CLOUD_FREE_SIGNUP_ENABLED,
    securityContactAvailable: securityContact !== undefined,
    sourceCodeUrl: config.SOURCE_CODE_URL,
    ...(config.STATUS_PAGE_URL ? { statusPageUrl: config.STATUS_PAGE_URL } : {}),
    comparableSales: hasRealCompsSource(config),
    ...(config.CLOUD_WAITLIST_URL ? { waitlistUrl: config.CLOUD_WAITLIST_URL } : {}),
    waitlistAvailable: deps.verificationService.canDeliver,
  });
  setContractService(
    new ContractService(new ContractAcceptanceRepository(deps.writeProvider), {
      version: legalContent.version,
      documentHashes: legalContent.documentHashes,
    }),
  );

  setLegalFooterContext({
    mode: legalContent.mode,
    entityName: legalContent.identity.entityName,
    tradingName: legalContent.identity.tradingName,
    entityKind: legalContent.identity.entityKind,
    legalForm: legalContent.identity.legalForm,
    shareCapital: legalContent.identity.shareCapital,
    registeredAddress: legalContent.identity.registeredAddress,
    vatId: legalContent.identity.vatId,
    reaNumber: legalContent.identity.reaNumber,
    registroImprese: legalContent.identity.registroImprese,
    pec: legalContent.identity.pec,
    contactEmail: legalContent.identity.contactEmail,
    sourceCodeUrl: legalContent.sourceCodeUrl,
    identityPublished: legalContent.identityPublished,
  });
  const identityErrors = validateIdentity(identityFromConfig(config));
  if (identityErrors.length > 0) {
    logger.fatal(
      { identityErrors },
      'FATAL: the configured operator identity is legally impossible. Fix the LEGAL_* variables.',
    );
    process.exit(1);
  }
  if (config.MAGIC_LINK_ENABLED) {
    // A session JWT signed with an empty secret is forgeable by anyone, and
    // a sign-in link nobody can receive is worse than no sign-in option.
    // Fail closed at boot instead of serving a broken passwordless flow.
    if (config.SESSION_SECRET === undefined || config.SESSION_SECRET.length < 32) {
      logger.fatal(
        'FATAL: MAGIC_LINK_ENABLED=true requires SESSION_SECRET of at least 32 characters.',
      );
      process.exit(1);
    }
    if (deps.magicLinkService === undefined || !deps.magicLinkService.enabled) {
      logger.fatal(
        'FATAL: MAGIC_LINK_ENABLED=true requires SMTP_URL (a sign-in link must be deliverable).',
      );
      process.exit(1);
    }
  }

  if (config.CLOUD_FREE_SIGNUP_ENABLED && config.IS_CLOUD_MODE && !config.CLOUD_PAID_ENABLED) {
    const missing = missingIdentityFields(legalContent.identity);
    if (missing.length > 0) {
      logger.fatal(
        { missing },
        'FATAL: CLOUD_FREE_SIGNUP_ENABLED=true opens accounts, so the operator identity (LEGAL_*) ' +
          'must be complete: the privacy notice has to name the controller.',
      );
      process.exit(1);
    }
  }

  if (config.CLOUD_PAID_ENABLED) {
    // Selling a managed service is the point at which the identity stops
    // being a documentation detail. A missing VAT number, REA or PEC means
    // an invoice nobody can issue and a processor nobody can identify, so
    // the process refuses to start instead of publishing an incomplete
    // notice over a working checkout.
    if (!config.IS_CLOUD_MODE) {
      logger.fatal(
        'FATAL: CLOUD_PAID_ENABLED=true requires cloud mode (PostgreSQL or a managed auth provider). ' +
          'A self-hosted deployment is operated by whoever installed it and cannot sell DOMINUS Cloud.',
      );
      process.exit(1);
    }
    const missing = missingIdentityFields(legalContent.identity, { paidService: true });
    if (missing.length > 0) {
      logger.fatal(
        { missing },
        'FATAL: CLOUD_PAID_ENABLED=true but the operator identity is incomplete. Set the LEGAL_* ' +
          'variables for a registered business (sole_trader or company, with legal form, VAT ID, ' +
          'register office, REA and PEC; a company also needs its share capital). ' +
          'The server does not start a paid service without a published identity.',
      );
      process.exit(1);
    }
  } else if (config.IS_CLOUD_MODE) {
    const missing = missingIdentityFields(legalContent.identity);
    if (missing.length > 0) {
      logger.warn(
        { missing },
        'Cloud mode: the project identity is incomplete. The website and the waitlist are published ' +
          'with a generic operator. Set LEGAL_ENTITY_NAME, LEGAL_REGISTERED_ADDRESS, ' +
          'LEGAL_CONTACT_EMAIL and LEGAL_PRIVACY_EMAIL before inviting anyone to the waitlist. ' +
          'Paid subscriptions stay disabled until the business identity is complete.',
      );
    }
  }

  if (!deps.authProvider.isActive) {
    if (config.HOST === '0.0.0.0' || config.HOST === '::') {
      logger.fatal(
        'FATAL: API authentication is DISABLED but server is bound to 0.0.0.0 (all interfaces). ' +
          'Set API_KEYS env var to enable authentication, or bind to 127.0.0.1 for local-only access. ' +
          'This is a security risk — startup aborted.',
      );
      process.exit(1);
    } else {
      logger.warn('API authentication is DISABLED. Set API_KEYS env var to enable.');
    }
  }
  if (config.IS_CLOUD_MODE && !config.METRICS_TOKEN) {
    logger.fatal(
      'FATAL: METRICS_TOKEN is required in cloud mode. /api/v1/metrics/* exposes run history ' +
        'and queue internals across all tenants and must not be reachable unauthenticated.',
    );
    process.exit(1);
  }
  // trust proxy decides whose X-Forwarded-For is believed, which decides the
  // key every per-IP limit uses. Config has default(0), so a configured value
  // cannot be distinguished from an unset one there; the raw env var can. A
  // wrong-but-configured value is the operator's call, but unset behind a
  // proxy silently throttles every client as one caller.
  if (process.env.TRUST_PROXY_DEPTH === undefined) {
    const trustProxyGuard = checkTrustProxyGuard(null);
    if (trustProxyGuard) logger.warn(trustProxyGuard.message);
  }
  const operatorSubjects = parseOperatorSubjects(config.OPERATOR_SUBJECTS);
  // Origins allowed to make cookie-authenticated, state-changing requests (CSRF guard).
  const trustedOrigins = new Set<string>(
    config.CORS_ORIGIN.split(',')
      .map((o) => o.trim())
      .filter((o) => o.length > 0 && o !== '*'),
  );
  if (deps.oidcDeps) trustedOrigins.add(new URL(deps.oidcDeps.callbackUrl).origin);
  const authMiddleware = createAuthMiddleware(deps.authProvider, deps.provider, {
    requireTenant: isMultiTenantAuth(config),
    operatorSubjects,
    trustedOrigins,
    // A session outlives seat changes (8h): re-check the seat on every request so a
    // removed or demoted member loses access immediately, not at JWT expiry.
    validateSession: (claims) => deps.identityResolver.validateSession(claims),
    validateCredential: (claims) => deps.identityResolver.validateSession(claims),
    // Browser sessions via the SSO or magic-link cookie. Both mint the same
    // JWT (ADR-0062); the verifier is wired whenever either flow is enabled.
    ...(deps.oidcDeps || config.MAGIC_LINK_ENABLED ? { sessionVerifier: deps.sessionJwt } : {}),
  });

  if (
    !config.PUBLIC_APP_URL &&
    !config.PUBLIC_ALLOWED_HOSTS &&
    (config.HOST === '0.0.0.0' || config.HOST === '::')
  ) {
    logger.warn(
      'PUBLIC_APP_URL (or PUBLIC_ALLOWED_HOSTS) is not set while the server is bound to 0.0.0.0. ' +
        'Public canonical/OG/sitemap URLs will mirror the request Host header — set ' +
        'PUBLIC_APP_URL to your public origin to prevent canonical-URL cache poisoning.',
    );
  }

  const app = express();

  // Trust the first reverse proxy for correct req.ip, rate limiting, and logging.
  // Behind K8s nginx-ingress, Cloudflare, or Traefik, the proxy IP is the first
  // hop and the client IP is in X-Forwarded-For. Without this, all rate limiting
  // keys on the same proxy IP — a single bucket for all users.
  app.set('trust proxy', config.TRUST_PROXY_DEPTH);

  const corsOrigins = config.CORS_ORIGIN.split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (corsOrigins.includes('*') && (config.HOST === '0.0.0.0' || config.HOST === '::')) {
    logger.fatal(
      'FATAL: CORS_ORIGIN is wildcard (*) but server is bound to 0.0.0.0 (all interfaces). ' +
        'This allows any website to call the API. Restrict CORS_ORIGIN to specific origins, ' +
        'or set HOST to 127.0.0.1 for local-only access. Startup aborted.',
    );
    process.exit(1);
  }

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || corsOrigins.includes('*') || corsOrigins.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true,
    }),
  );

  app.use(securityHeaders);

  // First in the chain: everything below this point logs under a correlation
  // id, and clients see it echoed in the response header and error bodies.
  app.use(requestContext());

  if (config.REQUEST_TIMEOUT_MS > 0) {
    app.use(requestTimeout(config.REQUEST_TIMEOUT_MS));
  }

  // Stripe webhook requires raw body for signature verification.
  // Mounted before express.json() to preserve the raw payload.
  if (deps.billingService.isConfigured) {
    app.post(
      '/api/v1/billing/webhook',
      express.raw({ type: 'application/json' }),
      async (req, res) => {
        try {
          const sig = req.headers['stripe-signature'] as string;
          if (!sig) {
            res.status(400).json({ error: 'Missing stripe-signature header' });
            return;
          }
          await deps.billingService.handleWebhookEvent(req.body as Buffer, sig);
          res.json({ received: true });
        } catch (err) {
          logger.error({ err }, 'Stripe webhook error');
          // Bad signatures are the sender's fault (400, no retry value); a handler
          // failure is ours (500) and must be redelivered by Stripe.
          const badSignature = isStripeSignatureError(err);
          res.status(badSignature ? 400 : 500).json({
            error: badSignature
              ? 'Webhook signature verification failed'
              : 'Webhook processing failed',
          });
        }
      },
    );
  }

  // A registrar list of 2,500 domains does not fit the default body limit.
  app.use(
    ['/api/v1/portfolio/import', '/api/v1/onboarding/portfolio/import'],
    express.json({ limit: '2mb' }),
  );
  app.use(express.json({ limit: '100kb' }));
  app.use(createRequestLogger(logger));

  // Mount public static assets (CSS, images) before routes so they are
  // served with CSP 'self' scope and no auth required.
  const publicStaticDir = resolve(process.cwd(), 'public/static');
  if (existsSync(publicStaticDir)) {
    app.use('/public/static', express.static(publicStaticDir, { maxAge: '1d' }));
  }

  app.use(
    '/public',
    createPublicRouter(deps.anonScoringService, deps.redisClient, {
      ...publicAppUrlOption(config),
      // A for-sale page names one contact: in Cloud that is the operator's
      // AUTOMATION_CONTACT_EMAIL, so a buyer's offer for a customer's domain
      // would reach the operator. Not served until the contact is per tenant.
      domainSiteRepo: config.IS_CLOUD_MODE ? undefined : deps.domainSiteRepo,
      legalContent,
      unsubscribe: (token: string, kind: 'digest' | 'alerts') =>
        deps.tenantNotificationService.unsubscribe(token, kind),
      calendarFeed: async (token: string): Promise<string | undefined> => {
        const tenantId = await deps.tenantNotificationService.tenantForCalendarToken(token);
        if (tenantId === undefined) return undefined;
        return runWithTenant(tenantId, async () =>
          portfolioToIcs(
            (await deps.portfolioManager.list())
              .map((item) => item.entry)
              .filter((entry) => entry.closedAt === undefined),
          ),
        );
      },
      dropVerdictConfig: {
        ...DEFAULT_DROP_VERDICT_CONFIG,
        scoreThreshold: config.DROP_SCORE_THRESHOLD,
        renewalHorizonDays: config.DROP_RENEWAL_HORIZON_DAYS,
      },
      waitlistService: new WaitlistService(
        new WaitlistSignupRepository(deps.writeProvider),
        createMailer(config),
        config.PUBLIC_APP_URL,
        legalContent.identity.privacyEmail,
      ),
      ...(config.INDEXNOW_KEY !== undefined ? { indexNowKey: config.INDEXNOW_KEY } : {}),
    }),
  );

  // Site-root robots.txt (crawlers fetch '/robots.txt'). The handler is
  // per-origin and, like the public namespace, must be reachable without
  // auth and before the SPA catch-all. The Sitemap directive points at the
  // /public/sitemap.xml route.
  app.get('/robots.txt', createRobotsTxtHandler(publicAppUrlOption(config)));

  // RFC 9116 security contact. Generated, not committed: a fork must publish
  // its own address, and an Expires field in the past is worse than no file.
  app.get(
    '/.well-known/security.txt',
    createSecurityTxtHandler({
      ...publicAppUrlOption(config),
      securityContact,
    }),
  );

  // IndexNow ownership verification file (ADR-0083, M2):
  // https://<host>/<INDEXNOW_KEY>.txt must serve the key as plain text.
  // Registered before the SPA catch-all; 404 for any other filename.
  app.get('/:key.txt', createIndexNowKeyHandler(publicAppUrlOption(config)));

  app.use('/api/v1/docs', createDocsRouter());
  app.use('/api/health', createHealthRouter(deps.healthCheck, deps.metrics, deps.dnsProvider));
  app.use('/api/v1/health', createHealthRouter(deps.healthCheck, deps.metrics, deps.dnsProvider));
  const metricsRouterOptions =
    config.METRICS_TOKEN !== undefined ? { token: config.METRICS_TOKEN } : {};
  app.use(
    '/api/v1/metrics',
    createMetricsRouter(
      deps.metricsRepo,
      deps.metrics,
      new JobQueueRepository(deps.provider),
      metricsRouterOptions,
    ),
  );

  // Auth routes: tight per-IP rate limit (separate from global API rate limit)
  // This limits brute-force attempts on the login endpoint.
  // The auth middleware also enforces per-IP failure-rate limiting (10 failures/60s).
  if (config.RATE_LIMIT_MAX > 0) {
    app.use(
      '/api/v1/auth',
      rateLimit({
        windowMs: Math.min(config.RATE_LIMIT_WINDOW_MS, 60_000),
        max: Math.min(config.RATE_LIMIT_MAX, 30),
        standardHeaders: true,
        legacyHeaders: false,
        message: {
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many authentication attempts. Try again later.',
          },
        },
      }),
    );
  }
  app.use(
    '/api/v1/auth',
    createAuthRouter(
      deps.authProvider,
      deps.provisioningService,
      deps.verificationService,
      config.SIGNUP_EMAIL_VERIFICATION,
      config.AUTH_RECOVERY_ENABLED,
      !config.IS_CLOUD_MODE || config.CLOUD_PAID_ENABLED || config.CLOUD_FREE_SIGNUP_ENABLED,
      deps.eventRepo,
      deps.magicLinkService
        ? {
            open: (email: string, tenantId: string): Promise<string | undefined> =>
              deps.magicLinkService!.openSession(email, tenantId),
            ttlMs: config.AUTH0_SESSION_TTL_HOURS * 60 * 60 * 1000,
          }
        : undefined,
    ),
  );

  // Passwordless browser sign-in. Not mounted unless explicitly enabled and
  // fully configured: the routes 404 instead of offering a broken flow.
  if (deps.magicLinkService !== undefined && deps.magicLinkService.enabled) {
    app.use(
      '/api/v1/auth/magic-link',
      createMagicLinkRouter({
        service: deps.magicLinkService,
        sessionTtlMs: config.AUTH0_SESSION_TTL_HOURS * 60 * 60 * 1000,
        sessionVerifier: deps.sessionJwt,
      }),
    );
  }

  // Interactive SSO login flow (OIDC Authorization Code + PKCE, ADR-0062).
  // Mounted only when fully configured — otherwise the /oidc endpoints 404
  // (fail-closed, community edition unaffected). The callback URL is the
  // API's own /api/v1/auth/oidc/callback, so the SPA origin is derived from
  // it (path-strip); PUBLIC_APP_URL keeps its canonical/SEO role.
  if (deps.oidcDeps) {
    const callbackUrl = new URL(deps.oidcDeps.callbackUrl);
    app.use(
      '/api/v1/auth/oidc',
      createOidcRouter({
        provider: deps.oidcDeps.provider,
        clientSecret: deps.oidcDeps.clientSecret,
        callbackUrl: deps.oidcDeps.callbackUrl,
        appOrigin: callbackUrl.origin + '/',
        sessionTtlMs: deps.oidcDeps.sessionTtlMs,
        sessionVerifier: deps.sessionJwt,
        trustedOrigins,
        operatorSubjects,
        // The tenant/role in the session come from the user's team seat, not
        // from whatever the IdP claims (see IdentityTenantResolver).
        mintSession: async (sub, tenantId, role, email) => {
          const resolved = await deps.identityResolver.resolve({
            sub,
            orgId: tenantId,
            claimedRole: role,
            // The verified email links the person to the workspace they
            // created through the self-serve signup.
            ...(email !== undefined ? { email } : {}),
          });
          return deps.sessionJwt.mint({
            sub,
            ...(resolved.tenantId !== undefined ? { tenantId: resolved.tenantId } : {}),
            ...(resolved.role !== undefined ? { role: resolved.role } : {}),
            ...(email !== undefined ? { email } : {}),
          });
        },
        acceptInvitation: async (token, userId, verifiedEmail) => {
          const joined = await deps.teamService.acceptInvitation(token, userId, verifiedEmail);
          return { tenantId: joined.tenantId, role: sessionRoleFor(joined.role) };
        },
      }),
    );
  }

  // Global per-IP rate limit for all remaining API routes (protects against
  // request floods and resource exhaustion). Applied after auth to separate
  // auth-throttling from general-API throttling.
  if (config.RATE_LIMIT_MAX > 0) {
    app.use(
      rateLimit({
        windowMs: config.RATE_LIMIT_WINDOW_MS,
        max: config.RATE_LIMIT_MAX,
        standardHeaders: true,
        legacyHeaders: false,
        message: {
          error: { code: 'RATE_LIMITED', message: 'Too many requests, please try again later' },
        },
      }),
    );
  }

  const protectedRouter = express.Router();
  protectedRouter.use(authMiddleware);
  // Tenant suspension gate (ADR-0057): a suspended tenant is rejected with
  // 403 TENANT_SUSPENDED on every protected route except /billing (payment
  // escape hatch) and admin-role callers. Community installs have an empty
  // flag table, so this is a single PK lookup that always passes.
  protectedRouter.use(createTenantStatusMiddleware(deps.adminRepo));
  // Plan usage enforcement: records one api_call per request and rejects
  // with 429 once the tenant's monthly plan limit is exhausted. Fail-closed
  // in Cloud mode (managed identity implies billing); no-op on the
  // community edition unless USAGE_ENFORCEMENT_ENABLED=true (ADR-0038).
  // Mounted after auth because it keys on req.tenantId.
  protectedRouter.use(
    createUsageEnforcementMiddleware(deps.usageService, isUsageEnforcementActive(config)),
  );
  protectedRouter.use(responseCache(60));

  // Per-token rate limit for authenticated API calls. This prevents a single
  // API key holder from overwhelming the backend or exhausting the global
  // per-IP rate limit.
  //
  // The bucket key is the authenticated principal (the API key id, or the
  // session subject), never the credential itself: the previous key was the
  // raw Authorization header, which kept the secret in the limiter keyspace
  // and collapsed every cookie session onto one shared bucket.
  // See src/api/middleware/rate-limit-identity.ts.
  if (config.RATE_LIMIT_MAX > 0) {
    protectedRouter.use(
      rateLimit({
        windowMs: config.RATE_LIMIT_WINDOW_MS,
        max: config.RATE_LIMIT_MAX * 2,
        standardHeaders: true,
        legacyHeaders: false,
        keyGenerator: buildIdentityRateLimitKey,
        message: {
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many requests for this API key. Try again later.',
          },
        },
      }),
    );
  }

  protectedRouter.use(
    '/backtest',
    createBacktestRouter(deps.provider, deps.outcomeRepo, deps.currentWeights, deps.autoTuner),
  );
  // Data-subject rights: export (art. 15) and erasure (art. 17) of the
  // caller's tenant. The erasure cancels the payment subscription first: a
  // tenant that deletes its account must not keep being invoiced.
  protectedRouter.use(
    '/tenant',
    createTenantDataRouter(
      new TenantDataService(deps.provider, {
        subscriptionCanceller: (tenantId: string): Promise<boolean> =>
          deps.billingService.cancelSubscriptionForTenant(tenantId),
      }),
    ),
  );
  protectedRouter.use('/providers', createProvidersRouter(deps.config));
  protectedRouter.use('/feedback', createFeedbackRouter(deps.eventRepo));
  protectedRouter.use(
    '/outcomes',
    createOutcomesRouter(
      deps.outcomeRepo,
      (domain, salePriceEur) => {
        deps.jobQueueService.enqueueBacktestBuild().catch((err) => {
          logger.error({ err, domain, salePriceEur }, 'Failed to enqueue backtest after sale');
        });
      },
      deps.eventRepo,
      (domain) => deps.portfolioManager.dropReceipt(domain),
      (domain) => deps.portfolioManager.assertCanReopen(domain),
    ),
  );
  protectedRouter.use(
    '/candidates',
    createCandidatesRouter(
      deps.runService,
      deps.candidateRepo,
      deps.writeProvider,
      deps.scoringRepo,
    ),
  );
  const renewalSavings = new RenewalSavingsService(deps.outcomeRepo, deps.portfolioRepo);
  protectedRouter.use(
    '/portfolio',
    createPortfolioRouter(
      deps.portfolioManager,
      deps.outcomeRepo,
      renewalSavings,
      deps.eventRepo,
      () => deps.jobQueueService.enqueuePortfolioRescore(),
    ),
  );
  protectedRouter.use(
    '/runs',
    createRunsRouter(
      deps.pipelineRunsRepo,
      deps.candidateRepo,
      deps.scoringRepo,
      deps.db,
      deps.progressService,
      deps.runService,
      deps.jobQueueService,
    ),
  );
  protectedRouter.use(
    '/alerts',
    createAlertsRouter({ alertRepo: deps.alertRepo, alertEngine: deps.alertEngine }),
  );
  // Mobile decision inbox, per-device credentials and push opt-ins (ADR-0116).
  protectedRouter.use(
    '/mobile',
    createMobileRouter({
      deviceRepo: deps.mobileDeviceRepo,
      pushRepo: deps.pushSubscriptionRepo,
      alertRepo: deps.alertRepo,
      portfolioRepo: deps.portfolioRepo,
      watchlistRepo: deps.watchlistRepo,
      // The bundled sample CSV is synthetic: it is not market evidence.
      marketDataAvailable:
        (config.COMPS_PROVIDER === 'namebio' && config.NAMEBIO_API_KEY !== undefined) ||
        (config.COMPS_PROVIDER === 'public-reports' && config.PUBLIC_COMPS_URL !== '') ||
        (config.COMPS_PROVIDER === 'manual' &&
          resolve(config.COMPS_DATA_PATH) !== resolve('./examples/comps-sample.csv')),
      ...(config.VAPID_PUBLIC_KEY ? { vapidPublicKey: config.VAPID_PUBLIC_KEY } : {}),
    }),
  );
  if (deps.scheduler) {
    // The scheduler drives the work of every tenant: it is an operator
    // surface, not a tenant one. A tenant member must not be able to fire
    // a platform-wide job.
    protectedRouter.use(
      '/scheduler',
      createSchedulerRouter(deps.scheduler, requireRole('operator')),
    );
  }
  protectedRouter.use('/watchlist', createWatchlistRouter(deps.watchlistService));
  protectedRouter.use('/score', createScoreRouter(deps.engine, deps.trademarkGate, deps.eventRepo));
  protectedRouter.use(
    '/onboarding',
    createOnboardingRouter(
      deps.provider,
      deps.engine,
      deps.trademarkGate,
      deps.portfolioManager,
      deps.eventRepo,
      deps.sampleEngine,
      () => deps.jobQueueService.enqueuePortfolioRescore(),
    ),
  );
  protectedRouter.use('/purchase', createPurchaseRouter(deps.purchaseService));
  protectedRouter.use('/automation', createAutomationRouter(deps.postAcquisitionService));
  protectedRouter.use('/bids', createBidsRouter(deps.acquisitionService));
  protectedRouter.use(
    '/keys',
    createKeyManagementRouter(deps.authProvider, deps.apiKeyRepo, deps.usageService),
  );
  protectedRouter.use('/usage', createUsageRouter(deps.usageService));
  protectedRouter.use('/billing', createBillingRouter(deps.config, deps.billingService));
  protectedRouter.use('/admin', createAdminRouter(deps.adminService));
  protectedRouter.use('/me', createMeRouter());
  protectedRouter.use('/team', createTeamRouter(deps.config, deps.teamService));
  protectedRouter.use('/funnel', createFunnelRouter(deps.funnelService));
  protectedRouter.use('/report', createReportRouter(deps.reportService));
  protectedRouter.use('/registrar', createRegistrarCatalogRouter(deps.registrarCatalog));
  protectedRouter.use('/analytics', createAnalyticsRouter(deps.accuracyAnalyzer, deps.pnlService));
  protectedRouter.use(
    '/listings',
    createListingsRouter(deps.listingManager, deps.tenantListingSettingsRepo),
  );
  protectedRouter.use('/sustainability', createSustainabilityRouter(deps.sustainabilityService));
  protectedRouter.use(
    '/tenant/notifications',
    createTenantNotificationsRouter(deps.tenantNotificationService),
  );
  if (deps.worker) {
    // The queue is shared by every customer: its stats and its dead letters
    // are the work of the platform, not of the caller.
    protectedRouter.use(
      '/system',
      createWorkerRouter(deps.worker, deps.jobQueueService, requireRole('operator')),
    );
  }
  app.use('/api/v1', protectedRouter);

  // ── SPA catch-all with base path isolation ─────────────────────────
  // Per ADR-0030 (Option B): the SPA catch-all is mounted AFTER the
  // /api/v1 and /public routers. A middleware gate explicitly rejects
  // any /api/ or /public/ path that reaches the catch-all (unmatched
  // route) rather than serving the SPA for them. This provides
  // router-level isolation: the auth middleware never executes for
  // /public/* requests, and the SPA never catches /api/ or /public/
  // paths that have no matching route.
  const frontendDir = resolve(process.cwd(), config.FRONTEND_DIST_PATH);
  // path-to-regexp v8 (Express 5) rejects the bare '*' wildcard; the SPA
  // catch-all must use the named wildcard '/*splat'. A bare '*' crashed the
  // production image at boot whenever the frontend dist was present.
  const spaPattern = config.FRONTEND_BASE_PATH ? `${config.FRONTEND_BASE_PATH}/*splat` : '/*splat';

  const rejectApiAndPublic: express.RequestHandler = (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/public/')) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
      return;
    }
    next();
  };

  if (existsSync(frontendDir)) {
    const indexFile = join(frontendDir, 'index.html');
    if (config.PUBLIC_APP_URL && !config.FRONTEND_BASE_PATH && existsSync(indexFile)) {
      const frontPage = withCanonicalHead(readFileSync(indexFile, 'utf8'), config.PUBLIC_APP_URL);
      app.get('/', (_req, res) => {
        res.type('html').send(frontPage);
      });
    }
    app.use(express.static(frontendDir));
    app.get(spaPattern, rejectApiAndPublic, (_req, res) => {
      res.sendFile(join(frontendDir, 'index.html'));
    });
    logger.info(
      { dir: frontendDir, basePath: config.FRONTEND_BASE_PATH || '/' },
      'Serving SPA frontend from disk',
    );
  } else {
    logger.info(
      { dir: frontendDir },
      'Frontend dist not found — API-only mode (run `cd frontend && npm run build` to enable)',
    );
  }

  app.use(errorHandler);

  const server = app.listen(config.PORT, config.HOST, () => {
    logger.info({ port: config.PORT, host: config.HOST }, 'DOMINUS server started');
    if (deps.dnsProvider && config.DNS_UNBOUND_ENABLED && config.DNS_UNBOUND_STRICT) {
      logger.info('Unbound resolver ready — accepting traffic');
    }
    const warmupMs = config.SCHEDULER_WARMUP_MS;
    if (deps.scheduler) {
      setTimeout(() => {
        deps.scheduler!.start();
        logger.info({ warmupMs }, 'Background scheduler started after warmup');
      }, warmupMs);
    }
  });

  // Explicit socket-level timeouts. Node defaults (keepAliveTimeout 5s,
  // headersTimeout 60s, requestTimeout 300s) are either too short for edge
  // connection reuse (Cloudflare/ALB idle ~60s) or too lax for slowloris.
  // See src/utils/server-timeouts.ts for the tuning rationale.
  const timeouts = serverTimeoutConfig(config.REQUEST_TIMEOUT_MS);
  server.keepAliveTimeout = timeouts.keepAliveTimeoutMs;
  server.headersTimeout = timeouts.headersTimeoutMs;
  server.requestTimeout = timeouts.requestTimeoutMs;
  logger.info(
    {
      keepAliveTimeoutMs: timeouts.keepAliveTimeoutMs,
      headersTimeoutMs: timeouts.headersTimeoutMs,
    },
    'HTTP server timeouts configured',
  );

  async function shutdown(signal: string): Promise<void> {
    logger.info({ signal }, 'Shutdown signal received — draining connections');

    const drainMs = 5_000;
    const graceMs = 25_000;
    const forceExitMs = drainMs + graceMs;

    const forceTimer = setTimeout(() => {
      logger.error('Forced exit after shutdown timeout');
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      process.exit(1);
    }, forceExitMs).unref();

    try {
      // Step 1: Stop accepting new connections on the HTTP server
      if (typeof server.closeIdleConnections === 'function') {
        server.closeIdleConnections();
      }

      // Step 2: Stop the job worker first — it may have active pipeline runs.
      // The worker abort controller will propagate to PipelineRunService via
      // the AbortSignal in PipelineRunOptions. Wait for all active jobs to
      // complete or abort (gracefulShutdownTimeoutMs default: 30s).
      if (deps.worker) {
        logger.info('Stopping job worker...');
        await deps.worker.stop();
        logger.info('Job worker stopped');
      }

      // Step 3: Stop the background scheduler
      if (deps.scheduler) {
        deps.scheduler.stop();
        logger.info('Scheduler stopped');
      }

      // Step 4: Close the HTTP server (drain active requests)
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
        setTimeout(() => {
          if (typeof server.closeAllConnections === 'function') {
            server.closeAllConnections();
          }
        }, drainMs).unref();
      });
      logger.info('HTTP server closed');

      // Step 5: Close the Redis connection, if one was opened
      if (deps.redisClient) {
        await deps.redisClient.shutdown();
      }

      // Step 5b: Close DNS DoT connection pools (rejects queued queries)
      if (deps.dnsProvider && typeof deps.dnsProvider.dispose === 'function') {
        deps.dnsProvider.dispose();
        logger.info('DNS provider disposed');
      }

      // Step 5c: Stop the public score view-count flush timer so a pending
      // in-memory flush can never fire after the database is closed (or keep
      // the process alive after the HTTP server has drained).
      deps.anonScoringService.dispose();
      logger.info('Anon scoring service disposed');

      // Step 6: Close the database providers (ADR-0080 explicit lifecycle).
      // Order: write first (drain bulk writes), then read, then main.
      // This tears down the pools/connections managed by each provider.
      if (deps.writeProvider && deps.writeProvider !== deps.provider) {
        await deps.writeProvider.close();
        logger.info('Write database provider closed');
      }

      if (deps.readProvider && deps.readProvider !== deps.provider) {
        await deps.readProvider.close();
        logger.info('Read database provider closed');
      }

      if (deps.provider) {
        await deps.provider.close();
      }

      // Step 7: Close the deprecated bulk-write alias (ADR-0080). It points
      // at writeProvider, so skip when identical to avoid double-close.
      if (
        deps.bulkWriteProvider &&
        deps.bulkWriteProvider !== deps.writeProvider &&
        deps.bulkWriteProvider !== deps.provider
      ) {
        await deps.bulkWriteProvider.close();
      }

      // Step 8: Close the legacy singleton database connection (used by CLI
      // maintenance commands that bypass the provider abstraction).
      closeDatabase();
      logger.info('Database closed');
    } catch (err) {
      logger.error({ err }, 'Error during shutdown');
    } finally {
      clearTimeout(forceTimer);
      process.exit(0);
    }
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
