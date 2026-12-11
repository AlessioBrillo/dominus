# AGENTS.md

Orientation for AI coding agents. The full project guide is
[CLAUDE.md](CLAUDE.md); this file is the short version every agent should
read first.

## What this is

DOMINUS helps domain owners decide, per name, whether to **keep, drop or
reprice** before the renewal bill, and whether to **buy** a new name. It
never prints a price without comparable sales and never calls a trademark
screen "clear" when a source did not answer.

## Map

| Path                          | What lives there                                                  |
| ----------------------------- | ----------------------------------------------------------------- |
| `src/pipeline/`               | Five-stage candidate pipeline (DNS → RDAP → score → trademark)    |
| `src/scoring/`                | Heuristic engine; `decision-contract.ts` is the evidence rule     |
| `src/portfolio/`              | Renewal clock, verdicts, rescore, calendar feed                   |
| `src/providers/`              | Every external service, behind an interface (ADR-0004)            |
| `src/api/`                    | Express routes; `public-router.ts` serves the anonymous surface   |
| `src/app/composition-root.ts` | Where everything is wired                                         |
| `src/db/migrations/`          | Additive, immutable once tagged (`check:migration-compat`)        |
| `frontend/src/`               | React SPA (pages, components, hooks)                              |
| `e2e/`                        | Playwright; `e2e/cloud/` runs only against the acceptance stack   |
| `docs/adr/`                   | Architecture decisions; the index is checked by `adr:index:check` |

## Rules that are checked

- **Gate:** `npm run gate` must be green before a change is done. On a
  low-memory machine run its steps one by one (the list is
  `scripts.gate` in `package.json`).
- **Trunk:** `master`. Conventional Commits (`commitlint`).
- **Money:** use `hasValueRangeEvidence` / `sanitizeScoreForDecision`
  (backend) and `hasComparableSales` (frontend) before showing any figure.
- **Trademark:** use `isTrademarkClear`; `partial` is never clear.
- **Plans:** limits live in `TEAM_PLAN_LIMITS` (`src/types/team.ts`); the
  published copy is tied to it by `published-limits.test.ts`. Plans differ
  in capacity and cadence, never in features (ADR-0121, ADR-0122).
- **Public claims:** `check:public-claims` rejects known false statements.
- **Docs:** user-visible changes go in `CHANGELOG.md` under `Unreleased`.
