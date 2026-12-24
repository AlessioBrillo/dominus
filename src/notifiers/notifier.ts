// SPDX-License-Identifier: AGPL-3.0-only
import type { Notification } from '../types/alert.js';

export const NOTIFIER_CHANNELS = [
  'console',
  'desktop',
  'webhook',
  'telegram',
  'email',
  'push',
] as const;
export type NotifierChannel = (typeof NOTIFIER_CHANNELS)[number];

export interface Notifier {
  readonly channel: NotifierChannel;
  /** Resolves to `false` when nobody was reached; it never rejects on a delivery failure. */
  send(alert: Notification): Promise<void | false>;
}
