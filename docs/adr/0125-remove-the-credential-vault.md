# ADR-0125: Remove the tenant credential vault

## Metadata

| Field          | Value                                  |
| -------------- | -------------------------------------- |
| **Status**     | Accepted                               |
| **Date**       | 2026-12-23                             |
| **Authors**    | Alessio Brillo                         |
| **Deciders**   | Alessio Brillo                         |
| **Supersedes** | ADR-0085                               |
| **Relates to** | ADR-0004, ADR-0082, ADR-0106, ADR-0107 |
| **Project**    | DOMINUS                                |

## Context

ADR-0085 added an encrypted store for per-tenant provider keys, with an API and
a page in the menu. No provider was ever wired to read from it: a customer
could enter a registrar or parking key and nothing would happen. ADR-0082
already says that a feature that does nothing is not shipped, and holding
third-party keys for no purpose is a liability.

## Decision

1. Remove the service, the repository, the API and the page.
2. **Keep the `tenant_credentials` table for now.** The migration policy forbids
   dropping a table while the previous image may still be booted by a rollback
   (`docs/releases/migration-policy.md`). It stays in the tenant data registry,
   so an erasure still deletes old rows and an export still redacts them.
3. `VAULT_ENCRYPTION_KEY` keeps its name and its other use: encrypting the
   webhook address of the notification channels.

## Consequences

- A later release, once no supported image reads the table, drops it.
- Bring-your-own-key for a provider can come back with the provider that reads
  it, verified against the real service (ADR-0082).

---

_This ADR was created following the MADR 4.0.0 standard._
