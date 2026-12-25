// SPDX-License-Identifier: AGPL-3.0-only
import type {
  ComparableEvidence,
  ScoreResult,
  SignalStatusItem,
  ValueRange,
} from '../types/score.js';

/**
 * The one human-readable contract for a decision. The CLI, the public score
 * page and the mobile card all render the same fields; only the chrome
 * around them differs. The verdict and the evidence come first, the
 * heuristic estimate is explicitly a secondary figure (ADR-0115).
 */
export interface DecisionTrademark {
  verdict: string;
  partial?: boolean | undefined;
}

export interface TrademarkView extends DecisionTrademark {
  sources: string[];
  matchedMark?: string | undefined;
  matchSource?: string | undefined;
}

const EUR = new Intl.NumberFormat('en-IE', {
  style: 'currency',
  currency: 'EUR',
  maximumFractionDigits: 0,
});

const CURRENCY_FORMATTERS = new Map<string, Intl.NumberFormat>();

function formatMoney(amount: number, currency: string): string {
  if (currency === 'EUR') return EUR.format(amount);
  let formatter = CURRENCY_FORMATTERS.get(currency);
  if (formatter === undefined) {
    formatter = new Intl.NumberFormat('en-IE', {
      style: 'currency',
      currency,
      maximumFractionDigits: 0,
    });
    CURRENCY_FORMATTERS.set(currency, formatter);
  }
  return formatter.format(amount);
}

/**
 * Native price first; converted EUR and the dated ECB rate alongside it when
 * the sale was not already in EUR (ADR-0123).
 */
function formatComparablePrice(comp: ComparableEvidence): string {
  const currency = (comp.currency ?? 'EUR').toUpperCase();
  const safeCurrency = /^[A-Z]{3}$/u.test(currency) ? currency : 'EUR';
  const native = formatMoney(comp.priceOriginal ?? comp.priceEur, safeCurrency);
  if (safeCurrency === 'EUR') return native;
  const eur = formatMoney(comp.priceEur, 'EUR');
  const rate =
    comp.fxRate !== undefined && comp.fxRateDate !== undefined
      ? ` at ECB ${String(comp.fxRate)} (${comp.fxRateDate})`
      : '';
  return `${native} (${eur}${rate})`;
}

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

/** A weighted score (0–1 scale) at or above this reads as favourable on public pages. */
export const FAVOURABLE_WEIGHTED_SCORE = 0.5;

/** The shared gate: money is only decidable from a comps-backed range. */
export function hasValueRangeEvidence(range: ValueRange | undefined): boolean {
  return range?.basis === 'comps' && range.compsCount >= 3;
}

/** A decision may not carry monetary figures without comparable sales. */
export function hasMonetaryEvidence(result: ScoreResult): boolean {
  return hasValueRangeEvidence(result.valueRange);
}

/** Part of the evidence is still being looked up: never cache this score. */
export function isProvisional(result: Pick<ScoreResult, 'signalStatus'>): boolean {
  return result.signalStatus?.some((signal) => signal.pending === true) ?? false;
}

/** Real comparable sales, or measured demand for the name. The name alone is not evidence. */
export function hasMarketEvidence(
  result: Pick<ScoreResult, 'valueRange' | 'signalStatus'>,
): boolean {
  const quality = (name: string): string | undefined =>
    result.signalStatus?.find((signal) => signal.name === name)?.quality;
  return (
    (hasValueRangeEvidence(result.valueRange) && quality('market') !== 'synthetic') ||
    quality('commercial') === 'measured'
  );
}

/** A partial screen is never a clear verdict, and an unanswered source is never clear. */
export function isTrademarkClear(trademark: DecisionTrademark | undefined): boolean {
  return trademark?.verdict === 'clear' && trademark.partial !== true;
}

/**
 * The structured form of the same decision `formatDecisionText` renders. It is
 * the only contract user-facing surfaces should consume: the money fields are
 * already null when there is no comparable-sales range, and the buy figure is
 * null unless the trademark gate positively cleared. Consumers never have to
 * re-implement the gating rule (ADR-0115, ADR-0120).
 */
export interface DecisionView {
  domain: string;
  verdict: 'BUY' | 'PASS';
  recommended: boolean;
  range: ValueRange;
  rangeText: string;
  monetaryFiguresAllowed: boolean;
  expectedValue: number | null;
  suggestedBuyMax: number | null;
  suggestedListPrice: number | null;
  confidence: number;
  signalQuality: Array<{
    name: string;
    quality: NonNullable<SignalStatusItem['quality']> | undefined;
  }>;
  missingEvidence: string[];
  rationale: string;
  comps: ComparableEvidence[];
}

export function buildDecisionView(
  result: ScoreResult,
  trademark?: DecisionTrademark,
): DecisionView {
  const monetaryFiguresAllowed = hasMonetaryEvidence(result);
  const trademarkClear = isTrademarkClear(trademark);
  const recommended = result.recommended && trademarkClear;
  return {
    domain: result.domain,
    verdict: recommended ? 'BUY' : 'PASS',
    recommended,
    range: result.valueRange ?? {
      basis: 'unavailable',
      compsCount: 0,
      lowEur: 0,
      likelyEur: 0,
      highEur: 0,
    },
    rangeText: formatValueRangeEvidence(result.valueRange),
    monetaryFiguresAllowed,
    expectedValue: monetaryFiguresAllowed ? result.expectedValue : null,
    suggestedBuyMax: monetaryFiguresAllowed && trademarkClear ? result.suggestedBuyMax : null,
    suggestedListPrice: monetaryFiguresAllowed ? result.suggestedListPrice : null,
    confidence: result.confidence,
    signalQuality: (result.signalStatus ?? []).map((signal) => ({
      name: signal.name,
      quality: signal.quality,
    })),
    missingEvidence:
      result.missingEvidence !== undefined && result.missingEvidence.length > 0
        ? result.missingEvidence
        : monetaryFiguresAllowed
          ? []
          : ['at least 3 comparable sales'],
    rationale: result.rationale ?? 'No additional evidence available.',
    comps: result.comps ?? [],
  };
}

/** The monetary fields stripped from a public decision when evidence is absent. */
export type DecisionScore = Omit<
  ScoreResult,
  'expectedValue' | 'suggestedBuyMax' | 'suggestedListPrice' | 'bidRange'
> &
  Partial<
    Pick<ScoreResult, 'expectedValue' | 'suggestedBuyMax' | 'suggestedListPrice' | 'bidRange'>
  >;

/**
 * The single sanitizer for every externally served ScoreResult. Internal
 * analytics keep the full score; only the served copy is stripped.
 */
export function sanitizeScoreForDecision(
  score: ScoreResult,
  trademark?: DecisionTrademark,
): DecisionScore {
  const view: Record<string, unknown> = { ...score };
  if (!hasMonetaryEvidence(score)) {
    delete view['expectedValue'];
    delete view['suggestedBuyMax'];
    delete view['suggestedListPrice'];
    delete view['bidRange'];
  }
  // An absent, blocked, unverified or partial gate never authorises a buy.
  if (!isTrademarkClear(trademark)) {
    delete view['suggestedBuyMax'];
  }
  return view as DecisionScore;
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
  // One serializer drives text and structured views: a divergence between
  // them would let one surface print a figure another surface withholds.
  const view = buildDecisionView(result, trademark);
  const lines: string[] = [];

  lines.push(`Score: ${result.domain}`);
  lines.push(`  Verdict:           ${view.verdict} (TM ${tmVerdict})`);
  lines.push(`  Range:             ${view.rangeText}`);
  if (view.monetaryFiguresAllowed) {
    lines.push(`  Expected value:    €${String(view.expectedValue?.toFixed(2) ?? '0.00')}`);
    if (view.suggestedBuyMax !== null) {
      lines.push(`  Suggested buy max: €${view.suggestedBuyMax.toFixed(2)}`);
    }
    lines.push(`  List price:        €${String(view.suggestedListPrice?.toFixed(2) ?? '0.00')}`);
  } else {
    lines.push('  monetary figures: not calculable (no comparable-sales range)');
  }
  lines.push(`  Confidence:        ${(result.confidence * 100).toFixed(1)}%`);
  lines.push(`  Recommended:       ${view.verdict === 'BUY' ? 'YES' : 'NO'} (TM ${tmVerdict})`);

  const comps = result.comps ?? [];
  if (comps.length > 0) {
    lines.push('');
    lines.push('  Comparable sales:');
    for (const comp of comps.slice(0, 5)) {
      lines.push(
        `    ${comp.domain}: ${formatComparablePrice(comp)} (${comp.saleDate}, ${comp.venue || 'venue unknown'}) — ${comp.reasons.join('; ')}`,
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

  const nonMeasured = view.signalQuality
    .filter((signal) => signal.quality !== undefined && signal.quality !== 'measured')
    .map((signal) => `${signal.name}=${String(signal.quality)}`);
  if (nonMeasured.length > 0) {
    lines.push(`  Signal quality:    ${nonMeasured.join(', ')}`);
  }

  if (view.missingEvidence.length > 0) {
    lines.push('');
    lines.push(`  Missing evidence:  ${view.missingEvidence.join('; ')}`);
  }
  lines.push(`  Rationale:         ${view.rationale}`);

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
