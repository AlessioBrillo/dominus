# ADR-0120: Functional release is not the paid release

## Metadata

| Field          | Value                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------- |
| **Status**     | Accepted                                                                                                |
| **Date**       | 2026-11-30                                                                                              |
| **Authors**    | Alessio Brillo                                                                                          |
| **Deciders**   | Alessio Brillo                                                                                          |
| **Supersedes** | ADR-0112 (definition of the v1.8.0 release gate only; its real-service fixes remain in force)            |
| **Relates to** | ADR-0108, ADR-0111, ADR-0112, ADR-0115, ADR-0117, ADR-0119                                              |
| **Project**    | DOMINUS                                                                                                 |

> **Amended by [ADR-0127](0127-community-tag-before-design-partners.md)** (2026-12-24):
> decision 9 no longer holds the community tag; it gates the paid plans.

> **Implementation note (validation instance):** the operator-owned NameBio
> key of decision 7 is not required to start collecting evidence. The
> validation instance uses `PublicReportsCompsProvider` with a stable public
> sales-report URL and mandatory attribution; the community edition stays at
> €0 with BYOK optional. The rule that matters is provenance — every monetary
> figure carries a comparable-sales range and its source — not which provider
> supplies the sales.

## Context

Six months of work produced 646 commits, 114 ADRs, a five-stage pipeline, 23 CLI commands, 37 route modules and a 35-page dashboard. The public record is three GitHub stars, no forks, no watchers, no issue from a stranger, no design partner and no deployed instance. The repository itself says the product has "more surface than evidence" (ADR-0112) and that there are no design partners (ADR-0117). The constraint is not code; it is evidence that anyone can use the product to make a decision.

ADR-0112 tied the v1.8.0 release gate to a first paying customer and therefore to an operator identity, a fiscal position, a Hetzner/B2 apply, a real SMTP relay, a third-party audit and a live Stripe scenario. None of those prerequisites is a property of a useful product. They gate the *paid Cloud*, not the *functional platform*. Keeping them in the same gate means the platform cannot be declared released until work unrelated to its value is finished, and it invites more code to be written while zero users are observed.

The market reinforces the split. Domain investors in 2025-2026 are pruning rather than planting: rising renewal costs make the keep/drop decision the recurring, expensive job. Automated appraisals are widely distrusted for hallucinated comparables and invented precision. Established tools already cover discovery, comps and portfolio listing. DOMINUS can win only on an evidence-backed renewal decision with a realised saving — not on another appraisal number and not on a portfolio manager that imitates Efty.

## Decision Drivers

1. **Evidence before surface** — a shipped increment must be measured by real decisions, not by features merged.
2. **Time to first value** — a stranger must reach one keep/drop verdict from a real registrar export in minutes, without BYOK credentials or a private resolver.
3. **Credibility is the product** — a monetary figure printed without comparable evidence destroys the differentiator; the method must be shown, never implied.
4. **One maintainer** — the current gate and feature count already consume the available velocity; anything outside the wedge must be explicitly frozen.
5. **No hostage to the paid launch** — legal, fiscal and infrastructure prerequisites remain mandatory for paid mode but must not block the free, functional release.

## Considered Options

### Option A: Two gates — functional release and paid launch

Define a functional release as an outsider importing a real portfolio, making a keep/drop decision, receiving a monthly renewal digest, recording an outcome and seeing a realised saving — on a minimal hosted validation instance, free of charge. Keep the paid Cloud behind ADR-0108/0112. Tag v1.8.0 only when twenty design partners have made a real decision and the funnel targets are met.

**Advantages:**
- Makes the release measurable with evidence the project can produce now.
- Removes Stripe, B2, Terraform and the audit from the critical path of product validation.
- Gives the feature freeze a single, unambiguous success metric.

**Disadvantages:**
- Requires a small out-of-pocket hosting expense and a canonical domain before revenue.
- The published price stays provisional until interviews are run.

**Cost Implications:** one minimal VPS, a domain and an SMTP relay; no paid API in the community edition. An operator-owned NameBio key is scoped to the validation instance only and is never a community requirement.

**Risk Assessment:** low technical risk; the main risk is recruitment, mitigated by the existing outreach runbook and by changing channel rather than adding features if decisions do not appear.

---

### Option B: Keep one gate — v1.8.0 ends with the first paying customer

Preserve ADR-0112 exactly and finish infrastructure, audit and fiscal work first.

**Advantages:**
- No new release vocabulary; the existing runbooks stay valid.

**Disadvantages:**
- Blocks all user evidence on work that has no user-facing value.
- Encourages further feature work while the validation gap grows.
- With six months and zero users already behind, it does not converge.

**Cost Implications:** Hetzner/B2 accounts, audit fees and a registered identity before any feedback.

**Risk Assessment:** high adoption risk; the project can remain "code complete, not released" indefinitely.

---

### Option C: Ship the CLI only and ask partners to self-host

Publish the artifact and let design partners install it themselves.

**Advantages:**
- Zero hosting cost and no new deployment surface.

**Disadvantages:**
- Every partner must configure a validating resolver and provider credentials before reaching a decision.
- No first-party funnel, so the activation targets cannot be observed.
- The evidence gap remains: a download is not a decision.

**Cost Implications:** €0 infrastructure, but high partner effort and no measurable activation.

**Risk Assessment:** high; the known onboarding friction is exactly where the current product loses users.

---

## Decision

**Chosen option: Option A.**

1. The **functional release** is a free, hosted validation instance with a canonical origin, TLS and a real SMTP relay. Its contract is: import a real registrar list → keep/drop/reprice verdict with evidence → monthly renewal digest → recorded outcome → realised renewal saving. No card, no paid tier, no audit.
2. The **paid Cloud launch** keeps its own gates (ADR-0108, ADR-0112). Operator identity, fiscal position, Hetzner/B2, Stripe test mode and the third-party audit are mandatory there and irrelevant here.
3. **Positioning becomes renewal-first.** The acquisition score is the context for a renewal decision, not the headline. The product is described as a renewal-discipline ledger with a decision method, never as an appraisal service.
4. **Feature freeze.** Marketplace adapters, post-acquisition automation, store/Capacitor builds, Terraform enterprise profiles, programmatic SEO and auto-tuning receive no new work until twenty design partners have made a real keep/drop decision.
5. **Evidence contract is completed.** No monetary figure is rendered without a comparable-sales range; provenance is structured data rather than a filename convention; a partial trademark result is never presented as clear.
6. **Import adapters** for GoDaddy, Namecheap and Cloudflare CSV exports are the on-ramp; the canonical `domain,YYYY-MM-DD,renewalCost` format remains a fallback.
7. **Comparables for the validation instance** use an operator-owned NameBio key with explicit attribution. The community edition stays at €0 with BYOK optional; no paid API is required to self-host.
8. **The price is fixed after fifteen willingness-to-pay interviews.** ADR-0111's €29 remains provisional.
9. **v1.8.0 is tagged** only when twenty real decisions, the funnel targets, a clean provenance contract and a green gate are all present. Otherwise the collection period extends and no feature is added to force the gate.

## Consequences

### Positive

- A release can be judged on evidence the maintainer can gather this month.
- The recurring, expensive job of the ICP is the centre of the product.
- Frozen areas stop consuming the single maintainer's attention.
- The public claims and the code agree on what the product does.

### Negative

- A hosted validation instance introduces a small recurring cost and an operator task (domain, SMTP).
- The paid price stays undecided through the increment.
- Twenty real decisions may take longer than four weeks; the gate then waits.

### Compliance and Security Implications

- The validation instance is free and performs no payments; dormant paid legal terms remain dormant.
- Interview notes live in the operator's private log, never in a tenant workspace (ADR-0117).

### Migration and Monitoring Plan

- ADR-0120 supersedes only the release-gate definition of ADR-0112; its real-service fixes stay in force.
- `launch:check --validation` produces evidence for the free gate; `launch:check --cloud --paid` remains the paid gate.
- Success is measured by `evidence:validation`: imports, verified→score, score→import, decisions, disagreement rate, median time-to-decision and realised savings.
- Rollback: if the validation instance cannot be kept honest, fall back to CLI-only distribution and report the missing evidence explicitly rather than claiming a release.

### Validation

- Twenty design partners with a real portfolio import and at least one keep/drop decision.
- Funnel targets: verified→first score ≥60%, first score→import ≥40%.
- Zero monetary figures rendered without a comparable-sales range, in CLI, API and public HTML.
- At least five partners with a recorded realised renewal saving.
- Fifteen willingness-to-pay interviews with the price answer recorded.
- Green `npm run gate` on the final tree and a tag that points at it.

---

*This ADR was created following the MADR 4.0.0 standard. All DOMINUS ADRs should be consistent with the ADR series starting at `docs/adr/0001-project-architecture.md`.*
