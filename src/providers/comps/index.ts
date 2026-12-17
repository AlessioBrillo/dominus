// SPDX-License-Identifier: AGPL-3.0-only
import { ProviderError } from '../../types/errors.js';
import type { ComparableSale, CompsProvider } from './comps-provider.js';
import { ManualCompsProvider } from './manual-comps-provider.js';
import { NameBioProvider } from './namebio-provider.js';
import { PublicReportsCompsProvider } from './public-reports-comps-provider.js';
export { ManualCompsProvider, NameBioProvider, PublicReportsCompsProvider };
export type { ComparableSale, CompsProvider };

export interface CompsProviderConfig {
  csvFilePath: string | undefined;
  namebioApiKey: string | undefined;
  namebioEmail?: string | undefined;
  publicCompsUrl?: string | undefined;
  publicCompsAttribution?: string | undefined;
  publicCompsSourceUrl?: string | undefined;
  publicCompsProvenance?: string | undefined;
  publicCompsCurrency?: string | undefined;
  manualCurrency?: string | undefined;
}

export function createCompsProvider(type: string, config: CompsProviderConfig): CompsProvider {
  switch (type) {
    case 'manual':
      return new ManualCompsProvider(config.csvFilePath, undefined, config.manualCurrency ?? 'EUR');
    case 'namebio':
      return new NameBioProvider({
        apiKey: config.namebioApiKey,
        email: config.namebioEmail,
      });
    case 'public-reports':
      return new PublicReportsCompsProvider({
        url: config.publicCompsUrl ?? '',
        attribution: config.publicCompsAttribution ?? '',
        sourceUrl: config.publicCompsSourceUrl ?? '',
        currency: config.publicCompsCurrency ?? '',
        provenance: config.publicCompsProvenance ?? 'public-report',
      });
    default:
      throw new ProviderError(
        `Unknown comps provider type: '${type}'. Valid types: manual, namebio, public-reports`,
        'comps',
      );
  }
}
