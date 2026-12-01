// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Provenance is a declared property of the evidence, not a filename
 * convention. A provider states what its data is; the scoring engine reads
 * that statement instead of guessing from a basename (ADR-0120).
 *
 * The helpers below are deliberately conservative: when a source cannot be
 * identified it returns `undefined`, never "measured". An explicit operator
 * declaration of `measured` is the only thing that overrides the synthetic
 * path/tag rules.
 */
export type EvidenceQuality = 'synthetic' | 'estimated' | 'measured';

export type ProviderProvenance =
  'synthetic' | 'estimated' | 'operator-file' | 'public-report' | 'measured';

const SYNTHETIC_TAGS = new Set(['synthetic-sample', 'synthetic', 'demo', 'fixture']);
const ESTIMATED_TAGS = new Set([
  'estimated',
  'google-suggest',
  'suggestion',
  'fallback',
  'public-report',
  'public-reports',
]);
const MEASURED_TAGS = new Set([
  'manual',
  'manual-csv',
  'operator-file',
  'measured',
  'keyword-planner',
  'retail-sales',
  'namebio',
  'namebio-byok',
  'namebio-retailstats',
]);

function isOperatorMeasured(normalized: string): boolean {
  return (
    normalized === 'measured' ||
    normalized.startsWith('measured:') ||
    normalized === 'operator-file' ||
    normalized.startsWith('operator-file:')
  );
}

/**
 * Classify a declared source tag or a path. Paths under `examples/` are
 * bundled demonstrations regardless of what the file is called, so renaming
 * a sample cannot silently turn it into measured evidence.
 */
export function classifyEvidenceSource(source: string | undefined): EvidenceQuality | undefined {
  if (source === undefined) return undefined;
  const normalized = source.replace(/\\/g, '/').trim().toLowerCase();
  if (normalized === '') return undefined;

  // An operator who explicitly declares the provenance wins over heuristics.
  if (isOperatorMeasured(normalized)) return 'measured';
  if (normalized.includes('/examples/') || normalized.startsWith('examples/')) return 'synthetic';

  const tokens = normalized.split(/[^a-z0-9]+/u).filter((token) => token !== '');
  if (
    SYNTHETIC_TAGS.has(normalized) ||
    tokens.some((token) => SYNTHETIC_TAGS.has(token) || token === 'sample')
  ) {
    return 'synthetic';
  }
  if (ESTIMATED_TAGS.has(normalized) || tokens.some((token) => ESTIMATED_TAGS.has(token))) {
    return 'estimated';
  }
  if (MEASURED_TAGS.has(normalized)) return 'measured';
  return undefined;
}

/**
 * Resolve a provider's declared provenance and its configured path into one
 * structured value. An explicit `measured` declaration is preserved; every
 * synthetic tag or `examples/` path stays synthetic however the file is named.
 */
export function resolveProviderProvenance(
  declared: string | undefined,
  filePath?: string,
): ProviderProvenance {
  const declaredQuality = classifyEvidenceSource(declared);
  if (declaredQuality !== undefined) {
    if (declaredQuality === 'measured') return 'measured';
    if (declaredQuality === 'synthetic') return 'synthetic';
    return 'estimated';
  }
  const pathQuality = classifyEvidenceSource(filePath);
  if (pathQuality === 'synthetic') return 'synthetic';
  if (pathQuality === 'estimated') return 'estimated';
  return 'operator-file';
}

/** Classify the structured provenance a provider declares in its details. */
export function qualityForProvenance(provenance: string | undefined): EvidenceQuality | undefined {
  if (provenance === undefined) return undefined;
  switch (provenance) {
    case 'synthetic':
      return 'synthetic';
    case 'estimated':
    case 'public-report':
      return 'estimated';
    case 'operator-file':
    case 'measured':
      return 'measured';
    default:
      return classifyEvidenceSource(provenance);
  }
}
