// SPDX-License-Identifier: AGPL-3.0-only
import type Database from 'better-sqlite3';
import type { DatabaseProvider } from '../provider/interface.js';
import { execPg } from '../pg-ddl.js';

export const name = '0080_add_cancel_at_period_end';
export const backwardCompatible = true;

/**
 * Whether the subscription will end at the close of the paid period. Stripe
 * knows it; storing it lets the billing page say "ends on <date>" and offer
 * to resume instead of showing a cancel button that already happened.
 */
export function up(db: Database.Database): void {
  db.exec(
    'ALTER TABLE tenant_subscriptions ADD COLUMN cancel_at_period_end INTEGER NOT NULL DEFAULT 0',
  );
}

export function down(_db: Database.Database): void {
  // Additive column, ignored by older binaries: rollback keeps it.
}

export async function upPg(db: DatabaseProvider): Promise<void> {
  await execPg(
    db,
    'ALTER TABLE tenant_subscriptions ADD COLUMN IF NOT EXISTS cancel_at_period_end BOOLEAN NOT NULL DEFAULT FALSE',
  );
}
