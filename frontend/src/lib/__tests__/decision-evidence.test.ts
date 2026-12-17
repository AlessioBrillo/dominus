// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest';
import { comparablePrice, euro } from '../decision-evidence';

describe('comparablePrice', () => {
  it('shows the native USD amount, the EUR equivalent and the dated ECB rate', () => {
    const text = comparablePrice({
      domain: 'cloud.com',
      priceEur: 100,
      priceOriginal: 117.45,
      currency: 'USD',
      fxRate: 1.1745,
      fxRateDate: '2026-12-16',
      saleDate: '2026-01-10',
      venue: 'NameBio',
      reasons: [],
      source: 'namebio',
    });

    expect(text).toBe('US$117 (€100 at ECB 1.1745 (2026-12-16))');
  });

  it('formats a EUR sale without any conversion annotation', () => {
    const text = comparablePrice({
      domain: 'cloud.com',
      priceEur: 1200,
      priceOriginal: 1200,
      currency: 'EUR',
      saleDate: '2026-01-10',
      venue: 'Sedo',
      reasons: [],
      source: 'manual-csv',
    });

    expect(text).toContain('1,200');
    expect(text).not.toContain('at ECB');
  });
});

describe('euro', () => {
  it('guesses nothing when the value is missing', () => {
    expect(euro(undefined)).toBe('not calculable');
    expect(euro(250)).toContain('250');
  });
});
