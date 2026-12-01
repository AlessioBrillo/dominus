// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest';
import {
  classifyEvidenceSource,
  qualityForProvenance,
  resolveProviderProvenance,
} from '../provenance.js';

describe('provenance classification', () => {
  it('classifies declared synthetic tags and example paths as synthetic', () => {
    for (const source of [
      'synthetic-sample',
      'synthetic',
      'demo',
      'fixture',
      'examples/renamed.json',
      './examples/comps-sample.csv',
      'C:\\repo\\examples\\renamed.csv',
    ]) {
      expect(classifyEvidenceSource(source)).toBe('synthetic');
    }
  });

  it('never calls unknown or estimated sources measured', () => {
    expect(classifyEvidenceSource(undefined)).toBeUndefined();
    expect(classifyEvidenceSource('unknown-provider')).toBeUndefined();
    expect(classifyEvidenceSource('google-suggest')).toBe('estimated');
    expect(classifyEvidenceSource('fallback')).toBe('estimated');
    expect(classifyEvidenceSource('public-report')).toBe('estimated');
  });

  it('preserves an explicit operator declaration of measured', () => {
    expect(classifyEvidenceSource('measured')).toBe('measured');
    expect(classifyEvidenceSource('measured:operator export')).toBe('measured');
    expect(resolveProviderProvenance('measured', './examples/renamed.csv')).toBe('measured');
    expect(resolveProviderProvenance(undefined, './examples/renamed.csv')).toBe('synthetic');
    expect(resolveProviderProvenance(undefined, '/opt/data/export.csv')).toBe('operator-file');
  });

  it('maps structured provider provenance to signal quality', () => {
    expect(qualityForProvenance('synthetic')).toBe('synthetic');
    expect(qualityForProvenance('public-report')).toBe('estimated');
    expect(qualityForProvenance('operator-file')).toBe('measured');
    expect(qualityForProvenance('measured')).toBe('measured');
  });
});
