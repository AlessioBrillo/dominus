// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, '..', '..', 'scripts', 'launch-check.mjs');

/**
 * The launch gate must be executable and it must fail.
 *
 * A launch gate that always passes is a rubber stamp; one that cannot be
 * run is a document. These tests run the real script and assert both the
 * failure and the success path.
 */
function runGate(
  env: Record<string, string | undefined>,
  args: string[] = ['--cloud'],
): {
  status: number | null;
  output: string;
} {
  const result = spawnSync(process.execPath, [script, ...args], {
    env: { PATH: process.env.PATH, ...env },
    encoding: 'utf-8',
  });
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

const COMPLETE_ENV = {
  LEGAL_ENTITY_NAME: 'Example Operator SRL',
  LEGAL_ENTITY_KIND: 'company',
  LEGAL_REGISTERED_ADDRESS: 'Via Roma 1, 00100 Roma (RM), Italy',
  LEGAL_VAT_ID: 'IT12345678901',
  LEGAL_REGISTRO_IMPRESE: 'Registro Imprese di Roma',
  LEGAL_REA_NUMBER: 'RM-123456',
  LEGAL_PEC: 'example@pec.it',
  LEGAL_CONTACT_EMAIL: 'hello@example.it',
  LEGAL_PRIVACY_EMAIL: 'privacy@example.it',
  METRICS_TOKEN: 'metrics-token-value',
  BACKUP_DIR: '/var/backups/dominus',
  BACKUP_RETENTION_DAYS: '30',
};

describe('launch-check', () => {
  it('fails when a registered business omits a required register field', () => {
    const { status, output } = runGate({ ...COMPLETE_ENV, LEGAL_REA_NUMBER: undefined });

    expect(status).toBe(1);
    expect(output).toContain('legal identity');
    expect(output).toContain('LEGAL_REA_NUMBER');
  });

  it('fails when a natural person is put behind a paid service', () => {
    const { status, output } = runGate(
      {
        ...COMPLETE_ENV,
        LEGAL_ENTITY_KIND: 'individual',
        LEGAL_VAT_ID: undefined,
        LEGAL_REGISTRO_IMPRESE: undefined,
        LEGAL_REA_NUMBER: undefined,
        LEGAL_PEC: undefined,
        CLOUD_PAID_ENABLED: 'true',
      },
      ['--cloud'],
    );

    expect(status).toBe(1);
    expect(output).toContain('cannot sell a paid subscription');
  });

  it('fails when a placeholder is left in the identity', () => {
    const { status, output } = runGate({
      ...COMPLETE_ENV,
      LEGAL_PRIVACY_EMAIL: 'privacy@dominus.example',
    });

    expect(status).toBe(1);
    expect(output).toContain('legal identity');
  });

  it('fails when the backups are not configured', () => {
    const { status, output } = runGate({ ...COMPLETE_ENV, BACKUP_DIR: undefined });

    expect(status).toBe(1);
    expect(output).toContain('backups');
  });

  it('fails when the metrics token is missing', () => {
    const { status, output } = runGate({ ...COMPLETE_ENV, METRICS_TOKEN: undefined });

    expect(status).toBe(1);
    expect(output).toContain('metrics access control');
  });

  it('passes when every required check is satisfied', () => {
    const { status, output } = runGate(COMPLETE_ENV);

    expect(output).toContain('legal identity: the project identity is complete');
    expect(status).toBe(0);
  });

  it('warns about the third-party audit without failing the free launch', () => {
    const { status, output } = runGate(COMPLETE_ENV);

    expect(output).toContain('security audit');
    expect(status).toBe(0);
  });

  // The page shows the range and keeps the expected value in its JSON-LD.
  // Without comparable sales the JSON withholds the money (ADR-0119). The gate
  // used to fail such a deployment; it must fail only when the page disagrees.
  it.each([
    [
      'accepts a page that says the value is not calculable',
      undefined,
      'Range: not calculable',
      'PASS',
    ],
    ['rejects a page that shows a value the JSON withholds', undefined, 'Range: €1200', 'FAIL'],
    ['accepts the same value in the page JSON-LD', 1200.5, '{"value":1200.5}', 'PASS'],
    ['rejects a different value in the page JSON-LD', 1200.5, '{"value":900}', 'FAIL'],
  ])('%s', async (_name, expectedValue, page, expected) => {
    const evidence = mkdtempSync(join(tmpdir(), 'launch-check-'));
    const server = createServer((req, res) => {
      const html = req.headers.accept === 'text/html';
      res.setHeader('content-type', html ? 'text/html' : 'application/json');
      res.end(html ? page : JSON.stringify({ domain: 'example.com', score: { expectedValue } }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    const output = await new Promise<string>((resolve) => {
      let text = '';
      const child = spawn(
        process.execPath,
        [script, '--cloud', '--url', url, '--skip-trademark', '--evidence', evidence],
        { env: { PATH: process.env.PATH, ...COMPLETE_ENV } },
      );
      child.stdout.on('data', (chunk: Buffer) => (text += chunk.toString()));
      child.stderr.on('data', (chunk: Buffer) => (text += chunk.toString()));
      child.on('close', () => resolve(text));
    });
    server.close();
    rmSync(evidence, { recursive: true, force: true });

    expect(output).toContain(`[${expected}] public HTML and JSON agree`);
  });
});
