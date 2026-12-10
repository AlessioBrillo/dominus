// SPDX-License-Identifier: AGPL-3.0-only
import type { DatabaseProvider } from '../provider/interface.js';

export interface TenantNotificationSettingsRow {
  tenant_id: string;
  email: string | null;
  webhook_url_encrypted: string | null;
  telegram_chat_id: string | null;
  enabled: number | boolean;
  digest_email_enabled?: number | boolean | null;
  alert_email_enabled?: number | boolean | null;
  unsubscribe_token?: string | null;
  created_at: string;
  updated_at: string;
}

export interface TenantNotificationSettings {
  tenantId: string;
  email: string | null;
  /** The encrypted webhook URL. Decrypted by the notification service. */
  webhookUrlEncrypted: string | null;
  telegramChatId: string | null;
  enabled: boolean;
  /** The monthly/weekly renewal digest by email. */
  digestEmailEnabled: boolean;
  /** Renewal alerts by email. */
  alertEmailEnabled: boolean;
  updatedAt: string;
}

export type EmailKind = 'digest' | 'alerts';

const on = (value: number | boolean | null | undefined): boolean =>
  value === undefined || value === null || value === true || value === 1;

function settingsFromRow(row: TenantNotificationSettingsRow): TenantNotificationSettings {
  return {
    tenantId: row.tenant_id,
    email: row.email,
    webhookUrlEncrypted: row.webhook_url_encrypted,
    telegramChatId: row.telegram_chat_id,
    enabled: row.enabled === true || row.enabled === 1,
    digestEmailEnabled: on(row.digest_email_enabled),
    alertEmailEnabled: on(row.alert_email_enabled),
    updatedAt: row.updated_at,
  };
}

/**
 * Where a tenant wants to be told about its own domains.
 *
 * One row per tenant. Control-plane table: the row is read before the
 * tenant context is established (the scheduler resolves the channels of
 * the tenant it is about to run a job for), and it holds a secret (the
 * webhook URL) that is encrypted with the operator master key.
 */
export class TenantNotificationSettingsRepository {
  readonly #db: DatabaseProvider;

  constructor(db: DatabaseProvider) {
    this.#db = db;
  }

  async findByTenant(tenantId: string): Promise<TenantNotificationSettings | undefined> {
    const row = await this.#db.queryOne<TenantNotificationSettingsRow>(
      'SELECT * FROM tenant_notification_settings WHERE tenant_id = ?',
      [tenantId],
    );
    return row ? settingsFromRow(row) : undefined;
  }

  /** The settings of every tenant that has at least one channel. */
  async listEnabled(): Promise<TenantNotificationSettings[]> {
    const rows = await this.#db.query<TenantNotificationSettingsRow>(
      'SELECT * FROM tenant_notification_settings WHERE enabled = 1',
    );
    return rows.map(settingsFromRow);
  }

  async save(input: {
    tenantId: string;
    email: string | null;
    webhookUrlEncrypted: string | null;
    telegramChatId: string | null;
    enabled: boolean;
  }): Promise<void> {
    await this.#db.exec(
      `INSERT INTO tenant_notification_settings
         (tenant_id, email, webhook_url_encrypted, telegram_chat_id, enabled, updated_at)
       VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(tenant_id) DO UPDATE SET
         email = excluded.email,
         webhook_url_encrypted = excluded.webhook_url_encrypted,
         telegram_chat_id = excluded.telegram_chat_id,
         enabled = excluded.enabled,
         updated_at = CURRENT_TIMESTAMP`,
      [
        input.tenantId,
        input.email,
        input.webhookUrlEncrypted,
        input.telegramChatId,
        input.enabled ? 1 : 0,
      ],
    );
  }

  /** The token of the one-click unsubscribe link; created with the row if needed. */
  async unsubscribeToken(tenantId: string, fresh: () => string): Promise<string> {
    const row = await this.#db.queryOne<{ unsubscribe_token: string | null }>(
      'SELECT unsubscribe_token FROM tenant_notification_settings WHERE tenant_id = ?',
      [tenantId],
    );
    if (row?.unsubscribe_token) return row.unsubscribe_token;
    const token = fresh();
    if (row) {
      await this.#db.exec(
        'UPDATE tenant_notification_settings SET unsubscribe_token = ? WHERE tenant_id = ?',
        [token, tenantId],
      );
    } else {
      await this.#db.exec(
        'INSERT INTO tenant_notification_settings (tenant_id, unsubscribe_token) VALUES (?, ?)',
        [tenantId, token],
      );
    }
    return token;
  }

  async findTenantByUnsubscribeToken(token: string): Promise<string | undefined> {
    const row = await this.#db.queryOne<{ tenant_id: string }>(
      'SELECT tenant_id FROM tenant_notification_settings WHERE unsubscribe_token = ?',
      [token],
    );
    return row?.tenant_id;
  }

  async setEmailEnabled(tenantId: string, kind: EmailKind, enabled: boolean): Promise<void> {
    const column = kind === 'digest' ? 'digest_email_enabled' : 'alert_email_enabled';
    await this.#db.exec(
      `INSERT INTO tenant_notification_settings (tenant_id, ${column}) VALUES (?, ?)
       ON CONFLICT(tenant_id) DO UPDATE SET ${column} = excluded.${column},
         updated_at = CURRENT_TIMESTAMP`,
      [tenantId, enabled ? 1 : 0],
    );
  }

  /** Set (or clear, with null) the secret of the calendar feed. */
  async setCalendarToken(tenantId: string, token: string | null): Promise<void> {
    await this.#db.exec(
      `INSERT INTO tenant_notification_settings (tenant_id, calendar_token) VALUES (?, ?)
       ON CONFLICT(tenant_id) DO UPDATE SET calendar_token = excluded.calendar_token,
         updated_at = CURRENT_TIMESTAMP`,
      [tenantId, token],
    );
  }

  async findTenantByCalendarToken(token: string): Promise<string | undefined> {
    const row = await this.#db.queryOne<{ tenant_id: string }>(
      'SELECT tenant_id FROM tenant_notification_settings WHERE calendar_token = ?',
      [token],
    );
    return row?.tenant_id;
  }

  async delete(tenantId: string): Promise<boolean> {
    const result = await this.#db.exec(
      'DELETE FROM tenant_notification_settings WHERE tenant_id = ?',
      [tenantId],
    );
    return result.changes > 0;
  }
}
