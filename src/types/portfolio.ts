// SPDX-License-Identifier: AGPL-3.0-only
export enum Verdict {
  Keep = 'keep',
  Drop = 'drop',
  Reprice = 'reprice',
}

export interface RenewalClockData {
  domain: string;
  renewalDate: string;
  daysUntilRenewal: number;
  renewalCost: number;
}

export interface PortfolioEntry {
  id?: number;
  domain: string;
  tld: string;
  acquiredAt: string;
  renewalDate: string;
  acquisitionCost: number;
  renewalCost: number;
  /** ISO 4217 code the registrar billed in; euro figures are derived with a dated rate. */
  renewalCurrency?: string | undefined;
  registrar: string;
  currentScore?: number | undefined;
  suggestedListPrice?: number | undefined;
  verdict: Verdict;
  verdictReason?: string | undefined;
  verdictUpdatedAt?: string | undefined;
  notes?: string | undefined;
  lastRdapVerifiedAt?: string | undefined;
  lastWhoisRenewalDate?: string | undefined;
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
}

export interface AddPortfolioEntryInput {
  domain: string;
  tld: string;
  acquiredAt: string;
  renewalDate: string;
  acquisitionCost: number;
  renewalCost: number;
  renewalCurrency?: string | undefined;
  registrar: string;
  notes?: string | undefined;
}
