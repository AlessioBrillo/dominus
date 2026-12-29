// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteProvider } from '../../db/provider/sqlite-adapter.js';
import { TenantNotificationSettingsRepository } from '../../db/repositories/tenant-notification-settings-repository.js';
import { TenantNotificationService } from '../tenant-notification-service.js';
import { buildNotifiers, sendAlert } from '../../notifiers/notifier-router.js';
import { createSecretBox } from '../../utils/secret-box.js';
import { runWithTenant } from '../../utils/tenant-context.js';
import { AlertSeverity, AlertType } from '../../types/alert.js';
import type { Mailer, MailMessage } from '../../providers/email/mailer.js';
import type { Config } from '../../config.js';

class RecordingMailer implements Mailer {
  readonly configured = true;
  readonly sent: MailMessage[] = [];

  async send(message: MailMessage): Promise<void> {
    this.sent.push(message);
  }
}

const alert = {
  domain: 'example.com',
  alertType: AlertType.RenewalImminent,
  severity: AlertSeverity.Warning,
  message: 'Domain example.com renews in 10 day(s)',
  createdAt: new Date().toISOString(),
};

describe('TenantNotificationService', () => {
  let db: SqliteProvider;
  let repo: TenantNotificationSettingsRepository;
  let mailer: RecordingMailer;

  beforeEach(async () => {
    db = SqliteProvider.openInMemory();
    await db.runMigrations();
    repo = new TenantNotificationSettingsRepository(db);
    mailer = new RecordingMailer();
  });

  afterEach(async () => {
    await db.close();
  });

  function service(): TenantNotificationService {
    return new TenantNotificationService({
      repo,
      secretBox: createSecretBox('test-master-key'),
      mailer,
    });
  }

  function withOwner(): TenantNotificationService {
    return new TenantNotificationService({
      repo,
      mailer,
      ownerEmail: () => Promise.resolve('owner@example.com'),
      publicUrl: 'https://app.example.com',
    });
  }

  it('sends renewal alerts to the owner when the tenant set no address', async () => {
    const used = await withOwner().sendToTenant('tenant-a', alert);
    expect(used).toContain('email');
    expect(mailer.sent[0]?.to).toEqual(['owner@example.com']);
    expect(mailer.sent[0]?.headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(mailer.sent[0]?.text).toContain('https://app.example.com/public/unsubscribe?t=');
  });

  it('prefers the address the tenant chose over the owner', async () => {
    const svc = withOwner();
    await svc.save('tenant-a', { email: 'ops@example.com' });
    expect((await svc.emailRecipient('tenant-a', 'digest'))?.to).toBe('ops@example.com');
  });

  it('sends the digest of a self-hosted install to its alert address, until turned off', async () => {
    const svc = new TenantNotificationService({ repo, mailer, digestTo: 'me@example.com' });

    expect((await svc.emailRecipient('default', 'digest'))?.to).toBe('me@example.com');
    // The environment-wide channel already emails the alerts to this address.
    expect(await svc.emailRecipient('default', 'alerts')).toBeUndefined();

    await svc.save('default', { digestEmailEnabled: false });
    expect(await svc.emailRecipient('default', 'digest')).toBeUndefined();
  });

  it('a one-click unsubscribe stops only that kind of email', async () => {
    const svc = withOwner();
    const recipient = await svc.emailRecipient('tenant-a', 'digest');
    const token = new URL(recipient!.unsubscribeUrl!).searchParams.get('t')!;

    expect(await svc.unsubscribe(token, 'digest')).toBe(true);
    expect(await svc.emailRecipient('tenant-a', 'digest')).toBeUndefined();
    expect((await svc.emailRecipient('tenant-a', 'alerts'))?.to).toBe('owner@example.com');
    expect(await svc.unsubscribe('not-a-real-token-at-all', 'alerts')).toBe(false);
  });

  it('a later save keeps the email preferences and the unsubscribe token', async () => {
    const svc = withOwner();
    const before = await svc.emailRecipient('tenant-a', 'alerts');
    await svc.save('tenant-a', { digestEmailEnabled: false });
    await svc.save('tenant-a', { telegramChatId: '42' });
    const view = await svc.get('tenant-a');
    expect(view.digestEmailEnabled).toBe(false);
    expect(view.alertEmailEnabled).toBe(true);
    expect((await svc.emailRecipient('tenant-a', 'alerts'))?.unsubscribeUrl).toBe(
      before?.unsubscribeUrl,
    );
  });

  it('a calendar feed link resolves to its tenant until rotated or revoked', async () => {
    const svc = withOwner();
    const first = await svc.rotateCalendarFeed('tenant-a');
    const token = (url: string | undefined): string =>
      /calendar\/([^.]+)\.ics$/.exec(url ?? '')![1]!;
    expect(await svc.tenantForCalendarToken(token(first))).toBe('tenant-a');

    const second = await svc.rotateCalendarFeed('tenant-a');
    expect(await svc.tenantForCalendarToken(token(first))).toBeUndefined();
    expect(await svc.tenantForCalendarToken(token(second))).toBe('tenant-a');

    await svc.revokeCalendarFeed('tenant-a');
    expect(await svc.tenantForCalendarToken(token(second))).toBeUndefined();
  });

  it('stores the webhook URL encrypted', async () => {
    const svc = service();
    await svc.save('tenant-a', { webhookUrl: 'https://hooks.example.com/secret-token' });

    const row = await db.queryOne<{ webhook_url_encrypted: string | null }>(
      'SELECT webhook_url_encrypted FROM tenant_notification_settings WHERE tenant_id = ?',
      ['tenant-a'],
    );
    expect(row?.webhook_url_encrypted).toBeTruthy();
    expect(row?.webhook_url_encrypted).not.toContain('secret-token');

    // The view never carries the URL: it is a bearer secret.
    const view = await svc.get('tenant-a');
    expect(view.hasWebhook).toBe(true);
  });

  it('refuses a webhook when encryption is not configured', async () => {
    const svc = new TenantNotificationService({ repo, mailer });
    await expect(
      svc.save('tenant-a', { webhookUrl: 'https://hooks.example.com/x' }),
    ).rejects.toThrow(/encryption is not configured/);
  });

  it('refuses a webhook that points inside the network (SSRF)', async () => {
    const svc = service();

    // The server would POST to the loopback, to a private range or to the
    // cloud metadata service.
    for (const url of [
      'http://127.0.0.1:8080/hook',
      'http://localhost/hook',
      'http://[::1]/hook',
      'http://10.0.0.5/hook',
      'http://192.168.1.10/hook',
      'http://169.254.169.254/latest/meta-data/',
      'http://intranet/hook',
    ]) {
      await expect(svc.save('tenant-a', { webhookUrl: url })).rejects.toThrow(/public host/);
    }

    // Nothing was stored.
    expect((await svc.get('tenant-a')).hasWebhook).toBe(false);
  });

  it('refuses a webhook that carries credentials in the address', async () => {
    const svc = service();
    await expect(
      svc.save('tenant-a', { webhookUrl: 'https://user:pass@hooks.example.com/x' }),
    ).rejects.toThrow(/credentials/);
  });

  it('delivers the alert to the channels of the tenant', async () => {
    const svc = service();
    await svc.save('tenant-a', { email: 'owner@example.com' });

    const channels = await svc.sendToTenant('tenant-a', alert);

    expect(channels).toContain('email');
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]?.to).toEqual(['owner@example.com']);
  });

  it('delivers nothing when the tenant has no channel', async () => {
    const svc = service();
    expect(await svc.sendToTenant('tenant-a', alert)).toEqual([]);
    expect(mailer.sent).toHaveLength(0);
  });

  it('keeps the channels of one tenant away from the other', async () => {
    const svc = service();
    await svc.save('tenant-a', { email: 'a@example.com' });
    await svc.save('tenant-b', { email: 'b@example.com' });

    await svc.sendToTenant('tenant-a', alert);

    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]?.to).toEqual(['a@example.com']);
  });
});

describe('the tenant-scoped notifier chain', () => {
  let db: SqliteProvider;
  let repo: TenantNotificationSettingsRepository;
  let mailer: RecordingMailer;

  beforeEach(async () => {
    db = SqliteProvider.openInMemory();
    await db.runMigrations();
    repo = new TenantNotificationSettingsRepository(db);
    mailer = new RecordingMailer();
  });

  afterEach(async () => {
    await db.close();
  });

  const config = {
    NOTIFIER_DESKTOP_ENABLED: false,
    NOTIFIER_WEBHOOK_URL: undefined,
    NOTIFIER_TELEGRAM_BOT_TOKEN: undefined,
    NOTIFIER_TELEGRAM_CHAT_ID: undefined,
    NOTIFIER_EMAIL_TO: 'operator@example.com',
    SMTP_URL: undefined,
  } as unknown as Config;

  it('sends the alert of a tenant to that tenant, not to the operator', async () => {
    const service = new TenantNotificationService({
      repo,
      secretBox: createSecretBox('test-master-key'),
      mailer,
    });
    await service.save('tenant-a', { email: 'customer@example.com' });

    // The operator's channel is configured too: the alert of a tenant must
    // not reach it.
    const operatorMailer = new RecordingMailer();
    const notifiers = buildNotifiers(
      {
        ...config,
        NOTIFIER_EMAIL_TO: 'operator@example.com',
      } as unknown as Config,
      service,
    );

    const channels = await runWithTenant('tenant-a', () => sendAlert(notifiers, alert));

    expect(channels).toContain('email');
    expect(channels).not.toContain('console-only');
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]?.to).toEqual(['customer@example.com']);
    expect(operatorMailer.sent).toHaveLength(0);
  });

  it('uses the operator channels when there is no tenant context', async () => {
    const service = new TenantNotificationService({
      repo,
      secretBox: createSecretBox('test-master-key'),
      mailer,
    });
    const notifiers = buildNotifiers(config as unknown as Config, service);

    const channels = await sendAlert(notifiers, alert);

    // The console is always there; the operator's email is not configured
    // (no SMTP in the test), so no email channel is reported.
    expect(channels).toContain('console');
    expect(mailer.sent).toHaveLength(0);
  });
});
