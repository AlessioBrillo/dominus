// SPDX-License-Identifier: AGPL-3.0-only
import type Database from 'better-sqlite3';
import type { DatabaseProvider } from '../provider/interface.js';
import { execPg } from '../pg-ddl.js';

export const name = '0081_add_portfolio_renewal_currency';
export const backwardCompatible = true;

/**
 * The currency of `renewal_cost` / `acquisition_cost` as the registrar billed
 * it. Nothing is converted: a $18 renewal is stored as 18 USD, and every
 * EUR-labelled total ignores rows in another currency instead of adding
 * dollars to euros.
 */
export function up(db: Database.Database): void {
  db.exec("ALTER TABLE portfolio_entries ADD COLUMN renewal_currency TEXT NOT NULL DEFAULT 'EUR'");
}

export function down(_db: Database.Database): void {
  // Additive column, ignored by older binaries: rollback keeps it.
}

export async function upPg(db: DatabaseProvider): Promise<void> {
  await execPg(
    db,
    "ALTER TABLE portfolio_entries ADD COLUMN IF NOT EXISTS renewal_currency TEXT NOT NULL DEFAULT 'EUR'",
  );
}
