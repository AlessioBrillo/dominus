// SPDX-License-Identifier: AGPL-3.0-only
import type { ScoreResult, ValueRange } from '../types/score.js';

/**
 * The one human-readable contract for a decision. The CLI, the public score
 * page and the mobile card all render the same fields; only the chrome
 * around them differs. The verdict and the evidence come first, the
 * heuristic estimate is explicitly a secondary figure (ADR-0115).
 */
export interface TrademarkView {
  verdict: string;
  sources: string[];
  partial?: boolean | undefined;
  matchedMark?: string | undefined;
  matchSource?: string | undefined;
}

const EUR = new Intl.NumberFormat('en-IE', {
  style: 'currency',
  currency: 'EUR',
  maximumFractionDigits: 0,
});

/** Linear-interpolated percentile of an already sorted numeric list. */
function percentile(sorted: number[], fraction: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0] ?? 0;
  const position = (sorted.length - 1) * fraction;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  const lowValue = sorted[lower] ?? 0;
  const highValue = sorted[upper] ?? 0;
  return lowValue + (highValue - lowValue) * (position - lower);
}

/** Money shown to a decision maker is rounded to tens of euros, not cents. */
function roundToTens(value: number): number {
  return Math.round(value / 10) * 10;
}

/** The evidence-backed range. Fewer than three sales is not a range. */
export function buildValueRange(prices: number[]): ValueRange {
  const valid = prices.filter((price) => Number.isFinite(price) && price > 0).sort((a, b) => a - b);
  if (valid.length < 3) {
    return { basis: 'unavailable', compsCount: valid.length, lowEur: 0, likelyEur: 0, highEur: 0 };
  }
  return {
    basis: 'comps',
    compsCount: valid.length,
    lowEur: roundToTens(percentile(valid, 0.1)),
    likelyEur: roundToTens(percentile(valid, 0.5)),
    highEur: roundToTens(percentile(valid, 0.9)),
  };
}

/** The shared gate: money is only decidable from a comps-backed range. */
export function hasValueRangeEvidence(range: ValueRange | undefined): boolean {
  return range?.basis === 'comps' && range.compsCount >= 3;
}

/** A decision may not carry monetary figures without comparable sales. */
export function hasMonetaryEvidence(result: ScoreResult): boolean {
  return hasValueRangeEvidence(result.valueRange);
}

export function formatValueRangeEvidence(range: ValueRange | undefined): string {
  if (range === undefined || range.basis === 'unavailable') {
    const count = range?.compsCount ?? 0;
    return `not calculable (fewer than 3 comparable sales; ${String(count)} found)`;
  }
  return `${EUR.format(range.lowEur)} / ${EUR.format(range.likelyEur)} / ${EUR.format(range.highEur)} (low / likely / high, ${String(range.compsCount)} sales)`;
}

export function formatValueRange(result: ScoreResult): string {
  return formatValueRangeEvidence(result.valueRange);
}

/** Render the decision. Trademark diagnostics stay on the same surface as the verdict. */
export function formatDecisionText(result: ScoreResult, trademark?: TrademarkView): string {
  const partialTm = trademark?.partial === true;
  const tmVerdict = partialTm ? 'not-clear (partial)' : (trademark?.verdict ?? 'not-run');
  const recommended = result.recommended && trademark?.verdict === 'clear' && !partialTm;
  const lines: string[] = [];

  lines.push(`Score: ${result.domain}`);
  lines.push(`  Verdict:           ${recommended ? 'BUY' : 'PASS'} (TM ${tmVerdict})`);
  lines.push(`  Range:             ${formatValueRange(result)}`);
  if (hasMonetaryEvidence(result)) {
    lines.push(`  Expected value:    €${result.expectedValue.toFixed(2)}`);
    lines.push(`  Suggested buy max: €${result.suggestedBuyMax.toFixed(2)}`);
    lines.push(`  List price:        €${result.suggestedListPrice.toFixed(2)}`);
  } else {
    lines.push('  monetary figures: not calculable (no comparable-sales range)');
  }
  lines.push(`  Confidence:        ${(result.confidence * 100).toFixed(1)}%`);
  lines.push(`  Recommended:       ${recommended ? 'YES' : 'NO'} (TM ${tmVerdict})`);

  const comps = result.comps ?? [];
  if (comps.length > 0) {
    lines.push('');
    lines.push('  Comparable sales:');
    for (const comp of comps.slice(0, 5)) {
      lines.push(
        `    ${comp.domain}: €${comp.priceEur.toFixed(0)} (${comp.saleDate}, ${comp.venue || 'venue unknown'}) — ${comp.reasons.join('; ')}`,
      );
      lines.push(`      provider: ${comp.source}`);
      if (comp.attribution !== undefined && comp.attribution !== '') {
        lines.push(`      attribution: ${comp.attribution}`);
      }
      if (comp.sourceUrl !== undefined) lines.push(`      source: ${comp.sourceUrl}`);
    }
    if (comps.length > 5) {
      lines.push(`    ...and ${String(comps.length - 5)} more`);
    }
  }

  const nonMeasured = (result.signalStatus ?? [])
    .filter((signal) => signal.quality !== undefined && signal.quality !== 'measured')
    .map((signal) => `${signal.name}=${String(signal.quality)}`);
  if (nonMeasured.length > 0) {
    lines.push(`  Signal quality:    ${nonMeasured.join(', ')}`);
  }

  const missing =
    result.missingEvidence ??
    (result.valueRange === undefined || result.valueRange.basis === 'unavailable'
      ? ['at least 3 comparable sales']
      : []);
  if (missing.length > 0) {
    lines.push('');
    lines.push(`  Missing evidence:  ${missing.join('; ')}`);
  }
  lines.push(`  Rationale:         ${result.rationale ?? 'No additional evidence available.'}`);

  if (trademark !== undefined) {
    lines.push('');
    lines.push('  Trademark gate:');
    lines.push(`    Verdict:   ${tmVerdict}`);
    lines.push(`    Sources:   ${trademark.sources.join(', ') || 'none'}`);
    if (trademark.matchedMark !== undefined) {
      lines.push(`    Mark:      ${trademark.matchedMark}`);
      lines.push(`    Source:    ${trademark.matchSource ?? 'unknown'}`);
    }
    if (partialTm) {
      lines.push('    (partial - US/EU coverage only; not clear, buy not authorized)');
    }
    if (trademark.verdict === 'unverified') {
      lines.push('    (unverified - never recommended without a clear verdict)');
    }
  }

  return `${lines.join('\n')}\n`;
}
