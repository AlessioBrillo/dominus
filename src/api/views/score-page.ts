// SPDX-License-Identifier: AGPL-3.0-only
import { escapeHtml } from './escape.js';
import { pageHtml, trackCtaHtml, BASE_CSS_HREF, SITE_NAME } from './page-template.js';
import { scoreDatasetJsonLd, breadcrumbJsonLd, organizationJsonLd, metaTags } from './jsonld.js';
import type { JsonLdScoreData } from './jsonld.js';
import {
  formatValueRangeEvidence,
  hasValueRangeEvidence,
  FAVOURABLE_WEIGHTED_SCORE,
} from '../../scoring/decision-contract.js';
import type { ValueRange } from '../../types/score.js';

interface ScoreData {
  slug: string;
  domain: string;
  score: {
    expectedValue: number;
    confidence: number;
    suggestedBuyMax?: number | undefined;
    suggestedListPrice: number;
    weightedScore: number;
    recommended: boolean;
    scoredAt: string;
    /** Structured evidence contract; absent means no monetary figures. */
    valueRange?: ValueRange | undefined;
    missingEvidence?: string[] | undefined;
    rationale?: string | undefined;
  };
  trademark: {
    verdict: string;
    verifiedSources: string[];
    matchedMark?: string | null;
    partial?: boolean | null;
  } | null;
  viewCount: number;
  createdAt: string;
}

function toJsonLd(s: ScoreData['score'], domain: string): JsonLdScoreData {
  return {
    domain,
    expectedValue: s.expectedValue,
    confidence: s.confidence,
    suggestedBuyMax: s.suggestedBuyMax,
    weightedScore: s.weightedScore,
    recommended: s.recommended,
    scoredAt: s.scoredAt,
  };
}

/**
 * Without a comparable-sales range there is no expected value to publish.
 * The dataset still says how the score was produced, but carries no monetary
 * PropertyValue at all (ADR-0120).
 */
function scoreDatasetWithoutMoney(s: ScoreData['score'], domain: string): string {
  const dataset = {
    '@context': 'https://schema.org',
    '@type': 'Dataset',
    name: `DOMINUS automated score for ${domain}`,
    description: `Automated heuristic score for ${domain}, produced on ${s.scoredAt.split('T')[0]}. No comparable-sales range is available, so no monetary estimate is published. Not an appraisal, an offer to sell the domain or investment advice.`,
    creator: { '@type': 'Organization', name: SITE_NAME },
    datePublished: s.scoredAt,
    isAccessibleForFree: true,
    variableMeasured: [
      { '@type': 'PropertyValue', name: 'Weighted score', value: s.weightedScore },
      {
        '@type': 'PropertyValue',
        name: 'Confidence',
        value: Math.round(s.confidence * 100),
        unitText: 'percent',
      },
    ],
  };
  return `<script type="application/ld+json">${JSON.stringify(dataset)}</script>`;
}

export function renderScorePage(data: ScoreData, siteUrl: string): string {
  const { score, trademark, domain } = data;
  const hasMoney = hasValueRangeEvidence(score.valueRange);
  const partialTm = trademark?.partial === true;
  const cleared = trademark?.verdict === 'clear' && !partialTm;
  const verdict = cleared && score.recommended ? 'Recommended' : 'Not Recommended';
  const tmStatus = partialTm
    ? 'Partial — not clear, buy not authorized'
    : trademark?.verdict === 'clear'
      ? 'Clear'
      : trademark?.verdict === 'blocked'
        ? 'Blocked'
        : 'Unverified';
  const canonicalUrl = `/public/s/${data.slug}`;

  const title = `${escapeHtml(domain)} — Domain Score | ${SITE_NAME}`;
  const figures = hasMoney
    ? `expected value €${score.expectedValue.toFixed(0)}, confidence ${(score.confidence * 100).toFixed(0)}%, weighted score ${score.weightedScore.toFixed(2)}`
    : `no comparable-sales range, so no monetary estimate; confidence ${(score.confidence * 100).toFixed(0)}%, weighted score ${score.weightedScore.toFixed(2)}`;
  const description = `${escapeHtml(domain)} scored: ${figures}. Not an appraisal or investment advice.`;
  const ogTitle = `${escapeHtml(domain)} — Domain Score`;
  const ogDescription = hasMoney
    ? `Expected Value: €${score.expectedValue.toFixed(0)} | Confidence: ${(score.confidence * 100).toFixed(0)}% | Weighted Score: ${score.weightedScore.toFixed(2)}`
    : `Comparable-sales range: not calculable | Confidence: ${(score.confidence * 100).toFixed(0)}% | Weighted Score: ${score.weightedScore.toFixed(2)}`;
  const ogImage = `${siteUrl}/public/s/${data.slug}/og.png`;

  const jsld = hasMoney
    ? scoreDatasetJsonLd(toJsonLd(score, domain))
    : scoreDatasetWithoutMoney(score, domain);
  const bc = breadcrumbJsonLd(
    [
      { position: 1, name: 'Home', path: '/' },
      { position: 2, name: `Score: ${domain}`, path: canonicalUrl },
    ],
    siteUrl,
  );
  const org = organizationJsonLd(siteUrl);

  const headExtras = [
    metaTags({
      title,
      description,
      canonical: canonicalUrl,
      siteUrl,
      ogTitle,
      ogDescription,
      ogImage,
    }),
    `<link rel="alternate" type="application/json" href="/public/s/${data.slug}">`,
    jsld,
    bc,
    org,
  ].join('\n');

  const buyMaxStat =
    hasMoney && cleared && score.suggestedBuyMax !== undefined
      ? `<div class="stat"><div class="stat-label">Suggested Buy Max</div><div class="stat-value">€${score.suggestedBuyMax.toFixed(0)}</div></div>`
      : '';

  const bodyContent = [
    '<div class="card">',
    `<h1>${escapeHtml(domain)}</h1>`,
    '<p class="subtitle">Domain Investment Score</p>',
    `<div class="stat"><div class="stat-label">Comparable-sales range</div><div class="stat-value">${escapeHtml(formatValueRangeEvidence(score.valueRange))}</div></div>`,
    ...((score.missingEvidence ?? []).length > 0
      ? [
          `<p class="subtitle">Missing evidence: ${escapeHtml((score.missingEvidence ?? []).join('; '))}</p>`,
        ]
      : []),
    ...(score.rationale !== undefined && score.rationale !== ''
      ? [`<p class="subtitle">${escapeHtml(score.rationale)}</p>`]
      : []),
    '<div class="grid">',
    ...(hasMoney
      ? [
          `<div class="stat"><div class="stat-label">Expected Value</div><div class="stat-value ${score.expectedValue >= 100 ? 'positive' : ''}">€${score.expectedValue.toFixed(0)}</div></div>`,
        ]
      : []),
    `<div class="stat"><div class="stat-label">Confidence</div><div class="stat-value">${(score.confidence * 100).toFixed(0)}%</div></div>`,
    `<div class="stat"><div class="stat-label">Weighted Score</div><div class="stat-value ${score.weightedScore >= FAVOURABLE_WEIGHTED_SCORE ? 'positive' : 'negative'}">${score.weightedScore.toFixed(2)}</div></div>`,
    `<div class="stat"><div class="stat-label">Verdict</div><div class="stat-value ${verdict === 'Recommended' ? 'positive' : 'negative'}">${verdict}</div></div>`,
    '</div>',
    trademark
      ? `<div style="margin-bottom:1rem"><span class="badge ${partialTm ? 'unverified' : trademark.verdict}">Trademark: ${tmStatus}</span></div>`
      : '',
    '<div class="grid">',
    buyMaxStat,
    ...(hasMoney
      ? [
          `<div class="stat"><div class="stat-label">Suggested List Price</div><div class="stat-value">€${score.suggestedListPrice.toFixed(0)}</div></div>`,
        ]
      : []),
    '</div>',
    trackCtaHtml(siteUrl, domain),
    '<p class="footer">Scored with <a href="' + escapeHtml(siteUrl) + '">DOMINUS</a></p>',
    '</div>',
  ].join('\n');

  return pageHtml(title, headExtras, BASE_CSS_HREF, bodyContent);
}
