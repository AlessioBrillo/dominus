// SPDX-License-Identifier: AGPL-3.0-only
import { useQuery } from '@tanstack/react-query';
import { fetchRenewalSavings } from '@/api/portfolio';
import { queryKeys } from './query-keys';

/**
 * Money already avoided by recorded drops. Never a projection: a drop counts
 * only when it happened before the renewal date and was not reversed.
 */
export function useRenewalSavings() {
  return useQuery({
    queryKey: queryKeys.portfolio.renewalSavings(),
    queryFn: () => fetchRenewalSavings(),
    staleTime: 30_000,
  });
}
