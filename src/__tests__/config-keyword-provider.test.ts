// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config.js';

describe('KEYWORD_PROVIDER', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('says what to use instead of the removed google-ads provider', () => {
    vi.stubEnv('KEYWORD_PROVIDER', 'google-ads');
    expect(() => loadConfig()).toThrow(/google-ads was removed.*KEYWORD_DATA_PATH/);
  });

  it('keeps the normal message for any other unknown value', () => {
    vi.stubEnv('KEYWORD_PROVIDER', 'nope');
    expect(() => loadConfig()).toThrow(/KEYWORD_PROVIDER: Invalid option/);
  });
});
