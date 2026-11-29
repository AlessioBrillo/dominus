# ADR-0119: First Receipts — evidence-backed range, truthful provenance, fail-closed DNS

## Metadata

| Field          | Value                                            |
| -------------- | ------------------------------------------------ |
| **Status**     | Accepted                                         |
| **Date**       | 2026-11-29                                       |
| **Authors**    | Alessio Brillo                                   |
| **Deciders**   | Alessio Brillo                                   |
| **Relates to** | ADR-0002, ADR-0004, ADR-0112, ADR-0115, ADR-0117 |

## Context

The scoring engine is deterministic and conservative, but its headline number
was `weightedScore × €500` whenever no comparable sales were available. The
demo output showed `€376.92` with 20% confidence, which is a precise-looking
figure built from a constant. The default keyword path pointed at a synthetic
fixture that `signalQuality()` classified as `measured`, and the README and
`CLAUDE.md` still described the commercial signal as "search volume × CPC"
although the free default is NameBio RetailStats sale counts.

Three further gaps were found against the workflow of an economic-closeout
investor:

- the browser "Run Pipeline" button posted `{}`, generating no candidates;
  the Score page ignored closeout metadata; the Portfolio page had no import
  on-ramp after onboarding;
- a community landing page sent a first-time self-hoster to `/signup`, a route
  that is not mounted in community mode;
- the DNS fallback could manufacture an `Available` verdict when Unbound threw,
  because the safety gate only inspected a result that actually existed.

## Decision

1. **The decision contract changes.** Every `ScoreResult` carries
   `valueRange {low, likely, high}`, the comparable sales with up to three
   human-readable reasons, `missingEvidence` and `rationale`. The range is
   derived from the distribution of real comparable sales; with fewer than
   three it is `unavailable` and no monetary range is printed. The buy ceiling
   never exceeds the low end of the range. One serializer
   (`src/scoring/decision-contract.ts`) renders the CLI, the API JSON contract
   and the web/mobile surfaces.
2. **Comparables are a provider, not a bundle.** `COMPS_PROVIDER=public-reports`
   reads a public sales report from `PUBLIC_COMPS_URL` at runtime with mandatory
   attribution (`PUBLIC_COMPS_ATTRIBUTION`) and a source link on every receipt.
   No sales data is committed. Provider errors set `lastError` and are shown as
   `source unavailable`, never as "no comparable sales".
3. **Provenance is enforced.** `KEYWORD_DATA_PATH` has no default; the bundled
   sample is tagged `synthetic-sample` and lowers coverage to 0.5. Documentation
   and `check:public-claims` no longer call RetailStats "search volume".
4. **DNS falls back to `Unknown`, never to an unverified verdict.** If the
   validating primary throws or returns nothing, no non-DNSSEC fallback result
   is accepted. This is a deliberate reduction in availability uptime in
   exchange for the ADR-0002 conservatism guarantee.
5. **The renewal wedge owns the browser.** Pipeline generation accepts keywords
   and a closeout CSV from the Candidates page; the Score page passes closeout
   metadata; the Portfolio page imports `domain,YYYY-MM-DD,renewalCost` from the
   registrar and refuses impossible dates; a known purchase price above the buy
   ceiling blocks the Buy action. Activation funnels add `first_receipt` and
   `first_keep_drop` milestones.
6. **The backtest report is honest about what it excluded.** `excludedNoPrediction`
   and `excludedNoOutcome` are computed, realised profit uses acquisition and
   renewal costs, and `buyMaxHitRate` is renamed to `underestimateRate`.

## Considered alternatives

| Alternative                                | Why rejected                                                             |
| ------------------------------------------ | ------------------------------------------------------------------------ |
| Keep `expectedValue` as the hero           | A precise-looking number from a €500 constant invites real capital loss. |
| Bundle a public sales dataset              | Source terms and freshness; the operator must own the attribution.       |
| Let the fallback answer when Unbound fails | It would report `Available` from an NXDOMAIN with no DNSSEC proof.       |
| Keep the old UI and document CLI-only      | The renewal workflow is the wedge chosen in ADR-0117.                    |

## Consequences

- A bare `dominus score` now says "not calculable" instead of inventing a value;
  the quickstart gate compares the documented output to the real output.
- Community deployments may report more `Unknown` DNS verdicts during an
  Unbound outage. That is the price of fail-closed availability.
- The feature freeze of ADR-0117 remains in force: no marketplace adapters,
  store builds, SEO expansion or auto-tuning until twenty design partners have
  made a real keep/drop decision.
- No paid tier is opened and no tag is cut: the operator prerequisites of
  ADR-0112 remain outside the code increment.
