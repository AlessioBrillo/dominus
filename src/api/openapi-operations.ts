// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Compact operation table for the OpenAPI document.
 *
 * Detailed schemas for the core flows are written by hand in openapi-spec.ts.
 * Everything else the server mounts is declared here once, as one line per
 * operation, so the contract cannot silently fall behind the routers. The
 * coverage test (src/api/__tests__/openapi-coverage.test.ts) reads the real
 * routers and fails when an operation is missing here or in the hand-written
 * part, or documented but not implemented.
 */

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

interface OperationSpec {
  tag: string;
  summary: string;
  /** Longer explanation, appended to the role note. */
  description?: string;
  /** Request has a JSON body. */
  body?: boolean;
  /** Required caller role beyond authentication. */
  role?: 'admin' | 'operator';
  /** Query parameters. */
  query?: readonly string[];
  /** Success status (default 200). */
  success?: '200' | '201' | '204';
}

/** [method, path (without /api/v1), spec] */
type Row = readonly [Method, string, OperationSpec];

const ROWS: readonly Row[] = [
  // Identity
  ['get', '/me', { tag: 'Identity', summary: 'Effective identity of the caller (role, tenant)' }],

  // Data-subject rights (GDPR art. 15 and 17)
  [
    'get',
    '/tenant/export',
    {
      tag: 'Data rights',
      summary: 'Export everything the service holds about the caller tenant (GDPR art. 15)',
      role: 'admin',
    },
  ],
  [
    'delete',
    '/tenant',
    {
      tag: 'Data rights',
      summary: 'Erase everything the service holds about the caller tenant (GDPR art. 17)',
      body: true,
      role: 'admin',
    },
  ],

  // Team
  ['get', '/team', { tag: 'Team', summary: 'Seat usage, members and pending invitations' }],
  [
    'post',
    '/team/invite',
    {
      tag: 'Team',
      summary:
        'Invite by email (returns a one-time link; emails it when SMTP is configured) or, legacy, by user id',
      body: true,
      role: 'admin',
      success: '201',
    },
  ],
  [
    'delete',
    '/team/invitations/{id}',
    { tag: 'Team', summary: 'Revoke a pending invitation', role: 'admin', success: '204' },
  ],
  [
    'post',
    '/team/accept',
    { tag: 'Team', summary: 'Activate the caller own pending seat (legacy)' },
  ],
  [
    'patch',
    '/team/{userId}/role',
    { tag: 'Team', summary: 'Change a member role', body: true, role: 'admin' },
  ],
  ['delete', '/team/{userId}', { tag: 'Team', summary: 'Remove a member', role: 'admin' }],

  // API keys
  [
    'get',
    '/keys',
    { tag: 'API keys', summary: 'List API keys of the tenant (prefix only)', role: 'admin' },
  ],
  [
    'post',
    '/keys',
    {
      tag: 'API keys',
      summary: 'Create an API key; the secret is returned once',
      body: true,
      role: 'admin',
      success: '201',
    },
  ],
  [
    'delete',
    '/keys/{id}',
    { tag: 'API keys', summary: 'Revoke an API key', role: 'admin', success: '204' },
  ],

  // Billing and usage
  ['get', '/billing', { tag: 'Billing', summary: 'Subscription, plan and billing status' }],
  [
    'post',
    '/billing/checkout',
    { tag: 'Billing', summary: 'Start a Stripe checkout session', body: true },
  ],
  ['post', '/billing/portal', { tag: 'Billing', summary: 'Open the Stripe customer portal' }],
  [
    'post',
    '/billing/subscription',
    {
      tag: 'Billing',
      summary: 'Change the plan or cancel the subscription',
      description:
        'Mutates the EXISTING Stripe subscription: a plan change never opens a second one ' +
        '(ADR-0103). The plan is granted when the payment provider confirms the change.',
      body: true,
    },
  ],
  ['get', '/usage', { tag: 'Usage', summary: 'Metered usage for the current period' }],
  ['get', '/usage/history', { tag: 'Usage', summary: 'Usage history by day' }],
  ['get', '/usage/limits', { tag: 'Usage', summary: 'Plan limits' }],
  ['post', '/usage/record', { tag: 'Usage', summary: 'Record a usage unit', body: true }],

  // Operator panel (cross-tenant)
  [
    'get',
    '/admin/overview',
    { tag: 'Operator', summary: 'Platform-wide totals', role: 'operator' },
  ],
  [
    'get',
    '/admin/tenants',
    { tag: 'Operator', summary: 'Tenants with plan and usage', role: 'operator' },
  ],
  [
    'get',
    '/admin/tenants/{tenantId}',
    { tag: 'Operator', summary: 'Tenant detail with operator flags', role: 'operator' },
  ],
  [
    'get',
    '/admin/tenants/{tenantId}/custom-prices',
    { tag: 'Operator', summary: 'Custom Stripe prices of a tenant', role: 'operator' },
  ],
  [
    'post',
    '/admin/tenants/{tenantId}/custom-prices',
    {
      tag: 'Operator',
      summary: 'Register a custom Stripe price for a tenant',
      body: true,
      role: 'operator',
      success: '201',
    },
  ],
  [
    'get',
    '/admin/custom-prices/{priceId}',
    { tag: 'Operator', summary: 'Look up a custom price', role: 'operator' },
  ],
  [
    'delete',
    '/admin/custom-prices/{priceId}',
    { tag: 'Operator', summary: 'Delete a custom price', role: 'operator', success: '204' },
  ],

  // Alerts
  [
    'post',
    '/alerts/acknowledge-all',
    { tag: 'Portfolio', summary: 'Acknowledge all (or one domain) alerts', body: true },
  ],
  ['post', '/alerts/run', { tag: 'Portfolio', summary: 'Run the renewal check now' }],
  ['post', '/alerts/{id}/acknowledge', { tag: 'Portfolio', summary: 'Acknowledge one alert' }],

  // Mobile shell (ADR-0114, ADR-0116)
  [
    'get',
    '/mobile/today',
    {
      tag: 'Mobile',
      summary: 'The decision inbox: alerts, renewals and watchlist changes in one response',
      description: 'ADR-0115: states which evidence is available instead of implying an appraisal.',
    },
  ],
  [
    'post',
    '/mobile/devices',
    {
      tag: 'Mobile',
      summary: 'Mint a revocable per-device token (returned once, stored hashed)',
      body: true,
      success: '201',
    },
  ],
  ['get', '/mobile/devices', { tag: 'Mobile', summary: 'List the caller tenant devices' }],
  [
    'delete',
    '/mobile/devices/{id}',
    { tag: 'Mobile', summary: 'Revoke a device and its push subscriptions' },
  ],
  [
    'get',
    '/mobile/push',
    { tag: 'Mobile', summary: 'VAPID public key and the tenant push subscriptions' },
  ],
  [
    'put',
    '/mobile/push',
    {
      tag: 'Mobile',
      summary: 'Subscribe a browser or device to the tenant alert topics',
      body: true,
    },
  ],
  ['delete', '/mobile/push/{id}', { tag: 'Mobile', summary: 'Remove a push subscription' }],

  // Analytics and reports
  ['get', '/analytics/accuracy', { tag: 'Analytics', summary: 'Prediction accuracy report' }],
  ['get', '/analytics/pnl', { tag: 'Analytics', summary: 'Portfolio profit and loss' }],
  ['post', '/analytics/refresh', { tag: 'Analytics', summary: 'Recompute accuracy scores' }],
  ['get', '/report', { tag: 'Reports', summary: 'Portfolio report' }],
  ['get', '/report/risk', { tag: 'Reports', summary: 'Renewal and concentration risk' }],
  ['get', '/report/roi', { tag: 'Reports', summary: 'Return on investment by domain' }],
  ['get', '/report/tld', { tag: 'Reports', summary: 'Breakdown by TLD' }],

  // Scoring feedback
  [
    'post',
    '/backtest/auto-tune',
    { tag: 'Scoring', summary: 'Tune scoring weights from outcomes', body: true },
  ],
  ['post', '/backtest/report', { tag: 'Scoring', summary: 'Backtest report', body: true }],
  [
    'post',
    '/backtest/snapshot',
    { tag: 'Scoring', summary: 'Snapshot the current weights', body: true },
  ],
  [
    'post',
    '/backtest/suggest-weights',
    { tag: 'Scoring', summary: 'Suggest weight adjustments', body: true },
  ],

  // Bids and purchases
  ['get', '/bids/pending', { tag: 'Purchases', summary: 'Pending bids' }],
  ['get', '/bids/{domain}', { tag: 'Purchases', summary: 'Bids for a domain' }],
  [
    'post',
    '/bids/place',
    { tag: 'Purchases', summary: 'Record a placed bid', body: true, success: '201' },
  ],
  ['post', '/bids/resolve', { tag: 'Purchases', summary: 'Resolve a bid (won/lost)', body: true }],
  [
    'get',
    '/purchase/preflight',
    {
      tag: 'Purchases',
      summary: 'Pre-purchase checks (availability, trademark, budget)',
      query: ['domain'],
    },
  ],
  [
    'get',
    '/purchase/price',
    { tag: 'Purchases', summary: 'Registrar price quote', query: ['domain'] },
  ],
  [
    'post',
    '/purchase/execute',
    { tag: 'Purchases', summary: 'Buy a domain through the registrar', body: true },
  ],

  // Post-acquisition automation (ADR-0083)
  [
    'get',
    '/automation/settings',
    {
      tag: 'Automation',
      summary: 'Kill switch, dry-run flag and this tenant opt-in of the automation pipeline',
    },
  ],
  [
    'put',
    '/automation/settings',
    {
      tag: 'Automation',
      summary: 'Enable/disable automation and dry-run for this tenant',
      body: true,
    },
  ],
  [
    'get',
    '/automation/steps',
    {
      tag: 'Automation',
      summary: 'Journal of post-acquisition pipeline steps',
      query: ['domain', 'status', 'limit'],
    },
  ],
  [
    'get',
    '/automation/audit',
    {
      tag: 'Automation',
      summary: 'Audit trail of autonomous automation actions',
      query: ['limit'],
    },
  ],
  [
    'post',
    '/automation/run',
    {
      tag: 'Automation',
      summary: 'Run or resume the post-acquisition pipeline for a domain',
      body: true,
    },
  ],
  [
    'post',
    '/automation/reset',
    { tag: 'Automation', summary: 'Reset a step (or the whole pipeline) for a domain', body: true },
  ],

  // Pipeline
  [
    'post',
    '/candidates/run',
    { tag: 'Candidates', summary: 'Run the pipeline for candidates', body: true },
  ],
  [
    'delete',
    '/runs/{runId}',
    { tag: 'Runs', summary: 'Delete a run of the tenant', role: 'admin', success: '204' },
  ],
  ['get', '/funnel/{runId}', { tag: 'Runs', summary: 'Acquisition funnel of a run' }],
  ['post', '/funnel/{runId}/generate', { tag: 'Runs', summary: 'Generate the funnel for a run' }],

  // Carry-cost sustainability (ADR-0083, M5)
  [
    'get',
    '/sustainability',
    { tag: 'Portfolio', summary: 'Carry-cost verdicts for the portfolio' },
  ],
  [
    'get',
    '/sustainability/{domain}',
    { tag: 'Portfolio', summary: 'Carry-cost verdict for one portfolio domain' },
  ],

  // Listings and offers
  [
    'get',
    '/listings/settings',
    { tag: 'Sales', summary: 'Tenant listing policy (base price and offer rules)' },
  ],
  [
    'put',
    '/listings/settings',
    { tag: 'Sales', summary: 'Update the tenant listing policy', body: true },
  ],
  ['get', '/listings/{id}', { tag: 'Sales', summary: 'Listing detail' }],
  ['patch', '/listings/{id}', { tag: 'Sales', summary: 'Update a listing', body: true }],
  ['delete', '/listings/{id}', { tag: 'Sales', summary: 'Delete a listing', success: '204' }],
  ['post', '/listings/sync', { tag: 'Sales', summary: 'Sync listing state with the provider' }],
  ['post', '/listings/{id}/publish', { tag: 'Sales', summary: 'Mark a listing as listed' }],
  ['get', '/listings/{id}/offers', { tag: 'Sales', summary: 'Offers on a listing' }],
  [
    'post',
    '/listings/{id}/offers',
    { tag: 'Sales', summary: 'Record an offer', body: true, success: '201' },
  ],
  [
    'post',
    '/listings/{listingId}/offers/{offerId}/accept',
    { tag: 'Sales', summary: 'Accept an offer' },
  ],
  [
    'post',
    '/listings/{listingId}/offers/{offerId}/decline',
    { tag: 'Sales', summary: 'Decline an offer' },
  ],

  // Onboarding
  ['get', '/onboarding/state', { tag: 'Onboarding', summary: 'Wizard state' }],
  ['patch', '/onboarding/state', { tag: 'Onboarding', summary: 'Update wizard state', body: true }],
  ['post', '/onboarding/sample-run', { tag: 'Onboarding', summary: 'Run the sample pipeline' }],
  [
    'post',
    '/onboarding/portfolio/import',
    { tag: 'Onboarding', summary: 'Import and score a domain list', body: true },
  ],

  // Outcomes
  [
    'get',
    '/outcomes/stats/{domain}',
    { tag: 'Portfolio', summary: 'Outcome statistics for a domain' },
  ],

  // Portfolio
  ['post', '/portfolio/rescore', { tag: 'Portfolio', summary: 'Rescore the portfolio' }],
  [
    'post',
    '/portfolio/verdicts',
    { tag: 'Portfolio', summary: 'Compute keep/drop/reprice verdicts', body: true },
  ],
  [
    'patch',
    '/portfolio/{domain}',
    { tag: 'Portfolio', summary: 'Update a portfolio entry', body: true },
  ],
  [
    'delete',
    '/portfolio/{domain}',
    { tag: 'Portfolio', summary: 'Remove a portfolio entry', success: '204' },
  ],
  [
    'post',
    '/portfolio/import/preview',
    {
      tag: 'Portfolio',
      summary: 'Dry-run a registrar CSV import',
      description:
        'Normalises GoDaddy, Namecheap, Cloudflare or canonical CSV rows into portfolio import rows without writing anything. The operator-supplied default renewal cost and every warning are returned for review.',
      body: true,
    },
  ],
  [
    'patch',
    '/portfolio/{domain}/verdict',
    { tag: 'Portfolio', summary: 'Record your decision for a domain', body: true },
  ],
  [
    'post',
    '/portfolio/{domain}/renewal',
    {
      tag: 'Portfolio',
      summary: 'Say whether a past-due domain was renewed',
      body: true,
    },
  ],
  ['get', '/portfolio/{domain}/outcomes', { tag: 'Portfolio', summary: 'Outcomes for a domain' }],
  [
    'post',
    '/portfolio/{domain}/outcomes',
    { tag: 'Portfolio', summary: 'Record an outcome for a domain', body: true, success: '201' },
  ],
  [
    'get',
    '/portfolio/{domain}/outcomes/stats',
    { tag: 'Portfolio', summary: 'Outcome statistics for a domain' },
  ],

  // System
  ['get', '/providers/status', { tag: 'System', summary: 'Provider health and configuration' }],
  ['post', '/scheduler/run/{job}', { tag: 'System', summary: 'Run a scheduled job now' }],
  ['get', '/system/worker', { tag: 'System', summary: 'Job worker status' }],

  // Watchlist
  ['get', '/watchlist/{domain}', { tag: 'Watchlist', summary: 'Watchlist entry' }],
  ['delete', '/watchlist/{domain}', { tag: 'Watchlist', summary: 'Remove from the watchlist' }],
  ['post', '/watchlist/poll', { tag: 'Watchlist', summary: 'Poll watched domains now' }],
];

function operationFor(path: string, spec: OperationSpec): Record<string, unknown> {
  const pathParams = [...path.matchAll(/\{(\w+)\}/g)].map((m) => ({
    name: m[1],
    in: 'path',
    required: true,
    schema: { type: 'string' },
  }));
  const queryParams = (spec.query ?? []).map((name) => ({
    name,
    in: 'query',
    required: true,
    schema: { type: 'string' },
  }));
  const success = spec.success ?? '200';
  const roleNote =
    spec.role === 'operator'
      ? ' Requires the platform operator role (OPERATOR_SUBJECTS).'
      : spec.role === 'admin'
        ? ' Requires the tenant admin role.'
        : '';
  const description = [roleNote.trim(), spec.description].filter(Boolean).join(' ');
  return {
    tags: [spec.tag],
    summary: spec.summary,
    ...(description ? { description } : {}),
    ...(pathParams.length + queryParams.length > 0
      ? { parameters: [...pathParams, ...queryParams] }
      : {}),
    ...(spec.body
      ? {
          requestBody: {
            required: true,
            content: { 'application/json': { schema: { type: 'object' } } },
          },
        }
      : {}),
    responses: {
      [success]: { description: success === '204' ? 'No content' : 'Success' },
      ...(spec.body ? { '400': { $ref: '#/components/responses/ValidationError' } } : {}),
      ...(path.includes('{') ? { '404': { $ref: '#/components/responses/NotFound' } } : {}),
      ...(spec.role ? { '403': { description: 'Insufficient role' } } : {}),
    },
  };
}

/**
 * Adds every table operation that the hand-written paths do not already
 * define. Hand-written entries win, so a detailed schema is never replaced.
 */
export function withTableOperations(
  handWritten: Record<string, Record<string, unknown>>,
): Record<string, Record<string, unknown>> {
  const paths: Record<string, Record<string, unknown>> = { ...handWritten };
  for (const [method, path, spec] of ROWS) {
    const key = `/api/v1${path}`;
    const item = { ...(paths[key] ?? {}) };
    if (!item[method]) item[method] = operationFor(path, spec);
    paths[key] = item;
  }
  return paths;
}
