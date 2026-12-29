// SPDX-License-Identifier: AGPL-3.0-only
import type { TenantNotificationSettingsRepository } from '../db/repositories/tenant-notification-settings-repository.js';
import type { Mailer } from '../providers/email/mailer.js';
import type { SecretBox } from '../utils/secret-box.js';
import type { Notifier, NotifierChannel } from '../notifiers/notifier.js';
import { EmailNotifier } from '../notifiers/email-notifier.js';
import { WebhookNotifier } from '../notifiers/webhook-notifier.js';
import { TelegramNotifier } from '../notifiers/telegram-notifier.js';
import type { Notification } from '../types/alert.js';
import { isPubliclyRoutableHost } from '../utils/public-host.js';
import { getLogger } from '../logger.js';
import { randomBytes } from 'node:crypto';
import type { EmailKind } from '../db/repositories/tenant-notification-settings-repository.js';

const logger = getLogger();

export interface TenantNotificationView {
  tenantId: string;
  email: string | null;
  /** The webhook URL is never returned: it authenticates the receiver. */
  hasWebhook: boolean;
  telegramChatId: string | null;
  enabled: boolean;
  digestEmailEnabled: boolean;
  alertEmailEnabled: boolean;
}

/** Where a recurring email goes, and how the recipient stops it. */
export interface EmailRecipient {
  to: string;
  /** The one-click unsubscribe link, when the public URL is known. */
  unsubscribeUrl?: string | undefined;
  headers?: Record<string, string> | undefined;
}

export interface TenantNotificationServiceDeps {
  repo: TenantNotificationSettingsRepository;
  /** Encrypts/decrypts the webhook URL. Absent = no webhook can be stored. */
  secretBox?: SecretBox | undefined;
  /** The mail transport. Absent or unconfigured = no email can be sent. */
  mailer?: Mailer | undefined;
  /** The operator's Telegram bot. The tenant only chooses the chat. */
  telegramBotToken?: string | undefined;
  /** Browser push, when VAPID keys are configured (ADR-0116). */
  pushNotifier?: Notifier | undefined;
  /**
   * The verified email of the workspace owner. Used when the tenant set no
   * address: otherwise nobody ever receives a renewal alert by email.
   */
  ownerEmail?: ((tenantId: string) => Promise<string | undefined>) | undefined;
  /**
   * Digest address of a self-hosted install, which has no account email. Not
   * for alerts: the environment-wide channel already sends those there.
   */
  digestTo?: string | undefined;
  /** Public origin of the app, for the unsubscribe link (PUBLIC_APP_URL). */
  publicUrl?: string | undefined;
}

export class TenantNotificationSettingsError extends Error {
  readonly code = 'NOTIFICATION_SETTINGS_INVALID';
  constructor(message: string) {
    super(message);
    this.name = 'TenantNotificationSettingsError';
  }
}

/**
 * The notification channels of a tenant.
 *
 * Until now the channels were built once from the operator's environment:
 * every alert of every tenant went to the operator, and the customer never
 * heard about the renewal of their own domain. This service reads the
 * channels of the tenant the alert belongs to, and the notifier router
 * sends the alert there instead of to the operator.
 */
export class TenantNotificationService {
  readonly #deps: TenantNotificationServiceDeps;

  constructor(deps: TenantNotificationServiceDeps) {
    this.#deps = deps;
  }

  async get(tenantId: string): Promise<TenantNotificationView> {
    const settings = await this.#deps.repo.findByTenant(tenantId);
    if (!settings) {
      return {
        tenantId,
        email: null,
        hasWebhook: false,
        telegramChatId: null,
        enabled: true,
        digestEmailEnabled: true,
        alertEmailEnabled: true,
      };
    }
    return {
      tenantId,
      email: settings.email,
      hasWebhook: settings.webhookUrlEncrypted !== null,
      telegramChatId: settings.telegramChatId,
      enabled: settings.enabled,
      digestEmailEnabled: settings.digestEmailEnabled,
      alertEmailEnabled: settings.alertEmailEnabled,
    };
  }

  /**
   * The recipient of a recurring email of this kind, or undefined when the
   * tenant turned it off or no address is known. The tenant's own address
   * wins; the owner's verified address is the default.
   */
  async emailRecipient(tenantId: string, kind: EmailKind): Promise<EmailRecipient | undefined> {
    const settings = await this.#deps.repo.findByTenant(tenantId);
    if (settings && !settings.enabled) return undefined;
    if (
      settings &&
      !(kind === 'digest' ? settings.digestEmailEnabled : settings.alertEmailEnabled)
    ) {
      return undefined;
    }
    let to = settings?.email ?? undefined;
    if (!to && this.#deps.ownerEmail) {
      try {
        to = await this.#deps.ownerEmail(tenantId);
      } catch (err) {
        logger.warn({ err, tenantId }, 'Could not resolve the owner email');
      }
    }
    if (!to && kind === 'digest') to = this.#deps.digestTo;
    if (!to) return undefined;
    if (!this.#deps.publicUrl) return { to };

    const token = await this.#deps.repo.unsubscribeToken(tenantId, () =>
      randomBytes(24).toString('base64url'),
    );
    const unsubscribeUrl = `${this.#deps.publicUrl.replace(/\/$/, '')}/public/unsubscribe?t=${token}&kind=${kind}`;
    return {
      to,
      unsubscribeUrl,
      headers: {
        'List-Unsubscribe': `<${unsubscribeUrl}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
    };
  }

  /**
   * A new secret URL for the renewal calendar feed; the previous one stops
   * working. Undefined when the public URL of the app is unknown.
   */
  async rotateCalendarFeed(tenantId: string): Promise<string | undefined> {
    if (!this.#deps.publicUrl) return undefined;
    const token = randomBytes(24).toString('base64url');
    await this.#deps.repo.setCalendarToken(tenantId, token);
    return `${this.#deps.publicUrl.replace(/\/$/, '')}/public/calendar/${token}.ics`;
  }

  async revokeCalendarFeed(tenantId: string): Promise<void> {
    await this.#deps.repo.setCalendarToken(tenantId, null);
  }

  async tenantForCalendarToken(token: string): Promise<string | undefined> {
    return this.#deps.repo.findTenantByCalendarToken(token);
  }

  /** One-click unsubscribe: the token can only turn email off. */
  async unsubscribe(token: string, kind: EmailKind): Promise<boolean> {
    const tenantId = await this.#deps.repo.findTenantByUnsubscribeToken(token);
    if (!tenantId) return false;
    await this.#deps.repo.setEmailEnabled(tenantId, kind, false);
    return true;
  }

  /**
   * Store the channels of a tenant.
   *
   * The webhook URL is encrypted: it is a bearer secret of the tenant's
   * receiver. A deployment without a master key cannot store one, and says
   * so instead of storing it in clear.
   */
  async save(
    tenantId: string,
    input: {
      email?: string | null | undefined;
      webhookUrl?: string | null | undefined;
      telegramChatId?: string | null | undefined;
      enabled?: boolean | undefined;
      digestEmailEnabled?: boolean | undefined;
      alertEmailEnabled?: boolean | undefined;
    },
  ): Promise<TenantNotificationView> {
    const current = await this.#deps.repo.findByTenant(tenantId);

    let webhookUrlEncrypted = current?.webhookUrlEncrypted ?? null;
    if (input.webhookUrl !== undefined) {
      if (input.webhookUrl === null || input.webhookUrl === '') {
        webhookUrlEncrypted = null;
      } else {
        if (!this.#deps.secretBox) {
          throw new TenantNotificationSettingsError(
            'A webhook URL cannot be stored: encryption is not configured (set VAULT_ENCRYPTION_KEY)',
          );
        }
        const parsed = new URL(input.webhookUrl);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          throw new TenantNotificationSettingsError('The webhook URL must be an http(s) URL');
        }
        // The URL is chosen by the tenant and fetched by the server: a
        // loopback, private or link-local address would make the platform
        // reach services that only trust the network (SSRF).
        if (parsed.username !== '' || parsed.password !== '') {
          throw new TenantNotificationSettingsError(
            'The webhook URL must not carry credentials in the address',
          );
        }
        if (!isPubliclyRoutableHost(parsed.hostname)) {
          throw new TenantNotificationSettingsError(
            'The webhook URL must point to a public host (not loopback, private or link-local)',
          );
        }
        webhookUrlEncrypted = this.#deps.secretBox.encrypt(input.webhookUrl);
      }
    }

    await this.#deps.repo.save({
      tenantId,
      email: input.email === undefined ? (current?.email ?? null) : input.email,
      webhookUrlEncrypted,
      telegramChatId:
        input.telegramChatId === undefined
          ? (current?.telegramChatId ?? null)
          : input.telegramChatId,
      enabled: input.enabled ?? current?.enabled ?? true,
    });
    if (input.digestEmailEnabled !== undefined) {
      await this.#deps.repo.setEmailEnabled(tenantId, 'digest', input.digestEmailEnabled);
    }
    if (input.alertEmailEnabled !== undefined) {
      await this.#deps.repo.setEmailEnabled(tenantId, 'alerts', input.alertEmailEnabled);
    }

    return this.get(tenantId);
  }

  /** Delete the channels of a tenant (the alerts go nowhere afterwards). */
  async clear(tenantId: string): Promise<boolean> {
    return this.#deps.repo.delete(tenantId);
  }

  /**
   * Send an alert to the channels of the tenant, and return the channels
   * that were used.
   */
  async sendToTenant(tenantId: string, alert: Notification): Promise<NotifierChannel[]> {
    const settings = await this.#deps.repo.findByTenant(tenantId);
    // Push is opt-in through its own subscription rows. Missing settings must
    // not silently disable it: a tenant that only subscribed to push still
    // gets its alerts. An explicit `enabled=false` keeps that meaning.
    if (settings && !settings.enabled) return [];

    const notifiers = this.#buildNotifiers(
      settings ?? null,
      this.#deps.mailer?.configured ? await this.emailRecipient(tenantId, 'alerts') : undefined,
    );
    const used: NotifierChannel[] = [];
    for (const notifier of notifiers) {
      try {
        if ((await notifier.send(alert)) !== false) used.push(notifier.channel);
      } catch (err) {
        logger.warn(
          { err: err instanceof Error ? err.message : String(err), tenantId },
          'TenantNotificationService: a notification channel failed',
        );
      }
    }
    return used;
  }

  #buildNotifiers(
    settings: {
      email: string | null;
      webhookUrlEncrypted: string | null;
      telegramChatId: string | null;
    } | null,
    email: EmailRecipient | undefined,
  ): Notifier[] {
    const notifiers: Notifier[] = [];
    const current = settings ?? { email: null, webhookUrlEncrypted: null, telegramChatId: null };

    // Push subscriptions are the tenant's own opt-ins; there is no extra
    // setting to turn on. The notifier resolves subscriptions per tenant.
    if (this.#deps.pushNotifier) notifiers.push(this.#deps.pushNotifier);

    if (email && this.#deps.mailer?.configured) {
      notifiers.push(
        new EmailNotifier({
          mailer: this.#deps.mailer,
          to: [email.to],
          ...(email.unsubscribeUrl
            ? { unsubscribeUrl: email.unsubscribeUrl, headers: email.headers }
            : {}),
        }),
      );
    }

    if (current.webhookUrlEncrypted) {
      if (!this.#deps.secretBox) {
        logger.warn(
          'TenantNotificationService: the vault is not configured — the webhook channel is skipped',
        );
      } else {
        try {
          const url = this.#deps.secretBox.decrypt(current.webhookUrlEncrypted);
          // No redirects: a public URL that answers 302 to an internal one
          // would bypass the check made when the URL was stored.
          notifiers.push(new WebhookNotifier({ url, followRedirects: false }));
        } catch (err) {
          logger.warn(
            { err: err instanceof Error ? err.message : String(err) },
            'TenantNotificationService: the webhook URL could not be decrypted',
          );
        }
      }
    }

    if (current.telegramChatId && this.#deps.telegramBotToken) {
      notifiers.push(
        new TelegramNotifier({
          botToken: this.#deps.telegramBotToken,
          chatId: current.telegramChatId,
        }),
      );
    }

    return notifiers;
  }
}
