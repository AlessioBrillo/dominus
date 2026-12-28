// SPDX-License-Identifier: AGPL-3.0-only
import { api } from './client.js';
import type { ScoreResult } from '../types/domain.js';

export interface SampleRunResult {
  domain: string;
  score: ScoreResult;
  trademark: {
    verdict: string;
    verifiedSources: string[];
  } | null;
}

export interface SampleRunResponse {
  results: SampleRunResult[];
  sampleCount: number;
}

export interface PortfolioImportDomain {
  domain: string;
  tld: string;
  acquiredAt: string;
  renewalDate: string;
  acquisitionCost: number;
  renewalCost: number;
  renewalCurrency?: string;
  registrar?: string;
  costIsDefault?: boolean;
}

export interface ImportVerdict {
  domain: string;
  verdict: string;
  weightedScore: number;
  expectedValue: number | null;
  confidence: number;
  suggestedBuyMax: number | null;
  suggestedListPrice: number | null;
  /** The comparable-sales range, rendered verbatim when money is withheld. */
  rangeText?: string;
  monetaryFiguresAllowed?: boolean;
  trademarkClear: boolean;
  renewalCost: number;
  renewalCurrency?: string;
}

export interface PortfolioImportResponse {
  imported: number;
  /** Domains already tracked whose renewal facts changed. */
  updated?: number;
  /** Added domains whose verdict the worker is still computing. */
  pending?: number;
  errors?: Array<{ domain: string; error: string }>;
  verdicts: ImportVerdict[];
  summary: {
    keep: number;
    drop: number;
    reprice: number;
    undecided?: number;
    annualSavingsEur: number;
    /** Savings per billing currency: dollars are never added to euros. */
    annualSavingsByCurrency?: Record<string, number>;
  };
  /** Rows left out because the plan allowance is full. */
  overLimit?: { count: number; limitValue: number | null };
}

export interface OnboardingState {
  currentStep: string;
  stepData: Record<string, unknown> | null;
  completedAt: string | null;
}

export function runSample(): Promise<SampleRunResponse> {
  return api.post<SampleRunResponse>('/onboarding/sample-run');
}

export function importPortfolio(
  domains: PortfolioImportDomain[],
): Promise<PortfolioImportResponse> {
  return api.post<PortfolioImportResponse>('/onboarding/portfolio/import', { domains });
}

export function getOnboardingState(): Promise<OnboardingState> {
  return api.get<OnboardingState>('/onboarding/state');
}

export function updateOnboardingState(
  currentStep: string,
  stepData?: Record<string, unknown>,
): Promise<{ currentStep: string; saved: boolean }> {
  return api.patch<{ currentStep: string; saved: boolean }>('/onboarding/state', {
    currentStep,
    stepData,
  });
}
