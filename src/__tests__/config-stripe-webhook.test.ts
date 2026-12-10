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

describe('Free hosted signup', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetConfig();
  });

  it('needs sign-in links: without them a verified user has no way in', () => {
    vi.stubEnv('CLOUD_FREE_SIGNUP_ENABLED', 'true');
    vi.stubEnv('MAGIC_LINK_ENABLED', 'false');
    resetConfig();
    expect(() => loadConfig()).toThrow(/MAGIC_LINK_ENABLED/);
  });
});
