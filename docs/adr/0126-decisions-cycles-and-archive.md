# ADR-0126: The person decides, the engine advises, a closed domain is archived

## Metadata

| Field          | Value                                                      |
| -------------- | ---------------------------------------------------------- |
| **Status**     | Accepted                                                   |
| **Date**       | 2026-12-23                                                 |
| **Authors**    | Alessio Brillo                                             |
| **Deciders**   | Alessio Brillo                                             |
| **Relates to** | ADR-0083, ADR-0119, ADR-0120, ADR-0121, ADR-0122, ADR-0123 |
| **Project**    | DOMINUS                                                    |

## Context

A fifth pre-launch audit looked at the second month of use, the part a
subscription is paid for. Three defects were reproduced:

1. The verdict of the engine and the decision of the person shared one column.
   Every rescore overwrote the decision and its reason. The paid plans rescore
   daily (ADR-0122), so paying customers lost their decisions first.
2. The drop executor acted on that column, so a drop nobody decided could be
   recorded as a realised saving.
3. A dropped domain stayed in the portfolio: it used the allowance, kept
   raising "past due" alerts, and removing it deleted the recorded saving.

## Decision

1. **Two columns, two authors.** `verdict` is the opinion of the engine and is
   recomputed freely. `decision` belongs to the person and no job writes it.
2. **A decision answers one renewal.** It is stored with the renewal date it
   was taken for. It survives a date correction and lapses when the date moves
   forward by more than 180 days, because registrations renew by whole years.
3. **Only a decided drop is executed.** The engine's opinion alone never
   records an outcome.
4. **The latest outcome says whether a domain is held.** `dropped`, `sold` and
   `expired` archive it; `renewed` and `purchased` reopen it. The rule lives in
   `OutcomeRepository.insert`, the one path every caller uses. An archived
   domain is not monitored and does not use the allowance; its history, its
   P&L and its realised saving stay. Reopening it must fit the allowance.

5. **The renewal date moves only on evidence.** A registry date one cycle ahead
   seen _before_ the stored date is a renewal somebody paid for: the clock
   moves. Seen _after_ it, it may be the registry's own extension of an expired
   name (the auto-renew grace period of gTLDs), so the person is asked. "Yes"
   needs a date from the registry or the registrar and never invents one; "no"
   archives the domain, as dropped when the drop had been decided.
6. **An import can be repeated.** Known domains are updated for free, new ones
   use the allowance (renewing first), and a domain the file does not list is
   reported, never removed. A declared default cost never replaces a known one.
7. **An alert is sent once per threshold and renewal date.** One message per
   run covers all domains; a dismissed alert stays dismissed for that renewal; a
   decided domain is silent, except a drop not carried out 7 days before. An
   alert that reached no channel other than the server log is tried again.
8. **No evidence, no opinion.** Without real comparable sales or measured
   demand the engine answers `undecided` ("your call") instead of keep or
   reprice. A drop below the threshold stays, and says it rests on the name
   only. The owner gets the renewal as a share of the price they would ask,
   which the engine never proposes.
9. **A group decision is one decision.** Up to 500 domains are decided in one
   statement, all or nothing. One reason covers the group and is required when
   any verdict in it is overruled. A drop becomes a saving only when the person
   confirms, for the group, that auto-renew is off.

## Consequences

- `undecided` is a new value of `verdict` for API clients. Without a source of
  comparable sales most domains get it.
- Decisions already overwritten cannot be recovered.
- The migration archives the domains whose latest outcome closed them. On a
  PostgreSQL whose migration role is not a superuser, row-level security hides
  those rows from the migration; they are archived by their next outcome.
- API clients that read `verdict` keep getting the engine's opinion; the
  decision is a new field.

---

_This ADR was created following the MADR 4.0.0 standard._
