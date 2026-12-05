// SPDX-License-Identifier: AGPL-3.0-only
import { api } from './client.js';
import type { ScoreResult } from '../types/domain.js';

export interface ScoreQuery {
  closeout?: boolean;
  age?: number;
  backlinks?: number;
  wayback?: number;
}

/** The structured decision produced by the backend contract, not a local re-derivation. */
export interface DecisionView {
  domain: string;
  verdict: 'BUY' | 'PASS';
  recommended: boolean;
  range: {
    basis: 'comps' | 'unavailable';
    compsCount: number;
    lowEur: number;
    likelyEur: number;
    highEur: number;
  };
  rangeText: string;
  monetaryFiguresAllowed: boolean;
  expectedValue: number | null;
  suggestedBuyMax: number | null;
  suggestedListPrice: number | null;
  confidence: number;
  signalQuality: Array<{ name: string; quality?: string }>;
  missingEvidence: string[];
  rationale: string;
}

export interface ScoreResponse {
  domain: string;
  score: ScoreResult;
  decision: DecisionView;
  trademark?: {
    verdict: string;
    verifiedSources: string[];
    matchedMark?: string;
    usptoFailed?: boolean;
    partial?: boolean;
  };
}

export function scoreDomain(domain: string, query?: ScoreQuery): Promise<ScoreResponse> {
  const params = new URLSearchParams();
  if (query?.closeout) params.set('closeout', 'true');
  if (query?.age !== undefined) params.set('age', String(query.age));
  if (query?.backlinks !== undefined) params.set('backlinks', String(query.backlinks));
  if (query?.wayback !== undefined) params.set('wayback', String(query.wayback));
  const qs = params.toString();
  return api.get<ScoreResponse>(`/score/${encodeURIComponent(domain)}${qs ? `?${qs}` : ''}`);
}
