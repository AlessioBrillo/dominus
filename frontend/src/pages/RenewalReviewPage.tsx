// SPDX-License-Identifier: AGPL-3.0-only
import { PlanLimitBanner } from '@/components/PlanLimitBanner';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  useConfirmDrops,
  useConfirmRenewal,
  useDecide,
  usePortfolioList,
} from '@/hooks/usePortfolio';
import { MAX_GROUP, type Decision } from '@/api/portfolio';
import { useLegalContent } from '@/hooks/useLegalContent';
import { RenewalSavingsCard } from '@/components/RenewalSavingsCard';
import { PageHeader } from '@/components/PageHeader';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { verdictLabel, verdictVariant } from '@/lib/verdict';
import { BreakEven } from '@/components/BreakEven';
import type { PortfolioEntry } from '@/types/domain';
import { convertedNote, money } from '@/lib/money';

const HORIZONS = [30, 60, 90, 365];
/** Rows drawn at a time: a year of a large portfolio is thousands of forms. */
const PAGE = 100;
const DECISIONS: Decision[] = ['keep', 'reprice', 'drop'];

/** Stable, so React calls it on mount only and typing elsewhere keeps the focus. */
function focusOnMount(node: HTMLElement | null): void {
  node?.focus();
}

function toggled(set: ReadonlySet<string>, domain: string): Set<string> {
  const next = new Set(set);
  if (!next.delete(domain)) next.add(domain);
  return next;
}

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
 * saving beside it. Decisions can cover a selection; one reason covers the
 * group when any of them overrules the engine.
 */
export function RenewalReviewPage() {
  const { data: portfolio = [], isLoading } = usePortfolioList();
  const decide = useDecide();
  const confirmDrops = useConfirmDrops();
  const status = useLegalContent().data?.status;
  const hosted = status === 'cloud_free' || status === 'cloud_paid';
  const confirmRenewal = useConfirmRenewal();
  const [horizon, setHorizon] = useState(60);
  const [visible, setVisible] = useState(PAGE);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [reasonPrompt, setReasonPrompt] = useState<{
    domains: string[];
    decision: Decision;
    overruled: PortfolioEntry[];
  } | null>(null);
  const [reason, setReason] = useState('');
  // A drop saves money only once the registrar stops renewing. Every decided
  // drop is assumed done unless the person unticks it.
  const [stillRenewing, setStillRenewing] = useState<ReadonlySet<string>>(new Set());

  const open = portfolio
    .filter((entry) => !entry.closedAt)
    .map((entry) => ({ entry, days: daysUntil(entry.renewalDate) }))
    .filter((item): item is { entry: PortfolioEntry; days: number } => item.days !== undefined);
  const overdue = open.filter((item) => item.days < 0).map((item) => item.entry);
  const upcoming = open.filter((item) => item.days >= 0);
  // What is left to decide comes first, then the cost at stake per day left.
  const soon = upcoming
    .filter((item) => item.days <= horizon)
    .sort(
      (a, b) =>
        Number(Boolean(a.entry.decision)) - Number(Boolean(b.entry.decision)) ||
        priority(b.entry, b.days) - priority(a.entry, a.days),
    );
  const left = soon.filter(({ entry }) => !entry.decision).length;
  const shown = soon.slice(0, visible);
  const selectable = shown
    .filter(({ entry }) => !entry.decision)
    .map(({ entry }) => entry.domain)
    .slice(0, MAX_GROUP);
  const chosen = selectable.filter((domain) => selected.has(domain));
  const drops = upcoming
    .filter(({ entry }) => entry.decision === 'drop')
    .map(({ entry }) => entry.domain)
    .slice(0, MAX_GROUP);
  const dropsDone = drops.filter((domain) => !stillRenewing.has(domain));

  const save = (domains: string[], decision: Decision, why?: string): void =>
    decide.mutate(
      { domains, decision, ...(why === undefined ? {} : { reason: why }) },
      {
        onSuccess: () => {
          setReasonPrompt(null);
          setSelected((prev) => new Set([...prev].filter((domain) => !domains.includes(domain))));
        },
      },
    );

  const requestDecision = (domains: string[], decision: Decision): void => {
    const group = new Set(domains);
    const overruled = portfolio.filter(
      (entry) =>
        group.has(entry.domain) && entry.verdict !== decision && entry.verdict !== 'undecided',
    );
    if (overruled.length === 0) {
      setReasonPrompt(null);
      save(domains, decision);
      return;
    }
    setReasonPrompt({ domains, decision, overruled });
    setReason('');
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

      {drops.length > 0 && (
        <Card data-testid="drop-confirmation">
          <CardHeader>
            <h3 className="text-sm font-semibold text-text-primary">
              Turn off auto-renew for {drops.length === 1 ? drops[0] : `${drops.length} domains`}
            </h3>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-sm text-text-muted">
              A drop saves money only if the registrar stops renewing. Switch off auto-renew in your
              registrar account, untick what you have not done yet, then confirm: the saving is
              recorded and the domains move to the archive.
            </p>
            <ul className="max-h-48 space-y-1 overflow-y-auto">
              {drops.map((domain) => (
                <li key={domain}>
                  <label className="flex items-center gap-2 text-sm text-text-primary">
                    <input
                      type="checkbox"
                      checked={!stillRenewing.has(domain)}
                      onChange={() => setStillRenewing((prev) => toggled(prev, domain))}
                    />
                    <span className="break-all font-mono">{domain}</span>
                  </label>
                </li>
              ))}
            </ul>
            <Button
              size="sm"
              onClick={() => confirmDrops.mutate(dropsDone)}
              disabled={confirmDrops.isPending || dropsDone.length === 0}
            >
              Auto-renew is off for{' '}
              {dropsDone.length === 1 ? 'this one' : `these ${dropsDone.length}`}
            </Button>
          </CardContent>
        </Card>
      )}

      {reasonPrompt !== null && (
        <Card data-testid="disagreement-reason">
          <CardHeader>
            <h3 className="text-sm font-semibold text-text-primary">
              {reasonPrompt.overruled.length === 1
                ? `Why overrule ${reasonPrompt.overruled[0]!.verdict} for ${reasonPrompt.overruled[0]!.domain}?`
                : `Why overrule the verdict of ${reasonPrompt.overruled.length} domains?`}
            </h3>
          </CardHeader>
          <CardContent className="space-y-3">
            {reasonPrompt.domains.length > 1 && (
              <p className="text-xs text-text-muted">
                The reason is saved with all {reasonPrompt.domains.length} selected domains.
              </p>
            )}
            <textarea
              ref={focusOnMount}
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
              <Button
                size="sm"
                onClick={() => save(reasonPrompt.domains, reasonPrompt.decision, reason.trim())}
                disabled={reason.trim() === '' || decide.isPending}
              >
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

      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-sm text-text-secondary">
          Renewing in the next
          <Select
            className="w-auto"
            value={horizon}
            onChange={(event) => {
              setHorizon(Number(event.target.value));
              setVisible(PAGE);
            }}
          >
            {HORIZONS.map((days) => (
              <option key={days} value={days}>
                {days} days
              </option>
            ))}
          </Select>
        </label>
        {soon.length > 0 && (
          <p className="text-sm font-medium text-text-primary" data-testid="left-to-decide">
            {left === 0 ? 'All decided' : `${left} left to decide`}
          </p>
        )}
      </div>

      {selectable.length > 0 && (
        <div
          role="group"
          aria-label="Decide for the selected domains"
          className="flex flex-wrap items-center gap-2 text-sm"
        >
          <label className="flex items-center gap-2 text-text-secondary">
            <input
              type="checkbox"
              checked={chosen.length === selectable.length}
              onChange={() =>
                setSelected(chosen.length === selectable.length ? new Set() : new Set(selectable))
              }
            />
            Select {selectable.length} to decide
          </label>
          {chosen.length > 0 && (
            <>
              <span className="text-text-primary">{chosen.length} selected:</span>
              {DECISIONS.map((decision) => (
                <Button
                  key={decision}
                  size="sm"
                  variant="outline"
                  disabled={decide.isPending}
                  aria-label={`${decision} the selected domains`}
                  onClick={() => requestDecision(chosen, decision)}
                >
                  {decision}
                </Button>
              ))}
            </>
          )}
        </div>
      )}

      {isLoading ? (
        <Skeleton className="h-48 w-full rounded-lg" />
      ) : soon.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-text-muted">
            No domain renews in the next {horizon} days.{' '}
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
                {shown.map(({ entry, days }) => (
                  <tr
                    key={entry.domain}
                    className="flex flex-wrap items-center gap-x-3 border-t border-border py-2 sm:table-row sm:py-0"
                  >
                    <td className="w-full break-all py-1 font-mono text-text-primary sm:w-auto sm:py-2">
                      <label className="flex items-center gap-2">
                        {!entry.decision && (
                          <input
                            type="checkbox"
                            aria-label={`Select ${entry.domain}`}
                            checked={selected.has(entry.domain)}
                            onChange={() => setSelected((prev) => toggled(prev, entry.domain))}
                          />
                        )}
                        {entry.domain}
                      </label>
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
                      {entry.currentScore != null && (
                        <span className="ml-2 text-xs text-text-muted">
                          score {entry.currentScore.toFixed(0)}
                        </span>
                      )}
                      {entry.verdictReason && (
                        <span className="mt-1 block max-w-xs text-xs text-text-muted">
                          {entry.verdictReason}
                        </span>
                      )}
                      {!entry.decision && <BreakEven entry={entry} />}
                    </td>
                    <td className="w-full py-2 sm:w-auto">
                      {entry.decision ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-text-primary">Decided: {entry.decision}</span>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={decide.isPending}
                            aria-label={`Undo the decision on ${entry.domain}`}
                            onClick={() =>
                              decide.mutate({ domains: [entry.domain], decision: null })
                            }
                          >
                            Undo
                          </Button>
                        </div>
                      ) : (
                        <div className="flex gap-1">
                          {DECISIONS.map((decision) => (
                            <Button
                              key={decision}
                              size="sm"
                              variant="outline"
                              disabled={decide.isPending}
                              aria-label={`${decision} ${entry.domain}`}
                              onClick={() => requestDecision([entry.domain], decision)}
                            >
                              {decision}
                            </Button>
                          ))}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {soon.length > shown.length && (
              <Button
                size="sm"
                variant="outline"
                className="mt-3"
                onClick={() => setVisible((count) => count + PAGE)}
              >
                Show {Math.min(PAGE, soon.length - shown.length)} more of {soon.length}
              </Button>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
