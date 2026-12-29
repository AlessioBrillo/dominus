// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, beforeEach, afterAll, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ManualCompsProvider } from '../manual-comps-provider.js';

const csvDir = mkdtempSync(join(tmpdir(), 'dominus-comps-'));
let csvCount = 0;

afterAll(() => {
  rmSync(csvDir, { recursive: true, force: true });
});

function writeCsv(content: string): string {
  const path = join(csvDir, `comps-${csvCount++}.csv`);
  writeFileSync(path, content, 'utf-8');
  return path;
}

describe('ManualCompsProvider', () => {
  it('returns empty array when no data file', async () => {
    const provider = new ManualCompsProvider();
    const sales = await provider.getSales('app');
    expect(sales).toEqual([]);
  });

  it('returns empty array for unmatched term', async () => {
    const provider = new ManualCompsProvider();
    const sales = await provider.getSales('xyzqwerty');
    expect(sales).toEqual([]);
  });

  it('keeps a renamed sample synthetic because the examples path is the contract', () => {
    const provider = new ManualCompsProvider('examples/renamed-comps.csv');

    expect(provider.provenance).toBe('synthetic');
    expect(provider.source).toBe('synthetic-sample');
  });

  it('honours a declared synthetic tag and an explicit measured declaration', () => {
    const fixture = new ManualCompsProvider('/opt/data/comps.csv', 'demo');
    const declared = new ManualCompsProvider('examples/comps-sample.csv', 'measured');

    expect(fixture.provenance).toBe('synthetic');
    expect(declared.provenance).toBe('measured');
    expect(declared.source).toBe('manual-csv');
  });
});

describe('ManualCompsProvider — word-boundary matching', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dominus-comps-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('returns empty array when CSV has only a header', async () => {
    const path = writeCsv('domain,price,date,venue\n');
    const provider = new ManualCompsProvider(path);
    const sales = await provider.getSales('anything');
    expect(sales).toEqual([]);
  });

  it('skips rows with non-numeric price', async () => {
    const path = writeCsv(
      'domain,price,date,venue\napp.com,not-a-number,2025-01-01,sedo\nmyapp.com,500,2025-01-01,sedo\n',
    );
    const provider = new ManualCompsProvider(path);
    const sales = await provider.getSales('myapp');
    expect(sales).toHaveLength(1);
    expect(sales[0]?.salePrice).toBe(500);
  });

  it('handles non-existent CSV file gracefully', async () => {
    const provider = new ManualCompsProvider('/nonexistent/path.csv');
    const sales = await provider.getSales('anything');
    expect(sales).toEqual([]);
  });

  it('skips CSV rows with fewer than 4 columns', async () => {
    const path = writeCsv('domain,price,date,venue\napp.com,1000\nmyapp.com,500,2025-01-01,sedo\n');
    const provider = new ManualCompsProvider(path);
    const sales = await provider.getSales('myapp');
    expect(sales).toHaveLength(1);
    expect(sales[0]?.salePrice).toBe(500);
  });

  it('handles CSV row with empty domain name gracefully', async () => {
    const path = writeCsv(
      'domain,price,date,venue\n,1000,2025-01-01,sedo\napp.com,500,2025-01-01,namecheap\n',
    );
    const provider = new ManualCompsProvider(path);
    const sales = await provider.getSales('app');
    expect(sales).toHaveLength(1);
    expect(sales[0]?.domain).toBe('app.com');
  });

  it('handles domain without a dot (single label)', async () => {
    const path = writeCsv('domain,price,date,venue\nlocalhost,500,2025-01-01,sedo\n');
    const provider = new ManualCompsProvider(path);
    const sales = await provider.getSales('localhost');
    expect(sales).toHaveLength(1);
    expect(sales[0]?.domain).toBe('localhost');
  });

  it('matches an exact SLD token (app matches app.com)', async () => {
    // Arrange
    const path = writeCsv('domain,price,date,venue\napp.com,1000,2025-01-01,namecheap\n');
    const provider = new ManualCompsProvider(path);

    // Act + Assert
    const out = await provider.getSales('app');
    expect(out).toHaveLength(1);
    expect(out[0]?.domain).toBe('app.com');
  });

  it('does NOT match a substring (app does not match snapps.com)', async () => {
    // Arrange — the bug the rewrite fixes
    const path = writeCsv(
      'domain,price,date,venue\nsnapps.com,500,2025-01-01,namecheap\nappsolutely.com,800,2025-02-01,sedo\n',
    );
    const provider = new ManualCompsProvider(path);

    // Act + Assert
    const out = await provider.getSales('app');
    expect(out).toEqual([]);
  });

  it('matches when the term is one of several hyphenated tokens', async () => {
    // Arrange
    const path = writeCsv(
      'domain,price,date,venue\nmy-app.com,2000,2025-01-01,sedo\nmy-app.io,1500,2025-02-01,dan\nmy-cloud.com,3000,2025-03-01,atom\n',
    );
    const provider = new ManualCompsProvider(path);

    // Act + Assert
    const out = await provider.getSales('app');
    expect(out.map((s) => s.domain).sort()).toEqual(['my-app.com', 'my-app.io']);
  });

  it('is case-insensitive on the term', async () => {
    // Arrange
    const path = writeCsv('domain,price,date,venue\nMyApp.com,2000,2025-01-01,sedo\n');
    const provider = new ManualCompsProvider(path);

    // Act + Assert
    expect(await provider.getSales('myapp')).toHaveLength(1);
    expect(await provider.getSales('MYAPP')).toHaveLength(1);
  });

  it('strips non-letter characters from the SLD before tokenising', async () => {
    // Arrange — the SLD "1cloud" tokenises to ["cloud"]
    const path = writeCsv('domain,price,date,venue\n1cloud.com,2500,2025-01-01,sedo\n');
    const provider = new ManualCompsProvider(path);

    // Act + Assert — searching "cloud" matches; "1cloud" does not
    expect(await provider.getSales('cloud')).toHaveLength(1);
    expect(await provider.getSales('1cloud')).toEqual([]);
  });

  it('returns no matches for an empty or whitespace-only term', async () => {
    // Arrange
    const path = writeCsv('domain,price,date,venue\napp.com,1000,2025-01-01,namecheap\n');
    const provider = new ManualCompsProvider(path);

    // Act + Assert
    expect(await provider.getSales('')).toEqual([]);
    expect(await provider.getSales('   ')).toEqual([]);
  });

  it('handles multi-label ccTLDs by tokenising the SLD only', async () => {
    // Arrange - foo.co.uk → SLD = "foo"
    const path = writeCsv(
      'domain,price,date,venue\nfoo.co.uk,1000,2025-01-01,sedo\nbar.co.uk,500,2025-01-01,dan\n',
    );
    const provider = new ManualCompsProvider(path);

    // Act + Assert
    const out = await provider.getSales('foo');
    expect(out).toHaveLength(1);
    expect(out[0]?.domain).toBe('foo.co.uk');
  });
});

describe('ManualCompsProvider - currency (ADR-0123)', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dominus-comps-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('labels rows without a currency column using the declared default', async () => {
    const path = writeCsv('domain,price,date,venue\napp.com,500,2025-01-01,sedo\n');
    const provider = new ManualCompsProvider(path, undefined, 'usd');

    const sales = await provider.getSales('app');

    expect(sales).toHaveLength(1);
    expect(sales[0]?.currency).toBe('USD');
    expect(sales[0]?.salePrice).toBe(500);
  });

  it('lets a row-level currency column override the default', async () => {
    const path = writeCsv(
      'domain,price,date,venue,currency\napp.com,500,2025-01-01,sedo,GBP\napp.org,300,2025-01-01,dan,EUR\n',
    );
    const provider = new ManualCompsProvider(path, undefined, 'USD');

    const sales = await provider.getSales('app');

    expect(sales.map((sale) => [sale.domain, sale.currency])).toEqual([
      ['app.com', 'GBP'],
      ['app.org', 'EUR'],
    ]);
  });

  it('skips rows whose currency is malformed instead of assuming EUR', async () => {
    const path = writeCsv(
      'domain,price,date,venue,currency\napp.com,500,2025-01-01,sedo,dollars\napp.net,300,2025-01-01,dan,USD\n',
    );
    const provider = new ManualCompsProvider(path);

    const sales = await provider.getSales('app');

    expect(sales.map((sale) => sale.domain)).toEqual(['app.net']);
  });
});
