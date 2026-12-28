# Portfolio: keep, drop or reprice

A domain that does not sell is a recurring liability. Every portfolio domain
answers one question: **keep, drop or reprice**.

## The renewal clock

Each entry stores `acquiredAt`, `renewalDate`, `acquisitionCost`, `renewalCost`,
its current score and a verdict. The **Portfolio** page shows them with the days
left; **Dashboard** shows active renewal alerts.

```bash
dominus portfolio list             # domains with renewal status
dominus portfolio update-costs <domain> --renewal-cost 12.5
```

Import your registrar's export again whenever you like (Portfolio → Import
domains, or `dominus portfolio import <file> --apply`): dates and prices are
updated, decisions stay, nothing is removed. The weekly registry check moves the
date of a domain you renewed; if the date has already passed, the **Renewal
review** asks whether you renewed it.

## Verdicts

```bash
dominus portfolio rescore          # rescore every domain with current signals
dominus portfolio verdicts         # refresh keep / drop / reprice
```

The verdict follows two knobs (see `.env.example`):

- `DROP_SCORE_THRESHOLD` — below this score a domain is a drop candidate.
- `DROP_RENEWAL_HORIZON_DAYS` — how far ahead a renewal counts as "coming up".

**Your call** (`undecided` in the API and the CLI) means there are neither real
comparable sales nor measured demand for the name. Enter the price you would ask
in the Renewal review to see what share of it the renewal costs. Supplying
`COMPS_DATA_PATH` or `KEYWORD_DATA_PATH` gives the engine something to judge.

The scheduler rescores the portfolio weekly (`SCHEDULER_RESCORE_CRON`, Mondays
09:00 by default), checks renewals daily (`SCHEDULER_RENEWAL_CHECK_CRON`) and
verifies renewal dates with RDAP/WHOIS weekly
(`SCHEDULER_PORTFOLIO_HEALTHCHECK_CRON`); run the commands above to do it on
demand.

The verdict is the engine's opinion. What you choose on the Portfolio or the
Renewal review page is **your decision**: it is stored separately, no rescore
changes it, and it holds until the domain enters its next renewal cycle.

On the **Renewal review** choose how far ahead to look (30 to 365 days), select
several domains and decide for all of them with one reason. **Undo** puts a
domain back among those to decide. Drops stay listed until you confirm that
auto-renew is off at the registrar: only then the saving is recorded.

## Renewal alerts

```bash
dominus portfolio alerts list --unacknowledged
dominus portfolio alerts acknowledge --id 12     # or --domain example.com / --all
dominus portfolio alerts run                     # check now
```

Alerts reach the console and, if configured, desktop, webhook, Telegram or
**email** (`SMTP_URL` + `NOTIFIER_EMAIL_TO`). On the Dashboard you can dismiss
one alert or all of them.

## Close the loop: outcomes and weights

Record what actually happened so the engine can learn from it:

```bash
dominus outcome record ...        # sold, expired, dropped, ...
dominus outcome stats
```

A domain recorded as dropped, sold or expired moves to the **archive**: no more
alerts, no slot used, history and realised saving kept. A `renewed` outcome (or
**Reactivate** in the archive) puts it back under monitoring.

Then open **Backtest**: it compares predictions with outcomes and suggests
weight changes. Review them before applying. The score engine stays
conservative by design; a weight change must be justified by real sales.

## What the API and CLI cover beyond the UI

These are available from the API/CLI only: acquisition funnel (`/funnel`),
reports (`/report`, `/report/tld`, `/report/risk`, `/report/roi`), usage limits
(`/usage/limits`), manual scheduler runs (`/scheduler/run/:job`) and worker
status (`/system/worker`). See the OpenAPI document at `/api/v1/docs`.
