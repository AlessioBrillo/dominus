// SPDX-License-Identifier: AGPL-3.0-only
import type Database from 'better-sqlite3';
import type { DatabaseProvider } from '../provider/interface.js';
import { execPg } from '../pg-ddl.js';

export const name = '0083_add_notification_email_preferences';
export const backwardCompatible = true;

/**
 * Recurring email a recipient can stop. The digest and the renewal-alert
 * emails each have their own switch, and the row carries an opaque token for
 * the one-click unsubscribe link (RFC 8058): the link proves nothing but the
 * mailbox, so it can only turn email off, never on.
 */
const COLUMNS = [
  'digest_email_enabled INTEGER NOT NULL DEFAULT 1',
  'alert_email_enabled INTEGER NOT NULL DEFAULT 1',
  'unsubscribe_token TEXT',
];

export function up(db: Database.Database): void {
  for (const column of COLUMNS) {
    db.exec(`ALTER TABLE tenant_notification_settings ADD COLUMN ${column}`);
  }
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_tenant_notification_unsubscribe ON tenant_notification_settings (unsubscribe_token)',
  );
}

export function down(_db: Database.Database): void {
  // Additive columns, ignored by older binaries: rollback keeps them.
}

export async function upPg(db: DatabaseProvider): Promise<void> {
  for (const column of COLUMNS) {
    await execPg(db, `ALTER TABLE tenant_notification_settings ADD COLUMN IF NOT EXISTS ${column}`);
  }
  await execPg(
    db,
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_tenant_notification_unsubscribe ON tenant_notification_settings (unsubscribe_token)',
  );
}
