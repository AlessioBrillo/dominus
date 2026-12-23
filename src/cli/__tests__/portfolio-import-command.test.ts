// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi, afterEach } from 'vitest';
import { Command } from 'commander';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerPortfolioCommand } from '../commands/portfolio-command.js';
import type { PortfolioManager } from '../../portfolio/portfolio-manager.js';

const NL = String.fromCharCode(10);

function setup(csv: string): {
  file: string;
  manager: { importRows: ReturnType<typeof vi.fn> };
  dir: string;
} {
  const dir = mkdtempSync(join(tmpdir(), 'dominus-import-'));
  const file = join(dir, 'export.csv');
  writeFileSync(file, csv);
  const importRows = vi.fn().mockResolvedValue({
    added: ['alpha.com'],
    updated: [],
    unchanged: 0,
    archived: [],
    invalid: [],
  });
  return { file, manager: { importRows }, dir };
}

async function run(manager: unknown, args: string[]): Promise<void> {
  const program = new Command();
  program.exitOverride();
  registerPortfolioCommand(program, { manager: manager as PortfolioManager });
  await program.parseAsync(['node', 'dominus', 'portfolio', 'import', ...args]);
}

describe('dominus portfolio import', () => {
  afterEach(() => vi.restoreAllMocks());

  it('is a dry run by default and writes nothing', async () => {
    const { file, manager, dir } = setup(
      ['Domain,Expiration Date,Renewal Price', 'alpha.com,2027-04-12,$18.00'].join(NL),
    );
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await run(manager, [file]);
    expect(manager.importRows).not.toHaveBeenCalled();
    expect(out.mock.calls.join('')).toContain('dry run');
    rmSync(dir, { recursive: true });
  });

  it('writes the rows with their original currency on --apply', async () => {
    const { file, manager, dir } = setup(
      ['Domain,Expiration Date,Renewal Price', 'alpha.com,2027-04-12,$18.00'].join(NL),
    );
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await run(manager, [file, '--apply']);
    expect(manager.importRows).toHaveBeenCalledWith([
      expect.objectContaining({
        domain: 'alpha.com',
        renewalDate: '2027-04-12',
        renewalCost: 18,
        renewalCurrency: 'USD',
      }),
    ]);
    expect(out.mock.calls.join('')).toContain('Added 1, updated 0');
    rmSync(dir, { recursive: true });
  });
});
