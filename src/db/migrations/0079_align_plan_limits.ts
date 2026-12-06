// SPDX-License-Identifier: AGPL-3.0-only
import type Database from 'better-sqlite3';
import type { DatabaseProvider } from '../provider/interface.js';
import { execPg } from '../pg-ddl.js';

export const name = '0079_align_plan_limits';
export const backwardCompatible = true;

/**
 * The enforced `plan_limits` rows now match what the plans sell (ADR-0121):
 * Pro tracks 500 domains (0045 seeded 250) and the hosted free tier tracks
 * 15. `domains_tracked` is a stock (the current size of the portfolio), no
 * longer a monthly flow; the meter reads the live count. Released
 * migrations are immutable, so the correction is a new, idempotent UPDATE.
 */
export function up(db: Database.Database): void {
  db.exec(
    `UPDATE plan_limits SET limit_value = 15 WHERE plan = 'free' AND feature = 'domains_tracked'`,
  );
  db.exec(
    `UPDATE plan_limits SET limit_value = 500 WHERE plan = 'pro' AND feature = 'domains_tracked'`,
  );
}

export function down(_db: Database.Database): void {
  // Limit values are configuration; rolling back keeps the corrected rows.
}

export async function upPg(db: DatabaseProvider): Promise<void> {
  await execPg(
    db,
    `UPDATE plan_limits SET limit_value = 15 WHERE plan = 'free' AND feature = 'domains_tracked'`,
  );
  await execPg(
    db,
    `UPDATE plan_limits SET limit_value = 500 WHERE plan = 'pro' AND feature = 'domains_tracked'`,
  );
}
