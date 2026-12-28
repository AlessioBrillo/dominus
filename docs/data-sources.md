# Data Sources and Provenance

DOMINUS consumes and produces data from several sources. This document
records where each dataset comes from, under which terms, and whether it may
be redistributed. This matters for the project's dual licensing (AGPL v3 +
commercial) and for compliance with third-party terms.

## Bundled (committed to the repository)

| Data              | Location                             | Provenance                                                | Redistribution                               |
| ----------------- | ------------------------------------ | --------------------------------------------------------- | -------------------------------------------- |
| Keyword sample    | `examples/keywords-sample.json`      | **Synthetic** sample of search volume / CPC / competition | Safe — fictional values, no third-party data |
| Comps sample      | `examples/comps-sample.csv`          | **Synthetic** sample of domain sales                      | Safe — fictional values, no third-party data |
| Closeout sample   | `examples/closeout-sample.csv`       | Synthetic import-format example                           | Safe                                         |
| TLD bonus example | `examples/tld-bonuses.json`          | Synthetic example of the TLD bonus config                 | Safe                                         |
| Weights example   | `examples/weights-override.json`     | Synthetic example of scoring weight overrides             | Safe                                         |
| Parking IP ranges | `src/providers/dns/parking-ips.json` | Public IP range facts (ARIN / RIR allocations)            | Facts are not copyrightable                  |

## Fetched at runtime

| Data                          | Source                                                           | Terms                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Domain availability / premium | RDAP bootstrap (rdap.org, IANA `dns.json`, per-registry servers) | Public infrastructure; service terms of each registry apply; no redistribution of responses                                                                                                                                                                                                                                                     |
| Trademark matches             | USPTO public API, EUIPO OAuth2 API                               | Public government data; no redistribution restrictions on results                                                                                                                                                                                                                                                                               |
| Wayback history               | web.archive.org CDX API                                          | Archive.org terms of service                                                                                                                                                                                                                                                                                                                    |
| Keyword demand (default)      | NameBio RetailStats free API (`/retailstats`)                    | Real retail-sale counts and average prices. Attribution with link is required when displayed; max 4 requests/minute. Not search volume or CPC.                                                                                                                                                                                                  |
| NameBio comps (BYOK)          | NameBio Paid API (`/comps/`)                                     | Operator's own credentials; Paid API data requires NameBio's written permission for product use and attribution.                                                                                                                                                                                                                                |
| Public sales report (runtime) | `PUBLIC_COMPS_URL`, read by `COMPS_PROVIDER=public-reports`      | Operator chooses the source. CSV with `domain,price,date,venue,currency,sourceUrl` (the currency column may be replaced by `PUBLIC_COMPS_CURRENCY`; with neither, the provider fails closed). Attribution (`PUBLIC_COMPS_ATTRIBUTION`) and source link are rendered with every receipt. Nothing is bundled or redistributed by this repository. |
| ECB daily reference rates     | `https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml`  | Only fetched when a comparable sale or a portfolio renewal is in a currency other than EUR. Each converted receipt keeps the native amount, the rate and the rate date (ADR-0123). Public, no API key, cached six hours.                                                                                                                        |

## User-provided (never committed)

| Data             | Location                         | Notes                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Keyword volumes  | `KEYWORD_DATA_PATH` (no default) | A real Keyword Planner export. Google Ads Terms of Service **prohibit redistribution**. Keep such files out of the repository (`data/` is gitignored). Pointing this at `examples/keywords-sample.json` tags the score `synthetic`, never `measured`.                                                                                                                                    |
| Comparable sales | `COMPS_DATA_PATH` (no default)   | A real CSV export. Each row declares its currency with a `currency` column or the `COMPS_CURRENCY` default (EUR); a non-EUR amount is converted to EUR only with the dated ECB rate and the native amount stays visible. If NameBio data is used, attribution is required: https://namebio.com/terms. The bundled `examples/comps-sample.csv` is synthetic and is refused in Cloud mode. |
| User databases   | `data/dominus.db`                | User-owned; gitignored                                                                                                                                                                                                                                                                                                                                                                   |

## Policy

1. The repository ships **only synthetic sample data** — never real keyword
   volumes, search trends, or third-party sales exports. At runtime the default
   keyword provider fetches real NameBio RetailStats with attribution; that
   data is never committed.
2. `data/` is gitignored and reserved for user data; committing files from
   `data/` is a CI-reviewed mistake.
3. New bundled datasets require a provenance entry in this file and in
   `THIRD-PARTY-NOTICES.md` before merge.
