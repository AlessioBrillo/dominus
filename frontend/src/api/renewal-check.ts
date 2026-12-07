// SPDX-License-Identifier: AGPL-3.0-only
import { api } from './client';

export interface RenewalCheckRow {
  domain: string;
  renewalCost: number;
}

export interface RenewalCheckResult {
  rows: Array<{ domain: string; verdict: string; reason: string; renewalCost: number }>;
  projectedSaving: number;
}

export function checkRenewals(rows: RenewalCheckRow[]): Promise<RenewalCheckResult> {
  return api.post<RenewalCheckResult>('/public/renewal-check', { rows });
}
