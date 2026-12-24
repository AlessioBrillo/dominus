# Cloud launch readiness — status and blockers

This is the working document for the DOMINUS Cloud paid launch, not a
roadmap entry. It records what was verified, what is missing, and who
decides what. It is written to be read by someone joining the effort, so it
states facts with file paths rather than intentions.

Everything below was checked against the repository at v1.7.0 (the released
tag, on 2026-11-24; the trust-boundary work of ADR-0107 shipped with it). The v1.8.0 work described here, and the mobile Phase A records
ADR-0114 through ADR-0117, have landed in the tree but are untagged and not
released. The real-world gates below have not been executed: no staging apply,
no live Stripe verification, no external audit, no published PWA.

## What v1.8.0 changed in the code (landed, untagged)

The launch scope is now "the first real customer" (ADR-0112): the
real-service defects are fixed before the first staging apply. These are code
changes only; the operator prerequisites in the blockers below are still
missing, so the fixes are not evidence of a launchable deployment.

- The PostgreSQL adapter RESETs `app.tenant_id` instead of leaving the string
  `'default'` on a recycled pooled connection. Migration 0070 denies only a
  NULL setting, so the old reset was a cross-tenant read path.
- `past_due` subscriptions keep paid limits for seven days from a stable
  `past_due_since` transition timestamp before failing closed, so one failed
  card does not demote a 500-domain workspace to the free tier the same day
  and Stripe retries do not restart the grace.
- The Stripe boundary is typed against the real SDK. It caught a call to
  `customers.createPortalSession` that does not exist in `stripe-node` — the
  customer portal failed at runtime for every user who asked for it — and an
  `idempotency_key` body field that belongs in the request options.
- In cloud mode a single-source `available` is downgraded to `Unknown` when
  the RDAP consensus gate is disabled; a single-source `registered` still
  passes because it is the conservative answer (ADR-0077 stays fail-open at
  startup).
- The GitHub Release workflow no longer publishes to npm, aligning the code
  with ADR-0102. `check:version-consistency` now guards version and record
  drift in the gate.
- First-party signup events use the existing `events` table; the operator
  overview shows the funnel signup → verified → first score → portfolio →
  checkout.

**Deferred, not forgotten:** RLS on the 14 control-plane tables is not
enabled yet. Those tables are read before a tenant context exists (signup,
magic links, API-key authentication, the worker). Enabling a default-deny
policy before moving those reads to a separate service-role connection would
stop the product from booting. The role and the migration belong to a
follow-up ADR; the repository boundary remains the current enforcement point.

## What is solid

- The backend and frontend suites are green; 19 CI jobs including a
  PostgreSQL matrix, Docker smoke, OpenAPI contract coverage and a WCAG 2.1
  AA a11y gate.
- 113 ADR records in the working tree. The architecture record is genuinely current -
  `check-doc-drift` derives route/repository/handler/CLI counts from the
  source tree, so the documents cannot silently rot.
- Fail-closed posture on the parts that matter: DNS consensus (ADR-0039,
  0059, 0063), RDAP origin-overlap guard (ADR-0060), trademark gate with EUIPO
  truncation treated as unverified (ADR-0014), `AUTOMATION_DRY_RUN` and
  `AUTOMATION_ENABLED` both defaulting off (ADR-0083).
- Tenant isolation with RLS and a `dominus_app` role that is never the
  PostgreSQL owner, precisely so `FORCE ROW LEVEL SECURITY` cannot be
  bypassed. The policies now cover **22 of the 36** tenant-scoped tables —
  the other 14 are control-plane, readable before a tenant context exists —
  and they **deny** when no tenant context is active: a missing context is an
  error, not a silent write to a phantom tenant (ADR-0107).
- The trust boundary of a paying tenant is closed (ADR-0107): the email of
  the owner is proven before the workspace carries a key, the keys issued
  before the proof are revoked, the scheduled jobs run once per tenant, the
  alerts of a customer go to the customer, and the queue is fair.
- Release engineering: migrate-before-roll (ADR-0061), additive-migration
  gate, PITR backup with a restore drill script, rollback on health-poll
  failure.
- The published artifact is verified, not assumed (ADR-0091): the local gate
  installs and runs the tarball before a tag, and the release workflow
  installs and runs the published package after the publish.

## Blockers, in the order they must be cleared

### 0. The customer journey is now executed, not described (v1.6.0)

The scan that preceded the public launch found that the paid path had
never been walked end to end: the acceptance suite asserted the internals
of the Cloud (isolation, RLS, the webhook, the usage surface) and not the
path a customer walks. Four defects lived in that gap, and three of them
cost money:

- a plan change opened a **second** Stripe subscription (two invoices);
- the plan could be granted from the session metadata, against ADR-0093;
- a subscription event was **lost** when it arrived before the checkout
  event, because the subscription carried no tenant;
- the data-subject erasure deleted the rows but left the **invoice**
  running.

They are closed (ADR-0103, ADR-0104, ADR-0105, ADR-0106) and the journey
is asserted by the acceptance suite:

| Assertion                                                          | What it protects                                |
| ------------------------------------------------------------------ | ----------------------------------------------- |
| a customer registers a workspace and receives a key                | the acquisition path exists                     |
| the new workspace can use the API with its key                     | the key is a working credential                 |
| the subscription event grants the plan to the registered workspace | the event is not lost                           |
| the workspace has exactly one subscription row                     | no second subscription, no double invoice       |
| the export does not carry the API key hash                         | the data-subject copy carries data, not secrets |
| the customer erases their workspace                                | the erasure works and the subscription stops    |

The trust-boundary work added four more assertions to the same suite (the
erasure removes the queued work, the notification channels belong to their
tenant, the scheduler is reserved to the operator, and the signup does not
hand a key to a stranger).

The suite runs in `npm run acceptance:cloud` and, with the rehearsal, in
`npm run gate:cloud`. **It is not part of the Woodpecker merge gate**:
the pipeline steps run in containers without the Docker CLI, so a step
that starts the stack cannot run there yet. The GitHub mirror has the job
(`.github/workflows/ci.yml`, `cloud-acceptance`), but GitHub Actions is
a mirror, not the gate. Until a Woodpecker agent with the Docker socket exists,
the Cloud gate is a command the operator runs before a Cloud release, and
the launch-readiness document says so instead of claiming a CI run that
does not happen.

### 0-bis. The signup needs a mail transport (ADR-0107)

A public deployment must be able to deliver the verification email: in the
`required` mode (the default) the signup **refuses** to create a workspace
when `SMTP_URL` is unset, because a workspace whose verification link can
never be delivered is a workspace nobody can use.

What this means for the launch: the deployment needs an SMTP relay (and a
`PUBLIC_APP_URL` to build the links), and the privacy notice must mention
the address as personal data. The `optional` mode exists for the
deployments with no mail transport (the acceptance stack), and it keeps the
pre-account takeover closed: the seat stays unverified and can therefore
never be claimed through single sign-on.

The customer's webhook is fetched by the **server**, so the app node needs an
egress policy that refuses loopback, private and link-local destinations
(cloud metadata included). The application refuses a literal private address
and does not follow redirects on a tenant webhook, but a public name that
resolves to a private address (DNS rebinding) is only stopped at the network
layer: this is a staging prerequisite, not a code switch.

### 0-ter. The scheduled jobs never ran at all (ADR-0107)

While the trust-boundary work was being implemented, the acceptance suite
found something worse than the tenant scope: **the scheduler process ran no
scheduled job, for any tenant, ever.**

The `SchedulerService` builds its job catalogue when it is created, but the
cron timers are armed by `start()`. The scheduler entrypoint created the
service, started the health server and waited — it never called `start()`.
The container reported itself healthy the whole time, and the renewal
check, the portfolio rescore, the watchlist poll and the prune were dead.

Three defects were in the same area, and they are now covered by tests
(`src/scheduler/__tests__/`):

- the entrypoint never armed the timers;
- the condition that separates "define the catalogue" from "arm the
  timers" was inverted, so the CLI armed them (and never exited) while the
  scheduler did not;
- the CLI closed only the main database pool: the read and the write pools
  (ADR-0080) kept their sockets open and the one-shot process hung after
  printing its output.

The scheduler now runs its jobs once per tenant, inside the tenant context,
and the containers stop cleanly on SIGTERM.

### 1. The community CLI is installable — GitHub Release is the sole channel

The community edition ships as a **GitHub Release**: a versioned tarball, a
stable alias (`dominus-oss.tgz`), both checksums, and one-command installers
for Linux/macOS and Windows. The release workflow verifies that channel
end-to-end (ADR-0099, ADR-0102): the assets must be attached, the alias
tarball must install from the public URL, and the first command must answer.
The installers themselves are tested in CI on both platforms before they
ship.

**npm is not used.** `dominus-oss` is not published to the npm registry.
The GitHub Release tarball and its checksum are the artifact, and the
installers are the install path. This avoids a second, unverified channel
and a registry account that cannot be automated.

What the release process learned: `check-pack` was green throughout,
because it inspects the tarball the release engine builds and cannot see
the artifact a consumer receives. The artifact is now verified before the
tag and after the publish (ADR-0091, ADR-0099), and a distribution failure
is a red workflow instead of a discovery days later.

### 2. Legal documentation — SURFACE BUILT, IDENTITY MISSING

**Status (2026-10-19, ADR-0090):** the three documents exist and are served
to the public. They were written for the wrong jurisdiction, so they were
rewritten: the operator is an Italian economic operator, so the applicable
rule is art. 7 of D.Lgs. 70/2003, not the German Impressum.

| Document                             | State                                                                                                                                                                 |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Legal notice (art. 7 D.Lgs. 70/2003) | published at `/legal-notice`; the operator identity is configuration, never a placeholder, and paid mode refuses to boot while it is incomplete                       |
| Terms of Service                     | published at `/terms`; withdrawal (art. 52/59 Consumer Code) and reverse charge included                                                                              |
| Privacy Notice                       | published at `/privacy`; sub-processors, transfers and retention included                                                                                             |
| DPA / AVV (GDPR art. 28)             | generated at `/public/dpa` from the configured operator identity and the published sub-processor list; 404 while the identity is incomplete; lawyer review still open |
| Contract acceptance ledger           | `contract_acceptances` stores signup, checkout and art. 1341 c.c. acceptances with document version and content hash                                                  |
| Cookie/consent notice                | folded into the privacy notice: no third-party analytics, no tracking cookies, so no consent is required                                                              |

The documents are server-owned structured data (`src/services/legal-content.ts`),
served unauthenticated at `GET /public/legal`, rendered by the SPA and linked
from the footer of every server-rendered public page. `npm run
check:legal-placeholders` fails the gate when a placeholder reaches the
published text, when a required clause disappears, or when the public pages
stop carrying the footer.

**What is still missing:** the operator identity (`LEGAL_ENTITY_NAME`,
`LEGAL_REGISTERED_ADDRESS`, `LEGAL_VAT_ID`, `LEGAL_CONTACT_EMAIL`,
`LEGAL_PRIVACY_EMAIL`, and for a company `LEGAL_REA_NUMBER` and `LEGAL_PEC`).
Until those are set, the notice publishes a description of the deployment and
names the variables to set instead of printing a fictitious identity.
`npm run launch:check --paid` refuses to declare a deployment launchable while
they are missing, and paid mode refuses to boot (ADR-0108).

**Launch assumption:** the operator is an Italian registered sole trader
(`LEGAL_ENTITY_KIND=sole_trader`), as decided in ADR-0113 and confirmed in
ADR-0118, under the `ordinary` VAT regime. Cross-border B2C sales within the
EU are possible with OSS and B2B EU sales use reverse charge. These are the
assumptions used to draft the text, not a confirmed fiscal position; the
accountant must sign them off before `--paid` is enabled.

The documents were drafted **without a formal legal review**, and that is a
recorded decision (ADR-0090), not an omission. A review remains open work, as
does the question whether an Italian courtesy version of the legal notice and
the privacy notice is needed for Italian consumers (ADR-0108).

`src/services/billing-service.ts` enables Stripe Tax (`automatic_tax`) and
collects the billing address and the VAT ID. The paid terms keep the 14-day
withdrawal right (art. 52 Consumer Code) and charge only the proportional part
of the price for service supplied before withdrawal when performance starts at
the consumer's request (art. 57(3)); no art. 59(1)(o) waiver is requested at
checkout (ADR-0108). The plan granted on a completed checkout is
derived from the **Stripe price id**, not from the session metadata
(ADR-0093): the price id is read from the event payload or from the session
retrieved with the line items expanded, and a price id that maps to no plan
grants nothing.

### 3. Infrastructure has never been provisioned — MISSING

`iac.yml` runs `terraform validate` but its `plan` job is a no-op without
`HCLOUD_TOKEN`, and every step of the `deploy` job in `deploy.yml` is
guarded by `if: env.DEPLOY_SSH_HOST != ''`. Neither has ever been observed
running. Concretely unverified:

- `terraform apply` producing a working two-node stack (app CX32, db CX22,
  private network, Caddy with Let's Encrypt).
- The PITR backup path against real Backblaze B2 (ADR-0054 describes it; a
  restore drill has never been executed against a real environment).
- The `migrate-before-roll` rollout against a live database.

Two properties of the deployment are now decided in the code and have to be
exercised by the first apply (ADR-0094):

- **The state is a secret store.** It holds the database passwords, the B2
  key and the whole `app_env` map. The remote backend (Backblaze B2,
  S3-compatible) is configured through `backend.hcl`, which is gitignored
  like `terraform.tfvars`; a state file on a laptop is a lost deployment
  and a leaked set of credentials.
- **SSH ingress is closed by default.** `ssh_allowed_cidrs` defaults to
  empty and the apply is refused until the operator lists their own CIDRs
  or sets the explicit `allow_public_ssh = true`. The deploy pipeline
  reaches the app node from GitHub runners with dynamic egress addresses,
  so the opt-in is the realistic choice today — what changes is that the
  decision is written down instead of inherited from a default.

### 4. Monitoring does not alert anyone — MISSING

`deploy/prometheus/alertmanager.yml` ships with
`url: https://example.com/your-webhook`. The Terraform module substitutes a
real value; a compose-only production deployment alerts nowhere until an
operator edits it. `iac.yml` validates the Terraform substitution but
nothing validates the compose overlay.

A startup now warns when `TRUST_PROXY_DEPTH` is unset, which is the
misconfiguration that silently keys every per-IP rate limit on the proxy
instead of the client.

There is a second, quieter gap: Prometheus, Alertmanager and Grafana run on
the app node, so the monitor that would report an app-node outage is down
in the same failure. The SLA measures availability with an external probe,
and that probe does not exist yet. The specification and the configuration
are in [operations/external-monitoring.md](../operations/external-monitoring.md)
and `deploy/monitoring/uptime-probe.yml`; the launch gate warns without
`EXTERNAL_PROBE_URL` and fails with `--paid`.

### 5. The restore drill proves the layout, not the data — CLOSED IN CODE, NOT YET RUN

`scripts/restore-drill.mjs --pg-base` checked that a `pg_basebackup`
directory has the expected files. That is a layout check: it never
restored, never replayed a WAL segment and never compared a row, so the
RTO in [operations/rto-rpo.md](../operations/rto-rpo.md) was a target and
not a measurement.

`scripts/restore-drill.mjs --pg-restore` is the rehearsal: it restores a
base backup, replays the archived WAL, waits for the recovery to finish
instead of assuming it did, proves it is talking to the restored instance
(the system identifier in the manifest) and compares row counts. It has
never run against a real PostgreSQL, which is exactly what the first
staging drill has to do.

### 6. Scale — RECORDED, NOT CLOSED

The authenticated API rate limiter is in-process (`express-rate-limit` with
no store); Redis backs the public router only (ADR-0041/0052). Cloud mode
without Redis is already fatal in `composition-root.ts`, but **with** Redis
and more than one app replica the protected router still counts per
replica: the effective limit becomes `RATE_LIMIT_MAX × replicas`, and a
per-token counter resets when the balancer moves a caller. The single-node
Terraform module does not hit this. A multi-instance Cloud deployment needs
either a shared store on the protected router or a global throttle at the
proxy. This is a limiter change, not a config change.

### 7. The trademark source answers — CLOSED IN CODE (v1.3.3), GATED (v1.3.4)

The gate is the one feature the product cannot be without (Principle 6),
and the one feature that depends on somebody else's free endpoint.

- The USPTO provider was migrated to the `prod-stage-v1-0-0` search
  endpoint in v1.3.3 (ADR-0098) and answers again: `nike` is blocked,
  `vintagecoffee` is clear.
- The fail-closed behaviour remains (ADR-0097): an unanswerable source is
  an error, the verdict is **unverified**, and an unverified domain is
  never recommended.
- Since v1.3.4 the live canary is a release gate (ADR-0099): the `release`
  job does not publish while `npm run check:trademarks` is red, and a daily
  schedule opens an issue when the endpoint drifts between releases.

**What remains:** the dependency itself. The endpoint is not ours and can
move again; the canary turns that into a blocked release or an issue
instead of a silent degradation. EUIPO credentials remain the way to add an
independent second source, and are optional.

## Decisions on record

| Topic                        | Decision                                                                                                                                                         |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Write path for M3 (ADR-0083) | Same fail-closed consensus gate as the read path (ADR-0002), not write-then-compensate                                                                           |
| Entità legale                | Italian registered sole trader, ordinary VAT (ADR-0113, ADR-0118); the notice follows art. 7 D.Lgs. 70/2003, not the German Impressum (ADR-0090)                 |
| VAT                          | Stripe Tax (`automatic_tax`), one price inclusive of VAT (`tax_behavior: inclusive`), VAT ID collected for the EU reverse charge (ADR-0111)                      |
| Tiers at launch              | Community (self-hosted) + one hosted self-service plan (Pro); dedicated infrastructure on contract (ADR-0111)                                                    |
| Third-party security audit   | Before the launch, not after                                                                                                                                     |
| Legal texts                  | Drafted without a formal review; recorded as an accepted risk in ADR-0090                                                                                        |
| Protected rate limiter       | Single replica at launch; the shared store comes with the multi-replica topology (ADR-0094)                                                                      |
| Availability                 | One replica, measured by an external probe outside the app node (ADR-0094)                                                                                       |
| Ingress                      | Closed by default; the operator writes the decision down at apply time (ADR-0094)                                                                                |
| Plan granted on checkout     | Derived from the Stripe price id, never from the session metadata (ADR-0093)                                                                                     |
| Release                      | The published artifact is installed and run before and after the publish (ADR-0091)                                                                              |
| Version                      | v1.7.0 is the released tag; v1.8.0 + mobile Phase A are implemented in the tree but untagged; the community tag needs a green gate (ADR-0127); the Cloud launch waits on operator prerequisites and twenty design partners |

## Recommended sequence

The sequence is unchanged; what moved is how much of it is now done by
code instead of by hand. The full checklist, with the evidence to record,
is in [launch-checklist.md](launch-checklist.md), and the mechanical half of
it is `npm run launch:check`.

0. **Prove the launch bar before the infrastructure** — `npm run launch:rehearse`
   (ADR-0100). It builds the production-parity Cloud topology, runs
   `launch:check --cloud` against it with a complete fixture environment,
   writes the evidence and tears the stack down. It needs Docker, not a
   Hetzner account. A green rehearsal narrows the first staging run to the
   infrastructure's unknowns. **The browser smokes stay in the acceptance
   suite**; the rehearsal judges the gate.
1. **Prove the Cloud topology runs** — `npm run acceptance:cloud`
   (ADR-0095). The suite builds the working tree's images, starts
   PostgreSQL with the production init script, applies the migrations as
   the owner role, runs the api/worker/scheduler against the
   non-superuser app role, and asserts tenant isolation at the API and at
   the database level, the Stripe webhook, the plan and usage surface, the
   GDPR export and erasure, the metrics token and the scheduler → queue →
   worker path. **It found five defects that would have reached the first
   paid deployment** (the CLI was dead in PostgreSQL mode, the worker and
   the scheduler images could not boot, the first API key could not be
   minted, the manual run of a scheduled job did not work, and the CLI
   never released its connections). The scope and the boundaries are in
   [cloud-acceptance.md](cloud-acceptance.md).
2. **Legal + VAT** — longest lead time, blocks revenue, can proceed in
   parallel with everything else. **Done in code** (ADR-0090): the legal
   notice, the terms of service and the privacy notice are server-owned
   data, published and linked from every public page, guarded by
   `npm run check:legal-placeholders`; Stripe Tax collects the address and
   the VAT ID, and the paid terms state the 14-day withdrawal right with
   pro-rata charging under art. 57(3), without an art. 59(1)(o) waiver.
   **Left for a human**: the operator identity (`LEGAL_*`, assumed to be an
   Italian registered sole trader with `ordinary` VAT, ADR-0118), the fiscal position (accountant's
   sign-off on OSS and reverse charge), the review of the texts, and the
   three Stripe verification scenarios.
3. **Provision the infrastructure for real** — the step-by-step runbook is
   [first-apply.md](../deployment/first-apply.md): `terraform apply` with
   the remote state, DNS, TLS, a real Alertmanager webhook, the external
   probe, and an actual restore drill against real B2 with `--pg-restore`.
   This is the work that has never been done and is the largest technical
   unknown. **Partly done in code** (ADR-0094): the fail-closed ingress,
   the remote state and the real rehearsal are implemented; **the
   execution is still undone.** The deploy pipeline has a `staging` target
   (an explicit dispatch) and a `production` target (a release tag, with an
   approval), each with its own secrets.
4. **Security audit** — external, scoped to the multi-tenant surface (RLS,
   `runWithTenant`, pooled PostgreSQL), the OIDC session and CSRF, the public
   namespace (`/public/*`, `AnonScoringService`, trademark budget), and the
   Stripe webhook. The scope, the rules of engagement and the evidence pack
   are [audit-scope.md](../security/audit-scope.md); the first-party review
   of those four areas is in [audit-2026-08.md](../security/audit-2026-08.md),
   and the metadata-trust finding it recorded is closed (ADR-0093).
   **Unchanged: still undone.**
5. **Remediate, then release the tiers.** The tiers stay behind the existing
   fail-closed billing gate until the operator has a fiscal position and the
   gate passes.

The community edition does not wait for steps 2–5: it has no multi-tenant
boundary and no payment surface, and it is the first soft launch
([soft-launch-community.md](soft-launch-community.md)).

## What changed in v1.4.0

| Was                                                                                                                  | Now                                                                                                                                                                                                            |
| -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `launch:check` demanded a Cloud operator identity from a self-hosted community deployment, which has none to publish | two profiles (`--community`, `--cloud`), auto-detected with the server's own rule, and `--paid` for the Cloud contracts (ADR-0100)                                                                             |
| the gate printed a verdict and forgot it                                                                             | `--evidence` writes JSON and Markdown on pass and on fail; a release can attach what approved it                                                                                                               |
| the gate judged the environment and a few endpoints                                                                  | it also checks the canonical origin (configured and rendered), TLS, HSTS/CSP, HTTP→HTTPS, HTML/JSON parity, robots → sitemap, public input validation, the data-rights endpoints and the live trademark canary |
| the Cloud topology could only be judged after the infrastructure existed                                             | `npm run launch:rehearse` builds the production-parity stack, runs the gate against it and writes the evidence, with no credentials                                                                            |
| the audit was a paragraph in the checklist                                                                           | `docs/security/audit-scope.md` is a statement of work, and `docs/security/evidence-index.md` maps every claim to its artifact                                                                                  |
| the first apply was a list of commands in the checklist                                                              | `docs/deployment/first-apply.md` is the step-by-step runbook, from the accounts to the promotion                                                                                                               |
| the community edition had no launch runbook                                                                          | `docs/releases/soft-launch-community.md`, with the preconditions, the announcement and the support posture                                                                                                     |

## What changed in v1.3.4

| Was                                                                                                                                                                                                    | Now                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| The README's first command answered **404** on all four release URLs: the installers and the alias tarball were merged after the `v1.3.3` tag and no release carried them                              | A release attaches the alias tarball, both checksums and both installers, and the workflow asserts it                                          |
| `install.sh` / `install.ps1` ran `npm install --prefix` without `-g`: the command landed in `<prefix>/node_modules/.bin` while the script looked in `<prefix>/bin`, printed "not on PATH" and exited 0 | `npm install -g`: the command is where the script and the README say it is; a corrupted checksum is refused                                    |
| The installers had no test at all                                                                                                                                                                      | `npm run test:installers` runs the real installer against a local release channel, on Linux and Windows, and asserts a working `dominus score` |
| `check:published-install` pointed the CLI at port `0`, measured its time budget between two adjacent statements, and 404'd on a release tag URL                                                        | The fixture starts first, the budget measures the command, a tag URL resolves to the alias, and the verdict must be `clear`                    |
| The release workflow verified only npm — the channel that had never been published — and never the GitHub Release                                                                                      | `verify-github-release` installs the public alias tarball and runs the first command, even when npm fails                                      |
| ADR-0098 said the canary "fails the release workflow"; no workflow ran it                                                                                                                              | `trademark-canary` blocks the `release` job, and a daily schedule opens an issue on drift (ADR-0099)                                           |
| The README said `dominus-oss` "is also published to npm", which was false                                                                                                                              | The README names the GitHub Release as primary and npm as best-effort until the trusted publisher exists                                       |

## What changed in v1.3.2

| Was                                                                                                                                                    | Now                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| The first command a stranger runs built the whole application: 12.4 s, a SQLite database next to the user, a job worker, 14.8 KB of JSON log on stdout | The decision profile: engine and trademark gate only, ~2.5 s, nothing written to the disk, the decision alone on stdout (ADR-0097)               |
| A trademark source that answered `405` was read as "this mark does not exist", and the gate cleared the domain on it                                   | The sources fail closed: an unanswerable source is an error, the verdict is unverified, and an unverified domain is never recommended (ADR-0097) |
| The repository announced `1.3.1` with no tag, no image and no package, and every gate was green                                                        | `npm run release:doctor` compares the announced version with the tags, the tree and (with `--remote`) the registries                             |
| The documented quickstart output was not the output the command produced                                                                               | `npm run check:quickstart` runs the advertised command and compares the documented output with the real one                                      |
| The npm registry was the only channel, and the trusted publisher had failed twice                                                                      | The verified tarball and its checksum are attached to the GitHub Release                                                                         |

## What changed in v1.3.1

| Was                                                                             | Now                                                                                                                                    |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| The Cloud topology had never run as a system                                    | `npm run acceptance:cloud` (ADR-0095) — the production data topology, with the assertions that only it can produce                     |
| The CLI died in PostgreSQL mode: every command, including `dominus keys create` | The SQLite-only commands refuse at invocation; the rest of the CLI works in the Cloud                                                  |
| The worker and the scheduler images could not boot (`PORT=0`)                   | Both boot; the docker smoke asserts that they are running, not merely present                                                          |
| The first API key of a Cloud deployment could not be minted                     | `dominus keys create` reads the row back for the tenant it wrote it for                                                                |
| `dominus scheduler run <job>` answered "Unknown job"                            | The job catalogue is registered without arming the cron timers                                                                         |
| A tag pushed to `master` deployed to the only host, with no approval            | Two targets: `staging` (an explicit dispatch) and `production` (a tag, with an environment approval)                                   |
| The repository could announce a version the deployment did not run              | `npm run check:release-consistency` compares the README, the Terraform example, the docker smoke and the CHANGELOG with `package.json` |

## What changed in v1.3.0

| Was                                                                                               | Now                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Legal pages were React components with a German Impressum and a placeholder email                 | Server-owned structured data, published for the right jurisdiction, linked from every public page, guarded by the gate                                       |
| No VAT ID could be collected, no address was required, the consumer withdrawal terms were missing | Stripe Tax collects the address and VAT ID; the paid terms state the 14-day right and pro-rata charge (art. 57(3)), with no art. 59(1)(o) waiver at checkout |
| No way to export or erase a tenant's data                                                         | `GET /api/v1/tenant/export`, `DELETE /api/v1/tenant` and the `dominus tenant` commands                                                                       |
| The launch state was a document                                                                   | `npm run launch:check` answers with exit 0 or exit 1                                                                                                         |
| The E2E suite was not in the local gate, and master was red                                       | The smoke gate is in `npm run gate`; master is green                                                                                                         |
| The plan granted on checkout was read from the session metadata                                   | It is derived from the Stripe price id, and an unknown price id grants nothing (ADR-0093)                                                                    |
| The release workflow could not be rehearsed from a branch                                         | The version is resolved explicitly and the dry run works; the published artifact is installed and run (ADR-0091)                                             |
| The restore drill checked the layout of a base backup                                             | `--pg-restore` restores, replays the WAL, waits for the recovery and compares row counts (ADR-0094)                                                          |
| The availability figure had no instrument                                                         | An external probe outside the app node, with a dead-man's switch (ADR-0094)                                                                                  |
| SSH ingress was open to the internet by default                                                   | The apply is refused until the operator writes the decision down (ADR-0094)                                                                                  |
| The community first run waited 30 s for a resolver that is usually not there                      | Five seconds in the community edition, thirty in the cloud (ADR-0092)                                                                                        |

## What this document does not cover

- Product roadmap items (M3/M4/M5 of ADR-0083, real-time collaboration,
  mobile app). Those are in [ROADMAP.md](../../ROADMAP.md).
- The migration policy for schema changes, in
  [migration-policy.md](migration-policy.md).
