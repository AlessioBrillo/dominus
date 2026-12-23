# ADR-0123: Honest money - comparable sales keep their currency and convert with a dated ECB rate

## Metadata

| Field          | Value                                            |
| -------------- | ------------------------------------------------ |
| **Status**     | Accepted                                         |
| **Date**       | 2026-12-17                                       |
| **Authors**    | Alessio Brillo                                   |
| **Deciders**   | Alessio Brillo                                   |
| **Relates to** | ADR-0004, ADR-0115, ADR-0119, ADR-0120, ADR-0122 |
| **Project**    | DOMINUS                                          |

## Context

An audit of the evidence path found that money was not honest across
currencies:

1. Comparable sales carried no currency. `ComparableSale` was
   `{ domain, salePrice, saleDate, venue }`, and `computeMarketScore` used
   `salePrice` directly as euros. `NameBioProvider` reads the NameBio Paid API,
   which quotes sales in US dollars, so every NameBio sale was silently
   labelled EUR and its amount entered the range, the score and the receipts
   unchanged.
2. The public sales report provider accepted a CSV with no currency at all.
   The operator could point `PUBLIC_COMPS_URL` at a dollar-denominated report
   and the product published those amounts as EUR.
3. `ComparableEvidence` only stored `priceEur`. Once an amount was converted,
   the native price, currency and exchange rate were lost, so neither the
   decision text nor the UI could show what the source actually said.
4. `DropExecutor` copied `entry.renewalCost` into
   `totalRenewalCostEur` regardless of `entry.renewalCurrency`, so a USD
   renewal was counted as euros in the realised-savings total even though
   `RenewalSavingsService` and the portfolio reports already excluded non-EUR
   renewal costs from their EUR figures.

The product's rule is that it never prints a price without evidence
(ADR-0115, ADR-0119): a number whose currency is assumed is not evidence.

## Decision Drivers

1. **No invented currency or rate** - a missing currency or exchange rate must
   withhold the market signal, not assume parity.
2. **Dated evidence** - a converted amount must be reproducible: keep the
   native amount, its currency, the rate and the rate date on the receipt.
3. **No new mandatory service or fee** - the community edition must keep
   working without an API key for common currencies.
4. **Existing behaviour stays honest** - local EUR fixtures and the synthetic
   sample keep working with an explicit default.

## Considered Options

### Option A: Declare currency per sale, convert with the ECB daily reference rate (chosen)

`ComparableSale.currency` becomes a required ISO 4217 code. Each provider
declares it: NameBio sets `USD`; the manual CSV reads an optional `currency`
column and otherwise uses `COMPS_CURRENCY` (default `EUR`); the public report
reads a `currency` column or `PUBLIC_COMPS_CURRENCY` and fails closed when
neither exists. The market signal converts non-EUR amounts with the ECB
`eurofxref-daily.xml` daily reference rate, keeps native and EUR amounts plus
the rate and its date on every comparable receipt, and withholds the signal
(`sourceUnavailable`) when the currency or rate cannot be resolved.

**Advantages:**

- No new credential or paid dependency; the ECB publishes a free, dated,
  machine-readable daily document.
- Every converted figure can be explained from the receipt alone.
- Failure mode is conservative: no rate means no aggregated range, not a
  guessed one.

**Disadvantages:**

- The first non-EUR score needs one extra network call (cached six hours, one
  concurrent fetch shared).
- An unreachable ECB at the first lookup makes non-EUR comparables
  unavailable until a refresh succeeds.

**Cost Implications:** none. One small XML fetch per six hours at most.

**Risk Assessment:** low. A stale snapshot is served with its original date
rather than treated as today's; with no snapshot the provider returns no rate
and the market signal fails closed.

---

### Option B: Store only the native price and convert at display time

Keep amounts as reported and let the UI convert them whenever it renders.

**Advantages:**

- Scoring could still use a price as reported without a conversion step at
  ingest.

**Disadvantages:**

- Scoring compares and aggregates amounts; mixing currencies without
  conversion is the bug itself.
- Display-time conversion changes past receipts with today's rate and requires
  a live rates endpoint on every page view.

**Cost Implications:** none.

**Risk Assessment:** high: historical evidence would silently drift.

---

### Option C: Use a static or operator-entered exchange rate (or assume 1:1)

Ship a constant table or an environment variable for EUR/USD parity.

**Advantages:**

- No network dependency at scoring time.

**Disadvantages:**

- A static rate becomes wrong immediately and is indistinguishable from a real
  observation; an operator-entered rate is an invitation to type 1.
- Every receipt would carry an undated rate.

**Cost Implications:** none.

**Risk Assessment:** high: the product would publish false precision, exactly
the failure this ADR addresses.

---

### Option D: Block non-EUR providers, or disable NameBio

Treat NameBio as unusable and reject any sale whose currency is not known to
be EUR.

**Advantages:**

- Simplest possible change; no exchange-rate provider at all.

**Disadvantages:**

- NameBio is the primary BYOK comparable source; disabling it removes the
  feature the product was built around.
- Rejects legitimate non-EUR manual exports instead of converting them.

**Cost Implications:** none.

**Risk Assessment:** product regression disguised as correctness.

---

### Option E: Paid exchange-rate API

Use a commercial FX service with an API key for conversion.

**Advantages:**

- Intraday rates and historical lookups.

**Disadvantages:**

- Adds a credential, a bill and a failure mode to the community edition for a
  use case (daily domain-sale comparables) that a daily reference rate serves
  well.

**Cost Implications:** recurring subscription for no accuracy gain relevant to
domain sales.

**Risk Assessment:** low technical risk, unjustified cost and lock-in.

## Decision

1. **Currency is part of the sale, never inferred.** `ComparableSale.currency`
   is required. Providers declare it:
   - `NameBioProvider`: `USD` on every sale;
   - `ManualCompsProvider`: optional `currency` column per row, otherwise
     `COMPS_CURRENCY` (default `EUR` for the synthetic sample and existing
     local exports), malformed codes are skipped;
   - `PublicReportsCompsProvider`: optional `currency` column per row,
     otherwise `PUBLIC_COMPS_CURRENCY` (empty by default), otherwise it fails
     closed with an explicit `lastError`.
2. **Conversion only with a dated source.** `EcbFxRateProvider` reads the ECB
   daily reference document (`https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml`),
   quotes units of currency per 1 EUR, caches a successful fetch for six
   hours with one shared in-flight fetch and a five-second timeout. A failed
   refresh keeps the last dated snapshot; with no snapshot the lookup returns
   `undefined`.
3. **Fail closed in the market signal.** `computeMarketScore` resolves one
   rate per non-EUR currency, converts `priceEur = round(salePrice / rate, 2)`
   and keeps `priceOriginal`, `currency`, `fxRate` and `fxRateDate` on every
   `ComparableEvidence`. A sale with no valid ISO 4217 code, a non-EUR sale
   with no FX source or no published rate, or a failed lookup marks the market
   signal unavailable (`sourceUnavailable: true`) with a reason; it is never
   aggregated partially.
4. **Native money stays visible.** Decision text and the Score page show the
   native amount and currency, followed by the EUR equivalent and the ECB rate
   with its date when converted.
5. **Non-EUR renewals are not euros** (amended 2026-12-22, see below). `DropExecutor` records
   `totalRenewalCostEur` only when the entry's `renewalCurrency` is EUR; for
   any other currency the field is omitted. `RenewalSavingsService` also
   skips non-EUR entries regardless of any cost recorded on an older receipt,
   so the realised-savings total stays in euros only.

## Consequences

- Scores based on NameBio now convert USD amounts, so existing scores change
  when the USD/EUR rate is not 1. The market signal can become unavailable
  when the ECB cannot be reached and no snapshot exists; the score says so
  instead of publishing a wrong range.
- Every converted receipt is auditable from the UI and the decision text:
  native amount, currency, EUR amount, rate, rate date.
- The Score page and decision-contract formatting now render formatted money
  rather than a bare `€` prefix.
- Operators serving a public report without a `currency` column must set
  `PUBLIC_COMPS_CURRENCY`; this is a deliberate breaking change for reports
  that previously relied on an implicit EUR label.
- Tests and fixtures must declare a currency on every sale; new tests cover
  ECB parsing/caching/staleness and fail-closed conversion.

## Amendment (2026-12-22): renewals convert too

Point 5 kept non-EUR renewals out of the euro totals. In practice that hid
most of a real portfolio (registrar exports are often in dollars), while the
drop verdict, the NPV and the carry cost still read the same dollars as euros.

- One helper, `src/portfolio/renewal-cost.ts`, converts a renewal with the
  same `EcbFxRateProvider`. Totals (P&L, report), verdicts (NPV, break-even,
  carry cost), the rescore and the sale outcome all use it.
- With no published rate the domain stays out of the totals and is counted as
  not converted; a verdict that needs the cost says the rate is missing and
  never recommends a drop because of it.
- A `dropped` outcome stores the billed amount, its currency, the rate and the
  rate date (migration 0085), so a recorded saving never moves with the rate.
  Drops recorded before this change in another currency have no rate: they
  stay out of the total and are reported as not counted.
- Not changed: the backtest cost basis (`BacktestEngine`) still reads the
  stored renewal cost as euros; it affects weight tuning, not a customer figure.

---

_This ADR was created following the MADR 4.0.0 standard._
