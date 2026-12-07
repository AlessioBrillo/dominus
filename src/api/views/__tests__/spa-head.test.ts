// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { withCanonicalHead } from '../spa-head.js';

describe('withCanonicalHead', () => {
  const index = readFileSync(new URL('../../../../frontend/index.html', import.meta.url), 'utf8');

  it('makes the real front page canonical and its image absolute', () => {
    const html = withCanonicalHead(index, 'https://dominus.test/');
    expect(html).toContain('<link rel="canonical" href="https://dominus.test/" />');
    expect(html).toContain('content="https://dominus.test/public/og-image.png"');
  });
});
