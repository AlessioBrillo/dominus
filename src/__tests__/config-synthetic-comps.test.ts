// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig, resetConfig } from '../config.js';

const SAVED_ENV = { ...process.env };

afterEach(() => {
  process.env = { ...SAVED_ENV };
  resetConfig();
});

describe('synthetic comparable sales', () => {
  it('has no default path — a demo file must be requested explicitly', () => {
    resetConfig();
    expect(loadConfig().COMPS_DATA_PATH).toBe('');
  });

  it('refuses the bundled fixture in Cloud mode', () => {
    process.env['DATABASE_URL'] = 'postgresql://user@localhost:5432/dominus';
    process.env['COMPS_DATA_PATH'] = './examples/comps-sample.csv';
    resetConfig();
    expect(() => loadConfig()).toThrow(/synthetic example file/);
  });

  it('permits the fixture in Cloud mode only with an explicit rehearsal opt-in', () => {
    process.env['DATABASE_URL'] = 'postgresql://user@localhost:5432/dominus';
    process.env['COMPS_DATA_PATH'] = './examples/comps-sample.csv';
    process.env['ALLOW_SYNTHETIC_COMPS'] = 'true';
    resetConfig();
    expect(loadConfig().COMPS_DATA_PATH).toContain('comps-sample.csv');
  });
});
