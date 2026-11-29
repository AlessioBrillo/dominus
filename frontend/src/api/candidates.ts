// SPDX-License-Identifier: AGPL-3.0-only
import { api } from './client.js';
import type { Candidate, PipelineRun } from '../types/domain.js';

export interface CandidateListResponse {
  candidates: Candidate[];
}

export interface CloseoutEntryInput {
  domain: string;
  domainAge?: number;
  backlinks?: number;
  waybackSnapshots?: number;
}

export interface RunPipelineRequest {
  keywords?: string[];
  brandableNames?: string[];
  closeoutDomains?: string[];
  closeoutEntries?: CloseoutEntryInput[];
}

export interface RunPipelineResponse {
  runId: string;
  recommended: Candidate[];
  stageSummary: Record<string, { passed: number; filtered: number; durationMs: number }>;
  totalDurationMs: number;
}

export async function fetchCandidates(runId?: string): Promise<Candidate[]> {
  const query = runId ? `?runId=${encodeURIComponent(runId)}` : '';
  const data = await api.get<CandidateListResponse>(`/candidates${query}`);
  return data.candidates;
}

export async function runPipeline(input: RunPipelineRequest): Promise<RunPipelineResponse> {
  return api.post<RunPipelineResponse>('/candidates/run', input);
}

export interface PassCandidateResponse {
  ok: boolean;
}

/** Records a first-party pass decision; it does not delete the candidate. */
export async function passCandidate(domain: string): Promise<PassCandidateResponse> {
  return api.post<PassCandidateResponse>(`/candidates/${encodeURIComponent(domain)}/pass`);
}

export async function fetchRuns(): Promise<PipelineRun[]> {
  const data = await api.get<{ runs: PipelineRun[] }>('/runs');
  return data.runs;
}
