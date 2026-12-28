// SPDX-License-Identifier: AGPL-3.0-only
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  fetchPortfolio,
  rescorePortfolio,
  refreshVerdicts,
  updateVerdict,
  removeFromPortfolio,
  updatePortfolioEntry,
  importPortfolio,
  confirmRenewal,
  decide,
  confirmDrops,
  type PortfolioImportRow,
  type PortfolioListResponse,
  type RescoreResponse,
  type UpdateVerdictInput,
  type UpdatePortfolioEntryInput,
} from '@/api/portfolio';
import { toast } from 'sonner';
import { queryKeys } from './query-keys';
import type { PortfolioEntry } from '@/types/domain';

export function usePortfolioList() {
  return useQuery({
    queryKey: queryKeys.portfolio.list(),
    queryFn: fetchPortfolio,
    staleTime: 15_000,
    select: (data: PortfolioListResponse) => data.portfolio,
  });
}

export function useImportPortfolio() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (domains: PortfolioImportRow[]) => importPortfolio(domains),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.portfolio.all });
      toast.success(
        `Imported ${data.imported} domains${data.updated ? `, updated ${String(data.updated)}` : ''}`,
      );
      if (data.overLimit) {
        toast.warning(
          `${String(data.overLimit.count)} domain(s) not imported: the plan allowance is full. See Billing.`,
        );
      }
      for (const failure of data.errors) {
        toast.error(`${failure.domain}: ${failure.error}`);
      }
    },
    onError: () => {
      toast.error('Failed to import domains');
    },
  });
}

export function useConfirmRenewal() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ domain, renewed }: { domain: string; renewed: boolean }) =>
      confirmRenewal(domain, renewed),
    onSuccess: (_data, { domain, renewed }) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.portfolio.all });
      queryClient.invalidateQueries({ queryKey: queryKeys.outcomes.all });
      toast.success(renewed ? `${domain} renewed: next cycle` : `${domain} archived`);
    },
    onError: (err: Error) => toast.error(err.message),
  });
}

export function useRescorePortfolio() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: rescorePortfolio,
    onSuccess: (data: RescoreResponse) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.portfolio.all });
      toast.success(`Rescored ${data.results.length} domains in ${data.totalDurationMs}ms`);
    },
    onError: () => {
      toast.error('Failed to rescore portfolio');
    },
  });
}

export function useRefreshVerdicts() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: refreshVerdicts,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.portfolio.all });
      toast.success('Verdicts refreshed');
    },
    onError: () => {
      toast.error('Failed to refresh verdicts');
    },
  });
}

export function useUpdateVerdict() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ domain, input }: { domain: string; input: UpdateVerdictInput }) =>
      updateVerdict(domain, input),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.portfolio.all });
      toast.success(`${variables.domain} → ${variables.input.verdict}`);
    },
    onError: (_err, variables) => {
      toast.error(`Failed to update verdict for ${variables.domain}`);
    },
  });
}

export function useDecide() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: decide,
    onSuccess: (_data, { domains, decision }) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.portfolio.all });
      const what = domains.length === 1 ? domains[0] : `${String(domains.length)} domains`;
      toast.success(decision === null ? `${what}: to decide again` : `${what} → ${decision}`);
    },
    onError: (err: Error) => toast.error(err.message),
  });
}

export function useConfirmDrops() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: confirmDrops,
    onSuccess: ({ dropped }) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.portfolio.all });
      queryClient.invalidateQueries({ queryKey: queryKeys.outcomes.all });
      queryClient.invalidateQueries({ queryKey: queryKeys.analytics.all });
      toast.success(`${String(dropped.length)} drop(s) recorded and archived`);
    },
    onError: (err: Error) => toast.error(err.message),
  });
}

export function useRemoveFromPortfolio() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (domain: string) => removeFromPortfolio(domain),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.portfolio.all });
      toast.success('Domain removed from portfolio');
    },
    onError: () => {
      toast.error('Failed to remove domain');
    },
  });
}

export function useUpdatePortfolioEntry() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ domain, input }: { domain: string; input: UpdatePortfolioEntryInput }) =>
      updatePortfolioEntry(domain, input),
    onSuccess: (_data, variables) => {
      // Put the saved values straight into the cache. A refetch that replaces
      // the row with older values makes inline editors reset mid-edit and
      // silently persist a stale cost.
      queryClient.setQueryData<PortfolioListResponse>(queryKeys.portfolio.list(), (old) =>
        old === undefined
          ? old
          : {
              portfolio: old.portfolio.map((entry) =>
                entry.domain === variables.domain ? { ...entry, ...variables.input } : entry,
              ),
            },
      );
      // No invalidateQueries here: a refetch mid-edit replaces the row and
      // makes the inline editor reset to the old value. The server accepted
      // exactly these fields, so the cache is authoritative for this row.
      toast.success(`${variables.domain} updated`);
    },
    onError: (_err, variables) => {
      toast.error(`Failed to update ${variables.domain}`);
    },
  });
}

export type { PortfolioEntry, PortfolioListResponse, RescoreResponse };
