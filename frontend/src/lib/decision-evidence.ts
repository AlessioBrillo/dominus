// SPDX-License-Identifier: AGPL-3.0-only
import type { ScoreResult } from '../types/domain.js';

/**
 * The frontend half of the decision contract (ADR-0115, ADR-0120). The API
 * already strips money from the served score; this helper is the single place
 * that decides what a surface may render, so no component re-invents the rule.
 */
export interface DecisionSummary {
  monetaryFiguresAllowed: boolean;
  rangeText: string;
  expectedValue: number | null;
  suggestedBuyMax: number | null;
  suggestedListPrice: number | null;
  missingEvidence: string[];
}

export function hasComparableSales(score: Pick<ScoreResult, 'valueRange'>): boolean {
  const range = score.valueRange;
  return range?.basis === 'comps' && range.compsCount >= 3;
}

export function formatRange(range: ScoreResult['valueRange']): string {
  if (range === undefined || range.basis !== 'comps') {
    return `not calculable (${String(range?.compsCount ?? 0)} comparable sales found)`;
  }
  return `€${range.lowEur.toFixed(0)} / €${range.likelyEur.toFixed(0)} / €${range.highEur.toFixed(0)} (low / likely / high, ${String(range.compsCount)} sales)`;
}

export function summarizeDecision(score: ScoreResult, trademarkCleared = true): DecisionSummary {
  const monetaryFiguresAllowed = hasComparableSales(score);
  return {
    monetaryFiguresAllowed,
    rangeText: formatRange(score.valueRange),
    expectedValue:
      monetaryFiguresAllowed && Number.isFinite(score.expectedValue)
        ? (score.expectedValue ?? null)
        : null,
    suggestedBuyMax:
      monetaryFiguresAllowed && trademarkCleared && Number.isFinite(score.suggestedBuyMax)
        ? (score.suggestedBuyMax ?? null)
        : null,
    suggestedListPrice:
      monetaryFiguresAllowed && Number.isFinite(score.suggestedListPrice)
        ? (score.suggestedListPrice ?? null)
        : null,
    missingEvidence:
      score.missingEvidence !== undefined && score.missingEvidence.length > 0
        ? score.missingEvidence
        : monetaryFiguresAllowed
          ? []
          : ['at least 3 comparable sales'],
  };
}

/** Renders a monetary field, never a made-up number when evidence is missing. */
export function euro(value: number | null | undefined): string {
  return value !== null && value !== undefined && Number.isFinite(value)
    ? `€${value.toFixed(0)}`
    : 'not calculable';
}

/**
 * A comparable sale shows its native amount; when it was converted to EUR
 * the EUR equivalent and the dated ECB rate follow it (ADR-0123).
 */
export function comparablePrice(comp: NonNullable<ScoreResult['comps']>[number]): string {
  const currency = (comp.currency ?? 'EUR').toUpperCase();
  const safeCurrency = /^[A-Z]{3}$/.test(currency) ? currency : 'EUR';
  const native = (comp.priceOriginal ?? comp.priceEur).toLocaleString('en-IE', {
    style: 'currency',
    currency: safeCurrency,
    maximumFractionDigits: 0,
  });
  if (safeCurrency === 'EUR') return native;
  const eur = comp.priceEur.toLocaleString('en-IE', {
    style: 'currency',
    currency: 'EUR',
    maximumFractionDigits: 0,
  });
  const rate =
    comp.fxRate !== undefined && comp.fxRateDate !== undefined
      ? ` at ECB ${String(comp.fxRate)} (${comp.fxRateDate})`
      : '';
  return `${native} (${eur}${rate})`;
}
