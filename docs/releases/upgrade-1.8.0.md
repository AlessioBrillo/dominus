# Upgrade to DOMINUS v1.8.0

> Draft: v1.8.0 is not tagged yet. The [CHANGELOG](../../CHANGELOG.md) has the
> full list; this page covers what can surprise an existing installation.

## Before you upgrade

Take a backup: `dominus maintenance backup`. The upgrade also takes a snapshot
before it migrates. If you use `KEYWORD_PROVIDER=google-ads`, change it first:
see below.

## What changes for you

| Area                 | What you will see                                                                                                                                       | What to do                                                                                             |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Keyword source       | `KEYWORD_PROVIDER=google-ads` stops the start with a message. That provider never returned real search volume                                           | Remove the variable. To supply demand data, export it from Keyword Planner and set `KEYWORD_DATA_PATH` |
| Verdicts             | Domains without comparable sales or measured demand become `undecided` ("your call") at their next rescore. Without such a source, that is most domains | Scripts that read `verdict` must accept the new value                                                  |
| Decisions            | A decision is stored in `decision`, apart from the engine's `verdict`                                                                                   | Read `decision` for what a person chose. Decisions overwritten by an older version cannot be recovered |
| Archive              | Domains whose latest outcome is dropped, sold or expired leave the active list                                                                          | Find them in Portfolio → Archive                                                                       |
| Alerts               | One message at 30 days, 7 days and when the date passes, not one a day. The first check sends one summary of the domains already in the window          | Webhooks: read the list in `alerts`; `domain` is the most urgent one                                   |
| Dates already passed | The renewal review asks whether you renewed them                                                                                                        | Answer once per domain, or import your registrar list again                                            |
| Credentials page     | Removed: no provider ever read the keys stored there                                                                                                    | Nothing. Provider keys stay in the environment                                                         |

## Check it

```bash
dominus doctor
dominus portfolio rescore
```

## Roll back

Restore the backup you took, then start the previous version. v1.7.0 refuses to
start on a database that v1.8.0 has migrated, so the backup is the way back.
