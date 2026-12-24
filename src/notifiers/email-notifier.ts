// SPDX-License-Identifier: AGPL-3.0-only
import type { Notifier, NotifierChannel } from './notifier.js';
import type { Notification } from '../types/alert.js';
import type { Mailer } from '../providers/email/mailer.js';

export interface EmailNotifierConfig {
  mailer: Mailer;
  /** Recipients of every alert on this channel. */
  to: string[];
  /** One-click unsubscribe link, printed in the body and sent as headers. */
  unsubscribeUrl?: string | undefined;
  headers?: Record<string, string> | undefined;
}

export class EmailNotifier implements Notifier {
  readonly channel: NotifierChannel = 'email';

  constructor(private readonly config: EmailNotifierConfig) {}

  async send(alert: Notification): Promise<void | false> {
    try {
      await this.config.mailer.send({
        to: this.config.to,
        subject: alert.alerts
          ? `[DOMINUS ${alert.severity}] ${alert.message}`
          : `[DOMINUS ${alert.severity}] ${alert.domain}: ${alert.alertType}`,
        text: [
          alert.message,
          alert.details ?? '',
          `Time: ${alert.createdAt ?? ''}`,
          this.config.unsubscribeUrl
            ? `Stop renewal alerts by email: ${this.config.unsubscribeUrl}`
            : '',
        ]
          .filter((line) => line !== '')
          .join('\n\n'),
        ...(this.config.headers ? { headers: this.config.headers } : {}),
      });
    } catch (err) {
      // Like the other notifiers: a delivery failure must never break the run.
      process.stderr.write(
        `Email failed for ${alert.domain}: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      return false;
    }
  }
}
