# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Trunk

The trunk branch is **`master`** (GitHub default branch for `AlessioBrillo/dominus`).
The `github-workflow` skill aligns to this. A future rename to `main` is
a deliberate, separate change.

## Project

DOMINUS is an open-source domain investment decision-support tool, available as
a self-hosted community edition (AGPL v3) and a managed cloud service
(DOMINUS Cloud). The community edition is single-user by default, zero-cost on
APIs, and runs at €0 infrastructure cost. DOMINUS Cloud adds multi-tenancy,
managed PostgreSQL, team accounts, and priority support.

The core asset is the **scoring engine**: a heuristic valuator that outputs
`expected_value`, `confidence`, `suggested_buy_max`, and `suggested_list_price`
per domain candidate. The engine states a range only when comparable sales
back it and says so when they do not; it never fills a gap with a number.

See [ADR-0001](docs/adr/0001-project-architecture.md) for original architecture
decisions (superseded by ADR-0026, ADR-0027 for the SaaS era).

## Current stack

| Layer              | Technology                                                                                   |
| ------------------ | -------------------------------------------------------------------------------------------- |
| **Backend**        | Node.js 22+, Express 5                                                                       |
| **Database**       | SQLite (community) / PostgreSQL (cloud)                                                      |
| **CLI**            | Commander (23 commands)                                                                      |
| **API**            | Express REST (37 route modules)                                                              |
| **Frontend**       | React 19 + Vite 8 + Tailwind CSS 4 + Recharts + TanStack Table                               |
| **Mobile**         | Mobile-first PWA (Phase A); Capacitor shell only after evidence (ADR-0114, ADR-0117)         |
| **Trademark**      | USPTO public API (no key) + EUIPO OAuth2                                                     |
| **Infrastructure** | Docker, Docker Compose, Terraform (Hetzner); GitHub Actions is a public mirror, not the gate |

See [ADR-0001](docs/adr/0001-project-architecture.md) for the original rationale
behind the technology choices. ADR-0025 through ADR-0028 document the SaaS
transition.

## Pipeline architecture

Five-stage pipeline with async-first execution — acquisition and auto-listing
are manual and out of scope:

1. **Candidate generation** — keyword combos, brandable names, closeout CSVs imported manually
2. **DNS pre-filter** — fast bulk check via Unbound recursive resolver
   (DNSSEC-validated; Node.js DNS fallback for non-Available verdicts only;
   never reports Available without DNSSEC validation)
3. **RDAP confirmation** — precise availability status + premium detection via public RDAP
4. **Scoring** — heuristic engine (see below)
5. **Trademark gate** — mandatory USPTO/EUIPO check; any match blocks the candidate, and a partial screen is never clear

Pipeline runs are **async by default**: the CLI and API enqueue jobs to the
`job_queue` table and return immediately. The in-process `JobWorker` polls for
pending jobs and executes handlers asynchronously (configurable via
`WORKER_ENABLED`, default `true`). Callers can use `--sync` on the CLI,
`dominus runs wait <runId>` for polling, or the `/api/v1/runs/:id/job`
endpoint for API status. The `PipelineRunService` exposes both `runSync()`
and `enqueueRun()` paths; the legacy synchronous path is maintained for
backward compatibility.

Plus a **portfolio tracker**: renewal clock per domain, monthly keep/drop verdict.

All five stages are implemented and running. See [ADR-0003](docs/adr/0003-pipeline-stage-separation.md) for the architectural design.

## Scoring engine signals

- **Intrinsic**: length, pronounceability, hyphens/numbers (penalty), TLD
- **Commercial**: a real Keyword Planner export when supplied; otherwise attributed NameBio RetailStats retail-sale counts (not search volume or CPC)
- **Market**: comparables from NameBio sales for similar names
- **For expired/closeout domains**: domain age, backlinks, Wayback history.
  Wayback is fetched automatically (CDX provider); age and backlinks come from
  the imported closeout CSV — there is no backlink provider.

Weights are tuned manually against real comparable sales. ML is out of scope
at this scale — heuristic only. See [ADR-0002](docs/adr/0002-scoring-engine-design.md)
for the conservatism principle and [ADR-0008](docs/adr/0008-backtest-engine.md)
for the backtest-driven tuning loop.

## Key design decisions

- **Decision-first UX**: one question per candidate — _buy / pass_. One question
  per portfolio domain — _keep / drop / reprice_.
- **Trademark gate is non-negotiable** — it runs on every candidate before any
  buy recommendation. See [ADR-0006](docs/adr/0006-trademark-gate-mandate.md).
- **Provider abstraction is non-negotiable** — never hardcode a specific API
  client into core logic. See [ADR-0004](docs/adr/0004-provider-abstraction-pattern.md).
- **Cost discipline**: no paid API is required for the community edition.
  Every feature runs at €0 infra cost.
  See [ADR-0001](docs/adr/0001-project-architecture.md).
- **Community-first**: the AGPL community edition keeps the decision features
  of DOMINUS Cloud; the hosted tiers differ in capacity (domains tracked,
  scoring volume, seats) and managed operation, not in gated features. See
  [ADR-0121](docs/adr/0121-plan-contract-and-limits.md).
  See [ADR-0025](docs/adr/0025-license-change-agpl-commercial.md).
- **Renewal clock matters more than acquisition volume**: a domain that doesn't
  sell is a recurring liability. Drop logic is a first-class feature.
- **Low lock-in**: the community edition reads the same schema, and the data
  export (settings, `dominus tenant export`) is the way out of DOMINUS Cloud.

## Production operations

- **Backup**: Automatic daily backup via scheduler (`SCHEDULER_BACKUP_CRON`, default: 04:00).
  Manual backup: `dominus maintenance backup`. See [ADR-0022](docs/adr/0022-backup-and-operations.md).
- **Database maintenance**: `dominus maintenance vacuum` runs integrity check + VACUUM.
- **Pruning**: `dominus maintenance prune` removes expired cache/runs data.
- **Local CI**: Pre-push hook runs full quality gate (typecheck, build, lint, format, test)
  before every push. No GitHub Actions minutes required.

## Project status

DOMINUS v1.7.0 — the artifact tells the truth: `dominus doctor` reports its own version,
database state, backup age and disk space on any installation, fresh or existing.
`npm run launch:check` judges a community deployment and a Cloud deployment
with the same implementation (profiles, auto-detection, `--paid`), writes
JSON and Markdown evidence on pass and on fail, and checks the things that
break silently in public: the canonical origin, TLS, HSTS/CSP, HTML/JSON
parity, robots → sitemap and the live trademark canary (ADR-0100).
`npm run launch:rehearse` builds the production-parity Cloud stack, runs the
gate against it and writes the evidence, with no credentials and no spend.
The community edition is the first soft launch; the Cloud stays behind the
fiscal position, the third-party audit ([audit-scope.md](docs/security/audit-scope.md))
and a real staging deployment ([first-apply.md](docs/deployment/first-apply.md)).
Before it: the verified install channel, the legal surface, the
data-subject rights and a release state checked against the world. v1.0.0
introduced the DOMINUS Cloud MVP.
v1.8.0 is implemented in the tree but not tagged; it carries the billing typed
against the real Stripe SDK, fail-closed isolation, an honest availability and
trademark engine, and an infrastructure that can be applied. The mobile Phase A
PWA work (ADR-0114 through ADR-0117) is in the same untagged tree. None of it is
released. The community tag needs a green gate and the owner's confirmation; twenty
design partners gate the paid plans (ADR-0127). Its real-world gates are blocked by missing operator prerequisites:
a domain, SMTP, Hetzner/B2 accounts, a legal identity and the third-party audit.
Code landing is not a staging apply, an audit or a fiscal position.
See the [ADR series](docs/adr/README.md) for the full architecture documentation,
and [ROADMAP.md](ROADMAP.md) for planned releases.

The paid path is now a contract, not a description (ADR-0103 through
ADR-0106): a tenant has one Stripe subscription and a plan change mutates
it; the plan is granted only from the price id; the subscription event
identifies the tenant; the data-subject erasure cancels the invoice and
the export redacts the credentials; the signup workspace is linked to the
single sign-on identity; the usage meter counts the work and not the
reads; the public front door answers "what is it, what does it cost, how
do I start". `npm run acceptance:cloud` asserts the customer journey
(register → use → subscribe → erase) and `npm run gate:cloud` runs it with
the launch rehearsal: it needs Docker and is part of the Cloud release
path, not of the Woodpecker merge gate.

Resolved design decisions:

0. **The trust boundary of a paying tenant** — the email of the owner is
   proven before the workspace carries a key, the proof revokes the keys
   issued before it, and an unverified seat can never be claimed through
   single sign-on; the scheduled jobs run once per tenant; the alerts of a
   customer go to the customer; the queue is fair per tenant; the
   row-level-security policies cover the 23 of 37 tenant-scoped tables that
   carry a tenant context and deny when no tenant context is active (the
   other 14 are control-plane tables scoped by the repository). See
   [ADR-0107](docs/adr/0107-trust-boundary-of-a-paying-tenant.md).
1. **Starting segment: economic closeouts first** — Stage 1 imports closeout
   CSVs (`run --closeout-csv`), carrying age/backlinks/wayback into the
   expiry signal. See [ADR-0003](docs/adr/0003-pipeline-stage-separation.md).
2. **Interface: CLI + Dashboard** — the React dashboard is the primary UI for
   DOMINUS Cloud; the CLI remains fully functional for automation.
   See [ADR-0028](docs/adr/0028-frontend-architecture-professional-dashboard.md).
3. **Registrar**: manual purchases by default. The [RegistrarProvider]
   interface has one verified production implementation, Cloudflare, plus
   the manual one. Providers that could not be verified against the vendor
   API are not shipped (ADR-0082): Dynadot, Porkbun and Namecheap purchase
   providers were removed. Their CSV exports are still imported (renewal
   dates), which needs no API. Use `REGISTRAR_PROVIDER=manual` (default)
   unless you have verified Cloudflare credentials.
   See [ADR-0004](docs/adr/0004-provider-abstraction-pattern.md).
4. **Drop policy** — defaults live in config (`DROP_SCORE_THRESHOLD`,
   `DROP_RENEWAL_HORIZON_DAYS`); thresholds are tuned via backtest feedback.
5. **Async-default execution** — pipeline runs enqueue to job_queue by default;
   call `--sync` for immediate synchronous execution. The worker is enabled
   by default (`WORKER_ENABLED=true`). See [ADR-0023](docs/adr/0023-job-queue-worker-pool-architecture.md).
6. **License**: AGPL v3 + commercial option. The community edition is free software, with no paid tier required.
   See [ADR-0025](docs/adr/0025-license-change-agpl-commercial.md).
7. **SaaS model**: hosting-only monetisation — no feature gating. Pro (500 domains)
   is €29/month or €290/year, Portfolio (2,500 domains, internal id `team`) €79/month
   or €790/year; hosted free is 15 domains tracked and 50 candidates scored per
   month; no trial. See [ADR-0026](docs/adr/0026-monetization-and-saas-model.md),
   [ADR-0121](docs/adr/0121-plan-contract-and-limits.md), `docs/adr/0124-*.md`.
8. **Database abstraction**: SQLite for community, PostgreSQL for cloud.
   See [ADR-0027](docs/adr/0027-saas-architecture-multi-tenant.md).

Providers default to free/real data: `KeywordProvider` is composite — a real
Keyword Planner export (`KEYWORD_DATA_PATH`) when present, otherwise the free
NameBio RetailStats endpoint (real retail-sales counts, attributed). Google
Suggest is an explicit, estimated-only opt-in, never the default.
`CompsProvider` reads an optional local file (`COMPS_DATA_PATH`); the bundled
sample is synthetic demo data and is refused in Cloud mode without an opt-in.
NameBio BYOK is an optional implementation; the Google Ads provider was removed
(ADR-0127). Adding a provider
means one new implementation file — no core logic changes. Providers that cannot be verified
against the real service are not shipped (see
[ADR-0082](docs/adr/0082-removal-of-unimplemented-features.md)).
See [ADR-0004](docs/adr/0004-provider-abstraction-pattern.md).

## CI gate

The authoritative gate is the Woodpecker pipeline
(`.woodpecker/ci.yml`), run locally on the committer's machine with Docker
via `ci-local` (or on a Woodpecker server when one is registered). GitHub
Actions runs the same checks as a public mirror on every PR (the repository
is public, so it costs nothing); it is useful signal, but not the merge gate.

- **Local:** `ci-local` (runs `.woodpecker/ci.yml` on a throwaway copy of
  the tree, never the checkout). Exit 0 = green. Equivalent to
  `npm run gate`, plus PostgreSQL integration, frontend, pack/installer
  and e2e smoke jobs. When memory is short, run it one step at a time:
  `ci-local` accepts the absolute POSIX path (`/c/...`) of a pipeline file
  that holds a single step of `.woodpecker/ci.yml`. On a Windows host the
  bind mount makes every Node start inside the container take ~30 s: the
  `frontend` step (Vitest workers time out) does not pass there, so run the
  same commands natively (`npm --prefix frontend test`) and say so in the PR.
- **The local gate (`npm run gate`)** runs the `scripts.gate` sequence in
  `package.json`, in this exact order: typecheck → build:frontend → build →
  test:artifact → db:sync:check → lint → format:check →
  check:migration-compat → check:sql-portability → notices:check →
  adr:index:check → check:pack → release:verify --pack → test:installers →
  check:doc-drift → check:version-consistency → check:release-consistency →
  **check:quickstart** → check:workflows → check:legal-placeholders →
  check:public-claims → check:cla → backend tests with coverage
  (`npm test -- --coverage`) → frontend typecheck → frontend lint → frontend
  tests with coverage → the end-to-end smoke gate (`npm run test:e2e:smoke`).
- **The quickstart gate:** `npm run check:quickstart` runs the command the
  README advertises, in a throwaway directory, and asserts the contract a
  reader is entitled to: exit 0, no log lines on stdout, the five numbers,
  nothing written to the disk, a time budget — and that the output
  documented in the README is the output the command produces.
- **The release state:** `npm run release:doctor` compares the version
  `package.json` announces with the world: a clean tree, a tag for the
  version, the tag on the remote, and — with `--remote` — the package on
  npm and the image in the registry. A release that is announced but not
  published is a command that fails, not a discovery days later.
- **End-to-end smoke:** the gate ends with a Playwright subset — auth,
  portfolio and the WCAG 2.1 AA gate — so the local gate cannot be green
  while the shipped SPA is broken. It needs the Chromium build once per
  machine: `npm run e2e:install`. The full suite stays in CI
  (`npm run test:e2e`). `SKIP_E2E_SMOKE=1` is the only escape hatch and it
  prints a warning in the log.
- **With Docker:** `npm run gate:docker` additionally renders both compose
  stacks, lints Prometheus alert rules, and (when Docker is available)
  starts base+Unbound and prod-overlay to assert `/api/v1/health` on a
  fresh Postgres volume. Run this before any tag or any change to
  compose/Dockerfile/deploy/.
- **Cloud acceptance:** `npm run acceptance:cloud` is the Cloud edition's
  own gate (ADR-0095). It is not part of `npm run gate`; run it before any
  Cloud deploy.
- **Pre-push:** husky `pre-push` → `npm run gate`. Bypass only with an
  explicit `--no-verify`.
- **Done / merge-ready** means the gate is green on the final tree.
  See `~/.agents/CI.md`.
- **Secret scanning:** TruffleHog runs in CI over the pushed diff with
  verification enabled, so any credential-shaped URI in a tracked file is
  reported. Keep database URIs password-free in tracked files
  (`postgresql://<user>@<host>:5432/<db>`); the password goes in a
  separate variable.
