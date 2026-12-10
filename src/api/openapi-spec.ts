// SPDX-License-Identifier: AGPL-3.0-only
import { APP_VERSION } from '../version.js';
import { withTableOperations } from './openapi-operations.js';

export const OPENAPI_SPEC: Record<string, unknown> = {
  openapi: '3.1.0',
  info: {
    title: 'DOMINUS API',
    version: APP_VERSION,
    description: `REST API for the DOMINUS domain investment decision-support engine.

Authentication via \`Authorization: Bearer <api-key>\` header.
The \`/public\` and \`/api/health\` endpoints are unauthenticated.`,
    contact: { url: 'https://github.com/AlessioBrillo/dominus' },
    license: { name: 'AGPL-3.0-only', url: 'https://www.gnu.org/licenses/agpl-3.0.html' },
  },
  servers: [
    { url: '/api/v1', description: 'API v1 (protected)' },
    { url: '/public', description: 'Public endpoints' },
  ],
  paths: withTableOperations({
    '/api/v1/candidates': {
      get: {
        tags: ['Candidates'],
        summary: 'List candidates for a pipeline run',
        parameters: [
          {
            name: 'runId',
            in: 'query',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '200': {
            description: 'List of domain candidates',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    candidates: {
                      type: 'array',
                      items: { $ref: '#/components/schemas/Candidate' },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/api/v1/candidates/{domain}/pass': {
      post: {
        tags: ['Candidates'],
        summary: 'Record a pass decision for a candidate',
        parameters: [{ name: 'domain', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': { description: 'Pass decision recorded' },
          '400': { $ref: '#/components/responses/ValidationError' },
        },
      },
    },
    '/api/v1/candidates/run': {
      post: {
        tags: ['Candidates'],
        summary: 'Run pipeline for candidates',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  keywords: {
                    type: 'array',
                    items: { type: 'string' },
                    description: 'Keyword-based names',
                  },
                  brandableNames: { type: 'array', items: { type: 'string' } },
                  closeoutDomains: { type: 'array', items: { type: 'string' } },
                  closeoutEntries: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        domain: { type: 'string' },
                        domainAge: { type: 'number' },
                        backlinks: { type: 'number' },
                        waybackSnapshots: { type: 'number' },
                      },
                      required: ['domain'],
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Pipeline run completed with results' },
          '400': { $ref: '#/components/responses/ValidationError' },
        },
      },
    },
    '/api/v1/runs': {
      get: {
        tags: ['Runs'],
        summary: 'List pipeline runs',
        parameters: [
          { name: 'since', in: 'query', schema: { type: 'string', format: 'date-time' } },
          { name: 'until', in: 'query', schema: { type: 'string', format: 'date-time' } },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 1000 } },
        ],
        responses: {
          '200': { description: 'List of pipeline runs' },
        },
      },
      post: {
        tags: ['Runs'],
        summary: 'Submit a pipeline run (sync or async)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  keywords: { type: 'array', items: { type: 'string' } },
                  brandableNames: { type: 'array', items: { type: 'string' } },
                  closeoutDomains: { type: 'array', items: { type: 'string' } },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Synchronous run completed' },
          '202': { description: 'Run queued (async mode)' },
          '400': { $ref: '#/components/responses/ValidationError' },
        },
      },
    },
    '/api/v1/runs/{runId}': {
      get: {
        tags: ['Runs'],
        summary: 'Get pipeline run details',
        parameters: [{ name: 'runId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': { description: 'Run details' },
          '404': { $ref: '#/components/responses/NotFound' },
        },
      },
    },
    '/api/v1/runs/{runId}/candidates': {
      get: {
        tags: ['Runs'],
        summary: 'Get candidates for a run',
        parameters: [{ name: 'runId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': { description: 'Candidates for the run' },
          '404': { $ref: '#/components/responses/NotFound' },
        },
      },
    },
    '/api/v1/runs/{runId}/stream': {
      get: {
        tags: ['Runs'],
        summary: 'SSE stream for live pipeline progress',
        parameters: [{ name: 'runId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': { description: 'Server-Sent Events stream' },
          '501': { description: 'SSE not available' },
        },
      },
    },
    '/api/v1/runs/{runId}/job': {
      get: {
        tags: ['Runs'],
        summary: 'Check job queue status for a run',
        parameters: [{ name: 'runId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': { description: 'Job status' },
          '404': { $ref: '#/components/responses/NotFound' },
        },
      },
    },
    '/api/v1/runs/prune': {
      post: {
        tags: ['Runs'],
        summary: 'Delete expired runs',
        responses: {
          '200': {
            description: 'Prune result',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    deleted: { type: 'integer' },
                    remaining: { type: 'integer' },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/api/v1/portfolio': {
      get: {
        tags: ['Portfolio'],
        summary: 'List portfolio entries',
        responses: {
          '200': {
            description: 'Portfolio entries',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    portfolio: {
                      type: 'array',
                      items: { $ref: '#/components/schemas/PortfolioEntry' },
                    },
                  },
                },
              },
            },
          },
        },
      },
      post: {
        tags: ['Portfolio'],
        summary: 'Add domain to portfolio',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/PortfolioInput' },
            },
          },
        },
        responses: {
          '201': { description: 'Portfolio entry created' },
          '400': { $ref: '#/components/responses/ValidationError' },
        },
      },
    },
    '/api/v1/portfolio/import': {
      post: {
        tags: ['Portfolio'],
        summary: 'Import registrar renewal dates and costs',
        description:
          'Accepts domain, YYYY-MM-DD renewalDate and renewalCost; optional acquiredAt, acquisitionCost and registrar. Invalid dates are refused. Omitted fields are explicitly labelled manual with zero recorded spend.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['domains'],
                properties: {
                  domains: {
                    type: 'array',
                    items: {
                      type: 'object',
                      required: ['domain', 'renewalDate', 'renewalCost'],
                      properties: {
                        domain: { type: 'string' },
                        renewalDate: { type: 'string', format: 'date' },
                        renewalCost: { type: 'number', minimum: 0 },
                        acquiredAt: { type: 'string', format: 'date' },
                        acquisitionCost: { type: 'number', minimum: 0 },
                        registrar: { type: 'string' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Import result with per-row errors',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    imported: { type: 'integer' },
                    errors: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          domain: { type: 'string' },
                          error: { type: 'string' },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          '400': { $ref: '#/components/responses/ValidationError' },
        },
      },
    },
    '/api/v1/portfolio/renewal-savings': {
      get: {
        tags: ['Portfolio'],
        summary: 'Renewal money actually avoided (never projected)',
        description:
          'Counts a drop only when it happened before the recorded renewal date and was not reversed by a later renewal.',
        responses: {
          '200': {
            description: 'Realised savings summary',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    realisedAvoidedRenewalEur: { type: 'number' },
                    count: { type: 'integer' },
                    available: { type: 'boolean' },
                    events: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          domain: { type: 'string' },
                          occurredAt: { type: 'string' },
                          renewalDate: { type: 'string' },
                          amountEur: { type: 'number' },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/api/v1/portfolio/{domain}': {
      delete: {
        tags: ['Portfolio'],
        summary: 'Remove domain from portfolio',
        parameters: [{ name: 'domain', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': { description: 'Domain removed' },
          '404': { $ref: '#/components/responses/NotFound' },
        },
      },
    },
    '/api/v1/score/{domain}': {
      get: {
        tags: ['Scoring'],
        summary: 'Score a single domain',
        parameters: [
          { name: 'domain', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'closeout', in: 'query', schema: { type: 'boolean' } },
          { name: 'age', in: 'query', schema: { type: 'number' } },
          { name: 'backlinks', in: 'query', schema: { type: 'number' } },
          { name: 'wayback', in: 'query', schema: { type: 'number' } },
        ],
        responses: {
          '200': { description: 'Score result with optional trademark gate verdict' },
          '400': { $ref: '#/components/responses/ValidationError' },
        },
      },
    },
    '/api/v1/feedback': {
      post: {
        tags: ['System'],
        summary: 'Send in-app feedback',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { message: { type: 'string' }, page: { type: 'string' } },
                required: ['message', 'page'],
              },
            },
          },
        },
        responses: {
          '201': { description: 'Stored' },
          '400': { $ref: '#/components/responses/ValidationError' },
        },
      },
    },
    '/api/v1/outcomes': {
      get: {
        tags: ['Portfolio'],
        summary: 'List outcomes',
        responses: {
          '200': { description: 'Outcomes list' },
        },
      },
      post: {
        tags: ['Portfolio'],
        summary: 'Record an outcome',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  portfolioId: { type: 'integer' },
                  type: { type: 'string', enum: ['sold', 'dropped', 'expired', 'renewed'] },
                  occurredAt: { type: 'string' },
                  salePriceEur: { type: 'number' },
                  listingPriceEur: { type: 'number' },
                  venue: { type: 'string' },
                },
                required: ['portfolioId', 'type', 'occurredAt'],
              },
            },
          },
        },
        responses: {
          '201': { description: 'Outcome recorded' },
          '400': { $ref: '#/components/responses/ValidationError' },
        },
      },
    },
    '/api/v1/auth': {
      get: {
        tags: ['System'],
        summary: 'Validate API key',
        responses: {
          '200': { description: 'Auth status' },
          '401': { description: 'Unauthorized' },
        },
      },
      post: {
        tags: ['System'],
        summary: 'Register a new workspace (Cloud edition only)',
        description:
          'Provisions a tenant with the free plan. The workspace is INERT until the owner proves the email address: the key is issued by the verification link (ADR-0107). With SIGNUP_EMAIL_VERIFICATION=optional the key is returned right away and the seat stays unverified — it can then never be claimed through single sign-on. Not available in the community edition.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name', 'email'],
                properties: {
                  name: { type: 'string', maxLength: 80 },
                  email: { type: 'string', format: 'email' },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Workspace created',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    tenantId: { type: 'string' },
                    key: {
                      type: 'string',
                      description: 'One-time admin API key (optional mode only)',
                    },
                    prefix: { type: 'string' },
                    verificationRequired: { type: 'boolean' },
                    message: { type: 'string' },
                  },
                },
              },
            },
          },
          '400': { $ref: '#/components/responses/ValidationError' },
          '503': { description: 'The verification email cannot be delivered (no SMTP transport)' },
        },
      },
    },
    '/api/v1/auth/verify-email': {
      post: {
        tags: ['System'],
        summary: 'Redeem the signup verification token',
        description:
          'Consumes the single-use token of the verification email: the workspace is activated, the email is recorded as proven, the keys issued before the proof are revoked and a new key is returned (ADR-0107).',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['token'],
                properties: { token: { type: 'string', minLength: 16, maxLength: 256 } },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Workspace activated',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    tenantId: { type: 'string' },
                    key: { type: 'string', description: 'One-time admin API key' },
                    prefix: { type: 'string' },
                    message: { type: 'string' },
                  },
                },
              },
            },
          },
          '400': { description: 'The token is invalid, expired or already used' },
        },
      },
    },
    '/api/v1/auth/resend-verification': {
      post: {
        tags: ['System'],
        summary: 'Ask for a new signup verification email',
        description:
          'The answer is always the same, whether the address has a workspace or not: the endpoint must not be an account oracle.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email'],
                properties: { email: { type: 'string', format: 'email' } },
              },
            },
          },
        },
        responses: {
          '202': { description: 'Accepted (always)' },
          '400': { $ref: '#/components/responses/ValidationError' },
        },
      },
    },
    '/api/v1/auth/recover': {
      post: {
        tags: ['System'],
        summary: 'Ask for an API key recovery email',
        description:
          'The key is shown exactly once and only its hash is stored: a lost key is replaced by a link to the address of the workspace. The answer is always the same. Mounted only when AUTH_RECOVERY_ENABLED is true (default).',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email'],
                properties: { email: { type: 'string', format: 'email' } },
              },
            },
          },
        },
        responses: {
          '202': { description: 'Accepted (always)' },
          '400': { $ref: '#/components/responses/ValidationError' },
        },
      },
    },
    '/api/v1/auth/recover/confirm': {
      post: {
        tags: ['System'],
        summary: 'Redeem the recovery token and receive a new API key',
        description:
          'The other keys of the workspace keep working: the recovery exists because a key was lost, and the surviving keys may be the machine credentials of the customer.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['token'],
                properties: { token: { type: 'string', minLength: 16, maxLength: 256 } },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'A new key was issued',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    tenantId: { type: 'string' },
                    key: { type: 'string', description: 'One-time admin API key' },
                    prefix: { type: 'string' },
                    message: { type: 'string' },
                  },
                },
              },
            },
          },
          '400': { description: 'The token is invalid, expired or already used' },
        },
      },
    },
    '/api/v1/auth/oidc/start': {
      get: {
        tags: ['System'],
        summary: 'Start the interactive SSO login (OIDC Authorization Code + PKCE, ADR-0062)',
        description:
          'Redirects the browser to the IdP authorization endpoint with a signed transient cookie holding the PKCE verifier. Mounted only when AUTH_PROVIDER=auth0 with client credentials; 404 otherwise.',
        responses: {
          '302': { description: 'Redirect to the IdP authorization endpoint' },
          '404': { description: 'Not mounted (SSO not configured)' },
        },
      },
    },
    '/api/v1/auth/oidc/callback': {
      get: {
        tags: ['System'],
        summary: 'OIDC callback — exchange the authorization code for a session',
        description:
          'Validates the state against the transient cookie, exchanges the code at the IdP, validates the ID token, and sets the httpOnly dominus_session cookie. Redirects to the SPA on success, or to the SPA with ?sso_error on failure.',
        parameters: [
          { name: 'code', in: 'query', required: true, schema: { type: 'string' } },
          { name: 'state', in: 'query', required: true, schema: { type: 'string' } },
        ],
        responses: {
          '302': {
            description: 'Redirect to the SPA (success or ?sso_error=authentication_failed)',
          },
        },
      },
    },
    '/api/v1/auth/oidc/me': {
      get: {
        tags: ['System'],
        summary: 'Return the current SSO session claims',
        responses: {
          '200': {
            description: 'Session claims',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    authenticated: { type: 'boolean' },
                    sub: { type: 'string' },
                    tenantId: { type: 'string', nullable: true },
                    role: { type: 'string', nullable: true },
                  },
                },
              },
            },
          },
          '401': { description: 'No valid session cookie' },
        },
      },
    },
    '/api/v1/auth/oidc/logout': {
      post: {
        tags: ['System'],
        summary: 'Clear the SSO session cookie',
        responses: {
          '204': { description: 'Session cookie cleared' },
        },
      },
    },
    '/api/v1/alerts': {
      get: {
        tags: ['Portfolio'],
        summary: 'List renewal alerts',
        responses: {
          '200': { description: 'Renewal alerts' },
        },
      },
    },
    '/api/v1/scheduler': {
      get: {
        tags: ['System'],
        summary: 'List scheduled jobs',
        responses: {
          '200': { description: 'Scheduler status' },
          '501': { description: 'Scheduler not enabled' },
        },
      },
    },
    '/api/v1/watchlist': {
      get: {
        tags: ['Watchlist'],
        summary: 'List watched domains',
        responses: {
          '200': { description: 'Watchlist entries' },
        },
      },
      post: {
        tags: ['Watchlist'],
        summary: 'Add domain to watchlist',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  domain: { type: 'string' },
                  tld: { type: 'string' },
                  maxPrice: { type: 'number' },
                  notes: { type: 'string' },
                },
                required: ['domain', 'tld'],
              },
            },
          },
        },
        responses: {
          '201': { description: 'Added to watchlist' },
          '400': { $ref: '#/components/responses/ValidationError' },
        },
      },
    },
    '/api/v1/bids': {
      get: {
        tags: ['Purchases'],
        summary: 'List bids',
        responses: {
          '200': { description: 'Bids list' },
        },
      },
    },
    '/api/v1/report': {
      get: {
        tags: ['Portfolio'],
        summary: 'Portfolio report',
        responses: {
          '200': { description: 'Portfolio report' },
        },
      },
    },
    '/api/v1/listings': {
      get: {
        tags: ['Sales'],
        summary: 'List active listings',
        responses: {
          '200': { description: 'Listings' },
        },
      },
      post: {
        tags: ['Sales'],
        summary: 'Create a listing',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  domain: { type: 'string' },
                  price: { type: 'number' },
                  marketplace: { type: 'string' },
                },
                required: ['domain', 'price'],
              },
            },
          },
        },
        responses: {
          '201': { description: 'Listing created' },
          '400': { $ref: '#/components/responses/ValidationError' },
        },
      },
    },
    '/api/v1/listings/{listingId}/offers/{offerId}/sell': {
      post: {
        tags: ['Sales'],
        summary: 'Complete a sale: accept an offer and record a sold outcome',
        description:
          'Transitions the listing to sold and the offer to accepted, then records a sold outcome with the full financials so the P&L realises the capital (ADR-0089).',
        parameters: [
          {
            name: 'listingId',
            in: 'path',
            required: true,
            schema: { type: 'integer' },
          },
          {
            name: 'offerId',
            in: 'path',
            required: true,
            schema: { type: 'integer' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['salePriceEur'],
                properties: {
                  salePriceEur: { type: 'number', minimum: 0 },
                  commissionPct: { type: 'number', minimum: 0, maximum: 100 },
                  venue: { type: 'string' },
                  notes: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Sale completed' },
          '400': { $ref: '#/components/responses/ValidationError' },
          '404': { description: 'Listing or offer not found' },
        },
      },
    },
    '/api/v1/registrar/tlds': {
      get: {
        tags: ['Registrar'],
        summary: 'List all TLDs covered by the registrar price catalog',
        responses: {
          '200': {
            description: 'TLD list',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    tlds: { type: 'array', items: { type: 'string' } },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/api/v1/registrar/registrars': {
      get: {
        tags: ['Registrar'],
        summary: 'List all registrars in the catalog',
        responses: {
          '200': {
            description: 'Registrar list',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    registrars: {
                      type: 'array',
                      items: {
                        type: 'string',
                        enum: [
                          'cloudflare',
                          'dynadot',
                          'porkbun',
                          'namecheap',
                          'ovh',
                          'namesilo',
                          'gandi',
                          'godaddy',
                          'manual',
                        ],
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/api/v1/registrar/tlds/{tld}': {
      get: {
        tags: ['Registrar'],
        summary: 'Price matrix for one TLD (registration, renewal, transfer prices per registrar)',
        parameters: [
          {
            name: 'tld',
            in: 'path',
            required: true,
            schema: { type: 'string', pattern: '^\\.[a-z0-9-]+$' },
          },
        ],
        responses: {
          '200': {
            description: 'TLD price matrix',
          },
          '404': { description: 'TLD not in catalog' },
        },
      },
    },
    '/api/v1/registrar/tco': {
      get: {
        tags: ['Registrar'],
        summary: 'TCO (total cost of ownership) comparison for a domain over a holding period',
        parameters: [
          {
            name: 'domain',
            in: 'query',
            required: true,
            schema: { type: 'string' },
          },
          {
            name: 'holdingYears',
            in: 'query',
            schema: { type: 'integer', minimum: 1, maximum: 20, default: 3 },
          },
        ],
        responses: {
          '200': {
            description: 'TCO comparison',
          },
        },
      },
    },
    '/api/v1/registrar/recommend': {
      get: {
        tags: ['Registrar'],
        summary: 'Recommended registrar for a domain (cheapest verified auto-purchase TCO)',
        parameters: [
          {
            name: 'domain',
            in: 'query',
            required: true,
            schema: { type: 'string' },
          },
          {
            name: 'holdingYears',
            in: 'query',
            schema: { type: 'integer', minimum: 1, maximum: 20, default: 3 },
          },
        ],
        responses: {
          '200': {
            description: 'Registrar recommendation',
          },
        },
      },
    },
    '/api/v1/tenant/credentials': {
      get: {
        tags: ['Tenant Credentials'],
        summary: 'List configured credential providers for the current tenant',
        description:
          'Returns metadata only (provider name, scope, updated at). Never returns secrets. Requires VAULT_ENCRYPTION_KEY to be set.',
        responses: {
          '200': {
            description: 'Credential metadata list',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    credentials: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          providerType: {
                            type: 'string',
                            enum: ['registrar', 'parking', 'adsense', 'gsc', 'marketplace'],
                          },
                          providerName: { type: 'string' },
                          accountId: { type: ['string', 'null'] },
                          credentialScope: { type: ['string', 'null'] },
                          updatedAt: { type: 'string', format: 'date-time' },
                          createdAt: { type: 'string', format: 'date-time' },
                          configured: { type: 'boolean' },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          '501': { $ref: '#/components/responses/ValidationError' },
        },
      },
    },
    '/api/v1/tenant/credentials/{providerType}/{providerName}': {
      put: {
        tags: ['Tenant Credentials'],
        summary: 'Store or replace a provider credential for the current tenant',
        description:
          'The secret is encrypted at rest (AES-256-GCM over a scrypt-derived key from VAULT_ENCRYPTION_KEY) and never returned in plaintext.',
        parameters: [
          {
            name: 'providerType',
            in: 'path',
            required: true,
            schema: {
              type: 'string',
              enum: ['registrar', 'parking', 'adsense', 'gsc', 'marketplace'],
            },
          },
          {
            name: 'providerName',
            in: 'path',
            required: true,
            schema: { type: 'string', minLength: 1, maxLength: 100 },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['secret'],
                properties: {
                  secret: { type: 'string', minLength: 1, maxLength: 10000 },
                  accountId: { type: ['string', 'null'], maxLength: 200 },
                  credentialScope: { type: ['string', 'null'], maxLength: 200 },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Credential stored',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    ok: { type: 'boolean' },
                    providerType: { type: 'string' },
                    providerName: { type: 'string' },
                    message: { type: 'string' },
                  },
                },
              },
            },
          },
          '501': { $ref: '#/components/responses/ValidationError' },
        },
      },
      delete: {
        tags: ['Tenant Credentials'],
        summary: 'Delete a provider credential for the current tenant',
        parameters: [
          {
            name: 'providerType',
            in: 'path',
            required: true,
            schema: {
              type: 'string',
              enum: ['registrar', 'parking', 'adsense', 'gsc', 'marketplace'],
            },
          },
          {
            name: 'providerName',
            in: 'path',
            required: true,
            schema: { type: 'string', minLength: 1, maxLength: 100 },
          },
        ],
        responses: {
          '200': {
            description: 'Credential deleted',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    ok: { type: 'boolean' },
                    deleted: { type: 'boolean' },
                  },
                },
              },
            },
          },
          '501': { $ref: '#/components/responses/ValidationError' },
        },
      },
    },
    '/api/v1/tenant/notifications': {
      get: {
        tags: ['Tenant Notifications'],
        summary: 'The notification channels of the current tenant',
        description:
          'The channels the alerts of this workspace are delivered to. The webhook URL is never returned: it is stored encrypted.',
        responses: {
          '200': {
            description: 'Notification channels',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    tenantId: { type: 'string' },
                    email: { type: ['string', 'null'] },
                    hasWebhook: { type: 'boolean' },
                    telegramChatId: { type: ['string', 'null'] },
                    enabled: { type: 'boolean' },
                  },
                },
              },
            },
          },
        },
      },
      put: {
        tags: ['Tenant Notifications'],
        summary: 'Store the notification channels of the current tenant',
        description:
          'The webhook URL is a bearer secret: it is encrypted at rest with the operator master key and never returned.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  email: { type: ['string', 'null'], format: 'email' },
                  webhookUrl: { type: ['string', 'null'], format: 'uri' },
                  telegramChatId: { type: ['string', 'null'] },
                  enabled: { type: 'boolean' },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Channels stored',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    tenantId: { type: 'string' },
                    email: { type: ['string', 'null'] },
                    hasWebhook: { type: 'boolean' },
                    telegramChatId: { type: ['string', 'null'] },
                    enabled: { type: 'boolean' },
                  },
                },
              },
            },
          },
          '400': { $ref: '#/components/responses/ValidationError' },
        },
      },
      delete: {
        tags: ['Tenant Notifications'],
        summary: 'Remove the notification channels of the current tenant',
        responses: {
          '200': {
            description: 'Channels removed',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { deleted: { type: 'boolean' } },
                },
              },
            },
          },
        },
      },
    },
    '/api/v1/tenant/notifications/calendar-feed': {
      post: {
        tags: ['Tenant Notifications'],
        summary: 'Create a new secret renewal-calendar feed URL (the previous one stops working)',
        responses: {
          '200': {
            description: 'The subscribable feed URL',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { url: { type: 'string' } } },
              },
            },
          },
          '503': { description: 'PUBLIC_APP_URL is not set' },
        },
      },
      delete: {
        tags: ['Tenant Notifications'],
        summary: 'Revoke the renewal-calendar feed URL',
        responses: { '200': { description: 'The feed is revoked' } },
      },
    },
    '/api/v1/tenant/notifications/test': {
      post: {
        tags: ['Tenant Notifications'],
        summary: 'Send a test alert to the channels of the current tenant',
        responses: {
          '200': {
            description: 'The channels the test was delivered to',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    channels: { type: 'array', items: { type: 'string' } },
                  },
                },
              },
            },
          },
          '409': { description: 'No channel is configured' },
        },
      },
    },
    '/api/v1/metrics': {
      get: {
        tags: ['System'],
        summary: 'Pipeline metrics',
        responses: {
          '200': { description: 'Metrics snapshot' },
        },
      },
    },
    '/api/health': {
      get: {
        tags: ['System'],
        summary: 'Health check',
        responses: {
          '200': {
            description: 'Service health',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    status: { type: 'string', enum: ['ok'] },
                    uptime: { type: 'number' },
                    version: { type: 'string' },
                    timestamp: { type: 'string', format: 'date-time' },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/api/health/providers': {
      get: {
        tags: ['System'],
        summary: 'Provider health check',
        responses: {
          '200': {
            description: 'Provider statuses',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    status: { type: 'string', enum: ['ok', 'degraded'] },
                    providers: { type: 'array', items: { type: 'object' } },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/public/domain/{domain}': {
      get: {
        tags: ['Public'],
        summary: 'Score a domain publicly (no auth required)',
        parameters: [{ name: 'domain', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': { description: 'Score result (JSON or HTML)' },
          '400': { $ref: '#/components/responses/ValidationError' },
        },
      },
    },
    '/public/renewal-check': {
      post: {
        tags: ['Public'],
        summary: 'Keep/drop/reprice on a pasted list of up to 10 domains, nothing stored',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  rows: {
                    type: 'array',
                    maxItems: 10,
                    items: {
                      type: 'object',
                      properties: {
                        domain: { type: 'string' },
                        renewalCost: { type: 'number' },
                        renewalDate: { type: 'string', format: 'date' },
                      },
                      required: ['domain', 'renewalCost'],
                    },
                  },
                },
                required: ['rows'],
              },
            },
          },
        },
        responses: {
          '200': { description: 'Verdicts and projected saving' },
          '400': { $ref: '#/components/responses/ValidationError' },
        },
      },
    },
    '/public/scores': {
      post: {
        tags: ['Public'],
        summary: 'Create a shareable score snapshot',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  domain: { type: 'string' },
                },
                required: ['domain'],
              },
            },
          },
        },
        responses: {
          '201': { description: 'Score snapshot created with slug URL' },
          '400': { $ref: '#/components/responses/ValidationError' },
        },
      },
    },
    '/public/s/{slug}': {
      get: {
        tags: ['Public'],
        summary: 'Get shareable score by slug',
        parameters: [{ name: 'slug', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': { description: 'Score data (JSON or HTML)' },
          '404': { $ref: '#/components/responses/NotFound' },
        },
      },
    },
    '/public/compare/{slug1}/{slug2}': {
      get: {
        tags: ['Public'],
        summary: 'Compare two scored domains',
        parameters: [
          { name: 'slug1', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'slug2', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: {
          '200': { description: 'Comparison data (JSON or HTML)' },
          '404': { $ref: '#/components/responses/NotFound' },
        },
      },
    },
    '/public/sitemap.xml': {
      get: {
        tags: ['Public'],
        summary: 'Sitemap for shareable scores',
        responses: {
          '200': {
            description: 'XML sitemap',
            content: { 'application/xml': { schema: { type: 'string' } } },
          },
        },
      },
    },
    '/public/legal': {
      get: {
        tags: ['Public'],
        summary: 'Legal notice, terms of service and privacy notice (no auth required)',
        description:
          'The legal surface of this deployment, as structured data. In the community edition the documents describe the self-hosted deployment; in cloud mode they describe the managed service and the operator identity.',
        responses: {
          '200': {
            description: 'Legal documents and the operator identity',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    mode: { type: 'string', enum: ['cloud', 'community'] },
                    identity: { type: 'object' },
                    documents: { type: 'array', items: { type: 'object' } },
                  },
                },
              },
            },
          },
          '404': { description: 'Legal documents are not configured' },
        },
      },
    },
    '/api/v1/admin/tenants/{tenantId}/suspend': {
      post: {
        tags: ['Admin'],
        summary: 'Suspend a tenant (operator lifecycle, ADR-0057)',
        description:
          'Rejects the tenant with 403 TENANT_SUSPENDED on every protected route except /billing (payment escape hatch). Requires the admin role.',
        parameters: [
          {
            name: 'tenantId',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { reason: { type: 'string', maxLength: 500 } },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Updated tenant admin flag',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/TenantAdminFlag' } },
            },
          },
          '403': { $ref: '#/components/responses/Forbidden' },
        },
      },
    },
    '/api/v1/admin/tenants/{tenantId}/unsuspend': {
      post: {
        tags: ['Admin'],
        summary: 'Lift a tenant suspension (ADR-0057)',
        parameters: [
          {
            name: 'tenantId',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          '200': {
            description: 'Updated tenant admin flag (or null when no row exists)',
            content: {
              'application/json': {
                schema: {
                  oneOf: [{ $ref: '#/components/schemas/TenantAdminFlag' }, { type: 'null' }],
                },
              },
            },
          },
          '403': { $ref: '#/components/responses/Forbidden' },
        },
      },
    },
    '/api/v1/admin/tenants/{tenantId}/plan-override': {
      post: {
        tags: ['Admin'],
        summary: 'Set or clear a tenant plan override (ADR-0057)',
        description:
          'A non-null plan wins over the subscription-derived effective plan at the metering chokepoints. Send plan: null to clear.',
        parameters: [
          {
            name: 'tenantId',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  plan: {
                    type: 'string',
                    enum: ['free', 'pro', 'team', 'enterprise'],
                    nullable: true,
                  },
                },
                required: ['plan'],
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Updated tenant admin flag (or null when no row exists)',
            content: {
              'application/json': {
                schema: {
                  oneOf: [{ $ref: '#/components/schemas/TenantAdminFlag' }, { type: 'null' }],
                },
              },
            },
          },
          '403': { $ref: '#/components/responses/Forbidden' },
        },
      },
    },
    '/api/v1/admin/tenants/{tenantId}/usage': {
      get: {
        tags: ['Admin'],
        summary: 'Daily usage series for one tenant (ADR-0057)',
        parameters: [
          {
            name: 'tenantId',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
          {
            name: 'days',
            in: 'query',
            required: false,
            schema: { type: 'integer', minimum: 1, maximum: 365, default: 30 },
          },
        ],
        responses: {
          '200': {
            description: 'Daily aggregated usage points',
            content: {
              'application/json': {
                schema: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      date: { type: 'string', example: '2026-08-01' },
                      feature: { type: 'string' },
                      amount: { type: 'number' },
                    },
                  },
                },
              },
            },
          },
          '403': { $ref: '#/components/responses/Forbidden' },
        },
      },
    },
  }),
  components: {
    schemas: {
      Candidate: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          domain: { type: 'string' },
          tld: { type: 'string' },
          source: { type: 'string' },
          status: { type: 'string' },
          pipelineRunId: { type: 'string' },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
      PortfolioEntry: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          domain: { type: 'string' },
          tld: { type: 'string' },
          acquiredAt: { type: 'string', format: 'date-time' },
          renewalDate: { type: 'string', format: 'date-time' },
          acquisitionCost: { type: 'number' },
          renewalCost: { type: 'number' },
          registrar: { type: 'string' },
          dropVerdict: { type: 'string' },
          notes: { type: 'string' },
        },
      },
      PortfolioInput: {
        type: 'object',
        properties: {
          domain: { type: 'string' },
          tld: { type: 'string' },
          acquiredAt: { type: 'string' },
          renewalDate: { type: 'string' },
          acquisitionCost: { type: 'number' },
          renewalCost: { type: 'number' },
          registrar: { type: 'string' },
          notes: { type: 'string' },
        },
        required: [
          'domain',
          'tld',
          'acquiredAt',
          'renewalDate',
          'acquisitionCost',
          'renewalCost',
          'registrar',
        ],
      },
      ScoreResult: {
        type: 'object',
        properties: {
          domain: { type: 'string' },
          expectedValue: { type: 'number' },
          confidence: { type: 'number' },
          suggestedBuyMax: { type: 'number' },
          suggestedListPrice: { type: 'number' },
          weightedScore: { type: 'number' },
          recommended: { type: 'boolean' },
          scoredAt: { type: 'string', format: 'date-time' },
          breakdown: { type: 'object' },
          signalStatus: { type: 'array', items: { type: 'object' } },
        },
      },
      ApiError: {
        type: 'object',
        properties: {
          error: {
            type: 'object',
            properties: {
              code: { type: 'string' },
              message: { type: 'string' },
            },
            required: ['code', 'message'],
          },
        },
        required: ['error'],
      },
      TenantAdminFlag: {
        type: 'object',
        description: 'Operator-managed tenant state (ADR-0057).',
        properties: {
          tenantId: { type: 'string' },
          suspendedAt: { type: 'string', format: 'date-time', nullable: true },
          suspendedReason: { type: 'string', nullable: true },
          planOverride: {
            type: 'string',
            enum: ['free', 'pro', 'team', 'enterprise'],
            nullable: true,
          },
          updatedAt: { type: 'string', format: 'date-time', nullable: true },
        },
        required: ['tenantId'],
      },
    },
    responses: {
      ValidationError: {
        description: 'Validation error',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ApiError' },
          },
        },
      },
      NotFound: {
        description: 'Resource not found',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ApiError' },
          },
        },
      },
      Forbidden: {
        description: 'Insufficient role (admin surface) or suspended tenant',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ApiError' },
          },
        },
      },
    },
    securitySchemes: {
      ApiKeyAuth: {
        type: 'http',
        scheme: 'bearer',
        description: 'API key authentication. Send a valid API key in the Authorization header.',
      },
    },
  },
  security: [{ ApiKeyAuth: [] }],
};
