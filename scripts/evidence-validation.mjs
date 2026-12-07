#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Evidence for the free functional-release validation instance (ADR-0120).
 *
 * The functional release is judged by decisions, not by features merged. This
 * command turns first-party product events into the evidence the ADR asks for:
 * signup → verified → first score → portfolio import, recorded keep/drop
 * decisions, the disagreement rate, the median time to a decision and the
 * realised renewal saving. It writes both a JSON and a Markdown artifact so
 * the numbers survive the terminal scrollback.
 *
 * Two read paths, in priority order:
 *
 *   ADMIN_API_URL + ADMIN_API_TOKEN   GET /api/v1/admin/overview on a hosted
 *                                     validation instance (the operator
 *                                     overview already exposes the funnel).
 *   DATABASE_PATH                     local SQLite (default ./data/dominus.db)
 *                                     read only, via better-sqlite3; the
 *                                     counts come from the `events` table
 *                                     (type, created_at, props JSON).
 *
 * No credential is ever printed: the token goes in a request header, and
 * errors report status codes, never values.
 *
 * Usage:
 *
 *   node scripts/evidence-validation.mjs --evidence evidence/validation
 *   npm run evidence:validation -- --json
 *   ADMIN_API_URL=https://… ADMIN_API_TOKEN=… npm run evidence:validation
 *
 * Exit code 0 when the evidence is written, 1 when --strict is set and an
 * ADR-0120 target is not met, 2 when the usage is wrong or neither data
 * source is available (or the configured one cannot be read).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);

if (args.includes('--help') || args.includes('-h')) {
  process.stdout.write(
    'Usage: node scripts/evidence-validation.mjs [--evidence <dir>] [--json] [--strict]\n' +
      'Sources: ADMIN_API_URL + ADMIN_API_TOKEN, or DATABASE_PATH (default ./data/dominus.db)\n',
  );
  process.exit(0);
}

const evidenceIndex = args.indexOf('--evidence');
if (
  evidenceIndex >= 0 &&
  (args[evidenceIndex + 1] === undefined || args[evidenceIndex + 1].startsWith('--'))
) {
  console.error('evidence-validation: --evidence needs a directory');
  process.exit(2);
}
const evidenceDir = evidenceIndex >= 0 ? args[evidenceIndex + 1] : 'evidence';
const asJson = args.includes('--json');
const strict = args.includes('--strict');

/** Usage and data-source errors are exit 2, never a false evidence artifact. */
function fail(message) {
  console.error(`evidence-validation: ${message}`);
  process.exit(2);
}

/* ------------------------------------------------------------------ *
 * Sources
 * ------------------------------------------------------------------ */
const adminApiUrl = process.env.ADMIN_API_URL?.trim();
const adminApiToken = process.env.ADMIN_API_TOKEN?.trim();

function overviewEndpoint(url) {
  const trimmed = url.replace(/\/+$/, '');
  return trimmed.endsWith('/api/v1/admin/overview') ? trimmed : `${trimmed}/api/v1/admin/overview`;
}

async function readApi() {
  const endpoint = overviewEndpoint(adminApiUrl);
  let response;
  try {
    response = await fetch(endpoint, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${adminApiToken}` },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    fail(
      `ADMIN_API_URL could not be reached (${err?.name ?? 'fetch error'}) — check the URL; no token value is printed`,
    );
  }
  if (!response.ok) {
    fail(
      `GET /api/v1/admin/overview answered ${response.status} — check ADMIN_API_TOKEN; no token value is printed`,
    );
  }
  let payload;
  try {
    payload = await response.json();
  } catch {
    fail('the admin overview response was not JSON');
  }
  if (payload === null || typeof payload !== 'object') {
    fail('the admin overview response was not an object');
  }
  return { kind: 'api', endpoint: '/api/v1/admin/overview', payload };
}

async function readSqlite() {
  const configuredPath = process.env.DATABASE_PATH?.trim();
  const dbPath = configuredPath || './data/dominus.db';
  // A configured path is operator input and may carry credentials: describe
  // it, never echo it. The default path is a public repository constant.
  const displayPath = configuredPath ? '<DATABASE_PATH>' : dbPath;
  if (!existsSync(dbPath)) {
    fail(
      `no data source: ADMIN_API_URL and ADMIN_API_TOKEN are not both set and the database ${displayPath} does not exist`,
    );
  }
  let Database;
  try {
    ({ default: Database } = await import('better-sqlite3'));
  } catch {
    fail('better-sqlite3 is not installed — set ADMIN_API_URL and ADMIN_API_TOKEN instead');
  }
  let db;
  try {
    db = new Database(dbPath, { readonly: true, fileMustExist: true });
  } catch (err) {
    fail(`the database ${displayPath} could not be opened (${err?.code ?? 'unknown error'})`);
  }
  try {
    const rows = db.prepare('SELECT type, created_at, props FROM events').all();
    const outcomes = db
      .prepare('SELECT domain, type, occurred_at, total_renewal_cost_eur FROM outcomes')
      .all();
    const entries = db
      .prepare('SELECT domain, renewal_date, renewal_cost FROM portfolio_entries')
      .all();
    return { kind: 'sqlite', databasePath: displayPath, events: rows, outcomes, entries };
  } catch (err) {
    fail(
      `the database ${displayPath} has no readable events table (${err?.message ?? 'unknown error'})`,
    );
  } finally {
    db.close();
  }
}

if (Boolean(adminApiUrl) !== Boolean(adminApiToken)) {
  fail('ADMIN_API_URL and ADMIN_API_TOKEN must be set together');
}
const source = adminApiUrl && adminApiToken ? await readApi() : await readSqlite();

/* ------------------------------------------------------------------ *
 * Event normalisation
 *
 * The event names below are the product milestones (ADR-0117/0120) plus
 * aliases used by decision and renewal-outcome telemetry. Milestone counts
 * are per subject (tenant id, or the anon_id that links pre-signup traffic),
 * so a second score or a retried import cannot inflate activation.
 * ------------------------------------------------------------------ */
const EVENT_TYPES = {
  signup: ['signup', 'sign_up', 'account_created'],
  verified: ['verified', 'email_verified', 'verification_completed'],
  firstScore: ['first_score', 'first_score_recorded'],
  portfolioImport: ['portfolio_import', 'portfolio_imported', 'import_completed'],
  decision: ['first_keep_drop', 'keep_drop_decision', 'verdict_recorded', 'decision_recorded'],
  digest: ['monthly_digest', 'renewal_digest', 'digest_sent'],
  feedback: ['feedback'],
  saving: ['renewal_saving', 'saving_realised', 'realised_saving', 'outcome_recorded'],
  disagreement: ['disagreement', 'disagreement_recorded', 'engine_disagreement'],
};

function normalizeType(value) {
  return String(value ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replaceAll('-', '_')
    .toLowerCase();
}

const TYPE_SETS = Object.fromEntries(
  Object.entries(EVENT_TYPES).map(([key, aliases]) => [key, new Set(aliases.map(normalizeType))]),
);

/** SQLite stores `datetime('now')` as `YYYY-MM-DD HH:MM:SS`; parse that as UTC. */
function parseTime(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  let text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text)) text = `${text.replace(' ', 'T')}Z`;
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? null : ms;
}

function parseProps(value) {
  if (value === undefined || value === null || value === '') return {};
  if (typeof value === 'object') return value;
  try {
    const parsed = JSON.parse(value);
    return parsed !== null && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function prop(obj, keys) {
  for (const key of keys) {
    if (obj[key] !== undefined && obj[key] !== null && obj[key] !== '') return obj[key];
  }
  return undefined;
}

const fromPayload = source.kind === 'api' ? source.payload : null;
const rawEvents =
  source.kind === 'api'
    ? Array.isArray(fromPayload.events)
      ? fromPayload.events
      : []
    : source.events;

const events = rawEvents
  .filter((row) => row !== null && typeof row === 'object')
  .map((row) => {
    const props = parseProps(row.props ?? row.properties);
    const subject = prop(row, ['anon_id', 'anonId']) ?? prop(row, ['tenant_id', 'tenantId']);
    return {
      type: normalizeType(prop(row, ['type', 'event', 'eventType'])),
      createdAt: parseTime(prop(row, ['created_at', 'createdAt', 'timestamp', 'at'])),
      subject: subject === undefined ? null : String(subject),
      props,
    };
  });

function matches(event, key) {
  return TYPE_SETS[key].has(event.type);
}

function subjectsFor(key) {
  return new Set(
    events
      .filter((event) => matches(event, key) && event.subject !== null)
      .map((event) => event.subject),
  );
}

function countFor(key) {
  return subjectsFor(key).size;
}

const apiFunnel =
  fromPayload && fromPayload.funnel !== null && typeof fromPayload.funnel === 'object'
    ? fromPayload.funnel
    : fromPayload && fromPayload.validation !== null && typeof fromPayload.validation === 'object'
      ? fromPayload.validation
      : {};

/** Prefer the operator overview's canonical counts; fall back to raw events. */
function funnelCount(keys, key) {
  for (const alias of keys) {
    const value = apiFunnel[alias];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return countFor(key);
}

const counts = {
  signup: funnelCount(['signup', 'signups'], 'signup'),
  verified: funnelCount(['verified', 'verifications'], 'verified'),
  firstScore: funnelCount(['firstScore', 'first_score'], 'firstScore'),
  portfolioImport: funnelCount(['portfolioImport', 'portfolio_import'], 'portfolioImport'),
  keepDropDecisions: funnelCount(['firstKeepDrop', 'first_keep_drop'], 'decision'),
};

function rate(numerator, denominator) {
  return denominator > 0 ? Number((numerator / denominator).toFixed(4)) : null;
}

const rates = {
  signupToVerified: rate(counts.verified, counts.signup),
  verifiedToFirstScore: rate(counts.firstScore, counts.verified),
  firstScoreToImport: rate(counts.portfolioImport, counts.firstScore),
};

/* ------------------------------------------------------------------ *
 * Decision outcomes
 * ------------------------------------------------------------------ */
function decisionValue(value) {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().toLowerCase();
  return ['keep', 'drop', 'reprice'].includes(normalized) ? normalized : undefined;
}

function isFlag(value) {
  if (typeof value === 'boolean') return value;
  if (value === 1) return true;
  if (value === 0) return false;
  if (typeof value === 'string') return value.toLowerCase() === 'true' || value === '1';
  return undefined;
}

const decisionEvents = events.filter((event) => matches(event, 'decision'));
const decisionSubjects = new Set(
  decisionEvents.filter((event) => event.subject !== null).map((event) => event.subject),
);
const disagreementSubjects = new Set();
let disagreementObservations = 0;

for (const event of decisionEvents) {
  const explicit = isFlag(
    prop(event.props, [
      'disagreement',
      'disagreed',
      'hasDisagreement',
      'engineDisagreement',
      'conflict',
    ]),
  );
  if (explicit !== undefined) {
    disagreementObservations++;
    if (explicit && event.subject !== null) disagreementSubjects.add(event.subject);
    continue;
  }
  const engine = decisionValue(
    prop(event.props, ['engineVerdict', 'suggestedVerdict', 'engineRecommendation', 'suggested']),
  );
  const recorded = decisionValue(
    prop(event.props, ['verdict', 'decision', 'userVerdict', 'recordedVerdict']),
  );
  if (engine !== undefined && recorded !== undefined) {
    disagreementObservations++;
    if (engine !== recorded && event.subject !== null) disagreementSubjects.add(event.subject);
  }
}
for (const event of events.filter((candidate) => matches(candidate, 'disagreement'))) {
  if (event.subject !== null) disagreementSubjects.add(event.subject);
  disagreementObservations++;
}

const disagreementRate =
  decisionSubjects.size > 0 ? disagreementSubjects.size / decisionSubjects.size : null;

/** Explicit duration props first; otherwise elapsed time from first milestone. */
const durationsMs = [];
for (const event of decisionEvents) {
  const duration = prop(event.props, [
    'timeToDecisionMs',
    'time_to_decision_ms',
    'decisionLatencyMs',
    'durationMs',
    'elapsedMs',
  ]);
  const ms = typeof duration === 'number' ? duration : Number(duration);
  if (Number.isFinite(ms) && ms >= 0) durationsMs.push(ms);
}
if (durationsMs.length === 0) {
  const starts = new Map();
  for (const event of events.filter(
    (candidate) =>
      matches(candidate, 'signup') ||
      matches(candidate, 'verified') ||
      matches(candidate, 'firstScore'),
  )) {
    if (event.subject === null || event.createdAt === null) continue;
    const current = starts.get(event.subject);
    if (current === undefined || event.createdAt < current)
      starts.set(event.subject, event.createdAt);
  }
  for (const event of decisionEvents) {
    const start = starts.get(event.subject);
    if (start !== undefined && event.createdAt !== null && event.createdAt >= start) {
      durationsMs.push(event.createdAt - start);
    }
  }
}
durationsMs.sort((a, b) => a - b);
const medianTimeToDecisionMs =
  durationsMs.length === 0
    ? null
    : durationsMs.length % 2 === 1
      ? durationsMs[(durationsMs.length - 1) / 2]
      : (durationsMs[durationsMs.length / 2 - 1] + durationsMs[durationsMs.length / 2]) / 2;

/** A saving is real only when an outcome event records the amount. */
let realisedSavingsEur = 0;
const savingSubjects = new Set();
for (const event of events.filter(
  (candidate) => matches(candidate, 'saving') || matches(candidate, 'decision'),
)) {
  const amount = prop(event.props, [
    'realisedSavingEur',
    'realizedSavingEur',
    'renewalSavingEur',
    'savingEur',
    'savingsEur',
    'amountEur',
  ]);
  const euro = typeof amount === 'number' ? amount : Number(amount);
  if (!Number.isFinite(euro) || euro <= 0) continue;
  realisedSavingsEur += euro;
  if (event.subject !== null) savingSubjects.add(event.subject);
}
realisedSavingsEur = Number(realisedSavingsEur.toFixed(2));

/**
 * Events alone cannot report realised savings: the authoritative rule lives
 * in RenewalSavingsService and reads outcomes + portfolio entries. Mirror it
 * here for the local SQLite source so the evidence never shows €0 when a drop
 * was actually recorded (ADR-0120).
 */
function realisedSavingsFromSqlite(source) {
  const byDomain = new Map();
  for (const outcome of source.outcomes ?? []) {
    const list = byDomain.get(outcome.domain) ?? [];
    list.push(outcome);
    byDomain.set(outcome.domain, list);
  }
  const entries = new Map((source.entries ?? []).map((row) => [row.domain, row]));
  const counted = new Set();
  let total = 0;
  for (const [domain, outcomes] of byDomain) {
    const entry = entries.get(domain);
    if (!entry) continue;
    const renewalTime = parseTime(entry.renewal_date);
    if (renewalTime === null) continue;
    for (const outcome of outcomes) {
      if (outcome.type !== 'dropped') continue;
      const dropTime = parseTime(outcome.occurred_at);
      if (dropTime === null || dropTime >= renewalTime) continue;
      const reversed = outcomes.some(
        (other) => other.type === 'renewed' && (parseTime(other.occurred_at) ?? 0) > dropTime,
      );
      if (reversed) continue;
      const cycle = `${domain}|${entry.renewal_date}`;
      if (counted.has(cycle)) continue;
      const recorded = Number(outcome.total_renewal_cost_eur ?? 0);
      const amount = Math.max(
        0,
        Number.isFinite(recorded) && recorded > 0 ? recorded : Number(entry.renewal_cost ?? 0),
      );
      if (!(amount > 0)) continue;
      counted.add(cycle);
      total += amount;
    }
  }
  return {
    amount: Number(total.toFixed(2)),
    count: counted.size,
    subjects: [...counted].map((key) => key.split('|')[0]),
  };
}

if (source.kind === 'sqlite') {
  const authoritative = realisedSavingsFromSqlite(source);
  if (authoritative.count > 0) {
    realisedSavingsEur = authoritative.amount;
    for (const subject of authoritative.subjects) savingSubjects.add(subject ?? 'unknown');
  }
}

/* ------------------------------------------------------------------ *
 * ADR-0120 targets and evidence artifacts
 * ------------------------------------------------------------------ */
const targets = [
  {
    name: 'verified → first score ≥ 60%',
    value: rates.verifiedToFirstScore,
    threshold: 0.6,
    met: rates.verifiedToFirstScore === null ? null : rates.verifiedToFirstScore >= 0.6,
  },
  {
    name: 'first score → portfolio import ≥ 40%',
    value: rates.firstScoreToImport,
    threshold: 0.4,
    met: rates.firstScoreToImport === null ? null : rates.firstScoreToImport >= 0.4,
  },
  {
    name: '20 design partners with a real keep/drop decision',
    value: counts.keepDropDecisions,
    threshold: 20,
    met: counts.keepDropDecisions >= 20,
  },
  {
    name: '5 partners with a recorded realised renewal saving',
    value: savingSubjects.size,
    threshold: 5,
    met: savingSubjects.size >= 5,
  },
];

const notes = [
  'Counts are per subject (tenant id or anon_id), so repeated scores and imports do not inflate activation.',
  'A disagreement rate of null means no decision event carries a disagreement flag or an engine/recorded verdict pair.',
  'Realised savings follow RenewalSavingsService: a drop before its renewal date with no later renewal. The SQLite source reads outcomes directly; a drop verdict alone never becomes a saving.',
  'No credential value is written to evidence or printed on stdout.',
  ...(source.kind === 'api'
    ? [
        'The API source reads only the operator overview: realised savings may be underreported. Run against the validation host DATABASE_PATH for the savings target.',
      ]
    : []),
];

function version() {
  try {
    return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
  } catch {
    return 'unknown';
  }
}

function commit() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
    }).trim();
  } catch {
    return 'unknown';
  }
}

const versionString = version();
const commitString = commit();
const sourceInfo =
  source.kind === 'api'
    ? { kind: 'api', endpoint: source.endpoint }
    : { kind: 'sqlite', databasePath: source.databasePath };

const payload = {
  generatedAt: new Date().toISOString(),
  version: versionString,
  commit: commitString,
  standard: 'ADR-0120',
  profile: 'validation',
  source: sourceInfo,
  eventsRead: events.length,
  funnel: counts,
  rates,
  decisions: {
    recordedKeepDrop: counts.keepDropDecisions,
    disagreementRate: disagreementRate === null ? null : Number(disagreementRate.toFixed(4)),
    disagreementObservations,
    medianTimeToDecisionMs,
    digestsSent: countFor('digest'),
    feedbackMessages: countFor('feedback'),
  },
  realisedSavingsEur,
  partnersWithRealisedSavings: savingSubjects.size,
  targets,
  notes,
};

const basename = `validation-evidence-${versionString}-${commitString}`;
mkdirSync(evidenceDir, { recursive: true });
const jsonPath = join(evidenceDir, `${basename}.json`);
const markdownPath = join(evidenceDir, `${basename}.md`);
writeFileSync(jsonPath, `${JSON.stringify(payload, null, 2)}\n`);

function display(value) {
  return value === null ? 'n/a' : String(value);
}
function percent(value) {
  return value === null ? 'n/a' : `${(value * 100).toFixed(1)}%`;
}
function days(value) {
  return value === null ? 'n/a' : `${(value / 86_400_000).toFixed(2)} day(s)`;
}

const markdown = [
  `# Validation evidence — ${versionString} (${commitString})`,
  '',
  `- Generated: ${payload.generatedAt}`,
  '- Standard: ADR-0120 (free functional-release validation)',
  `- Source: ${source.kind === 'api' ? `API ${source.endpoint}` : `SQLite ${source.databasePath}`}`,
  `- Events read: ${events.length}`,
  '',
  '## Funnel',
  '',
  '| Stage | Subjects |',
  '| --- | --- |',
  `| Signup | ${counts.signup} |`,
  `| Verified | ${counts.verified} |`,
  `| First score | ${counts.firstScore} |`,
  `| Portfolio import | ${counts.portfolioImport} |`,
  `| Keep/drop decisions | ${counts.keepDropDecisions} |`,
  '',
  '## Rates and outcomes',
  '',
  `| Metric | Value |`,
  `| --- | --- |`,
  `| Signup → verified | ${percent(rates.signupToVerified)} |`,
  `| Verified → first score | ${percent(rates.verifiedToFirstScore)} |`,
  `| First score → portfolio import | ${percent(rates.firstScoreToImport)} |`,
  `| Disagreement rate | ${percent(payload.decisions.disagreementRate)} |`,
  `| Median time to decision | ${days(medianTimeToDecisionMs)} |`,
  `| Monthly digests sent | ${payload.decisions.digestsSent} |`,
  `| Feedback messages | ${payload.decisions.feedbackMessages} |`,
  `| Realised renewal saving | €${realisedSavingsEur.toFixed(2)} |`,
  `| Partners with a realised saving | ${savingSubjects.size} |`,
  '',
  '## ADR-0120 targets',
  '',
  '| Target | Observed | Status |',
  '| --- | --- | --- |',
  ...targets.map(
    (target) =>
      `| ${target.name} | ${display(target.value)} | ${target.met === null ? 'NO DATA' : target.met ? 'MET' : 'NOT MET'} |`,
  ),
  '',
  '## Notes',
  '',
  ...notes.map((note) => `- ${note}`),
  '',
];
writeFileSync(markdownPath, markdown.join('\n'));

if (asJson) {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
} else {
  console.log(
    `evidence-validation: ${events.length} event(s) read from ${source.kind}; ` +
      `${counts.keepDropDecisions} keep/drop decision(s), ` +
      `${payload.decisions.disagreementRate === null ? 'n/a' : percent(payload.decisions.disagreementRate)} disagreement, ` +
      `€${realisedSavingsEur.toFixed(2)} realised`,
  );
  console.log(`evidence: ${jsonPath}`);
  console.log(`evidence: ${markdownPath}`);
}

if (strict && targets.some((target) => target.met === false)) {
  console.error('evidence-validation: one or more ADR-0120 targets are not met');
  process.exit(1);
}
