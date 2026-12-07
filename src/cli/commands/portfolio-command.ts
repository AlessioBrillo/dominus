// SPDX-License-Identifier: AGPL-3.0-only
import type { Command } from 'commander';
import type { PortfolioManager } from '../../portfolio/portfolio-manager.js';
import type { DropExecutor } from '../../portfolio/drop-executor.js';
import type { RenewalAlertEngine } from '../../portfolio/renewal-alert-engine.js';
import type { RenewalAlertRepository } from '../../db/repositories/renewal-alert-repository.js';
import type { JobQueueService } from '../../app/job-queue-service.js';
import { GateVerdict } from '../../trademark/trademark-gate.js';
import { readFileSync } from 'node:fs';
import {
  parseRegistrarImport,
  type DateFormat,
  type RegistrarImportKind,
} from '../../portfolio/registrar-import.js';

export interface PortfolioCommandDeps {
  manager: PortfolioManager;
  dropExecutor?: DropExecutor | undefined;
  alertEngine?: RenewalAlertEngine | undefined;
  alertRepo?: RenewalAlertRepository | undefined;
  jobQueueService?: JobQueueService | undefined;
}

export function registerPortfolioCommand(program: Command, deps: PortfolioCommandDeps): void {
  const { manager, dropExecutor, alertEngine, alertRepo, jobQueueService } = deps;
  const portfolio = program.command('portfolio').description('Manage your domain portfolio');

  portfolio
    .command('list')
    .description('List all portfolio domains with renewal status')
    .action(async () => {
      const summaries = await manager.list();
      if (summaries.length === 0) {
        process.stdout.write('Portfolio is empty.\n');
        return;
      }
      for (const { entry, renewalClock } of summaries) {
        process.stdout.write(
          `  ${entry.domain.padEnd(30)} verdict: ${entry.verdict.padEnd(8)} days: ${String(renewalClock.daysUntilRenewal).padStart(4)}  cost: €${entry.renewalCost}\n`,
        );
      }
    });

  portfolio
    .command('import')
    .description(
      'Import a registrar CSV export (dry-run by default; --apply writes). Same parser as the web import.',
    )
    .argument('<file>', 'CSV file exported from your registrar')
    .option(
      '--registrar <name>',
      'godaddy|namecheap|cloudflare|dynadot|porkbun|canonical',
      'canonical',
    )
    .option(
      '--default-cost <n>',
      'Annual renewal cost for rows without a price',
      (v) => Number(v),
      12,
    )
    .option('--currency <code>', 'Currency of prices without a symbol', 'EUR')
    .option('--date-format <fmt>', 'mdy or dmy, for dates like 04/10/2027')
    .option('--apply', 'Write the rows to the portfolio', false)
    .action(
      async (
        file: string,
        options: {
          registrar: string;
          defaultCost: number;
          currency: string;
          dateFormat?: string;
          apply: boolean;
        },
      ) => {
        const result = parseRegistrarImport(
          readFileSync(file, 'utf8'),
          options.registrar as RegistrarImportKind,
          options.defaultCost,
          {
            dateFormat: options.dateFormat as DateFormat | undefined,
            defaultCurrency: options.currency,
          },
        );
        for (const warning of result.warnings)
          process.stderr.write(`warning: ${warning}
`);
        if (!result.ok) {
          process.stderr.write(`Error: ${result.error ?? 'could not read the file'}
`);
          process.exit(1);
          return;
        }
        for (const row of result.rows) {
          process.stdout.write(
            `  ${row.domain.padEnd(32)} renews ${row.renewalDate}  ${row.renewalCost} ${row.renewalCurrency}
`,
          );
        }
        if (!options.apply) {
          process.stdout.write(`
${String(result.rows.length)} domains parsed (dry run). Re-run with --apply to import.
`);
          return;
        }
        const addedAt = new Date().toISOString();
        let imported = 0;
        for (const row of result.rows) {
          try {
            await manager.add({
              domain: row.domain,
              tld: '.' + (row.domain.split('.').pop() ?? 'com'),
              acquiredAt: addedAt,
              renewalDate: row.renewalDate,
              acquisitionCost: 0,
              renewalCost: row.renewalCost,
              renewalCurrency: row.renewalCurrency,
              registrar: row.registrar,
            });
            imported++;
          } catch (err) {
            process.stderr
              .write(`  ${row.domain}: ${err instanceof Error ? err.message : String(err)}
`);
          }
        }
        process.stdout.write(`
Imported ${String(imported)} of ${String(result.rows.length)} domains.
`);
      },
    );

  portfolio
    .command('verdicts')
    .description('Refresh keep/drop/reprice verdicts for all portfolio domains')
    .action(async () => {
      await manager.refreshVerdicts();
      process.stdout.write('Verdicts refreshed.\n');
    });

  portfolio
    .command('execute-drops')
    .description(
      'Execute confirmed drop verdicts (dry-run by default; --apply needs DROP_EXECUTION_ENABLED=true)',
    )
    .option('--apply', 'Actually record drop outcomes and remove the domains', false)
    .action(async (options: { apply: boolean }) => {
      if (dropExecutor === undefined) {
        process.stderr.write('Error: DropExecutor is not available in this deployment.\n');
        process.exit(1);
        return;
      }
      if (options.apply && process.env['DROP_EXECUTION_ENABLED'] !== 'true') {
        process.stderr.write(
          'Refused: set DROP_EXECUTION_ENABLED=true to execute drop verdicts. ' +
            'The verdict itself is unchanged; this is the human gate before removal.\n',
        );
        process.exit(1);
        return;
      }
      const result = await dropExecutor.executeAll({ dryRun: !options.apply });
      process.stdout.write(
        `Drop execution: ${result.executed.length} executed, ${result.skipped.length} skipped, ${result.errors.length} errors.\n`,
      );
      for (const entry of result.executed) process.stdout.write(`  applied: ${entry}\n`);
      for (const entry of result.skipped) {
        process.stdout.write(`  skipped: ${entry.domain} (${entry.reason})\n`);
      }
      for (const entry of result.errors) {
        process.stderr.write(`  error: ${entry.domain}: ${entry.error}\n`);
      }
    });

  portfolio
    .command('update-costs')
    .description('Update acquisition and/or renewal cost for a portfolio domain')
    .argument('<domain>', 'Domain to update')
    .option('--acquisition-cost <eur>', 'New acquisition cost in EUR', parseFloat)
    .option('--renewal-cost <eur>', 'New annual renewal cost in EUR', parseFloat)
    .action(async (domain: string, options: { acquisitionCost?: number; renewalCost?: number }) => {
      if (options.acquisitionCost === undefined && options.renewalCost === undefined) {
        process.stderr.write('Specify at least --acquisition-cost or --renewal-cost.\n');
        process.exit(1);
        return;
      }
      try {
        await manager.updateCosts(domain, options.acquisitionCost, options.renewalCost);
        process.stdout.write(`Costs updated for ${domain}.\n`);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        process.stderr.write(`Error: ${message}\n`);
        process.exit(1);
      }
    });

  portfolio
    .command('rescore')
    .description(
      'Re-score every portfolio entry against the current engine and TM gate, then refresh verdicts',
    )
    .option('--quiet', 'Suppress per-domain output, print only the summary', false)
    .option('--async', 'Enqueue via job queue and return immediately', false)
    .action(async (options: { quiet: boolean; async: boolean }) => {
      const portfolioEntries = await manager.list();
      if (portfolioEntries.length === 0) {
        process.stdout.write('Portfolio is empty — nothing to rescore.\n');
        return;
      }

      if (options.async) {
        if (!jobQueueService) {
          process.stderr.write(
            'Error: Job queue is not available. Set WORKER_ENABLED=true in environment.\n',
          );
          process.exit(1);
          return;
        }

        const jobId = await jobQueueService.enqueuePortfolioRescore();
        process.stdout.write(`\nRescore enqueued as job ${jobId}.\n`);
        process.stdout.write('Run `dominus scheduler status` to track progress.\n');
        return;
      }

      process.stdout.write(`Re-scoring ${portfolioEntries.length} portfolio domain(s)…\n`);

      const summary = await manager.rescoreAll();
      let ok = 0;
      let blocked = 0;
      let errored = 0;

      if (!options.quiet) {
        process.stdout.write('\n');
        for (const r of summary.results) {
          const price = r.suggestedListPrice > 0 ? `€${r.suggestedListPrice.toFixed(0)}` : 'n/a';
          const tm = r.trademarkClear
            ? 'TM:clear'
            : r.trademarkPartial === true && r.trademarkVerdict === GateVerdict.Clear
              ? 'TM:partial'
              : r.trademarkVerdict === GateVerdict.Blocked
                ? `TM:blocked(${r.matchedMark ?? '?'})`
                : 'TM:unverified';

          if (r.error !== undefined) {
            errored++;
            process.stdout.write(`  ${r.domain.padEnd(30)} ERROR  ${r.error}\n`);
          } else if (!r.trademarkClear && r.trademarkVerdict === GateVerdict.Blocked) {
            blocked++;
            process.stdout.write(
              `  ${r.domain.padEnd(30)} score: ${String(r.calibratedScore).padStart(3)}  list: ${price.padStart(6)}  ${tm}\n`,
            );
          } else {
            ok++;
            process.stdout.write(
              `  ${r.domain.padEnd(30)} score: ${String(r.calibratedScore).padStart(3)}  list: ${price.padStart(6)}  ${tm}\n`,
            );
          }
        }
      } else {
        ok = summary.results.filter((r) => r.error === undefined && r.trademarkClear).length;
        blocked = summary.results.filter((r) => r.trademarkVerdict === GateVerdict.Blocked).length;
        errored = summary.results.filter((r) => r.error !== undefined).length;
      }

      process.stdout.write(
        `\nRescore complete in ${summary.totalDurationMs}ms — ${ok} cleared, ${blocked} TM-blocked, ${errored} errored. Verdicts refreshed.\n`,
      );
    });

  // ── Alerts subcommands ──────────────────────────────────────────────

  const alerts = portfolio.command('alerts').description('Manage renewal alerts');

  alerts
    .command('list')
    .description('List renewal alerts')
    .option('--domain <domain>', 'Filter by domain')
    .option('--unacknowledged', 'Show only unacknowledged alerts', false)
    .option('--json', 'Emit JSON instead of a human-readable table', false)
    .action(async (options: { domain?: string; unacknowledged: boolean; json: boolean }) => {
      if (!alertRepo) {
        process.stderr.write('Alert repository not available.\n');
        return;
      }
      const alertsList = await alertRepo.findAll(options.domain, options.unacknowledged);
      if (alertsList.length === 0) {
        if (options.json) {
          process.stdout.write('[]\n');
        } else {
          process.stdout.write('No alerts found.\n');
        }
        return;
      }
      if (options.json) {
        process.stdout.write(JSON.stringify(alertsList, null, 2) + '\n');
        return;
      }
      const lines: string[] = [];
      lines.push(['ID', 'DOMAIN', 'TYPE', 'SEVERITY', 'ACKED', 'MESSAGE'].join('  '));
      for (const a of alertsList) {
        lines.push(
          [
            String(a.id ?? '').padStart(3),
            a.domain.padEnd(30),
            a.alertType.padEnd(18),
            a.severity.padEnd(8),
            a.acknowledgedAt ? 'yes' : 'no ',
            a.message,
          ].join('  '),
        );
      }
      process.stdout.write(lines.join('\n') + '\n');
    });

  alerts
    .command('acknowledge')
    .description('Acknowledge one or all alerts')
    .option('--id <n>', 'Alert ID to acknowledge', (v: string) => Number.parseInt(v, 10))
    .option('--domain <domain>', 'Acknowledge all alerts for a domain')
    .option('--all', 'Acknowledge every unacknowledged alert', false)
    .action(async (options: { id?: number; domain?: string; all: boolean }) => {
      if (!alertRepo) {
        process.stderr.write('Alert repository not available.\n');
        return;
      }
      if (options.id !== undefined) {
        await alertRepo.acknowledge(options.id);
        process.stdout.write(`Alert ${options.id} acknowledged.\n`);
      } else if (options.all) {
        const n = await alertRepo.acknowledgeAll(options.domain);
        process.stdout.write(`${n} alert(s) acknowledged.\n`);
      } else {
        process.stderr.write('Specify --id <n>, --domain, or --all.\n');
        process.exit(1);
      }
    });

  alerts
    .command('run')
    .description('Run the renewal alert check now')
    .action(async () => {
      if (!alertEngine) {
        process.stderr.write('Alert engine not available.\n');
        process.exit(1);
        return;
      }
      try {
        const result = await alertEngine.checkAll();
        process.stdout.write(`Alert check complete. Generated ${result.generated} alert(s).\n`);
      } catch (err) {
        process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
        process.exit(1);
      }
    });
}
