// SPDX-License-Identifier: AGPL-3.0-only
import type Database from 'better-sqlite3';
import type { DatabaseProvider } from '../provider/interface.js';
import { execPg } from '../pg-ddl.js';

export const name = '0084_add_calendar_feed_token';
export const backwardCompatible = true;

/**
 * The secret of the renewal calendar feed of a tenant. A calendar app polls
 * the feed without signing in, so the URL itself is the credential: it can
 * be rotated or revoked from Settings, and it reveals renewal dates only.
 */
const INDEX =
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_tenant_notification_calendar ON tenant_notification_settings (calendar_token)';

export function up(db: Database.Database): void {
  db.exec('ALTER TABLE tenant_notification_settings ADD COLUMN calendar_token TEXT');
  db.exec(INDEX);
}

export function down(_db: Database.Database): void {
  // Additive column, ignored by older binaries: rollback keeps it.
}

export async function upPg(db: DatabaseProvider): Promise<void> {
  await execPg(
    db,
    'ALTER TABLE tenant_notification_settings ADD COLUMN IF NOT EXISTS calendar_token TEXT',
  );
  await execPg(db, INDEX);
}
