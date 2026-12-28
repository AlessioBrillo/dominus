// SPDX-License-Identifier: AGPL-3.0-only
import { api } from './client.js';
import type { PortfolioEntry } from '../types/domain.js';

export interface PortfolioListResponse {
  portfolio: PortfolioEntry[];
}

/** The API wraps each entry in a renewal-clock envelope: `{ entry, renewalClock }`. */
export function fetchPortfolioEntries(signal?: AbortSignal): Promise<PortfolioEntry[]> {
  return api
    .get<{
      portfolio: Array<{
        entry: PortfolioEntry;
        renewalClock: unknown;
        renewalEur?: NonNullable<PortfolioEntry['renewalEur']>;
      }>;
    }>('/portfolio', signal)
    .then((data) =>
      data.portfolio.map(({ entry, renewalEur }) =>
        renewalEur ? { ...entry, renewalEur } : entry,
      ),
    );
}

export function fetchPortfolio(): Promise<PortfolioListResponse> {
  return fetchPortfolioEntries().then((portfolio) => ({ portfolio }));
}

export type RegistrarImportKind =
  'godaddy' | 'namecheap' | 'cloudflare' | 'dynadot' | 'porkbun' | 'canonical';
export type ImportDateFormat = 'mdy' | 'dmy';

export interface PortfolioImportRow {
  domain: string;
  renewalDate: string;
  renewalCost: number;
  renewalCurrency?: string;
  registrar?: string;
  /** The file had no price: the cost is the declared default. */
  costIsDefault?: boolean;
}

interface RenewalFacts {
  renewalDate: string;
  renewalCost: number;
  renewalCurrency: string;
}

/** What the import would do to the domains already tracked. */
export interface ImportComparison {
  added: number;
  changed: Array<{ domain: string; from: RenewalFacts; to: RenewalFacts }>;
  missing: string[];
  archived: string[];
}

export interface PortfolioImportPreviewResponse {
  ok: boolean;
  registrar?: RegistrarImportKind;
  rows: PortfolioImportRow[];
  warnings: string[];
  error?: string;
  comparison?: ImportComparison;
}

/** Dry-run: normalise a registrar export without writing anything. */
export function previewPortfolioImport(input: {
  csv: string;
  registrar: RegistrarImportKind;
  defaultRenewalCost: number;
  dateFormat?: ImportDateFormat | undefined;
  defaultCurrency?: string | undefined;
}): Promise<PortfolioImportPreviewResponse> {
  return api.post<PortfolioImportPreviewResponse>('/portfolio/import/preview', input);
}

export interface PortfolioImportResponse {
  imported: number;
  updated?: number;
  overLimit?: { count: number; limitValue: number | null };
  errors: Array<{ domain: string; error: string }>;
}

/** Import registrar renewal dates: never guess a date or a cost. */
export function importPortfolio(domains: PortfolioImportRow[]): Promise<PortfolioImportResponse> {
  return api.post<PortfolioImportResponse>('/portfolio/import', { domains });
}

/** The answer to "did you renew it?" once the renewal date has passed. */
export function confirmRenewal(domain: string, renewed: boolean): Promise<{ ok: boolean }> {
  return api.post<{ ok: boolean }>(`/portfolio/${encodeURIComponent(domain)}/renewal`, { renewed });
}

export interface RescoreResponse {
  totalDurationMs: number;
  results: Array<{
    domain: string;
    calibratedScore: number;
    suggestedListPrice: number;
    expectedValue: number;
    confidence: number;
    trademarkClear: boolean;
    trademarkVerdict: string;
    error?: string;
  }>;
}

export function rescorePortfolio(): Promise<RescoreResponse> {
  return api.post<RescoreResponse>('/portfolio/rescore');
}

export function refreshVerdicts(): Promise<{ ok: boolean }> {
  return api.post<{ ok: boolean }>('/portfolio/verdicts');
}

export interface UpdateVerdictInput {
  verdict: 'keep' | 'drop' | 'reprice';
  notes?: string;
}

export function updateVerdict(domain: string, input: UpdateVerdictInput): Promise<{ ok: boolean }> {
  return api.patch<{ ok: boolean }>(`/portfolio/${encodeURIComponent(domain)}/verdict`, input);
}

export type Decision = 'keep' | 'drop' | 'reprice';

/** Domains one group request can carry; the server refuses more. */
export const MAX_GROUP = 500;

/** One decision for a group; `null` withdraws it. */
export function decide(input: {
  domains: string[];
  decision: Decision | null;
  reason?: string;
}): Promise<{ decided: number }> {
  return api.post<{ decided: number }>('/portfolio/decisions', input);
}

/** Auto-renew is off for these decided drops: record the saving. */
export function confirmDrops(domains: string[]): Promise<{ dropped: string[] }> {
  return api.post<{ dropped: string[] }>('/portfolio/decisions/confirm-drops', { domains });
}

export function removeFromPortfolio(domain: string): Promise<void> {
  return api.delete<void>(`/portfolio/${encodeURIComponent(domain)}`);
}

export interface UpdatePortfolioEntryInput {
  notes?: string;
  renewalDate?: string;
  acquisitionCost?: number;
  renewalCost?: number;
  /** `null` clears it. */
  askingPriceEur?: number | null;
}

export function updatePortfolioEntry(
  domain: string,
  input: UpdatePortfolioEntryInput,
): Promise<{ ok: boolean }> {
  return api.patch<{ ok: boolean }>(`/portfolio/${encodeURIComponent(domain)}`, input);
}

export interface RenewalSavingsResponse {
  /** Money actually avoided. Never a projection. */
  realisedAvoidedRenewalEur: number;
  count: number;
  /** Avoided renewals with no exchange rate when recorded: not in the total. */
  unconvertedCount?: number;
  available: boolean;
  events: Array<{
    domain: string;
    occurredAt: string;
    renewalDate: string;
    amountEur: number;
    native?: { amount: number; currency: string; rate: number; rateDate: string };
  }>;
}

export function fetchRenewalSavings(signal?: AbortSignal): Promise<RenewalSavingsResponse> {
  return api.get<RenewalSavingsResponse>('/portfolio/renewal-savings', signal);
}
