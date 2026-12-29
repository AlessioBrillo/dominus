// SPDX-License-Identifier: AGPL-3.0-only
import type {
  PortfolioEntry,
  AddPortfolioEntryInput,
  RenewalClockData,
} from '../types/portfolio.js';
import { Verdict } from '../types/portfolio.js';
import { NEW_CYCLE_MS } from '../types/portfolio.js';
import { DomainNotFoundError, RenewalDateUnknownError } from '../types/errors.js';
import type { OutcomeRepository } from '../db/repositories/outcome-repository.js';
import type { PortfolioRepository } from '../db/repositories/portfolio-repository.js';
import { computeDropVerdict, DEFAULT_DROP_VERDICT_CONFIG } from './drop-verdict-engine.js';
import type { DropVerdictConfig } from './drop-verdict-engine.js';
import { isValidDomain } from '../utils/domain.js';
import { computeRenewalClock } from './renewal-clock.js';
import type { PortfolioRescoreService, RescoreSummary } from './portfolio-rescore-service.js';
import type { PipelineUsageEnforcer } from '../services/pipeline-usage-enforcer.js';
import type { FxRateProvider } from '../providers/fx/ecb-fx-rate-provider.js';
import {
  dropReceipt,
  loadRenewalToEur,
  type RenewalCostEur,
  type RenewalToEur,
} from './renewal-cost.js';
import type { RecordOutcomeInput } from '../types/outcome.js';
import type { CarryCostSignal } from '../services/portfolio-sustainability-service.js';

export interface PortfolioSummary {
  entry: PortfolioEntry;
  renewalClock: RenewalClockData;
  /** The renewal in euro with its dated rate; absent when no rate is published. */
  renewalEur?: RenewalCostEur | undefined;
}

/** One row of a registrar list, as the import parser produces it. */
export interface ImportRow {
  domain: string;
  renewalDate: string;
  renewalCost: number;
  renewalCurrency?: string | undefined;
  registrar?: string | undefined;
  acquiredAt?: string | undefined;
  acquisitionCost?: number | undefined;
  /** The file had no price: the cost is the declared default, not a fact. */
  costIsDefault?: boolean | undefined;
}

interface RenewalFacts {
  renewalDate: string;
  renewalCost: number;
  renewalCurrency: string;
  registrar: string;
}

export interface ImportResult {
  added: string[];
  updated: string[];
  unchanged: number;
  /** Rows of archived domains: a registrar lists a dropped name until it lapses. */
  archived: string[];
  invalid: string[];
  overLimit?: { count: number; limitValue: number | null };
}

export interface ImportComparison {
  added: number;
  changed: Array<{ domain: string; from: RenewalFacts; to: RenewalFacts }>;
  /** Active domains of the same registrar that the file does not list. */
  missing: string[];
  archived: string[];
}

function factsOf(entry: PortfolioEntry): RenewalFacts {
  return {
    renewalDate: entry.renewalDate.slice(0, 10),
    renewalCost: entry.renewalCost,
    renewalCurrency: entry.renewalCurrency ?? 'EUR',
    registrar: entry.registrar,
  };
}

/** What the row changes, or undefined. A default never replaces a known value. */
function changedFacts(entry: PortfolioEntry, row: ImportRow): RenewalFacts | undefined {
  const from = factsOf(entry);
  const to: RenewalFacts = {
    renewalDate: row.renewalDate.slice(0, 10),
    ...(row.costIsDefault
      ? { renewalCost: from.renewalCost, renewalCurrency: from.renewalCurrency }
      : {
          renewalCost: row.renewalCost,
          renewalCurrency: (row.renewalCurrency ?? from.renewalCurrency).toUpperCase(),
        }),
    registrar: row.registrar && row.registrar !== 'manual' ? row.registrar : from.registrar,
  };
  return JSON.stringify(from) === JSON.stringify(to) ? undefined : to;
}

export interface PortfolioAddOptions {
  /**
   * Skip the domains_tracked meter when true. Reserved for mandated
   * bookkeeping flows (purchase completion, won-auction acquisition) where
   * the domain is a financial transaction already — blocking the insert on
   * plan allowance would break P&L integrity after money was spent
   * (ADR-0038). Voluntary API/CLI adds always meter.
   */
  skipUsageMeter?: boolean;
}

export class PortfolioManager {
  #rescoreService: PortfolioRescoreService | null = null;
  #carryCostSignal: CarryCostSignal | null = null;
  #fx: FxRateProvider | undefined;
  readonly #dropConfig: DropVerdictConfig;
  readonly #usageEnforcer: PipelineUsageEnforcer | undefined;

  constructor(
    private readonly repo: PortfolioRepository,
    scoreThreshold: number = 25,
    renewalHorizonDays: number = 60,
    dropConfig: Partial<DropVerdictConfig> = {},
    /**
     * Optional domains_tracked guard. When enforcement is disabled it is a
     * no-op; when enabled, every add() atomically consumes one tracked
     * domain unit against the tenant plan (ADR-0038).
     */
    usageEnforcer?: PipelineUsageEnforcer,
  ) {
    this.#dropConfig = {
      ...DEFAULT_DROP_VERDICT_CONFIG,
      scoreThreshold,
      renewalHorizonDays,
      ...dropConfig,
    };
    this.#usageEnforcer = usageEnforcer;
  }

  /**
   * Inject the rescore service. The split is intentional: the manager's
   * default scope is the local portfolio (verdicts, CRUD), which has no
   * need for the scoring engine. The rescore service is wired in by the
   * composition root (cli.ts / index.ts) only on the call path that
   * actually needs it, keeping the manager testable without fakes.
   */
  setRescoreService(service: PortfolioRescoreService): void {
    this.#rescoreService = service;
  }

  /** Without a rate source only EUR renewals are compared with euro values. */
  setFxProvider(fx: FxRateProvider): void {
    this.#fx = fx;
  }

  #toEur(entries: PortfolioEntry[]): Promise<RenewalToEur> {
    return loadRenewalToEur(entries, this.#fx);
  }

  /** The dated renewal cost to store with a `dropped` outcome (ADR-0123). */
  async dropReceipt(domain: string): Promise<Partial<RecordOutcomeInput>> {
    const entry = await this.repo.findByDomain(domain);
    if (entry === null || entry === undefined) return {};
    return dropReceipt(entry, await this.#toEur([entry]));
  }

  getRescoreService(): PortfolioRescoreService | null {
    return this.#rescoreService;
  }

  /**
   * Inject the carry-cost signal (ADR-0083, M5). Like the rescore service,
   * it is wired only where revenue data exists, and its absence changes
   * nothing: verdicts keep coming from the drop engine alone.
   */
  setCarryCostSignal(signal: CarryCostSignal): void {
    this.#carryCostSignal = signal;
  }

  async add(
    input: AddPortfolioEntryInput,
    options: PortfolioAddOptions = {},
  ): Promise<PortfolioEntry> {
    const metered = this.#usageEnforcer?.enabled && !options.skipUsageMeter;
    if (metered) {
      await this.#usageEnforcer!.checkAndRecordTracked(1);
    }
    try {
      return await this.repo.insert(input);
    } catch (err) {
      // Refund the metered unit when the insert failed after the meter ran
      // (duplicate, invalid domain, FK violation) so failed adds never burn
      // allowance (ADR-0038, failure policy). A refund failure must never
      // mask the original insert error.
      if (metered) {
        await this.#usageEnforcer!.refundTracked(1).catch(() => {});
      }
      throw err;
    }
  }

  /**
   * Import a registrar list, or import it again: new domains are added while
   * they fit the allowance (the ones renewing first), known ones are updated
   * for free. Nothing is ever removed.
   */
  async importRows(rows: readonly ImportRow[]): Promise<ImportResult> {
    const known = new Map((await this.repo.findAll()).map((entry) => [entry.domain, entry]));
    const result: ImportResult = {
      added: [],
      updated: [],
      unchanged: 0,
      archived: [],
      invalid: [],
    };
    const fresh = new Map<string, ImportRow>();
    const writes = new Map<string, AddPortfolioEntryInput>();
    for (const row of rows) {
      const entry = known.get(row.domain);
      if (entry === undefined) {
        if (isValidDomain(row.domain)) fresh.set(row.domain, row);
        else result.invalid.push(row.domain);
      } else if (entry.closedAt !== undefined) {
        result.archived.push(row.domain);
      } else {
        const facts = changedFacts(entry, row);
        if (facts === undefined) result.unchanged++;
        else {
          writes.set(row.domain, { ...entry, ...facts });
        }
      }
    }

    const byRenewal = [...fresh.values()].sort((a, b) =>
      a.renewalDate.localeCompare(b.renewalDate),
    );
    const allowance =
      byRenewal.length > 0 && this.#usageEnforcer?.enabled
        ? await this.#usageEnforcer.remainingTracked()
        : { remaining: Infinity, limitValue: null };
    const accepted = byRenewal.slice(0, allowance.remaining);
    const today = new Date().toISOString().slice(0, 10);
    result.updated = [...writes.keys()];
    for (const row of accepted) {
      writes.set(row.domain, {
        domain: row.domain,
        tld: row.domain.split('.').at(-1) ?? '',
        acquiredAt: row.acquiredAt ?? today,
        renewalDate: row.renewalDate,
        acquisitionCost: row.acquisitionCost ?? 0,
        renewalCost: row.renewalCost,
        renewalCurrency: row.renewalCurrency,
        registrar: row.registrar ?? 'manual',
      });
    }
    await this.repo.upsertRenewals([...writes.values()]);
    result.added = accepted.map((row) => row.domain);
    if (accepted.length < byRenewal.length) {
      result.overLimit = {
        count: byRenewal.length - accepted.length,
        limitValue: allowance.limitValue,
      };
    }
    return result;
  }

  /** What `importRows` would do, for the preview. Writes nothing. */
  async compareImport(rows: readonly ImportRow[]): Promise<ImportComparison> {
    const entries = await this.repo.findAll();
    const known = new Map(entries.map((entry) => [entry.domain, entry]));
    const listed = new Set(rows.map((row) => row.domain));
    const registrars = new Set(rows.map((row) => row.registrar ?? 'manual'));
    const comparison: ImportComparison = { added: 0, changed: [], missing: [], archived: [] };
    for (const row of rows) {
      const entry = known.get(row.domain);
      if (entry === undefined) comparison.added++;
      else if (entry.closedAt !== undefined) comparison.archived.push(row.domain);
      else {
        const to = changedFacts(entry, row);
        if (to) comparison.changed.push({ domain: row.domain, from: factsOf(entry), to });
      }
    }
    comparison.missing = entries
      .filter((e) => !e.closedAt && registrars.has(e.registrar) && !listed.has(e.domain))
      .map((e) => e.domain);
    return comparison;
  }

  /**
   * The answer to "did you renew it?" once the date has passed. A registry
   * extends an expired name by itself, so only the person knows (ADR-0126).
   */
  async confirmRenewal(
    domain: string,
    renewed: boolean,
    outcomes: Pick<OutcomeRepository, 'insert'>,
  ): Promise<void> {
    const entry = await this.repo.findByDomain(domain);
    if (entry === null) throw new DomainNotFoundError(domain);
    const now = new Date().toISOString();
    if (renewed) {
      const next = entry.lastWhoisRenewalDate;
      if (!next || !(Date.parse(next) - Date.parse(entry.renewalDate) > NEW_CYCLE_MS)) {
        throw new RenewalDateUnknownError(domain);
      }
      await outcomes.insert({ domain, type: 'renewed', occurredAt: now });
      await this.repo.updateRenewalDate(domain, next.slice(0, 10));
      return;
    }
    // A drop decided before the date is the saving it was meant to be.
    const dropped = entry.decision === Verdict.Drop;
    await outcomes.insert({
      ...(dropped ? await this.dropReceipt(domain) : {}),
      domain,
      type: dropped ? 'dropped' : 'expired',
      occurredAt: dropped ? (entry.decidedAt ?? now) : now,
    });
  }

  async updateCosts(domain: string, acquisitionCost?: number, renewalCost?: number): Promise<void> {
    await this.repo.updateCosts(domain, acquisitionCost, renewalCost);
  }

  /**
   * The person's decision for one domain or a group: the engine never
   * overwrites it (ADR-0126). `null` withdraws it.
   */
  async decide(
    domains: string | readonly string[],
    decision: Verdict | null,
    reason?: string,
  ): Promise<void> {
    await this.repo.setDecisions([domains].flat(), decision, reason);
  }

  async findMany(domains: readonly string[]): Promise<PortfolioEntry[]> {
    const wanted = new Set(domains);
    return (await this.repo.findAll()).filter((entry) => wanted.has(entry.domain));
  }

  /**
   * "Auto-renew is off for these": record the drops a person decided. Domains
   * already archived or not decided as a drop are skipped, so a retry is safe.
   */
  async confirmDrops(
    domains: readonly string[],
    outcomes: Pick<OutcomeRepository, 'insert'>,
  ): Promise<string[]> {
    const entries = (await this.findMany(domains)).filter(
      (entry) => entry.closedAt === undefined && entry.decision === Verdict.Drop,
    );
    const toEur = await this.#toEur(entries);
    const occurredAt = new Date().toISOString();
    for (const entry of entries) {
      await outcomes.insert({
        ...dropReceipt(entry, toEur),
        domain: entry.domain,
        type: 'dropped',
        occurredAt,
      });
    }
    return entries.map((entry) => entry.domain);
  }

  async find(domain: string): Promise<PortfolioEntry | null> {
    return this.repo.findByDomain(domain);
  }

  /**
   * A `renewed` outcome on an archived domain puts it back under monitoring,
   * so it has to fit the plan allowance like a new one.
   */
  async assertCanReopen(domain: string): Promise<void> {
    if (!this.#usageEnforcer?.enabled) return;
    const entry = await this.repo.findByDomain(domain);
    if (entry?.closedAt !== undefined) await this.#usageEnforcer.checkAndRecordTracked(1);
  }

  async updateAskingPrice(domain: string, askingPriceEur: number | null): Promise<void> {
    await this.repo.updateAskingPrice(domain, askingPriceEur);
  }

  async updateNotes(domain: string, notes: string): Promise<void> {
    await this.repo.updateNotes(domain, notes);
  }

  async updateRenewalDate(domain: string, renewalDate: string): Promise<void> {
    await this.repo.updateRenewalDate(domain, renewalDate);
  }

  async remove(domain: string): Promise<void> {
    await this.repo.delete(domain);
  }

  async list(): Promise<PortfolioSummary[]> {
    const entries = await this.repo.findAll();
    const toEur = await this.#toEur(entries);
    return entries.map((entry) => ({
      entry,
      renewalClock: computeRenewalClock(entry),
      renewalEur: toEur(entry),
    }));
  }

  /** The domains the scheduled jobs watch: the plan allowance, renewing first. */
  async listMonitored(): Promise<PortfolioSummary[]> {
    const entries = await this.repo.findMonitored();
    const toEur = await this.#toEur(entries);
    return entries.map((entry) => ({
      entry,
      renewalClock: computeRenewalClock(entry),
      renewalEur: toEur(entry),
    }));
  }

  async refreshVerdicts(): Promise<void> {
    await this.#refreshVerdictsOf(await this.repo.findOpen());
  }

  async #refreshVerdictsOf(entries: PortfolioEntry[]): Promise<void> {
    const toEur = await this.#toEur(entries);
    for (const entry of entries) {
      const result = computeDropVerdict(entry, this.#dropConfig, toEur);

      // Carry-cost signal (M5): a domain whose ad revenue does not cover
      // its renewal is a Reprice candidate — never an automatic drop,
      // which keeps its human gate. Only Keep and Undecided are refined;
      // Drop/Reprice from the engine stand as they are.
      let verdict = result.verdict;
      let reason = result.reason;
      const refinable = verdict === Verdict.Keep || verdict === Verdict.Undecided;
      if (refinable && this.#carryCostSignal !== null) {
        const signal = await this.#carryCostSignal.getSignal(entry.domain).catch(() => null);
        if (signal !== null && signal.verdict === 'loss') {
          verdict = Verdict.Reprice;
          reason =
            `Carry cost negative (net €${signal.netAnnualEur.toFixed(2)}/yr: ` +
            `annualised revenue €${signal.annualRevenueEur.toFixed(2)} vs renewal ` +
            `€${signal.renewalCostEur.toFixed(2)}${signal.conversion ? `, ${signal.conversion}` : ''}) — reprice or drop at the next renewal`;
        }
      }

      const reasonWithNpv =
        result.npv !== undefined ? `${reason} (NPV: €${result.npv.toFixed(2)})` : reason;
      // The reason is shown next to the verdict: it must not describe an older state.
      if (verdict !== entry.verdict || reasonWithNpv !== entry.verdictReason) {
        await this.repo.updateVerdict(entry.domain, verdict, reasonWithNpv);
      }
    }
  }

  async updateScore(
    domain: string,
    score: number,
    listPrice: number | null,
    hasMarketEvidence?: boolean,
  ): Promise<void> {
    await this.repo.updateScore(domain, score, listPrice, hasMarketEvidence);
  }

  /**
   * Persist a fresh score for one entry and return the keep/drop/reprice
   * verdict it implies, persisted too. This is what makes the first import
   * show real verdicts instead of "not scored yet".
   */
  async applyScore(
    domain: string,
    score: number,
    listPrice: number | null,
    hasMarketEvidence?: boolean,
  ): Promise<{ verdict: Verdict; reason: string }> {
    await this.repo.updateScore(domain, score, listPrice, hasMarketEvidence);
    const entry = await this.repo.findByDomain(domain);
    if (entry === null || entry === undefined) throw new DomainNotFoundError(domain);
    const result = computeDropVerdict(entry, this.#dropConfig, await this.#toEur([entry]));
    await this.repo.updateVerdict(domain, result.verdict, result.reason);
    return { verdict: result.verdict, reason: result.reason };
  }

  /**
   * Re-score every portfolio entry against the current engine and
   * trademark gate, persist the new score + list price, then refresh
   * verdicts. This is the operation that makes the drop verdicts
   * evidence-based (closes the bug where `currentScore` defaulted to
   * 0 and every entry within the renewal horizon was marked Drop).
   *
   * The soonest renewals go first (repository order) and every batch is saved,
   * so a restart loses one batch and not hours of lookups.
   *
   * Returns the per-domain RescoreSummary from the service so callers
   * (CLI, API) can show the operator exactly what changed.
   */
  async rescoreAll(domain?: string): Promise<RescoreSummary> {
    if (this.#rescoreService === null) {
      throw new Error('PortfolioRescoreService not configured: call setRescoreService() first');
    }

    const one = domain === undefined ? null : await this.repo.findByDomain(domain);
    if (domain !== undefined && one === null) throw new DomainNotFoundError(domain);
    const entries = one ? [one] : await this.repo.findMonitored();
    const summary = await this.#rescoreService.rescore(entries, async (results) => {
      const updated: PortfolioEntry[] = [];
      for (const r of results) {
        // A rescore that threw carries zeros: persisting them would turn a
        // provider outage into a Drop verdict. Keep the previous score instead.
        if (r.error !== undefined && r.weightedScore === 0 && r.confidence === 0) continue;
        await this.repo.updateScore(
          r.domain,
          r.calibratedScore,
          r.suggestedListPrice > 0 ? r.suggestedListPrice : null,
          r.hasMarketEvidence,
        );
        const entry = await this.repo.findByDomain(r.domain);
        if (entry !== null && entry.closedAt === undefined) updated.push(entry);
      }
      await this.#refreshVerdictsOf(updated);
    });

    await this.refreshVerdicts();
    return summary;
  }
}
