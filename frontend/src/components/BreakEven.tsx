// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { useUpdatePortfolioEntry } from '@/hooks/usePortfolio';
import { money } from '@/lib/money';
import type { PortfolioEntry } from '@/types/domain';

/**
 * What the owner can still reason with when there is no market evidence: the
 * renewal as a share of the price they would ask. It never proposes a price.
 */
export function BreakEven({ entry }: { entry: PortfolioEntry }) {
  const update = useUpdatePortfolioEntry();
  const [draft, setDraft] = useState(String(entry.askingPriceEur ?? ''));
  const asking = entry.askingPriceEur;
  const renewal =
    entry.renewalEur?.eur ??
    ((entry.renewalCurrency ?? 'EUR') === 'EUR' ? entry.renewalCost : undefined);
  const value = Number(draft);
  const valid = draft.trim() === '' || (Number.isFinite(value) && value > 0);

  return (
    <form
      className="mt-1 space-y-1 text-xs text-text-muted"
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid) return;
        update.mutate({
          domain: entry.domain,
          input: { askingPriceEur: draft.trim() === '' ? null : value },
        });
      }}
    >
      <span className="flex items-center gap-1">
        <input
          type="number"
          min="1"
          step="any"
          aria-label={`Asking price in euro for ${entry.domain}`}
          placeholder="Your asking price €"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          className="w-36 rounded border border-border bg-bg-elevated px-2 py-1 text-text-primary"
        />
        <button
          type="submit"
          disabled={!valid || update.isPending}
          aria-label={`Save the asking price of ${entry.domain}`}
          className="underline disabled:opacity-50"
        >
          Save
        </button>
      </span>
      {asking != null && renewal !== undefined && (
        <span className="block">
          Renewing costs {((renewal / asking) * 100).toFixed(1)}% of {money(asking, 'EUR')}: worth
          it if you think a sale at that price within a year is likelier than that.
        </span>
      )}
    </form>
  );
}
