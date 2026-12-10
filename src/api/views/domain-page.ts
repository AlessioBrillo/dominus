// SPDX-License-Identifier: AGPL-3.0-only
import { escapeHtml } from './escape.js';
import {
  pageHtml,
  trackCtaHtml,
  BASE_CSS_HREF,
  SITE_NAME,
  DEFAULT_SITE_URL,
} from './page-template.js';
import { scoreDatasetJsonLd, breadcrumbJsonLd, organizationJsonLd, metaTags } from './jsonld.js';
import type { JsonLdScoreData } from './jsonld.js';
import {
  hasValueRangeEvidence,
  FAVOURABLE_WEIGHTED_SCORE,
  formatValueRangeEvidence,
} from '../../scoring/decision-contract.js';
import type { ValueRange } from '../../types/score.js';

interface DomainScore {
  expectedValue: number;
  valueRange?: ValueRange | undefined;
  confidence: number;
  suggestedBuyMax?: number | undefined;
  suggestedListPrice: number;
  weightedScore: number;
  recommended: boolean;
  scoredAt: string;
}

function toJsonLd(s: DomainScore, domain: string): JsonLdScoreData {
  const hasMoney = hasValueRangeEvidence(s.valueRange);
  return {
    domain,
    ...(hasMoney ? { expectedValue: s.expectedValue } : {}),
    confidence: s.confidence,
    ...(hasMoney && s.suggestedBuyMax !== undefined ? { suggestedBuyMax: s.suggestedBuyMax } : {}),
    weightedScore: s.weightedScore,
    recommended: s.recommended && hasMoney,
    scoredAt: s.scoredAt,
  };
}

export function renderDomainPage(
  domain: string,
  score: DomainScore,
  trademark?: {
    verdict: string;
    verifiedSources: string[];
    matchedMark?: string | null;
    partial?: boolean | undefined;
  } | null,
  siteUrl?: string,
): string {
  const site = siteUrl ?? DEFAULT_SITE_URL;
  const hasMoney = hasValueRangeEvidence(score.valueRange);
  const tmClear = trademark?.verdict === 'clear' && trademark.partial !== true;
  const verdict = score.recommended && tmClear && hasMoney ? 'Recommended' : 'Not Recommended';
  const tmStatus = tmClear
    ? 'Clear'
    : trademark?.verdict === 'blocked'
      ? 'Blocked'
      : trademark?.partial === true
        ? 'Partial (US/EU only) — not clear'
        : trademark?.verdict === 'unverified'
          ? 'Unverified'
          : null;

  const title = `${escapeHtml(domain)} — Domain Decision & Score | ${SITE_NAME}`;
  const description = hasMoney
    ? `Evidence-backed range for ${escapeHtml(domain)}: ${formatValueRangeEvidence(score.valueRange)}, confidence ${(score.confidence * 100).toFixed(0)}%. A decision method, not an appraisal.`
    : `Decision evidence for ${escapeHtml(domain)}: monetary range not calculable (fewer than 3 comparable sales). No buy ceiling is invented.`;
  const canon = `/public/domain/${escapeHtml(domain)}`;
  const ogTitle = `${escapeHtml(domain)} — Domain Decision`;
  const ogDescription = hasMoney
    ? `Range: ${formatValueRangeEvidence(score.valueRange)} | Confidence: ${(score.confidence * 100).toFixed(0)}%`
    : 'Not calculable without comparable sales — the method, not a guessed price.';

  const jsld = scoreDatasetJsonLd(toJsonLd(score, domain));
  const bc = breadcrumbJsonLd(
    [
      { position: 1, name: 'Home', path: '/' },
      { position: 2, name: `Domain: ${domain}`, path: canon },
    ],
    site,
  );
  const org = organizationJsonLd(site);

  const headExtras = [
    metaTags({ title, description, canonical: canon, siteUrl: site, ogTitle, ogDescription }),
    `<link rel="alternate" type="application/json" href="/public/domain/${escapeHtml(domain)}">`,
    jsld,
    bc,
    org,
  ].join('\n');

  const tmHtml = tmStatus
    ? `<div><span class="badge ${trademark!.verdict}">Trademark: ${tmStatus}</span></div>`
    : '';

  const moneyHtml = hasMoney
    ? [
        `<div class="stat"><div class="stat-label">Evidence-backed range</div><div class="stat-value">${escapeHtml(formatValueRangeEvidence(score.valueRange))}</div></div>`,
        `<div class="stat"><div class="stat-label">Confidence</div><div class="stat-value">${(score.confidence * 100).toFixed(0)}%</div></div>`,
        `<div class="stat"><div class="stat-label">Weighted Score</div><div class="stat-value ${score.weightedScore >= FAVOURABLE_WEIGHTED_SCORE ? 'positive' : 'negative'}">${score.weightedScore.toFixed(2)}</div></div>`,
        `<div class="stat"><div class="stat-label">Verdict</div><div class="stat-value ${score.recommended ? 'positive' : 'negative'}">${verdict}</div></div>`,
      ].join('\n')
    : [
        '<div class="stat"><div class="stat-label">Range</div><div class="stat-value">not calculable (fewer than 3 comparable sales)</div></div>',
        `<div class="stat"><div class="stat-label">Confidence</div><div class="stat-value">${(score.confidence * 100).toFixed(0)}%</div></div>`,
        `<div class="stat"><div class="stat-label">Weighted Score</div><div class="stat-value ${score.weightedScore >= FAVOURABLE_WEIGHTED_SCORE ? 'positive' : 'negative'}">${score.weightedScore.toFixed(2)}</div></div>`,
        '<div class="stat"><div class="stat-label">Verdict</div><div class="stat-value negative">PASS</div></div>',
      ].join('\n');

  const buyMaxHtml =
    hasMoney && score.suggestedBuyMax !== undefined
      ? `<div class="stat"><div class="stat-label">Suggested Buy Max</div><div class="stat-value">€${score.suggestedBuyMax.toFixed(0)}</div></div>`
      : '';
  const listPriceHtml =
    hasMoney && tmClear
      ? `<div class="stat"><div class="stat-label">Suggested List Price</div><div class="stat-value">€${score.suggestedListPrice.toFixed(0)}</div></div>`
      : '';

  const bodyContent = [
    '<div class="card">',
    `<h1>${escapeHtml(domain)}</h1>`,
    '<p class="subtitle">Domain decision evidence</p>',
    tmHtml,
    '<div class="grid">',
    moneyHtml,
    '</div>',
    '<div class="grid">',
    buyMaxHtml,
    listPriceHtml,
    '</div>',
    trackCtaHtml(site, domain),
    '<p class="footer">Decision method by <a href="' +
      escapeHtml(site) +
      '">DOMINUS</a>. It is not an appraisal, not an offer to sell the domain and not investment advice.</p>',
    '</div>',
  ].join('\n');

  return pageHtml(title, headExtras, BASE_CSS_HREF, bodyContent);
}
