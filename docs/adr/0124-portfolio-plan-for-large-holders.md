# ADR-0124: Portfolio — a second self-service plan for large holders

## Metadata

| Field          | Value                                         |
| -------------- | --------------------------------------------- |
| **Status**     | Accepted                                      |
| **Date**       | 2026-12-23                                    |
| **Authors**    | Alessio Brillo                                |
| **Deciders**   | Alessio Brillo                                |
| **Amends**     | ADR-0111 and ADR-0121 (one self-service plan) |
| **Relates to** | ADR-0026, ADR-0103, ADR-0122                  |
| **Project**    | DOMINUS                                       |

## Context

Pro stops at 500 domains and nothing above it could be bought. The renewal
bill, and so the money a keep/drop decision saves, grows with the portfolio:
an investor with 1,000 to 5,000 names has the most to gain and was turned away.
A `team` plan already existed in the code, with price ids and limits, sold only
by agreement.

## Decision

1. **Sell `team` self-service under the name Portfolio**, at €79 per month or
   €790 per year, total payable. The internal identifier stays `team`: renaming
   it would rewrite subscription rows for no customer benefit.
2. **Capacity only.** 2,500 domains, 2,500 candidates per month, 5 people, 10
   machine keys, 50,000 API writes per month. The cadence is the one of Pro
   (ADR-0122) and no feature is reserved to it (ADR-0026).
3. **Pro ↔ Portfolio changes the existing subscription** (ADR-0103); the plan is
   granted from the price id. Moving down follows ADR-0122: every row stays and
   the 500 domains that renew first are monitored.
4. **Offered only when its two prices exist.** `GET /billing` lists a plan as
   available when both price ids are configured; `launch:check` requires them.
5. Enterprise, and anything above 2,500 domains, stays by agreement.

## Consequences

- The operator must create two Stripe prices before the paid launch.
- The price is a hypothesis, like the one of Pro: the design-partner interviews
  (ADR-0120) decide whether it stays.
- `team` limits set by agreement change: 1,000 to 2,500 domains, 10 to 5 people,
  20 to 10 machine keys. No customer is on that plan.

---

_This ADR was created following the MADR 4.0.0 standard._
