# ADR-0127: Tag the community release first, and ship only sources that work

## Metadata

| Field          | Value                                  |
| -------------- | -------------------------------------- |
| **Status**     | Accepted                               |
| **Date**       | 2026-12-24                             |
| **Authors**    | Alessio Brillo                         |
| **Deciders**   | Alessio Brillo                         |
| **Amends**     | ADR-0120 (decision 9 only)             |
| **Relates to** | ADR-0004, ADR-0082, ADR-0117, ADR-0126 |
| **Project**    | DOMINUS                                |

## Context

ADR-0120 tags v1.8.0 only after twenty design partners have made a real
decision. The effect is circular: a stranger who installs DOMINUS gets v1.7.0,
where a rescore overwrites their decisions and every renewed domain becomes past
due, while the version that fixes both waits for people to use it.

Issue #595 also reported that the Google Ads keyword provider cannot work. The
report is correct: API v19 was switched off on 11 February 2026, the filter used
a field that does not exist, and the code presented the impressions of the
user's own ads as monthly search volume. Each error became an empty result.

## Decision

1. **v1.8.0 is tagged for the community** on a green gate and the explicit
   confirmation of the owner. It opens no paid plan and promises no hosting.
2. **The evidence of ADR-0120 gates the paid plans:** twenty real decisions, the
   funnel targets and fifteen interviews, next to the operator prerequisites of
   ADR-0112. The feature freeze is unchanged.
3. **The Google Ads provider is removed** under the rule of ADR-0082.
   `KEYWORD_PROVIDER=google-ads` stops the start with a message that points to
   `KEYWORD_DATA_PATH`; the `GOOGLE_ADS_*` variables are ignored. A Keyword
   Planner export remains the way to supply measured demand.

## Consequences

- Strangers can install what the README describes, and their decisions are the
  evidence the paid gate needs.
- A community release without design partners may meet problems no partner has
  reported first. The answer is a patch release.
- A Google Ads provider can come back once somebody verifies it against a real
  account, using historical keyword metrics instead of ad impressions.

---

_This ADR was created following the MADR 4.0.0 standard._
