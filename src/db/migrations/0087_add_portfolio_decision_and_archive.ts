// SPDX-License-Identifier: AGPL-3.0-only
import type Database from 'better-sqlite3';
import type { DatabaseProvider } from '../provider/interface.js';
import { execPg } from '../pg-ddl.js';

export const name = '0087_add_portfolio_decision_and_archive';
export const backwardCompatible = true;

/**
 * `verdict` is the opinion of the engine and is recomputed by every rescore.
 * The decision of the person lives in its own columns, tied to the renewal it
 * was taken for. `closed_*` archives a domain that was dropped, sold or
 * expired: the row and its outcomes stay, the monitoring stops (ADR-0126).
 */
const COLUMNS = [
  ['portfolio_entries', 'decision', 'TEXT', 'TEXT'],
  ['portfolio_entries', 'decision_reason', 'TEXT', 'TEXT'],
  ['portfolio_entries', 'decided_at', 'TEXT', 'TEXT'],
  ['portfolio_entries', 'decided_for_renewal', 'TEXT', 'TEXT'],
  ['portfolio_entries', 'closed_at', 'TEXT', 'TEXT'],
  ['portfolio_entries', 'closed_as', 'TEXT', 'TEXT'],
  ['portfolio_entries', 'asking_price_eur', 'REAL', 'DOUBLE PRECISION'],
  ['portfolio_entries', 'has_market_evidence', 'INTEGER', 'INTEGER'],
  ['renewal_alerts', 'renewal_date', 'TEXT', 'TEXT'],
] as const;

/** The latest outcome decides, as it does for every outcome recorded from now on. */
const latest = (column: string): string =>
  `(SELECT o.${column} FROM outcomes o
     WHERE o.domain = portfolio_entries.domain AND o.tenant_id = portfolio_entries.tenant_id
     ORDER BY o.occurred_at DESC, o.id DESC LIMIT 1)`;
const BACKFILL = `UPDATE portfolio_entries
  SET closed_at = ${latest('occurred_at')}, closed_as = ${latest('type')}
  WHERE ${latest('type')} IN ('dropped', 'sold', 'expired')`;

export function up(db: Database.Database): void {
  for (const [table, column, type] of COLUMNS) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
  db.exec(BACKFILL);
}

export function down(_db: Database.Database): void {
  // Additive columns, ignored by older binaries: rollback keeps them.
}

export async function upPg(db: DatabaseProvider): Promise<void> {
  for (const [table, column, , type] of COLUMNS) {
    await execPg(db, `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${column} ${type}`);
  }
  // Under FORCE ROW LEVEL SECURITY an owner that is not a superuser updates no
  // row here: those domains are archived by their next recorded outcome.
  await execPg(db, BACKFILL);
}
