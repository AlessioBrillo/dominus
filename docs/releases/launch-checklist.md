# Launch checklist — DOMINUS Cloud and Community

Two halves: the **mechanical gate** (`npm run launch:check`) and the
**human steps** that no script can do. The gate exists because a checklist
in a document is only as good as the reader's memory; the gate answers with
exit 0 or exit 1, and it can run in CI against a deployment.

The gate has two profiles, because the two editions make different
promises (ADR-0100). The profile is auto-detected from the environment with
the same rule the server uses (`DATABASE_URL` or a non-`env` auth
provider), and can always be forced.

```bash
# the community edition: the AGPL and the self-hosted data flow,
# no operator identity and no billing surface (12 checks)
npm run launch:check -- --community

# the Cloud edition, environment and repository only (13 checks)
npm run launch:check -- --cloud

# a live deployment, with the paid-launch preconditions
npm run launch:check -- --cloud --url https://dominus.example --paid

# write the evidence the release attaches
npm run launch:check -- --cloud --url https://staging.example \
  --evidence .acceptance/staging
```

Run it where the environment is defined — on the app node, or on a
workstation with the deployment's environment loaded (`node --env-file`) —
because the checks that matter (the identity, the metrics token, the backup
configuration) read the environment, not the repository. The `--url` probes
then add what only a live deployment can show: TLS, HSTS/CSP, the canonical
origin, the published documents, the legal footer, the HTML/JSON parity,
the sitemap, the trademark canary and the data-rights endpoints.

The **community soft launch** is a separate, earlier step: it needs the
community profile, a verified GitHub Release and no Cloud contracts. The
runbook is [soft-launch-community.md](soft-launch-community.md). The Cloud
steps below apply to the paid launch.

## What the gate checks

| Check                          | Fails when                                                                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| profile (cloud)                | the environment says Cloud but the gate was forced to community, or vice versa (the check names the mode it judged)                              |
| legal identity (cloud)         | any `LEGAL_*` field is missing or still a placeholder; the community profile reports this as informational                                       |
| metrics access control (cloud) | `METRICS_TOKEN` is unset (the server refuses to boot without it in cloud mode); a community deployment may leave it open                         |
| proxy depth (`--paid`)         | `TRUST_PROXY_DEPTH` is unset behind a proxy                                                                                                      |
| backups                        | `BACKUP_DIR` is unset or `BACKUP_RETENTION_DAYS` is zero; a warning in community, a failure in Cloud, `--paid` raises it further                 |
| billing configuration (cloud)  | Stripe is configured but a published plan has no price id, or the webhook secret is missing; `--paid` fails when Stripe is not configured at all |
| billing webhooks (cloud)       | `STRIPE_WEBHOOK_SECRET` is missing                                                                                                               |
| security audit                 | `--paid` and no third-party review is on file                                                                                                    |
| external monitoring            | `--paid` and `EXTERNAL_PROBE_URL` is unset (the app node's own monitor cannot report the app node's outage)                                      |
| job notifications              | `NOTIFIER_WEBHOOK_URL` is unset (warning; `--paid` fails)                                                                                        |
| alerting                       | the Alertmanager webhook is still the placeholder (warning; `--paid` fails)                                                                      |
| legal text                     | the published documents are more than a year old (warning)                                                                                       |
| canonical origin               | `PUBLIC_APP_URL` is unset or disagrees with `--url` on a public deployment                                                                       |
| TLS certificate (live, HTTPS)  | the certificate is expired, expires within 14 days (warning), or negotiates below TLS 1.2                                                        |
| HTTP → HTTPS (live, HTTPS)     | the HTTP origin does not redirect to HTTPS                                                                                                       |
| HTTPS security headers         | HSTS or CSP is missing                                                                                                                           |
| health (live)                  | `/api/health` does not answer 200 with `status: ok`                                                                                              |
| legal documents (live)         | `GET /public/legal` does not answer 200 with exactly `legal-notice`, `privacy`, `terms`, in the mode the gate is judging                         |
| legal footer (live)            | a public page does not carry `data-legal-footer`                                                                                                 |
| canonical origin (rendered)    | the page's canonical link does not point at the deployment                                                                                       |
| public HTML and JSON agree     | the HTML does not carry the expected value the JSON reports                                                                                      |
| sitemap and robots             | `robots.txt` does not point at the sitemap, or the sitemap does not use the deployment origin                                                    |
| public surface headers         | `nosniff`, CSP or a rate-limit header is missing                                                                                                 |
| public input validation        | an invalid domain is not refused with `INVALID_DOMAIN`                                                                                           |
| data rights (live)             | the export or erasure endpoint does not exist, or answers without authentication                                                                 |
| trademark canary (live)        | `nike.com` is not blocked, `vintagecoffee.com` is not clear, or either is unverified                                                             |

`--json` prints the same result as a single JSON object; `--evidence`
writes `<dir>/launch-evidence-<version>-<commit>.{json,md}` even when the
gate fails. `--skip-trademark` exists for debugging only: the evidence
records that the canary was skipped, and a paid launch must not use it.

The warnings are not blockers, but they are not done either: they are the
work a human still has to do, named so it is not forgotten.

## The human steps, in order

### 0. The trademark sources answer

The trademark gate is the one feature the product cannot be without
(Principle 6), and it depends on free public endpoints that are not ours.
The upstream endpoint moved once and the failure was read as "this mark does
not exist" until v1.3.2 (ADR-0097); the provider was migrated in v1.3.3
(ADR-0098) and the gate answers again.

| Source                                      | State on 2026-10-28                                                                               |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| USPTO (`prod-stage-v1-0-0` search endpoint) | answers; `nike` is blocked, `vintagecoffee` is clear                                              |
| EUIPO                                       | optional second source; unverified until `EUIPO_CLIENT_ID` / `EUIPO_CLIENT_SECRET` are configured |

The failure mode is still fail-closed: if every source is unanswerable the
gate reports **unverified**, and an unverified domain is **never**
recommended. The CLI prints `Recommended: NO (TM unverified)` instead of a
`YES` it cannot justify.

Since v1.3.4 the canary is a gate, not a document (ADR-0099):

- the `release` workflow runs `npm run check:trademarks` **before** it
  publishes, so a drifted endpoint blocks the tag;
- `.github/workflows/trademark-canary.yml` runs it daily, opens an issue
  when it is red and closes it on the next green run;
- EUIPO credentials remain the way to add an independent second source, and
  are optional.

Verify it before the launch, with the gate and not with a document:

```bash
npm run check:trademarks       # live: nike -> blocked, vintagecoffee -> clear
dominus score nike.com         # the verdict must be "clear" or "blocked", never "unverified"
```

### 1. The fiscal position

Selling subscriptions needs a tax position. This is an accountant's task and
it is the only step that cannot be automated or deferred:

- open a partita IVA (ditta individuale) or a company, and choose the tax
  regime (forfettario, ordinary);
- register for the **OSS** if B2C sales outside Italy will exceed €10,000 a
  year;
- agree the invoice series and the wording of the reverse-charge mention;
- have the data processing agreement (GDPR art. 28,
  [the template](../legal/data-processing-agreement.md)) reviewed with the
  accountant and the lawyer;
- have the legal texts reviewed. They were drafted without a formal review
  (ADR-0090) and that decision is recorded, not forgotten.

Until this is done the paid tiers stay switched off: the checkout fails
closed with `BILLING_NOT_CONFIGURED` until Stripe is configured, and Stripe
is not configured until there is something to invoice.

### 2. The operator identity

Set the `LEGAL_*` variables in the deployment
([the list](../legal/legal-surface.md)) and re-run the gate. The published
notice changes with the configuration; there is no rebuild.

### 3. Stripe

The dashboard settings only the operator can make are listed in
[billing-tax-verification.md](billing-tax-verification.md): tax
registrations, price tax behaviour (exclusive), the account's
terms-of-service URL (it must be the `/terms` page of the deployment), and
the invoice VAT ID.

Then run the three scenarios (IT B2C, IT B2B, DE B2B) in test mode, record
the evidence in the table of that document, and repeat them live.

### 4. The infrastructure

**First, rehearse without credentials.** The application topology can be
proven before an account exists:

```bash
npm run launch:rehearse              # build the Cloud stack, gate it, tear down
npm run launch:rehearse -- --keep    # leave it up for inspection
```

It builds the production-parity stack with the acceptance suite, runs the
launch gate against it with a complete fixture environment, writes the
evidence, and names what it does not prove (Hetzner, TLS, B2, the real
PITR target, Stripe Tax, the OIDC provider, the audit). The evidence is
described in [evidence-index.md](../security/evidence-index.md).

**Then provision staging.** This work has never been done, and it is the
largest technical unknown. The step-by-step runbook, from an empty Hetzner
project to a gate-green staging deployment, is
[first-apply.md](../deployment/first-apply.md). The short version:

```bash
cd deploy/terraform
cp terraform.tfvars.example terraform.tfvars
cp backend.hcl.example backend.hcl   # the remote state: a secret store
terraform init -backend-config=backend.hcl
terraform plan && terraform apply       # needs HCLOUD_TOKEN
```

- **The state is a secret store.** It holds the three database passwords,
  the B2 application key and the whole `app_env` map. It must not live on
  the machine that created it: the backend configuration points it at
  Backblaze B2 (S3-compatible), and `backend.hcl` is gitignored like
  `terraform.tfvars`. The rotation runbook is in
  [operations/secrets.md](../operations/secrets.md).
- **SSH ingress is closed by default.** `ssh_allowed_cidrs` defaults to
  empty and the apply is refused until the operator either lists their own
  CIDRs or sets the explicit `allow_public_ssh = true`. The deploy pipeline
  reaches the app node from GitHub runners with dynamic egress addresses,
  so the opt-in is the realistic choice today — the point is that it is
  written down instead of inherited.
- point the domain at the load balancer and confirm the TLS certificate;
- confirm `/api/v1/health` answers from outside;
- put a real webhook in `deploy/prometheus/alertmanager.yml` (or let the
  Terraform module substitute it) and receive a test alert;
- **configure the external availability probe**
  ([operations/external-monitoring.md](../operations/external-monitoring.md)):
  Prometheus runs on the app node, so it cannot report the app node's own
  outage. The probe, the dead-man's switch and the `EXTERNAL_PROBE_URL`
  variable are specified in
  [`deploy/monitoring/uptime-probe.yml`](../../deploy/monitoring/uptime-probe.yml);
- run a **restore drill against the real backup target**
  (`scripts/restore-drill.mjs`), not against a local copy: the PITR path
  has never been executed against a real environment. The static
  `--pg-base` inspection proves the layout of a base backup and nothing
  else; the rehearsal is `--pg-restore`, which restores, replays the WAL,
  waits for the recovery to finish and compares row counts
  ([operations/rto-rpo.md](../operations/rto-rpo.md));
- roll a release through `deploy.yml` (migrate-before-roll, ADR-0061) and
  rehearse the rollback.

### 5. The Cloud acceptance suite

The Cloud topology has to run before it is deployed. The suite builds the
working tree's images, starts PostgreSQL with the production init script,
applies the migrations as the owner role, runs the api, the worker and
the scheduler against the non-superuser app role, and asserts the things
that only exist in the Cloud: tenant isolation at the API level and at
the database level, the Stripe webhook, the plan and usage surface, the
GDPR export and erasure, the metrics token, the scheduler → queue → worker
path, and the SPA against the same data.

```bash
npm run acceptance:cloud
```

It is a command, not a document: exit 0 means the assertions passed. The
scope and the boundaries are in
[cloud-acceptance.md](cloud-acceptance.md) — the boundaries are the work
list of the staging phase, not a disclaimer. It also asserts the **customer
journey** (register → use → subscribe → erase), which is the part a
paying tenant walks and the part no internal test can judge.

```bash
npm run acceptance:cloud   # the suite
npm run gate:cloud         # the suite + the launch rehearsal
```

It is part of the Cloud release path (`npm run gate:release`). It is not
part of the Woodpecker merge gate: the pipeline steps run in containers
without the Docker CLI, and the GitHub mirror that has the job is
not the gate. Until a Woodpecker agent with the Docker socket exists,
this is a command the operator runs before a Cloud release — and the
launch-readiness document says exactly that.

### 6. The third-party security audit

The decision on record is that the audit happens **before** the paid launch,
not after. The scope, the rules of engagement, the deliverables and the
evidence pack are in [audit-scope.md](../security/audit-scope.md): it is
written to be sent to the auditor as the statement of work. The scope is
the multi-tenant surface (RLS, `runWithTenant`, pooled PostgreSQL), the
OIDC session and CSRF, the public namespace, and the Stripe webhook. The
first-party review of the same surface is in
[audit-2026-08.md](../security/audit-2026-08.md): it is the starting point
for the auditor, not a substitute for it.

Put the report in `docs/security/` with a name that contains "external" or
"third-party": that is what the gate looks for.

### 7. The public distribution channel

The **GitHub Release is the sole distribution channel** (ADR-0102). It does
not depend on a registry account setting, and it is the channel the
local-first release engine (`scripts/release-cut.mjs`, ADR-0101) verifies
end-to-end:

- `install.sh` and `install.ps1`, attached to the release, download the
  alias tarball `dominus-oss.tgz`, verify its sha256 and install the
  command into a user-owned prefix;
- `dominus-oss.tgz` and `dominus-oss.tgz.sha256` are attached for a manual
  install (`npm install -g ./dominus-oss.tgz`);
- `release-cut --publish` asserts the assets are there, installs the
  published alias tarball and runs the first command, so a distribution
  failure cannot skip the verification of the channel users actually download.

**npm is not used.** `dominus-oss` is not published to the npm registry.
The GitHub Release tarball and its checksum are the artifact, and the
installers are the install path. This avoids a second, unverified channel
and a registry account that cannot be automated.

The publish is re-runnable. `release-cut --publish` (from master) rebuilds
the same commit, updates the existing GitHub Release, and verifies the
public channel end-to-end even when the tag push succeeds but a downstream
step fails.

The publish is verified on both sides of the tag (ADR-0091, ADR-0099):

- **before the tag**, by `npm run release:verify -- --pack` in the local
  gate: the tarball is installed in a throwaway directory and run, so an
  artifact that does not boot never reaches a tag;
- **before the tag**, by `npm run test:installers` in the local gate and in
  the `Installers` CI matrix: the real `install.sh` / `install.ps1` runs
  against a local HTTP server that serves the real tarball and checksum, on
  Linux and Windows, and must install a command that answers. A corrupted
  checksum must be refused;
- **after the publish**, by `release-cut --publish`: the assets are
  asserted, the alias tarball is installed from the public URL, and the
  first command is run. This is the channel a stranger uses, and it is
  verified end-to-end.

The rehearsal of the publish itself is `gh workflow run release.yml -f
dry_run=true`, which exercises the OIDC exchange for real without
publishing.

### 8. The launch

- the announcement (Product Hunt, Hacker News, the domain investor
  communities) with the launch checklist as the source of truth;
- a support channel that a human answers (the SLA promises a response time
  only to Enterprise, by contract). The response times in `SUPPORT.md` are
  a commitment to a person, not to a queue: before a tier promises four
  business hours, somebody has to be able to answer within four business
  hours. GitHub Discussions is enabled for the community edition, and the
  support address is the operator's published contact address;
- the status page and the incident runbook
  ([incident-response.md](../operations/incident-response.md));
- the monitoring: Prometheus, Alertmanager, Grafana, and the restore drill
  on the calendar.

## The evidence

| Step                      | Evidence                                                    | Where                                                                   |
| ------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------- |
| trademark sources         | the verdict of `dominus score <domain>` is not "unverified" | the operations log                                                      |
| fiscal position           | the tax registration and the accountant's advice            | private; the conclusion in the ADR                                      |
| operator identity         | the gate passing                                            | `launch-evidence-*.json` / `.md`                                        |
| the application rehearsal | the gate green on the production-parity stack               | `.acceptance/launch/rehearsal-*.md`                                     |
| Stripe                    | the three scenarios                                         | the table in [billing-tax-verification.md](billing-tax-verification.md) |
| Cloud behaviour           | the acceptance report                                       | `.acceptance/report.json`                                               |
| infrastructure            | the applied plan, the TLS certificate, the health check     | the deployment + the gate evidence                                      |
| restore drill             | the drill output and the measured RTO/RPO                   | the operations log                                                      |
| audit                     | the report                                                  | `docs/security/`                                                        |
| distribution              | the GitHub Release assets + installer verification          | the release page                                                        |

The full map — claim, command, artifact, location, visibility — is
[evidence-index.md](../security/evidence-index.md). A row without an
artifact is open, not done.

## If something goes wrong

The rollback is the same path as the rollout, in reverse: the previous
image is deployed and the schema is left at the previous migration, because
migrations are additive and backward compatible by policy
([migration-policy.md](migration-policy.md)). The data is restored from the
backup if it is needed, and the restore drill is what makes that
plausible.
