// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig, resetConfig } from '../config.js';

describe('Stripe webhook secret', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetConfig();
  });

  it('is mandatory with a Stripe key: unsigned events would be acknowledged and lost', () => {
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_x');
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', '');
    resetConfig();
    expect(() => loadConfig()).toThrow(/STRIPE_WEBHOOK_SECRET/);
  });
});
