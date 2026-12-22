// SPDX-License-Identifier: AGPL-3.0-only
import type Database from 'better-sqlite3';
import type { DatabaseProvider } from '../provider/interface.js';
import { execPg } from '../pg-ddl.js';

export const name = '0085_add_outcome_renewal_receipt';
export const backwardCompatible = true;

/**
 * What the registrar billed and the dated ECB rate used when a drop was
 * recorded (ADR-0123). `total_renewal_cost_eur` alone cannot tell a
 * converted amount from an old dollar amount stored under a euro name.
 */
const COLUMNS = [
  ['renewal_cost_native', 'REAL', 'DOUBLE PRECISION'],
  ['renewal_currency', 'TEXT', 'TEXT'],
  ['renewal_fx_rate', 'REAL', 'DOUBLE PRECISION'],
  ['renewal_fx_date', 'TEXT', 'TEXT'],
] as const;

export function up(db: Database.Database): void {
  for (const [column, type] of COLUMNS) {
    db.exec(`ALTER TABLE outcomes ADD COLUMN ${column} ${type}`);
  }
}

export function down(_db: Database.Database): void {
  // Additive columns, ignored by older binaries: rollback keeps them.
}

export async function upPg(db: DatabaseProvider): Promise<void> {
  for (const [column, , type] of COLUMNS) {
    await execPg(db, `ALTER TABLE outcomes ADD COLUMN IF NOT EXISTS ${column} ${type}`);
  }
}
