# ADR-0121: The plan contract — one source of limits, a stock for domains, no trial

## Metadata

| Field          | Value                                            |
| -------------- | ------------------------------------------------ |
| **Status**     | Accepted                                         |
| **Date**       | 2026-12-07                                       |
| **Authors**    | Alessio Brillo                                   |
| **Deciders**   | Alessio Brillo                                   |
| **Supersedes** | the plan limits and the trial of ADR-0111        |
| **Relates to** | ADR-0026, ADR-0038, ADR-0053, ADR-0111, ADR-0120 |
| **Project**    | DOMINUS                                          |

## Context

A pre-launch audit found that the plans did not mean what they said:

1. Pro was sold at 500 tracked domains but `plan_limits` enforced 250 (migration 0045).
2. The free-tier change to 50 edited a migration that had already shipped, so
   upgraded databases kept 25 and fresh installs got 50.
3. `domains_tracked` was a monthly counter: a free tenant could add 50 domains
   every month, deleting a domain freed nothing and a downgrade changed nothing.
   The upgrade trigger of ADR-0111 (portfolio size) was not enforced.
4. The landing, the billing page, the database and the claims check disagreed
   on the free limits; a 14-day trial renewed into a paid plan without being
   disclosed on the billing page or in the terms; the annual price was
   advertised and could not be bought; a failed card dropped a paying tenant
   to free after 7 days, before the payment provider stopped retrying.

## Decision

1. **One source.** `TEAM_PLAN_LIMITS` (`src/types/team.ts`) states what each plan
   gives; a new migration (0079) aligns the enforced `plan_limits` rows with it.
   A migration that shipped in a tag is immutable: `check:migration-compat` now
   fails when one changes, and the fix is always a new migration.
2. **Limits.** Hosted free: **15 domains tracked, 50 candidates scored per month**,
   1 seat, 1 machine key. Pro: 500 / 500 per month, 3 seats, 5 machine keys, €29
   per month or €290 per year, VAT included. Free is an evaluation of the
   keep/drop loop on a slice of a real portfolio, not a workspace for it.
3. **`domains_tracked` is a stock.** The meter reads the live number of portfolio
   plus watchlist rows; deleting a domain frees a slot and nothing is recorded
   per month. `candidates_scored` stays a monthly flow.
4. **No trial.** The free tier is the trial. Checkout creates no
   `trial_period_days`; the trial-ending email and handler are removed.
5. **Self-service sells Pro only.** Team and Enterprise need an operator-issued
   custom price; the annual interval is purchasable.
6. **Cancellation is visible.** `cancel_at_period_end` is stored, the billing page
   shows the end date, asks for confirmation and offers to resume.
7. **Dunning grace is 21 days** (Stripe's default retry window), not 7. Every
   failed retry repeats the reminder with the date the workspace falls back to
   the free plan.

## Consequences

- Fresh and upgraded databases converge on the same limits.
- A user with more than 15 domains hits a clear upgrade message (HTTP 429
  `USAGE_LIMIT_EXCEEDED`, rendered with the plan's limit and a Billing link).
- Concurrent adds can overshoot the stock by the number of in-flight requests;
  the repository guard of the old counter is gone. Acceptable at this scale.
- A tenant already above 15 domains on free keeps what it has and cannot add.
- Community edition is unaffected: enforcement is off by default.

---

_This ADR was created following the MADR 4.0.0 standard._
