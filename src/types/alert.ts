// SPDX-License-Identifier: AGPL-3.0-only
export enum AlertType {
  RenewalImminent = 'renewal_imminent',
  RenewalCritical = 'renewal_critical',
  RenewalPastDue = 'renewal_past_due',
  ScoreDropped = 'score_dropped',
  DomainAvailable = 'domain_available',
  SystemError = 'system_error',
}

export enum AlertSeverity {
  Info = 'info',
  Warning = 'warning',
  Critical = 'critical',
  Success = 'success',
}

export interface Notification {
  domain: string;
  alertType: AlertType;
  severity: AlertSeverity;
  message: string;
  details?: string | undefined;
  createdAt?: string | undefined;
  /** Set when one message covers several domains; the fields above are the most urgent one's. */
  alerts?: { domain: string; alertType: AlertType; message: string }[] | undefined;
}

export interface RenewalAlert extends Notification {
  id?: number;
  portfolioEntryId: number;
  acknowledgedAt?: string | undefined;
  notifiedChannels: string[];
  /** The renewal this alert is about: a new date is a new alert. */
  renewalDate?: string | undefined;
}

export interface InsertRenewalAlertInput {
  domain: string;
  portfolioEntryId: number;
  alertType: AlertType;
  severity: AlertSeverity;
  message: string;
  details?: string | undefined;
  renewalDate?: string | undefined;
}

export type AlertChannel = 'console' | 'desktop' | 'webhook' | 'telegram';
