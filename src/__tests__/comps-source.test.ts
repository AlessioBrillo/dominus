// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { hasRealCompsSource, type Config } from '../config.js';

const base = {
  COMPS_PROVIDER: 'manual',
  COMPS_DATA_PATH: '',
  PUBLIC_COMPS_URL: '',
  NAMEBIO_API_KEY: undefined,
} as unknown as Config;

describe('hasRealCompsSource', () => {
  it('is false by default and for the bundled synthetic sample', () => {
    expect(hasRealCompsSource(base)).toBe(false);
    expect(hasRealCompsSource({ ...base, COMPS_DATA_PATH: './examples/comps-sample.csv' })).toBe(
      false,
    );
  });

  it('is true for a real file, a NameBio key or a public sales report', () => {
    expect(hasRealCompsSource({ ...base, COMPS_DATA_PATH: '/data/comps.csv' })).toBe(true);
    expect(
      hasRealCompsSource({ ...base, COMPS_PROVIDER: 'namebio', NAMEBIO_API_KEY: 'k' } as Config),
    ).toBe(true);
    expect(
      hasRealCompsSource({
        ...base,
        COMPS_PROVIDER: 'public-reports',
        PUBLIC_COMPS_URL: 'https://example.com/sales.csv',
      } as Config),
    ).toBe(true);
  });
});
