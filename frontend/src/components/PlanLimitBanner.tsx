// SPDX-License-Identifier: AGPL-3.0-only
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { fetchUsageHistory } from '@/api/usage';
import { useLegalContent } from '@/hooks/useLegalContent';

/** Says so when the domain allowance is full: anything further is not analysed. */
export function PlanLimitBanner() {
  const status = useLegalContent().data?.status;
  const hosted = status === 'cloud_free' || status === 'cloud_paid';
  const { data } = useQuery({
    queryKey: ['usage', 'current'],
    queryFn: () => fetchUsageHistory(1),
    enabled: hosted,
  });
  const plan = data?.[0]?.plan;
  const domains = data?.[0]?.usage.domains_tracked;
  if (!hosted || !domains?.limitValue || domains.currentUsage < domains.limitValue) return null;

  return (
    <p role="status" className="rounded-lg border border-border bg-bg-elevated p-3 text-sm">
      {domains.currentUsage > domains.limitValue
        ? `${String(domains.currentUsage - domains.limitValue)} of your domains are not monitored: your plan watches the ${String(domains.limitValue)} renewing first. The others keep their data but get no reminder and no rescore.`
        : `Your plan covers ${String(domains.limitValue)} domains and all of them are used. Domains beyond that get no verdict and no renewal reminder.`}{' '}
      {status === 'cloud_paid' ? (
        <Link to="/billing" className="underline">
          {plan === 'free'
            ? 'See the paid plans'
            : plan === 'pro'
              ? 'See Portfolio'
              : 'See billing'}
        </Link>
      ) : (
        'Larger plans are not on sale yet: tell us through Feedback if you need one.'
      )}
    </p>
  );
}
