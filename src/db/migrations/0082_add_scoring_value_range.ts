// SPDX-License-Identifier: AGPL-3.0-only
import type Database from 'better-sqlite3';
import type { DatabaseProvider } from '../provider/interface.js';
import { execPg } from '../pg-ddl.js';

export const name = '0082_add_scoring_value_range';
export const backwardCompatible = true;

/**
 * The comparable-sales range of a score. Without it a stored score cannot
 * prove its money, so the candidate list showed none at all (ADR-0119).
 */
export function up(db: Database.Database): void {
  db.exec('ALTER TABLE scoring_runs ADD COLUMN value_range TEXT');
}

export function down(_db: Database.Database): void {
  // Additive nullable column, ignored by older binaries: rollback keeps it.
}

export async function upPg(db: DatabaseProvider): Promise<void> {
  await execPg(db, 'ALTER TABLE scoring_runs ADD COLUMN IF NOT EXISTS value_range TEXT');
}
