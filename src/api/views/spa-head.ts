// SPDX-License-Identifier: AGPL-3.0-only
import { escapeHtml } from './escape.js';

/**
 * Add the absolute URLs crawlers need to the front page. The built index.html
 * cannot know its origin, and social crawlers ignore a relative og:image.
 */
export function withCanonicalHead(html: string, publicAppUrl: string): string {
  const origin = escapeHtml(publicAppUrl.replace(/\/+$/, ''));
  return html
    .replace('content="/public/og-image.png"', `content="${origin}/public/og-image.png"`)
    .replace(
      '</head>',
      `  <link rel="canonical" href="${origin}/" />\n    <meta property="og:url" content="${origin}/" />\n  </head>`,
    );
}
