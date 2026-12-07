// SPDX-License-Identifier: AGPL-3.0-only
import { PiggyBank } from 'lucide-react';
import { cn } from '@/lib/utils';

interface SavingsCalloutProps {
  annualSavingsEur: number;
  /** Per-currency totals; dollars are never added to euros. */
  byCurrency?: Record<string, number> | undefined;
  droppedDomains: number;
  className?: string;
}

export function SavingsCallout({
  annualSavingsEur,
  byCurrency,
  droppedDomains,
  className,
}: SavingsCalloutProps) {
  const totals = Object.entries(
    byCurrency !== undefined && Object.keys(byCurrency).length > 0
      ? byCurrency
      : { EUR: annualSavingsEur },
  ).filter(([, amount]) => amount > 0);
  if (totals.length === 0) {
    return null;
  }
  const format = (amount: number, currency: string): string =>
    new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency,
      maximumFractionDigits: 0,
    }).format(amount);

  return (
    <div
      className={cn(
        'relative overflow-hidden rounded-xl border border-success/30 bg-success/5 p-6',
        className,
      )}
    >
      <div className="absolute top-0 right-0 w-32 h-32 bg-success/10 rounded-full -translate-y-1/2 translate-x-1/2" />
      <div className="relative flex items-start gap-4">
        <div className="p-2 rounded-lg bg-success/10 shrink-0">
          <PiggyBank className="h-6 w-6 text-success" />
        </div>
        <div className="flex-1">
          <h3 className="text-lg font-semibold text-text-primary">Renewal decisions recorded</h3>
          <p className="text-sm text-text-secondary mt-1">
            {droppedDomains} domain{droppedDomains !== 1 ? 's' : ''} marked to drop — annual renewal
            cost:
          </p>
          <div className="mt-3 flex items-baseline gap-1">
            <span className="text-3xl font-bold text-success font-mono">
              {totals.map(([currency, amount]) => format(amount, currency)).join(' + ')}
            </span>
            <span className="text-text-muted text-sm">/ year</span>
          </div>
          <p className="text-xs text-text-muted mt-1">
            Potential only: it becomes a realised saving when the domain lapses before its renewal
            date. Amounts are in the currency your registrar bills; nothing is converted.
          </p>
        </div>
      </div>
    </div>
  );
}
