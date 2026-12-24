// SPDX-License-Identifier: AGPL-3.0-only
export enum Verdict {
  Keep = 'keep',
  Drop = 'drop',
  Reprice = 'reprice',
  /** The engine has no evidence to decide on. Never a decision of the person. */
  Undecided = 'undecided',
}

/** How a domain left the portfolio. The row stays, archived. */
export type ClosedAs = 'dropped' | 'sold' | 'expired';

/** Registrations renew by whole years: a larger move is a new cycle, not a correction. */
export const NEW_CYCLE_MS = 180 * 86_400_000;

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
  /** False when neither sales nor measured demand back the score; absent until rescored. */
  hasMarketEvidence?: boolean | undefined;
  /** What the owner asks for the domain; never proposed by the engine. */
  askingPriceEur?: number | undefined;
  /** The engine's opinion, recomputed by every rescore. */
  verdict: Verdict;
  verdictReason?: string | undefined;
  verdictUpdatedAt?: string | undefined;
  /** What the person decided for the current renewal; never touched by the engine. */
  decision?: Verdict | undefined;
  decisionReason?: string | undefined;
  decidedAt?: string | undefined;
  /** Set when the domain was dropped, sold or expired: archived, not monitored. */
  closedAt?: string | undefined;
  closedAs?: ClosedAs | undefined;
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
