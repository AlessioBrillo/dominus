# ADR-0122: Cadence, not features — what Pro adds, and what a downgrade keeps

## Metadata

| Field          | Value                                        |
| -------------- | -------------------------------------------- |
| **Status**     | Accepted                                     |
| **Date**       | 2026-12-10                                   |
| **Authors**    | Alessio Brillo                               |
| **Deciders**   | Alessio Brillo                               |
| **Amends**     | ADR-0121 (consequence on over-limit tenants) |
| **Relates to** | ADR-0026, ADR-0120, ADR-0121                 |
| **Project**    | DOMINUS                                      |

## Context

A third pre-launch audit found that the hosted plans differed only in
capacity, and that capacity did not survive a cancellation:

1. Free and Pro had the same features, the same digest and the same rescore.
   Nothing but the number of domains justified €29.
2. The scheduled jobs (renewal alerts, rescore, digest) ignored the plan. A
   tenant could buy Pro, import 500 domains, cancel, and keep the monitoring
   of all 500 on the free plan. ADR-0121 said such a tenant "keeps what it has
   and cannot add", which in practice meant it kept everything.

The community edition must keep every decision feature (ADR-0026): the
difference cannot be a feature behind a paywall.

## Decision

1. **Cadence, not features.** Every plan has the same features. The paid plans
   run them more often, because more often costs the operator more compute and
   more calls to the free public sources:

   | Job                    | Hosted free          | Pro (and custom Team/Enterprise) |
   | ---------------------- | -------------------- | -------------------------------- |
   | Renewal alerts         | daily                | daily                            |
   | Renewal digest (email) | monthly              | weekly                           |
   | Portfolio rescore      | monthly (first week) | daily                            |

   The base jobs keep their crons (`SCHEDULER_RENEWAL_DIGEST_CRON`,
   `SCHEDULER_RESCORE_CRON`); two Cloud-only jobs serve the paid plans
   (`SCHEDULER_PRO_DIGEST_CRON`, `SCHEDULER_PRO_RESCORE_CRON`). A tenant runs in
   exactly one of the two, so nothing is sent twice. Where plans are not
   enforced (the community edition) every job runs at its configured cadence.
   Renewal alerts are daily for everyone: they protect the customer's money.

2. **What a downgrade keeps.** Every row stays readable, editable and
   exportable. The scheduled jobs watch only the plan allowance: the domains
   that renew first, up to the limit (`PortfolioRepository.findMonitored`).
   The portfolio and the renewal review say how many domains are not
   monitored; the cancellation screen says so before the user confirms.
3. **Imports fill the allowance by urgency.** When an import exceeds the
   allowance, the domains kept are the ones that renew first, not the first
   rows of the file.

## Consequences

- Pro is sold as "the whole portfolio, watched every day"; the landing, the
  billing page and the published-limits test state the cadence.
- A cancellation now has a visible effect after the paid period, which is the
  effect the price implies.
- A free tenant's portfolio is rescored about once a month: verdicts move more
  slowly, and the renewal alerts are unaffected.
- The operator can tune every cadence through the cron variables; the
  first-week rule for the free rescore holds for any weekly cron.

---

_This ADR was created following the MADR 4.0.0 standard._
