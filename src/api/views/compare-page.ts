// SPDX-License-Identifier: AGPL-3.0-only
import { escapeHtml } from './escape.js';
import {
  pageHtml,
  trackCtaHtml,
  COMPARE_CSS_HREF,
  SITE_NAME,
  DEFAULT_SITE_URL,
} from './page-template.js';
import { compareItemListJsonLd, breadcrumbJsonLd, organizationJsonLd, metaTags } from './jsonld.js';
import type { JsonLdScoreData } from './jsonld.js';
import {
  hasValueRangeEvidence,
  FAVOURABLE_WEIGHTED_SCORE,
  formatValueRangeEvidence,
} from '../../scoring/decision-contract.js';
import type { ValueRange } from '../../types/score.js';

interface CompareScore {
  domain: string;
  score: {
    expectedValue: number;
    valueRange?: ValueRange | undefined;
    confidence: number;
    suggestedBuyMax?: number | undefined;
    weightedScore: number;
    recommended: boolean;
    scoredAt?: string;
  };
  trademark: unknown | null;
}

function toJsonLd(s: CompareScore['score'], domain: string): JsonLdScoreData {
  const hasMoney = hasValueRangeEvidence(s.valueRange);
  return {
    domain,
    ...(hasMoney ? { expectedValue: s.expectedValue } : {}),
    confidence: s.confidence,
    ...(hasMoney && s.suggestedBuyMax !== undefined ? { suggestedBuyMax: s.suggestedBuyMax } : {}),
    weightedScore: s.weightedScore,
    recommended: s.recommended && hasMoney,
    scoredAt: s.scoredAt ?? new Date().toISOString(),
  };
}

export function renderComparePage(
  domain1: string,
  score1: CompareScore,
  domain2: string,
  score2: CompareScore,
  siteUrl?: string,
): string {
  const site = siteUrl ?? DEFAULT_SITE_URL;
  const money1 = hasValueRangeEvidence(score1.score.valueRange);
  const money2 = hasValueRangeEvidence(score2.score.valueRange);
  const title = `Compare ${escapeHtml(domain1)} vs ${escapeHtml(domain2)} — Domain Decisions | ${SITE_NAME}`;
  const description = `Side-by-side decision evidence for ${escapeHtml(domain1)} and ${escapeHtml(domain2)}. Monetary ranges are shown only when comparable sales support them.`;
  const canon = `/public/compare/${escapeHtml(domain1)}/${escapeHtml(domain2)}`;
  const ogTitle = `Compare ${escapeHtml(domain1)} vs ${escapeHtml(domain2)}`;
  const ogDescription = `Evidence-backed decision comparison — no invented prices.`;

  const il = compareItemListJsonLd(
    domain1,
    toJsonLd(score1.score, domain1),
    domain2,
    toJsonLd(score2.score, domain2),
  );
  const bc = breadcrumbJsonLd(
    [
      { position: 1, name: 'Home', path: '/' },
      { position: 2, name: `Compare: ${domain1} vs ${domain2}`, path: canon },
    ],
    site,
  );
  const org = organizationJsonLd(site);

  const headExtras = [
    metaTags({ title, description, canonical: canon, siteUrl: site, ogTitle, ogDescription }),
    il,
    bc,
    org,
  ].join('\n');

  const col = (d: string, s: CompareScore, hasMoney: boolean): string =>
    [
      '<div class="col">',
      `<h2>${escapeHtml(d)}</h2>`,
      hasMoney
        ? `<div class="stat"><div class="stat-label">Evidence-backed range</div><div class="stat-value">${escapeHtml(formatValueRangeEvidence(s.score.valueRange))}</div></div>`
        : '<div class="stat"><div class="stat-label">Range</div><div class="stat-value">not calculable (fewer than 3 comparable sales)</div></div>',
      `<div class="stat"><div class="stat-label">Weighted Score</div><div class="stat-value ${s.score.weightedScore >= FAVOURABLE_WEIGHTED_SCORE ? 'positive' : 'negative'}">${s.score.weightedScore.toFixed(2)}</div></div>`,
      `<div class="stat"><div class="stat-label">Confidence</div><div class="stat-value">${(s.score.confidence * 100).toFixed(0)}%</div></div>`,
      `<div class="stat"><div class="stat-label">Verdict</div><div class="stat-value ${s.score.recommended && hasMoney ? 'positive' : 'negative'}">${s.score.recommended && hasMoney ? 'Buy' : 'Pass'}</div></div>`,
      '</div>',
    ].join('\n');

  const bodyContent = [
    '<h1>Domain Score Comparison</h1>',
    '<div class="row">',
    col(domain1, score1, money1),
    col(domain2, score2, money2),
    '</div>',
    trackCtaHtml(site),
    '<p class="footer">Automated comparison by <a href="' +
      escapeHtml(site) +
      '">DOMINUS</a>. Estimates, not appraisals.</p>',
  ].join('\n');

  return pageHtml(title, headExtras, COMPARE_CSS_HREF, bodyContent);
}
