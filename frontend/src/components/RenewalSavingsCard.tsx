// SPDX-License-Identifier: AGPL-3.0-only
import { money } from '@/lib/money';
import { useRenewalSavings } from '@/hooks/useRenewalSavings';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';

/**
 * Realised renewal savings (ADR-0120). The figure is zero until a drop is
 * recorded before the renewal date; no projected saving is ever shown here.
 */
export function RenewalSavingsCard() {
  const { data, isLoading } = useRenewalSavings();

  return (
    <Card data-testid="renewal-savings-card">
      <CardHeader>
        <CardTitle>Renewal money saved</CardTitle>
        <CardDescription>
          Recorded drops before their renewal date, with no later renewal. Never a projection.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <Skeleton className="h-12 w-32 rounded-lg" />
        ) : (
          <div className="space-y-1">
            <p className="text-3xl font-semibold text-text-primary" data-testid="realised-savings">
              €{(data?.realisedAvoidedRenewalEur ?? 0).toFixed(2)}
            </p>
            <p className="text-xs text-text-muted">
              {data?.available === false
                ? 'No verified outcome history yet.'
                : `${String(data?.count ?? 0)} recorded drop(s) avoided a renewal.`}
            </p>
            {(data?.unconvertedCount ?? 0) > 0 && (
              <p className="text-xs text-warning">
                {String(data?.unconvertedCount)} more not counted: no exchange rate to euro when
                recorded.
              </p>
            )}
            {(data?.events ?? []).slice(0, 5).map((event) => (
              <p
                key={`${event.domain}-${event.occurredAt}`}
                className="text-xs text-text-secondary"
              >
                {event.domain}: €{event.amountEur.toFixed(2)} on {event.renewalDate.slice(0, 10)}
                {event.native &&
                  ` (${money(event.native.amount, event.native.currency)}, ECB ${event.native.rateDate})`}
              </p>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
