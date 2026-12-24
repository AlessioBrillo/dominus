// SPDX-License-Identifier: AGPL-3.0-only
import { PlanLimitBanner } from '@/components/PlanLimitBanner';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useConfirmRenewal, usePortfolioList, useUpdateVerdict } from '@/hooks/usePortfolio';
import { useLegalContent } from '@/hooks/useLegalContent';
import { RenewalSavingsCard } from '@/components/RenewalSavingsCard';
import { PageHeader } from '@/components/PageHeader';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { verdictLabel, verdictVariant } from '@/lib/verdict';
import { BreakEven } from '@/components/BreakEven';
import type { PortfolioEntry } from '@/types/domain';
import { convertedNote, money } from '@/lib/money';
import { toast } from 'sonner';
import { useRecordOutcome } from '@/hooks/useOutcomes';

function daysUntil(renewalDate: string): number | undefined {
  const value = Date.parse(`${renewalDate.slice(0, 10)}T00:00:00.000Z`);
  if (Number.isNaN(value)) return undefined;
  const today = Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
  return Math.ceil((value - today) / 86_400_000);
}

/** Cost at stake per day left, in euro when a rate exists so currencies compare. */
function priority(entry: PortfolioEntry, days: number): number {
  return (entry.renewalEur?.eur ?? entry.renewalCost) / (days + 1);
}

/**
 * The renewal decision surface (ADR-0120): one question per domain —
 * keep, reprice or drop — ordered by the renewal clock, with the realised
 * saving beside it. A verdict that overrules the engine needs a reason.
 */
export function RenewalReviewPage() {
  const { data: portfolio = [], isLoading } = usePortfolioList();
  const updateVerdict = useUpdateVerdict();
  const status = useLegalContent().data?.status;
  const hosted = status === 'cloud_free' || status === 'cloud_paid';
  const confirmRenewal = useConfirmRenewal();
  const [reasonPrompt, setReasonPrompt] = useState<{
    domain: string;
    verdict: 'keep' | 'drop' | 'reprice';
    toolVerdict: string;
  } | null>(null);
  const [reason, setReason] = useState('');
  // A drop saves money only once the registrar stops renewing: ask, then record it.
  const [dropToConfirm, setDropToConfirm] = useState<string | null>(null);
  const recordOutcome = useRecordOutcome();
  const recordDrop = (domain: string): void =>
    recordOutcome.mutate(
      { domain, type: 'dropped', occurredAt: new Date().toISOString() },
      {
        onSuccess: () => {
          setDropToConfirm(null);
          toast.success('Drop recorded: the avoided renewal now counts as saved');
        },
        onError: (err: Error) => toast.error(err.message),
      },
    );
  const afterVerdict = (domain: string, verdict: string): void => {
    if (verdict === 'drop') setDropToConfirm(domain);
  };

  const soon = portfolio
    .filter((entry) => !entry.closedAt)
    .map((entry) => ({ entry, days: daysUntil(entry.renewalDate) }))
    .filter((item): item is { entry: PortfolioEntry; days: number } => item.days !== undefined)
    .filter((item) => item.days >= 0 && item.days <= 60)
    .sort((a, b) => {
      return priority(b.entry, b.days) - priority(a.entry, a.days); // Descending order of priority
    });

  const overdue = portfolio.filter(
    (entry) => !entry.closedAt && (daysUntil(entry.renewalDate) ?? 0) < 0,
  );

  const requestVerdict = (domain: string, verdict: 'keep' | 'drop' | 'reprice'): void => {
    const toolVerdict = portfolio.find((entry) => entry.domain === domain)?.verdict ?? 'unknown';
    if (toolVerdict !== verdict && toolVerdict !== 'unknown' && toolVerdict !== 'undecided') {
      setReasonPrompt({ domain, verdict, toolVerdict });
      setReason('');
      return;
    }
    updateVerdict.mutate(
      { domain, input: { verdict } },
      { onSuccess: () => afterVerdict(domain, verdict) },
    );
  };

  const confirmReason = (): void => {
    if (reasonPrompt === null || reason.trim() === '') return;
    updateVerdict.mutate(
      {
        domain: reasonPrompt.domain,
        input: { verdict: reasonPrompt.verdict, notes: reason.trim() },
      },
      {
        onSuccess: () => {
          afterVerdict(reasonPrompt.domain, reasonPrompt.verdict);
          setReasonPrompt(null);
        },
      },
    );
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Renewal review"
        subtitle="Decide what to keep, reprice or drop before the next renewal invoice."
      />
      <PlanLimitBanner />
      <div className="grid gap-4 md:grid-cols-2">
        <RenewalSavingsCard />
        <Card data-testid="digest-info">
          <CardHeader>
            <h3 className="text-sm font-semibold text-text-primary">Renewal digest</h3>
          </CardHeader>
          <CardContent>
            <p className="text-xs text-text-muted">
              {hosted
                ? 'This review is emailed to you on the first day of the month, or every Monday on Pro and Portfolio.'
                : 'With email configured, this review is sent on the first day of the month.'}{' '}
              It lists the domains still to decide and counts only drops already recorded, never a
              projected saving. Turn it off in Settings → Notifications.
            </p>
          </CardContent>
        </Card>
      </div>

      {dropToConfirm !== null && (
        <Card data-testid="drop-confirmation">
          <CardHeader>
            <h3 className="text-sm font-semibold text-text-primary">
              Turn off auto-renew for {dropToConfirm}
            </h3>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-sm text-text-muted">
              The decision saves money only if the registrar stops renewing. Switch off auto-renew
              in your registrar account, then confirm here so the saving is recorded.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                onClick={() => recordDrop(dropToConfirm)}
                disabled={recordOutcome.isPending}
              >
                Auto-renew is off
              </Button>
              <Button size="sm" variant="outline" onClick={() => setDropToConfirm(null)}>
                Not yet
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {reasonPrompt !== null && (
        <Card data-testid="disagreement-reason">
          <CardHeader>
            <h3 className="text-sm font-semibold text-text-primary">
              Why overrule {reasonPrompt.toolVerdict} for {reasonPrompt.domain}?
            </h3>
          </CardHeader>
          <CardContent className="space-y-3">
            <textarea
              aria-label="Reason for disagreeing with the verdict"
              rows={3}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              className="w-full rounded-md border border-border bg-bg-primary p-2 text-sm text-text-primary"
            />
            {reason.trim() === '' && (
              <p role="alert" className="text-xs text-danger">
                A reason is required before an overruled decision is saved.
              </p>
            )}
            <div className="flex gap-2">
              <Button size="sm" onClick={confirmReason} disabled={reason.trim() === ''}>
                Save decision
              </Button>
              <Button size="sm" variant="outline" onClick={() => setReasonPrompt(null)}>
                Cancel
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {overdue.length > 0 && (
        <Card data-testid="overdue-renewals">
          <CardHeader>
            <h3 className="text-sm font-semibold text-text-primary">Did you renew these?</h3>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-xs text-text-muted">
              Their renewal date has passed. A registry can extend an expired name by itself, so
              only you know.
            </p>
            <ul className="space-y-2">
              {overdue.map((entry) => {
                const next = entry.lastWhoisRenewalDate?.slice(0, 10);
                const known = next !== undefined && next > entry.renewalDate.slice(0, 10);
                return (
                  <li key={entry.domain} className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="break-all font-mono text-text-primary">{entry.domain}</span>
                    <span className="text-xs text-text-muted">
                      was due {entry.renewalDate.slice(0, 10)}
                      {known && ` · registry shows ${next}`}
                    </span>
                    {known ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={confirmRenewal.isPending}
                        aria-label={`Yes, I renewed ${entry.domain}`}
                        onClick={() =>
                          confirmRenewal.mutate({ domain: entry.domain, renewed: true })
                        }
                      >
                        Yes, until {next}
                      </Button>
                    ) : (
                      <Link to="/portfolio" className="text-xs underline">
                        Yes: enter the new date
                      </Link>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={confirmRenewal.isPending}
                      aria-label={`No, ${entry.domain} was not renewed`}
                      onClick={() =>
                        confirmRenewal.mutate({ domain: entry.domain, renewed: false })
                      }
                    >
                      No, archive it
                    </Button>
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
      )}

      {isLoading ? (
        <Skeleton className="h-48 w-full rounded-lg" />
      ) : soon.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-text-muted">
            No domain renews in the next 60 days.{' '}
            <Link to="/portfolio" className="underline">
              Import your registrar dates
            </Link>{' '}
            to start the review.
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="overflow-x-auto">
            <table
              className="block w-full text-left text-sm sm:table"
              data-testid="renewal-review-table"
            >
              <thead className="hidden text-text-muted sm:table-header-group">
                <tr>
                  <th className="py-2 font-medium">Domain</th>
                  <th className="py-2 font-medium">Renews in</th>
                  <th className="py-2 font-medium">Cost</th>
                  <th className="hidden py-2 font-medium sm:table-cell">Priority</th>
                  <th className="py-2 font-medium">Verdict</th>
                  <th className="py-2 font-medium">Decision</th>
                </tr>
              </thead>
              <tbody className="block sm:table-row-group">
                {soon.map(({ entry, days }) => (
                  <tr
                    key={entry.domain}
                    className="flex flex-wrap items-center gap-x-3 border-t border-border py-2 sm:table-row sm:py-0"
                  >
                    <td className="w-full break-all py-1 font-mono text-text-primary sm:w-auto sm:py-2">
                      {entry.domain}
                    </td>
                    <td className="py-2 text-text-secondary">{days} day(s)</td>
                    <td className="py-2 text-text-secondary">
                      {money(entry.renewalCost, entry.renewalCurrency)}
                      {convertedNote(entry.renewalEur) !== undefined && (
                        <span className="block text-xs text-text-muted">
                          {convertedNote(entry.renewalEur)}
                        </span>
                      )}
                    </td>
                    <td className="hidden py-2 text-text-secondary sm:table-cell">
                      {priority(entry, days).toFixed(1)}
                    </td>
                    <td className="py-2">
                      <Badge variant={verdictVariant(entry.verdict)}>
                        {verdictLabel(entry.verdict)}
                      </Badge>
                      {entry.verdictReason && (
                        <span className="mt-1 block max-w-xs text-xs text-text-muted">
                          {entry.verdictReason}
                        </span>
                      )}
                      {entry.verdict === 'undecided' && !entry.decision && (
                        <BreakEven entry={entry} />
                      )}
                      {entry.decision && (
                        <span className="mt-1 block text-xs text-text-secondary">
                          You decided: {entry.decision}
                        </span>
                      )}
                    </td>
                    <td className="w-full py-2 sm:w-auto">
                      <div className="flex gap-1">
                        {(['keep', 'reprice', 'drop'] as const).map((verdict) => (
                          <Button
                            key={verdict}
                            size="sm"
                            variant="outline"
                            aria-label={`${verdict} ${entry.domain}`}
                            onClick={() => requestVerdict(entry.domain, verdict)}
                          >
                            {verdict}
                          </Button>
                        ))}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
