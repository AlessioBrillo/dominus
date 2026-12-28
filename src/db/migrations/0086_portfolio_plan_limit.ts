// SPDX-License-Identifier: AGPL-3.0-only
import type Database from 'better-sqlite3';
import type { DatabaseProvider } from '../provider/interface.js';
import { execPg } from '../pg-ddl.js';

export const name = '0086_portfolio_plan_limit';
export const backwardCompatible = true;

/**
 * The `team` plan is sold as Portfolio and tracks 2,500 domains (ADR-0124);
 * 0049 seeded 1,000. Its 2,500 candidates and 50,000 API writes are unchanged.
 */
const SQL = `UPDATE plan_limits SET limit_value = 2500 WHERE plan = 'team' AND feature = 'domains_tracked'`;

export function up(db: Database.Database): void {
  db.exec(SQL);
}

export function down(_db: Database.Database): void {
  // Limit values are configuration; rolling back keeps the corrected row.
}

export async function upPg(db: DatabaseProvider): Promise<void> {
  await execPg(db, SQL);
}
