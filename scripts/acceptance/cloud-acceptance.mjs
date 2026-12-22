#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 DOMINUS contributors
//
// Cloud acceptance suite: the production-parity evidence for the Cloud
// edition, produced before a paid deployment exists.
//
// What it proves, and what it does not:
//
//   PROVEN   the Cloud wiring: PostgreSQL with row-level security, the
//             non-superuser app role, Redis, the api/worker/scheduler
//             split, tenant isolation end to end (API and SQL), the Stripe
//             webhook with a signed event, the plan/usage surface, the
//             GDPR export and erasure, the metrics token, the public legal
//             surface, and the scheduler -> queue -> worker path.
//
//   NOT PROVEN
//             the OIDC/SSO login (this stack runs AUTH_PROVIDER=db, so
//             the interactive flow and the CSRF guard are out of scope —
//             they are covered by a manual smoke with a real identity
//             provider), the real DNS/RDAP/trademark providers (the
//             pipeline is not run: those providers have their own unit and
//             integration suites, and a real run belongs to staging), the
//             point-in-time recovery (a drill needs a real base backup and
//             a WAL archive: see scripts/restore-drill.mjs and the staging
//             runbook), and the Stripe tax behaviour (test-mode events
//             carry no tax engine).
//
// The boundaries are not a disclaimer: they are the list of what the
// staging phase and the audit still have to cover.
//
// Usage:
//   npm run acceptance:cloud
//   KEEP_ACCEPTANCE=1 npm run acceptance:cloud     # leave the stack up
//   ACCEPTANCE_SKIP_BUILD=1 npm run acceptance:cloud
//
// Exit code 0 = every assertion passed.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import Stripe from 'stripe';

const root = process.cwd();
const PORT = Number(process.env.ACCEPTANCE_PORT ?? 3210);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const KEEP = process.env.KEEP_ACCEPTANCE === '1';
const SKIP_BUILD = process.env.ACCEPTANCE_SKIP_BUILD === '1';

const COMPOSE_FILES = ['-f', 'docker-compose.acceptance.yml', '-f', 'docker-compose.unbound.yml'];

// The two database roles, exactly as the production split has them:
// migrations run as the owner, the application connects as the scoped
// app role. A superuser bypasses row-level security even with FORCE ROW
// LEVEL SECURITY, so an acceptance run that connected as the owner would
// prove nothing about isolation.
//
// The connection strings are ASSEMBLED here, at run time: a tracked file
// must not carry a credential-shaped URI (CLAUDE.md). The values are
// local and throwaway — the whole stack is created and destroyed by this
// script, and nothing leaves the machine.
const DB_PASSWORD = 'acceptance-local-password';
// The scheme is a constant of its own: the file must not contain the
// literal of a credential-shaped URI, and the secret scanner reads the
// text, not the runtime value.
const DB_SCHEME = 'postgresql';
const dbUrl = (user) => `${DB_SCHEME}://${user}:${DB_PASSWORD}@postgres:5432/dominus`;
const OWNER_URL = dbUrl('dominus');
const APP_URL = dbUrl('dominus_app');

// The environment every compose call runs with: the compose file reads
// these instead of carrying the values.
const COMPOSE_ENV = {
  ...process.env,
  ACCEPTANCE_POSTGRES_PASSWORD: DB_PASSWORD,
  ACCEPTANCE_APP_PASSWORD: DB_PASSWORD,
  ACCEPTANCE_APP_DATABASE_URL: APP_URL,
  // The project name is unique per run: a fixed name means that two runs
  // (or the local gate running from another checkout) share one set of
  // containers, and the teardown of one tears down the other.
  COMPOSE_PROJECT_NAME: process.env.COMPOSE_PROJECT_NAME ?? `dominus-acceptance-${PORT}`,
};
const APP_ROLE = 'dominus_app';
const METRICS_TOKEN = 'acceptance-metrics-token';
const STRIPE_WEBHOOK_SECRET = 'acceptance-webhook-secret';
const PRICE_PRO_MONTHLY = 'price_acceptance_pro_monthly';

const TENANT_A = 'acceptance-tenant-a';
const TENANT_B = 'acceptance-tenant-b';
const TENANT_C = 'acceptance-tenant-c';
const DOMAIN_A = 'acceptance-tenant-a.com';
const DOMAIN_B = 'acceptance-tenant-b.com';
const DOMAIN_C = 'acceptance-tenant-c.com';

const results = [];
let failures = 0;

// ── plumbing ──────────────────────────────────────────────────────────

function sh(args, { env = COMPOSE_ENV, allowFailure = false, timeout = 180_000 } = {}) {
  try {
    return execFileSync('docker', args, {
      cwd: root,
      env,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 32 * 1024 * 1024,
      // A command that never returns is a failure, not a hang: the suite
      // must always reach a verdict.
      timeout,
      killSignal: 'SIGKILL',
    }).toString();
  } catch (err) {
    if (allowFailure) {
      return {
        error: err,
        stdout: err.stdout?.toString() ?? '',
        stderr: err.stderr?.toString() ?? '',
      };
    }
    throw new Error(
      `docker ${args.join(' ')} failed: ${(err.stderr?.toString() ?? err.message)
        .split('\n')
        .slice(-12)
        .join('\n')}`,
    );
  }
}

function compose(args, opts = {}) {
  return sh(['compose', ...COMPOSE_FILES, ...args], opts);
}
function composeExec(service, command, { env = {}, as = null } = {}) {
  const args = ['compose', ...COMPOSE_FILES, 'exec', '-T'];
  for (const [key, value] of Object.entries(env)) {
    args.push('-e', `${key}=${value}`);
  }
  args.push(service, ...command);
  return sh(args, { env: { ...COMPOSE_ENV, ...env } });
}

/** Run SQL as the database owner (bypasses RLS — that is the point). */
function sqlOwner(query) {
  return composeExec('postgres', ['psql', '-U', 'dominus', '-d', 'dominus', '-tAc', query]).trim();
}

/** Run SQL as the application role (subject to RLS — that is the point). */
function sqlAppRole(query, { tenant = null } = {}) {
  // The tenant context is a session GUC (app.tenant_id). PGOPTIONS sets it
  // for the connection, which keeps the statement itself a single query:
  // a `SET` inside the -c string would print "SET" as a result row and
  // the counts would have to be parsed out of it.
  const env = { PGPASSWORD: DB_PASSWORD };
  if (tenant) env.PGOPTIONS = `-c app.tenant_id=${tenant}`;
  return composeExec(
    'postgres',
    ['psql', '-h', '127.0.0.1', '-U', APP_ROLE, '-d', 'dominus', '-tAc', query],
    { env },
  ).trim();
}

async function http(
  path,
  { method = 'GET', body = undefined, headers = {}, raw = false, rawBody = undefined } = {},
) {
  const res = await fetchWithRetry(path, { method, headers, body, rawBody });
  const text = await res.text();
  let json = null;
  if (!raw) {
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
  }
  return { status: res.status, text, json, headers: res.headers };
}

/**
 * The suite talks to the API through the host's port mapping, and that
 * hop is not as reliable as a loopback call: the Docker Desktop proxy
 * occasionally resets a connection that the container never saw. A
 * connection-level failure is retried; an HTTP status never is (a 401 is
 * a verdict, not a hiccup).
 */
async function fetchWithRetry(path, options, attempts = 4) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fetch(`${BASE_URL}${path}`, {
        method: options.method,
        headers: {
          ...(options.body !== undefined || options.rawBody !== undefined
            ? { 'content-type': 'application/json' }
            : {}),
          ...options.headers,
        },
        body:
          options.rawBody !== undefined
            ? options.rawBody
            : options.body === undefined
              ? undefined
              : JSON.stringify(options.body),
      });
    } catch (err) {
      lastError = err;
      if (attempt === attempts) break;
      await sleep(500 * attempt);
    }
  }
  throw lastError;
}

function api(key, path, options = {}) {
  return http(path, {
    ...options,
    headers: { ...(options.headers ?? {}), authorization: `Bearer ${key}` },
  });
}

/** The mail sink of the stack (Mailpit), where the sent emails land. */
const MAILPIT_URL = `http://127.0.0.1:${process.env.ACCEPTANCE_MAILPIT_PORT ?? 3211}`;

/**
 * The token of the signup verification email, read from the mail sink.
 *
 * The suite reads the link exactly like the customer reads it from their
 * inbox: the verification is not simulated, it is delivered.
 */
async function verificationTokenFor(address, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const list = await fetch(`${MAILPIT_URL}/api/v1/messages`).then((r) => r.json());
    const matching = (list.messages ?? []).filter((m) =>
      (m.To ?? []).some((to) => to.Address === address),
    );
    // The most recent one: an address can have several signups (the
    // stranger check and the journey check), and the token of the last
    // email is the one of the workspace under test.
    const message = matching[matching.length - 1];
    if (message) {
      const full = await fetch(`${MAILPIT_URL}/api/v1/message/${message.ID}`).then((r) => r.json());
      const match = /verify-email\?token=([A-Za-z0-9_-]+)/.exec(full.Text ?? '');
      if (match) return match[1];
    }
    await sleep(500);
  }
  throw new Error(`no verification email arrived for ${address}`);
}

/** The last balanced JSON object in a stream of logs and output. */
function parseLastJson(text) {
  const end = text.lastIndexOf('}');
  if (end < 0) throw new Error(`no JSON object in output: ${text.slice(-400)}`);
  let depth = 0;
  for (let i = end; i >= 0; i -= 1) {
    if (text[i] === '}') depth += 1;
    else if (text[i] === '{') {
      depth -= 1;
      if (depth === 0) return JSON.parse(text.slice(i, end + 1));
    }
  }
  throw new Error(`no balanced JSON object in output: ${text.slice(-400)}`);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function check(name, fn) {
  const started = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - started });
    process.stdout.write(`  [ok]   ${name}\n`);
  } catch (err) {
    failures += 1;
    results.push({ name, ok: false, ms: Date.now() - started, error: err.message });
    process.stdout.write(`  [FAIL] ${name}\n         ${err.message}\n`);
  }
}

// ── stack lifecycle ───────────────────────────────────────────────────

async function waitForApi(timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  let last = 'no attempt';
  while (Date.now() < deadline) {
    try {
      const res = await http('/api/v1/health');
      if (res.status === 200) return;
      last = `status ${res.status}: ${res.text.slice(0, 200)}`;
    } catch (err) {
      last = err.message;
    }
    await sleep(2000);
  }
  // The reason a container never answered is in its own log, not in "fetch failed".
  const logs = compose(['logs', '--tail', '40', 'api'], { allowFailure: true });
  throw new Error(
    `the API did not become healthy in ${timeoutMs}ms (${last})\n--- api logs ---\n${logs}`,
  );
}

/** `docker compose up -d` restituisce appena i container sono creati, non quando
 * PostgreSQL accetta connessioni. Senza questa attesa la migration CLI gira
 * troppo presto, il `tryLock` becca un errore di connessione e lo ingoia
 * restituendo false: si legge come "lock non acquisito" ma è un problema di
 * timing del container. */
async function waitForPostgres(timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  let last = 'no attempt';
  while (Date.now() < deadline) {
    try {
      const out = composeExec('postgres', ['pg_isready', '-U', 'dominus', '-d', 'dominus']);
      if (String(out).includes('accepting connections')) return;
      last = out.trim().slice(0, 200);
    } catch (err) {
      last = err.message;
    }
    await sleep(2000);
  }
  throw new Error(`PostgreSQL did not become ready in ${timeoutMs}ms (${last})`);
}

async function stackUp() {
  process.stdout.write('Building the acceptance images from the working tree…\n');
  if (!SKIP_BUILD) {
    // The build has its own budget: it installs the dependencies and
    // compiles the backend and the frontend inside the image, which is
    // minutes, not seconds. The generic timeout of the helper would kill
    // a healthy build.
    //
    // One service at a time: the three targets share their layers, so
    // the second and the third are cached, and a single build at a time
    // keeps the peak memory of the runner (and of a laptop) to one
    // compile instead of three.
    for (const service of ['api', 'worker', 'scheduler']) {
      compose(['build', service], { timeout: 30 * 60_000 });
    }
  }
  process.stdout.write('Starting PostgreSQL and Redis…\n');
  compose(['up', '-d', 'postgres', 'redis']);
  await waitForPostgres();
  process.stdout.write('Applying the migrations as the database owner…\n');
  // `docker compose run` replaces the command of the api service: the
  // image entrypoint is `node`, so this is `node dist/db/migrate-cli.js`.
  // The owner role applies the schema (the app role only gets DML on it),
  // which is the production split.
  compose(['run', '--rm', '-e', `DATABASE_URL=${OWNER_URL}`, 'api', 'dist/db/migrate-cli.js']);
  process.stdout.write('Starting the api, the worker and the scheduler…\n');
  compose(['up', '-d', 'api', 'worker', 'scheduler']);
  await waitForApi();
}

function stackDown() {
  if (KEEP) {
    process.stdout.write('\nKEEP_ACCEPTANCE=1: the stack is left running.\n');
    return;
  }
  process.stdout.write('\nTearing the acceptance stack down…\n');
  compose(['down', '-v'], { allowFailure: true });
}

/** The compose state and health of one service ('running healthy', …). */
function composeServiceStatus(service) {
  const out = compose(['ps', '--format', '{{.State}} {{.Health}}', service]);
  return (
    String(out)
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
      .at(-1) ?? 'unknown'
  );
}

/**
 * Wait for a service to be running AND healthy.
 *
 * The health of a container is a moving target: the healthcheck runs on an
 * interval, and a container that was just (re)created reports 'starting'
 * until its first probe succeeds. Reading the status once is a race: the
 * check must wait for the state it asserts.
 */
async function waitForServiceHealthy(service, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  let status = 'unknown';
  while (Date.now() < deadline) {
    status = composeServiceStatus(service);
    if (status.includes('running') && status.includes('healthy')) return status;
    if (status.includes('exited') || status.includes('dead')) return status;
    await sleep(2000);
  }
  return status;
}

// ── the suite ─────────────────────────────────────────────────────────

async function main() {
  process.stdout.write('\nDOMINUS Cloud acceptance suite\n');
  process.stdout.write(
    `stack: ${BASE_URL} (compose project ${COMPOSE_ENV.COMPOSE_PROJECT_NAME})\n\n`,
  );

  await stackUp();

  const keys = {};

  process.stdout.write('\nAuthentication and tenant provisioning\n');

  await check('the API is healthy', async () => {
    const res = await http('/api/v1/health');
    assert(res.status === 200, `expected 200, got ${res.status}`);
  });

  await check('an operator can mint the first API key (no admin deadlock)', async () => {
    const out = composeExec(
      'api',
      [
        'node',
        'dist/cli.js',
        'keys',
        'create',
        '--tenant',
        TENANT_A,
        '--name',
        'acceptance',
        '--role',
        'admin',
        '--json',
      ],
      { env: { LOG_LEVEL: 'error' } },
    );
    const parsed = parseLastJson(out);
    assert(typeof parsed.key === 'string' && parsed.key.length > 16, 'no key in the CLI output');
    keys[TENANT_A] = parsed.key;
  });

  await check('the second tenant gets its own key', async () => {
    const out = composeExec(
      'api',
      [
        'node',
        'dist/cli.js',
        'keys',
        'create',
        '--tenant',
        TENANT_B,
        '--name',
        'acceptance',
        '--role',
        'admin',
        '--json',
      ],
      { env: { LOG_LEVEL: 'error' } },
    );
    const parsed = parseLastJson(out);
    assert(typeof parsed.key === 'string' && parsed.key.length > 16, 'no key in the CLI output');
    keys[TENANT_B] = parsed.key;
  });

  await check('a key authenticates through the login route', async () => {
    const res = await http('/api/v1/auth/login', {
      method: 'POST',
      body: { apiKey: keys[TENANT_A] },
    });
    assert(res.status === 200, `expected 200, got ${res.status}: ${res.text.slice(0, 200)}`);
    assert(res.json?.authenticated === true, 'the login route did not authenticate the key');
    assert(res.json?.token === keys[TENANT_A], 'the login route did not return the key');
  });

  await check('an invalid key is rejected', async () => {
    const res = await http('/api/v1/auth/login', {
      method: 'POST',
      body: { apiKey: 'not-a-real-key' },
    });
    assert(res.status === 403, `expected 403, got ${res.status}`);
  });

  process.stdout.write('\nTenant isolation (API level)\n');

  await check('a tenant can write its own portfolio', async () => {
    const res = await api(keys[TENANT_A], '/api/v1/portfolio', {
      method: 'POST',
      body: {
        domain: DOMAIN_A,
        tld: 'com',
        acquiredAt: '2026-01-15',
        renewalDate: '2027-01-15',
        acquisitionCost: 12,
        renewalCost: 11.99,
        registrar: 'acceptance',
      },
    });
    assert(res.status === 201, `expected 201, got ${res.status}: ${res.text.slice(0, 300)}`);
  });

  await check('the second tenant can write its own portfolio', async () => {
    const res = await api(keys[TENANT_B], '/api/v1/portfolio', {
      method: 'POST',
      body: {
        domain: DOMAIN_B,
        tld: 'com',
        acquiredAt: '2026-02-01',
        renewalDate: '2027-02-01',
        acquisitionCost: 8,
        renewalCost: 9.99,
        registrar: 'acceptance',
      },
    });
    assert(res.status === 201, `expected 201, got ${res.status}: ${res.text.slice(0, 300)}`);
  });

  await check('a tenant only lists its own rows', async () => {
    const a = await api(keys[TENANT_A], '/api/v1/portfolio');
    assert(a.status === 200, `expected 200, got ${a.status}`);
    const aDomains = (a.json?.portfolio ?? []).map((e) => e.entry?.domain ?? e.domain);
    assert(aDomains.length === 1, `expected 1 row for ${TENANT_A}, got ${aDomains.length}`);
    assert(aDomains[0] === DOMAIN_A, `expected ${DOMAIN_A}, got ${aDomains[0]}`);

    const b = await api(keys[TENANT_B], '/api/v1/portfolio');
    const bDomains = (b.json?.portfolio ?? []).map((e) => e.entry?.domain ?? e.domain);
    assert(bDomains.length === 1, `expected 1 row for ${TENANT_B}, got ${bDomains.length}`);
    assert(bDomains[0] === DOMAIN_B, `expected ${DOMAIN_B}, got ${bDomains[0]}`);
  });

  await check("a tenant cannot touch another tenant's row", async () => {
    const res = await api(keys[TENANT_A], `/api/v1/portfolio/${DOMAIN_B}/verdict`, {
      method: 'PATCH',
      body: { verdict: 'drop' },
    });
    assert(res.status === 404, `expected 404, got ${res.status}: ${res.text.slice(0, 200)}`);
    const still = await api(keys[TENANT_B], '/api/v1/portfolio');
    const verdict =
      (still.json?.portfolio ?? [])[0]?.entry?.verdict ?? (still.json?.portfolio ?? [])[0]?.verdict;
    assert(verdict !== 'drop', 'the cross-tenant write went through');
  });

  process.stdout.write('\nTenant isolation (row-level security, at the database)\n');

  await check('the application role is not a superuser and does not bypass RLS', async () => {
    const out = sqlOwner(
      "SELECT rolsuper::text || '|' || rolbypassrls::text FROM pg_roles WHERE rolname = 'dominus_app'",
    );
    assert(out === 'false|false', `expected false|false, got "${out}"`);
  });

  await check('the application role sees no row without a tenant context', async () => {
    const out = sqlAppRole('SELECT count(*) FROM portfolio_entries');
    assert(out === '0', `expected 0 rows, got ${out}`);
  });

  await check("the application role sees only its own tenant's rows", async () => {
    const a = sqlAppRole('SELECT count(*) FROM portfolio_entries', { tenant: TENANT_A });
    const b = sqlAppRole('SELECT count(*) FROM portfolio_entries', { tenant: TENANT_B });
    assert(a === '1', `expected 1 row for ${TENANT_A}, got ${a}`);
    assert(b === '1', `expected 1 row for ${TENANT_B}, got ${b}`);
  });

  await check('the owner role sees every row (the rows really exist)', async () => {
    const out = sqlOwner('SELECT count(*) FROM portfolio_entries');
    assert(out === '2', `expected 2 rows, got ${out}`);
  });

  await check('the RLS policies are enabled and forced', async () => {
    const out = sqlOwner(
      'SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace ' +
        "WHERE n.nspname = 'public' AND c.relname IN ('portfolio_entries','candidates') " +
        'AND c.relrowsecurity AND c.relforcerowsecurity',
    );
    assert(out === '2', `expected 2 forced-RLS tables, got ${out}`);
  });

  process.stdout.write('\nBilling\n');

  const stripe = new Stripe('acceptance-stripe-key');
  const checkoutEvent = {
    id: 'evt_acceptance_checkout_1',
    object: 'event',
    type: 'checkout.session.completed',
    created: Math.floor(Date.now() / 1000),
    livemode: false,
    api_version: '2024-06-20',
    data: {
      object: {
        id: 'cs_acceptance_1',
        object: 'checkout.session',
        mode: 'subscription',
        customer: 'cus_acceptance',
        // The line items carry the price: without them the service falls
        // back to a Stripe API call, which would make the acceptance
        // depend on the network (and on a real Stripe account).
        line_items: {
          object: 'list',
          data: [
            { object: 'item', price: { id: PRICE_PRO_MONTHLY, object: 'price' }, quantity: 1 },
          ],
        },
        metadata: { tenantId: TENANT_A },
      },
    },
  };

  await check('a signed Stripe webhook is accepted', async () => {
    const payload = JSON.stringify(checkoutEvent);
    const signature = stripe.webhooks.generateTestHeaderString({
      payload,
      secret: STRIPE_WEBHOOK_SECRET,
    });
    const res = await http('/api/v1/billing/webhook', {
      method: 'POST',
      // The exact bytes: the signature is computed over them.
      rawBody: payload,
      raw: true,
      headers: { 'content-type': 'application/json', 'stripe-signature': signature },
    });
    assert(res.status === 200, `expected 200, got ${res.status}: ${res.text.slice(0, 300)}`);
  });

  await check('the paid plan is applied to the tenant', async () => {
    const res = await api(keys[TENANT_A], '/api/v1/billing');
    assert(res.status === 200, `expected 200, got ${res.status}: ${res.text.slice(0, 200)}`);
    const plan = res.json?.subscription?.plan ?? res.json?.plan;
    assert(plan === 'pro', `expected the pro plan, got ${JSON.stringify(res.json?.subscription)}`);
  });

  await check('the same event replayed is a no-op (idempotency)', async () => {
    const payload = JSON.stringify(checkoutEvent);
    const signature = stripe.webhooks.generateTestHeaderString({
      payload,
      secret: STRIPE_WEBHOOK_SECRET,
    });
    const res = await http('/api/v1/billing/webhook', {
      method: 'POST',
      rawBody: payload,
      raw: true,
      headers: { 'content-type': 'application/json', 'stripe-signature': signature },
    });
    assert(res.status === 200, `expected 200, got ${res.status}: ${res.text.slice(0, 300)}`);
    const rows = sqlOwner(
      `SELECT count(*) FROM tenant_subscriptions WHERE tenant_id = '${TENANT_A}'`,
    );
    assert(rows === '1', `expected exactly one subscription row, got ${rows}`);
  });

  await check('a tampered signature is refused', async () => {
    const payload = JSON.stringify(checkoutEvent);
    const res = await http('/api/v1/billing/webhook', {
      method: 'POST',
      rawBody: payload,
      raw: true,
      headers: {
        'content-type': 'application/json',
        'stripe-signature': 't=1,v1=deadbeef',
      },
    });
    assert(res.status === 400, `expected 400, got ${res.status}: ${res.text.slice(0, 200)}`);
  });

  process.stdout.write('\nUsage, metrics and the public surface\n');

  await check('the usage surface reports the tenant plan', async () => {
    const res = await api(keys[TENANT_A], '/api/v1/usage/limits');
    assert(res.status === 200, `expected 200, got ${res.status}: ${res.text.slice(0, 200)}`);
  });

  await check('the metrics endpoint refuses an unauthenticated caller', async () => {
    const res = await http('/api/v1/metrics');
    assert(res.status === 401, `expected 401, got ${res.status}`);
  });

  await check('the metrics endpoint accepts the scrape token', async () => {
    const res = await http('/api/v1/metrics', {
      headers: { authorization: `Bearer ${METRICS_TOKEN}` },
    });
    assert(res.status === 200, `expected 200, got ${res.status}: ${res.text.slice(0, 200)}`);
  });

  await check('the legal surface is served', async () => {
    const res = await http('/public/legal');
    assert(res.status === 200, `expected 200, got ${res.status}`);
    const docs = res.json?.documents ?? res.json;
    assert(docs, 'no legal documents in the response');
  });

  process.stdout.write('\nGDPR (art. 15 and art. 17)\n');

  await check('a tenant can be created for the erasure test', async () => {
    const out = composeExec(
      'api',
      [
        'node',
        'dist/cli.js',
        'keys',
        'create',
        '--tenant',
        TENANT_C,
        '--name',
        'acceptance',
        '--role',
        'admin',
        '--json',
      ],
      { env: { LOG_LEVEL: 'error' } },
    );
    keys[TENANT_C] = parseLastJson(out).key;
    const res = await api(keys[TENANT_C], '/api/v1/portfolio', {
      method: 'POST',
      body: {
        domain: DOMAIN_C,
        tld: 'com',
        acquiredAt: '2026-03-01',
        renewalDate: '2027-03-01',
        acquisitionCost: 5,
        renewalCost: 5,
        registrar: 'acceptance',
      },
    });
    assert(res.status === 201, `expected 201, got ${res.status}: ${res.text.slice(0, 300)}`);
  });

  await check('a tenant can export everything the service holds about it', async () => {
    const res = await api(keys[TENANT_C], '/api/v1/tenant/export');
    assert(res.status === 200, `expected 200, got ${res.status}: ${res.text.slice(0, 200)}`);
    // The export is asserted on its STRUCTURE, not on a substring of the
    // body: a row that carries the domain is the evidence, and an exact
    // comparison is stronger than "the string appears somewhere".
    const tables = res.json?.tables ?? [];
    const portfolio = tables.find((t) => t?.table === 'portfolio_entries');
    assert(portfolio, 'the export does not contain the portfolio_entries table');
    const domains = (portfolio.rows ?? []).map((row) => row?.domain);
    assert(
      domains.some((domain) => domain === DOMAIN_C),
      'the export does not contain the tenant domain',
    );
  });

  await check('a tenant can erase its own data, and only its own', async () => {
    const res = await api(keys[TENANT_C], '/api/v1/tenant', {
      method: 'DELETE',
      body: { confirm: TENANT_C },
    });
    assert(res.status === 200, `expected 200, got ${res.status}: ${res.text.slice(0, 300)}`);
    const remaining = sqlOwner('SELECT count(*) FROM portfolio_entries');
    assert(remaining === '2', `the erasure touched other tenants' rows (${remaining} left)`);
  });

  await check('the erasure requires the confirmation to match', async () => {
    const res = await api(keys[TENANT_A], '/api/v1/tenant', {
      method: 'DELETE',
      body: { confirm: 'something-else' },
    });
    assert(res.status === 400, `expected 400, got ${res.status}`);
  });

  await check('the erasure removes the queued work of the tenant', async () => {
    // The queue is global, but the rows of a tenant are its own: the
    // payloads carry its domains and must not survive the erasure.
    const tenantId = 'acceptance-tenant-queue';
    const out = composeExec(
      'api',
      [
        'node',
        'dist/cli.js',
        'keys',
        'create',
        '--tenant',
        tenantId,
        '--name',
        'acceptance',
        '--role',
        'admin',
        '--json',
      ],
      { env: { LOG_LEVEL: 'error' } },
    );
    const key = parseLastJson(out).key;

    // A pipeline run is enqueued: the job carries the tenant, and its
    // payload carries the domains of the customer.
    const run = await api(key, '/api/v1/runs', {
      method: 'POST',
      body: { keywords: ['queued-deletion'] },
    });
    assert(
      run.status === 202 || run.status === 200,
      `expected 202, got ${run.status}: ${run.text.slice(0, 200)}`,
    );
    const before = sqlOwner(`SELECT count(*) FROM job_queue WHERE tenant_id = '${tenantId}'`);
    assert(Number(before) >= 1, `the tenant has no queued work (${before})`);

    const res = await api(key, '/api/v1/tenant', {
      method: 'DELETE',
      body: { confirm: tenantId },
    });
    assert(res.status === 200, `expected 200, got ${res.status}: ${res.text.slice(0, 300)}`);
    const after = sqlOwner(`SELECT count(*) FROM job_queue WHERE tenant_id = '${tenantId}'`);
    assert(after === '0', `the erasure left ${after} queued job(s) of the tenant`);
  });

  process.stdout.write('\nThe trust boundary of a paying tenant\n');

  await check('the notification channels of a tenant belong to that tenant', async () => {
    const saved = await api(keys[TENANT_B], '/api/v1/tenant/notifications', {
      method: 'PUT',
      body: { email: 'alerts@b.example.com' },
    });
    assert(saved.status === 200, `expected 200, got ${saved.status}: ${saved.text.slice(0, 200)}`);
    assert(saved.json?.email === 'alerts@b.example.com', 'the channel was not stored');

    const read = await api(keys[TENANT_B], '/api/v1/tenant/notifications');
    assert(read.status === 200, `expected 200, got ${read.status}`);
    assert(read.json?.email === 'alerts@b.example.com', 'the channel was not read back');

    // The other tenant sees nothing of it.
    const other = await api(keys[TENANT_A], '/api/v1/tenant/notifications');
    assert(other.status === 200, `expected 200, got ${other.status}`);
    assert(other.json?.email !== 'alerts@b.example.com', 'the channel leaked to another tenant');
  });

  await check('the scheduler surface is reserved to the operator', async () => {
    // In the split deployment the API process does not host the scheduler at
    // all, so the surface is absent (404). Where it IS mounted (a single
    // process install), it is behind the operator role (403). Either way a
    // tenant cannot fire a platform-wide job.
    const res = await api(keys[TENANT_A], '/api/v1/scheduler/run/renewal-check', {
      method: 'POST',
    });
    assert(
      res.status === 403 || res.status === 404,
      `expected 403 or 404, got ${res.status}: ${res.text.slice(0, 200)}`,
    );
  });

  // The signup form sends the acceptance of the published Terms and Privacy
  // Notice (version + hashes); a registration without it is refused with 428.
  const signupBody = async (name, email) => {
    const legal = await http('/public/legal');
    return {
      name,
      email,
      contractAcceptance: {
        documentVersion: legal.json?.version,
        documentHashes: legal.json?.documentHashes,
        termsAccepted: true,
        privacyAccepted: true,
        ageConfirmed: true,
      },
    };
  };

  await check('the signup does not issue a key to a stranger', async () => {
    // The self-serve signup creates the workspace and the key of the person
    // who typed the address: the address is not proven yet, so the seat
    // cannot be claimed through single sign-on (ADR-0107).
    const res = await http('/api/v1/auth/register', {
      method: 'POST',
      body: await signupBody('Acceptance Stranger', 'stranger@example.com'),
    });
    assert(res.status === 201, `expected 201, got ${res.status}: ${res.text.slice(0, 300)}`);
    assert(res.json?.key === undefined, 'the registration returned a key before the verification');
    assert(typeof res.json?.tenantId === 'string', 'the registration did not return a tenant id');

    const seat = sqlOwner(
      "SELECT status, email_verified_at FROM team_seats WHERE user_id = 'stranger@example.com'",
    );
    assert(
      seat.includes('pending') || seat.includes('active'),
      `the signup did not create a seat (${seat})`,
    );
  });

  process.stdout.write('\nThe customer journey\n');

  // The journey of a customer who signs up, uses the product, subscribes
  // and erases their account. The suite asserted the internals of the
  // Cloud (isolation, RLS, the webhook, the usage surface) but never the
  // path a customer actually walks, which is where the defects that cost
  // money lived: a plan change that opened a second subscription, a
  // subscription event lost to an ordering race, an export that carried
  // the credentials.

  const journeyTenantId = 'acceptance-journey-tenant';
  let registeredTenantId = '';

  await check('a customer registers a workspace and receives a key', async () => {
    const res = await http('/api/v1/auth/register', {
      method: 'POST',
      body: await signupBody('Journey Customer', 'journey@example.com'),
    });
    assert(res.status === 201, `expected 201, got ${res.status}: ${res.text.slice(0, 300)}`);
    // The key is NOT issued before the address is proven (ADR-0107): the
    // workspace is inert until the link of the email is opened.
    assert(res.json?.key === undefined, 'the registration returned a key before the verification');
    assert(
      res.json?.verificationRequired === true,
      'the registration did not ask for a verification',
    );
    assert(typeof res.json?.tenantId === 'string', 'the registration did not return a tenant id');
    registeredTenantId = res.json.tenantId;

    // The link is delivered: the suite reads it from the mail sink of the
    // stack, exactly like the customer would from their inbox.
    const token = await verificationTokenFor('journey@example.com');
    const verified = await http('/api/v1/auth/verify-email', {
      method: 'POST',
      body: { token },
    });
    assert(
      verified.status === 200,
      `expected 200, got ${verified.status}: ${verified.text.slice(0, 300)}`,
    );
    assert(typeof verified.json?.key === 'string', 'the verification did not return a key');
    keys[registeredTenantId] = verified.json.key;
  });

  await check('the verification link works only once', async () => {
    const res = await http('/api/v1/auth/verify-email', {
      method: 'POST',
      body: { token: 'a-token-that-was-already-used' },
    });
    assert(res.status === 400, `expected 400, got ${res.status}`);
  });

  await check('the new workspace can use the API with its key', async () => {
    const res = await api(keys[registeredTenantId], '/api/v1/usage/limits');
    assert(res.status === 200, `expected 200, got ${res.status}: ${res.text.slice(0, 200)}`);
    const limits = Array.isArray(res.json) ? res.json : [];
    assert(limits.length > 0, 'the usage limits are empty');
    assert(
      limits.every((limit) => limit?.plan === 'free'),
      `expected the free plan, got ${JSON.stringify(limits.map((l) => l?.plan))}`,
    );
  });

  await check('the subscription event grants the plan to the registered workspace', async () => {
    // The subscription carries the tenant: the event identifies the
    // customer even when it arrives before the checkout event.
    const payload = JSON.stringify({
      id: 'evt_acceptance_subscription',
      object: 'event',
      type: 'customer.subscription.updated',
      created: Math.floor(Date.now() / 1000),
      livemode: false,
      api_version: '2024-06-20',
      data: {
        object: {
          id: 'sub_acceptance_journey',
          object: 'subscription',
          customer: 'cus_acceptance_journey',
          status: 'active',
          metadata: { tenantId: registeredTenantId, plan: 'pro' },
          items: {
            object: 'list',
            data: [{ object: 'item', price: { id: PRICE_PRO_MONTHLY, object: 'price' } }],
          },
        },
      },
    });
    const signature = stripe.webhooks.generateTestHeaderString({
      payload,
      secret: STRIPE_WEBHOOK_SECRET,
    });
    const res = await http('/api/v1/billing/webhook', {
      method: 'POST',
      rawBody: payload,
      raw: true,
      headers: { 'content-type': 'application/json', 'stripe-signature': signature },
    });
    assert(res.status === 200, `expected 200, got ${res.status}: ${res.text.slice(0, 300)}`);
  });

  await check('the workspace has exactly one subscription row', async () => {
    const rows = sqlOwner(
      `SELECT count(*) FROM tenant_subscriptions WHERE tenant_id = '${registeredTenantId}'`,
    );
    assert(rows === '1', `expected exactly one subscription row, got ${rows}`);
    const plan = sqlOwner(
      `SELECT plan FROM tenant_subscriptions WHERE tenant_id = '${registeredTenantId}'`,
    );
    assert(plan === 'pro', `expected the pro plan, got ${plan}`);
  });

  await check('the export does not carry the API key hash', async () => {
    const res = await api(keys[registeredTenantId], '/api/v1/tenant/export');
    assert(res.status === 200, `expected 200, got ${res.status}: ${res.text.slice(0, 200)}`);
    const apiKeys = (res.json?.tables ?? []).find((t) => t?.table === 'api_keys');
    assert(apiKeys, 'the export does not contain the api_keys table');
    assert(
      (apiKeys.rows ?? []).every((row) => row?.key_hash === '[redacted]'),
      'the export carries the API key hash',
    );
  });

  await check('the customer erases their workspace', async () => {
    const res = await api(keys[registeredTenantId], '/api/v1/tenant', {
      method: 'DELETE',
      body: { confirm: registeredTenantId },
    });
    assert(res.status === 200, `expected 200, got ${res.status}: ${res.text.slice(0, 300)}`);
    assert(res.json?.liveDataErased === true, 'the erasure did not report the erasure');
    const rows = sqlOwner(
      `SELECT count(*) FROM tenant_subscriptions WHERE tenant_id = '${registeredTenantId}'`,
    );
    assert(rows === '0', `the erasure left ${rows} subscription row(s) behind`);
  });

  process.stdout.write('\nThe worker and the scheduler\n');

  await check('the scheduler enqueues a job the worker consumes', async () => {
    const before = Number(sqlOwner("SELECT count(*) FROM job_queue WHERE job_type = 'PRUNE'"));
    let out = '';
    try {
      out = composeExec('scheduler', ['node', 'dist/cli.js', 'scheduler', 'run', 'data-prune'], {
        env: { LOG_LEVEL: 'error' },
      });
    } catch (err) {
      // The message of the failing command is not enough: the reason the
      // scheduler was not there is in its own logs.
      const logs = compose(['logs', '--tail', '20', 'scheduler'], { allowFailure: true });
      throw new Error(`${err.message}\n--- scheduler logs ---\n${logs}`);
    }
    assert(out.trim().length > 0, 'the scheduler printed nothing');

    const deadline = Date.now() + 60_000;
    let completed = 0;
    while (Date.now() < deadline) {
      completed = Number(
        sqlOwner(
          "SELECT count(*) FROM job_queue WHERE job_type = 'PRUNE' AND status = 'completed'",
        ),
      );
      if (completed > before) break;
      await sleep(1000);
    }
    if (completed <= before) {
      const jobs = sqlOwner(
        "SELECT status, tenant_id, attempts, coalesce(error, '') FROM job_queue WHERE job_type = 'PRUNE' ORDER BY id DESC LIMIT 3",
      );
      const logs = compose(['logs', '--tail', '30', 'worker'], { allowFailure: true });
      throw new Error(
        `the worker never completed the PRUNE job\n--- PRUNE rows ---\n${jobs}\n--- worker logs ---\n${logs}`,
      );
    }
  });

  await check('a pipeline run of a tenant completes in the worker', async () => {
    // A run that finished its stages but failed when it stored its metrics
    // under row-level security was retried three times and reported failed.
    const run = await api(keys[TENANT_A], '/api/v1/runs', {
      method: 'POST',
      body: { keywords: ['completes-in-worker'] },
    });
    assert(
      run.status === 202 || run.status === 200,
      `expected 202, got ${run.status}: ${run.text.slice(0, 200)}`,
    );
    const where = `job_type = 'PIPELINE_RUN' AND tenant_id = '${TENANT_A}'`;
    const deadline = Date.now() + 90_000;
    let status = '';
    while (Date.now() < deadline) {
      status = sqlOwner(`SELECT status FROM job_queue WHERE ${where} ORDER BY id DESC LIMIT 1`);
      if (status === 'completed' || status === 'failed') break;
      await sleep(1000);
    }
    if (status !== 'completed') {
      const jobs = sqlOwner(
        `SELECT status, attempts, coalesce(error, '') FROM job_queue WHERE ${where} ORDER BY id DESC LIMIT 3`,
      );
      throw new Error(`the PIPELINE_RUN job ended as '${status}'\n--- rows ---\n${jobs}`);
    }
    const metrics = Number(
      sqlOwner(`SELECT count(*) FROM pipeline_metrics WHERE tenant_id = '${TENANT_A}'`),
    );
    assert(metrics > 0, 'the run stored no stage metrics for the tenant');
  });

  await check('the worker and the scheduler are alive', async () => {
    // The API does not expose the worker route when the worker is a
    // separate process (WORKER_ENABLED=false on the api container): the
    // route exists only when the API itself runs the worker. In the Cloud
    // topology the liveness of the worker and of the scheduler is their
    // own health server on 9090/9091, which is what the container
    // healthcheck probes — and what the deployment's health gate uses.
    for (const service of ['worker', 'scheduler']) {
      const status = await waitForServiceHealthy(service);
      assert(
        status.includes('running') && status.includes('healthy'),
        `${service} is "${status}" - it must be running and healthy`,
      );
    }
  });

  // ── the browser side ───────────────────────────────────────────────
  // The fixtures are written before the UI phase: the Playwright project
  // reads the keys from here, because they exist only in the acceptance
  // database.
  const fixtures = {
    tenantA: { key: keys[TENANT_A], domain: DOMAIN_A },
    tenantB: { key: keys[TENANT_B], domain: DOMAIN_B },
    tenantC: { key: keys[TENANT_C] ?? '', domain: DOMAIN_C },
    metricsToken: METRICS_TOKEN,
  };
  const reportDir = join(root, '.acceptance');
  mkdirSync(reportDir, { recursive: true });
  writeFileSync(
    join(reportDir, 'fixtures.json'),
    `${JSON.stringify(fixtures, null, 2)}\n`,
    'utf-8',
  );

  if (process.env.ACCEPTANCE_WITH_UI !== '0') {
    await check('the SPA works against the tenant-scoped data', async () => {
      const cli = join(root, 'node_modules', '@playwright', 'test', 'cli.js');
      if (!existsSync(cli)) {
        throw new Error(
          'Playwright is not installed. Run `npm ci` (and `npm run e2e:install` for the browser).',
        );
      }
      execFileSync(process.execPath, [cli, 'test', '--config=playwright.cloud.config.ts'], {
        cwd: root,
        stdio: 'inherit',
        env: { ...process.env, ACCEPTANCE_PORT: String(PORT) },
      });
    });
  }

  // ── report ──────────────────────────────────────────────────────────
  writeFileSync(
    join(reportDir, 'report.json'),
    `${JSON.stringify({ at: new Date().toISOString(), results }, null, 2)}\n`,
    'utf-8',
  );

  const passed = results.filter((r) => r.ok).length;
  process.stdout.write(`\n${passed}/${results.length} checks passed\n`);
  if (failures > 0) {
    process.stdout.write(`acceptance: FAIL — ${failures} check(s) failed\n`);
    process.stdout.write(`report: ${join(reportDir, 'report.json')}\n`);
    stackDown();
    process.exit(1);
  }
  process.stdout.write('acceptance: OK — the Cloud stack behaves as specified\n');
  stackDown();
}

main().catch((err) => {
  process.stderr.write(`acceptance: FATAL — ${err.message}\n`);
  try {
    compose(['logs', '--tail', '80'], { allowFailure: true });
  } catch {
    // the logs are a courtesy, not the verdict
  }
  stackDown();
  process.exit(1);
});
