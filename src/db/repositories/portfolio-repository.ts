// SPDX-License-Identifier: AGPL-3.0-only
import type { DatabaseProvider } from '../provider/interface.js';
import type { PortfolioEntry, AddPortfolioEntryInput, ClosedAs } from '../../types/portfolio.js';
import { NEW_CYCLE_MS, Verdict } from '../../types/portfolio.js';
import { toBatches } from '../../utils/array.js';
import { DuplicateDomainError, DomainNotFoundError } from '../../types/errors.js';
import { resolveTenantId } from '../../utils/tenant-context.js';
import { sqlTimestampAgo } from '../sql-timestamp.js';

interface PortfolioRow {
  id: number;
  domain: string;
  tld: string;
  acquired_at: string;
  renewal_date: string;
  acquisition_cost: number;
  renewal_cost: number;
  renewal_currency?: string | null;
  registrar: string;
  current_score: number | null;
  suggested_list_price: number | null;
  has_market_evidence?: number | null;
  asking_price_eur?: number | null;
  verdict: string;
  verdict_reason: string | null;
  verdict_updated_at: string | null;
  decision?: string | null;
  decision_reason?: string | null;
  decided_at?: string | null;
  decided_for_renewal?: string | null;
  closed_at?: string | null;
  closed_as?: string | null;
  notes: string | null;
  last_rdap_verified_at: string | null;
  last_whois_renewal_date: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * A decision answers one renewal. It survives a corrected date and lapses when
 * the renewal moves on to the next cycle (registrations renew by whole years).
 */
function decisionIsCurrent(row: PortfolioRow): boolean {
  if (!row.decision || !row.decided_for_renewal) return false;
  const moved = Date.parse(row.renewal_date) - Date.parse(row.decided_for_renewal);
  return !(moved > NEW_CYCLE_MS);
}

function rowToEntry(row: PortfolioRow): PortfolioEntry {
  return {
    id: row.id,
    domain: row.domain,
    tld: row.tld,
    acquiredAt: row.acquired_at,
    renewalDate: row.renewal_date,
    acquisitionCost: row.acquisition_cost,
    renewalCost: row.renewal_cost,
    renewalCurrency: row.renewal_currency ?? 'EUR',
    registrar: row.registrar,
    currentScore: row.current_score ?? undefined,
    suggestedListPrice: row.suggested_list_price ?? undefined,
    ...(row.has_market_evidence == null
      ? {}
      : { hasMarketEvidence: Boolean(row.has_market_evidence) }),
    askingPriceEur: row.asking_price_eur ?? undefined,
    verdict: row.verdict as Verdict,
    verdictReason: row.verdict_reason ?? undefined,
    verdictUpdatedAt: row.verdict_updated_at ?? undefined,
    ...(decisionIsCurrent(row)
      ? {
          decision: row.decision as Verdict,
          decisionReason: row.decision_reason ?? undefined,
          decidedAt: row.decided_at ?? undefined,
        }
      : {}),
    closedAt: row.closed_at ?? undefined,
    closedAs: (row.closed_as as ClosedAs | null) ?? undefined,
    notes: row.notes ?? undefined,
    lastRdapVerifiedAt: row.last_rdap_verified_at ?? undefined,
    lastWhoisRenewalDate: row.last_whois_renewal_date ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class PortfolioRepository {
  #monitoredLimit: (() => Promise<number | undefined>) | undefined;

  constructor(private readonly db: DatabaseProvider) {}

  /** The plan allowance of the current tenant; undefined means every domain. */
  setMonitoredLimit(limit: () => Promise<number | undefined>): void {
    this.#monitoredLimit = limit;
  }

  /**
   * The domains the scheduled jobs watch (renewal alerts, rescore, digest):
   * the ones renewing first, up to the plan allowance. A workspace that
   * downgrades keeps every row, readable and exportable, but only the
   * allowance is monitored (ADR-0122).
   */
  async findMonitored(): Promise<PortfolioEntry[]> {
    const all = await this.findOpen();
    const limit = await this.#monitoredLimit?.();
    return limit === undefined ? all : all.slice(0, Math.max(0, limit));
  }

  async insert(input: AddPortfolioEntryInput): Promise<PortfolioEntry> {
    const existing = await this.findByDomain(input.domain);
    if (existing !== null) {
      throw new DuplicateDomainError(input.domain);
    }

    const tid = resolveTenantId();
    const result = await this.db.exec(
      `INSERT INTO portfolio_entries
       (domain, tld, acquired_at, renewal_date, acquisition_cost, renewal_cost, renewal_currency, registrar, notes, tenant_id, verdict)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.domain,
        input.tld,
        input.acquiredAt,
        input.renewalDate,
        input.acquisitionCost,
        input.renewalCost,
        (input.renewalCurrency ?? 'EUR').toUpperCase(),
        input.registrar,
        input.notes ?? null,
        tid,
        Verdict.Undecided,
      ],
    );
    const id = result.lastInsertRowid as number;
    const row = await this.db.queryOne<PortfolioRow>(
      'SELECT * FROM portfolio_entries WHERE id = ? AND tenant_id = ?',
      [id, tid],
    );
    return rowToEntry(row!);
  }

  /**
   * Write a registrar list in few statements: new domains are inserted, known
   * ones get the facts a registrar knows and keep everything else.
   */
  async upsertRenewals(inputs: readonly AddPortfolioEntryInput[]): Promise<void> {
    const tid = resolveTenantId();
    for (const batch of toBatches([...inputs], 100)) {
      await this.db.exec(
        `INSERT INTO portfolio_entries
         (domain, tld, acquired_at, renewal_date, acquisition_cost, renewal_cost, renewal_currency, registrar, notes, tenant_id, verdict)
         VALUES ${batch.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}
         ON CONFLICT (tenant_id, domain) DO UPDATE SET
           renewal_date = excluded.renewal_date,
           renewal_cost = excluded.renewal_cost,
           renewal_currency = excluded.renewal_currency,
           registrar = excluded.registrar,
           updated_at = CURRENT_TIMESTAMP`,
        batch.flatMap((input) => [
          input.domain,
          input.tld,
          input.acquiredAt,
          input.renewalDate,
          input.acquisitionCost,
          input.renewalCost,
          (input.renewalCurrency ?? 'EUR').toUpperCase(),
          input.registrar,
          input.notes ?? null,
          tid,
          Verdict.Undecided,
        ]),
      );
    }
  }

  async findByDomain(domain: string): Promise<PortfolioEntry | null> {
    const row = await this.db.queryOne<PortfolioRow>(
      'SELECT * FROM portfolio_entries WHERE domain = ? AND tenant_id = ?',
      [domain, resolveTenantId()],
    );
    return row ? rowToEntry(row) : null;
  }

  async findAll(): Promise<PortfolioEntry[]> {
    const rows = await this.db.query<PortfolioRow>(
      'SELECT * FROM portfolio_entries WHERE tenant_id = ? ORDER BY renewal_date ASC',
      [resolveTenantId()],
    );
    return rows.map(rowToEntry);
  }

  /** Without the archive (dropped, sold, expired). */
  async findOpen(): Promise<PortfolioEntry[]> {
    return (await this.findAll()).filter((entry) => entry.closedAt === undefined);
  }

  /**
   * Record what the person decided for the current renewal of these domains, in
   * one statement; `null` withdraws it. Returns how many domains it reached.
   */
  async setDecisions(
    domains: readonly string[],
    decision: Verdict | null,
    reason?: string,
  ): Promise<number> {
    if (domains.length === 0) return 0;
    const result = await this.db.exec(
      `UPDATE portfolio_entries
       SET decision = ?, decision_reason = ?, decided_at = ?, decided_for_renewal = renewal_date,
           updated_at = CURRENT_TIMESTAMP
       WHERE domain IN (${domains.map(() => '?').join(', ')}) AND tenant_id = ?`,
      [
        decision,
        decision === null ? null : (reason ?? null),
        decision === null ? null : new Date().toISOString(),
        ...domains,
        resolveTenantId(),
      ],
    );
    return result.changes;
  }

  async updateVerdict(domain: string, verdict: Verdict, reason?: string): Promise<void> {
    const existing = await this.findByDomain(domain);
    if (existing === null) throw new DomainNotFoundError(domain);
    await this.db.exec(
      `UPDATE portfolio_entries
       SET verdict_updated_at = CASE WHEN verdict = ? THEN verdict_updated_at ELSE ? END,
           verdict = ?, verdict_reason = ?, updated_at = CURRENT_TIMESTAMP
       WHERE domain = ? AND tenant_id = ?`,
      [verdict, new Date().toISOString(), verdict, reason ?? null, domain, resolveTenantId()],
    );
  }

  async updateScore(
    domain: string,
    score: number,
    listPrice: number | null,
    hasMarketEvidence?: boolean,
  ): Promise<void> {
    const existing = await this.findByDomain(domain);
    if (existing === null) throw new DomainNotFoundError(domain);
    await this.db.exec(
      `UPDATE portfolio_entries
       SET current_score = ?, suggested_list_price = ?, has_market_evidence = ?, updated_at = CURRENT_TIMESTAMP
       WHERE domain = ? AND tenant_id = ?`,
      [
        score,
        listPrice,
        hasMarketEvidence === undefined ? null : Number(hasMarketEvidence),
        domain,
        resolveTenantId(),
      ],
    );
  }

  async updateCosts(domain: string, acquisitionCost?: number, renewalCost?: number): Promise<void> {
    const existing = await this.findByDomain(domain);
    if (existing === null) throw new DomainNotFoundError(domain);
    const tid = resolveTenantId();
    const sets: string[] = [];
    const params: (number | string)[] = [];
    if (acquisitionCost !== undefined) {
      sets.push('acquisition_cost = ?');
      params.push(acquisitionCost);
    }
    if (renewalCost !== undefined) {
      sets.push('renewal_cost = ?');
      params.push(renewalCost);
    }
    if (sets.length === 0) return;
    sets.push('updated_at = CURRENT_TIMESTAMP');
    params.push(domain);
    params.push(tid);
    await this.db.exec(
      `UPDATE portfolio_entries SET ${sets.join(', ')} WHERE domain = ? AND tenant_id = ?`,
      params,
    );
  }

  /** `null` clears it. */
  async updateAskingPrice(domain: string, askingPriceEur: number | null): Promise<void> {
    const result = await this.db.exec(
      `UPDATE portfolio_entries SET asking_price_eur = ?, updated_at = CURRENT_TIMESTAMP WHERE domain = ? AND tenant_id = ?`,
      [askingPriceEur, domain, resolveTenantId()],
    );
    if (result.changes === 0) throw new DomainNotFoundError(domain);
  }

  async updateNotes(domain: string, notes: string): Promise<void> {
    const existing = await this.findByDomain(domain);
    if (existing === null) throw new DomainNotFoundError(domain);
    await this.db.exec(
      `UPDATE portfolio_entries SET notes = ?, updated_at = CURRENT_TIMESTAMP WHERE domain = ? AND tenant_id = ?`,
      [notes, domain, resolveTenantId()],
    );
  }

  /**
   * Correct the renewal date from registrar data. A wrong renewal date makes
   * the renewal clock and every keep/drop verdict wrong, so it must be
   * editable — importing a guessed date is never acceptable (ADR-0115).
   */
  async updateRenewalDate(domain: string, renewalDate: string): Promise<void> {
    const existing = await this.findByDomain(domain);
    if (existing === null) throw new DomainNotFoundError(domain);
    const parsed = new Date(renewalDate);
    if (!Number.isFinite(parsed.getTime())) {
      throw new Error('renewalDate must be a valid ISO date');
    }
    await this.db.exec(
      `UPDATE portfolio_entries SET renewal_date = ?, updated_at = CURRENT_TIMESTAMP
       WHERE domain = ? AND tenant_id = ?`,
      [renewalDate, domain, resolveTenantId()],
    );
  }

  async updateVerificationTimestamp(domain: string, whoisRenewalDate?: string): Promise<void> {
    const existing = await this.findByDomain(domain);
    if (existing === null) throw new DomainNotFoundError(domain);
    const tid = resolveTenantId();
    const sets: string[] = [
      'last_rdap_verified_at = CURRENT_TIMESTAMP',
      'updated_at = CURRENT_TIMESTAMP',
    ];
    const params: (string | number)[] = [];
    if (whoisRenewalDate !== undefined) {
      sets.push('last_whois_renewal_date = ?');
      params.push(whoisRenewalDate);
    }
    params.push(domain);
    params.push(tid);
    await this.db.exec(
      `UPDATE portfolio_entries SET ${sets.join(', ')} WHERE domain = ? AND tenant_id = ?`,
      params,
    );
  }

  /**
   * Find portfolio entries with renewal within the given number of days
   * and no RDAP verification in the last six days (the check runs weekly),
   * sorted by oldest verification first.
   * Used by the portfolio healthcheck worker to prioritise domains that
   * are both due for renewal and have stale verification data.
   */
  async getExpiringInDays(days: number, limit: number = 100): Promise<PortfolioEntry[]> {
    const tid = resolveTenantId();
    const rows = await this.db.query<PortfolioRow>(
      `SELECT * FROM portfolio_entries
       WHERE tenant_id = ?
         AND closed_at IS NULL
         AND renewal_date <= ?
         AND (last_rdap_verified_at IS NULL OR last_rdap_verified_at < ?)
       ORDER BY last_rdap_verified_at ASC NULLS FIRST
       LIMIT ?`,
      [
        tid,
        new Date(Date.now() + days * 86_400_000).toISOString(),
        sqlTimestampAgo(6 * 86_400_000),
        limit,
      ],
    );
    return rows.map(rowToEntry);
  }

  async delete(domain: string): Promise<void> {
    const existing = await this.findByDomain(domain);
    if (existing === null) throw new DomainNotFoundError(domain);
    const tid = resolveTenantId();
    // outcomes.domain no longer carries a FK (domain uniqueness is per tenant),
    // so the former ON DELETE CASCADE is performed here, scoped to the tenant.
    await this.db.exec('DELETE FROM outcomes WHERE domain = ? AND tenant_id = ?', [domain, tid]);
    await this.db.exec('DELETE FROM portfolio_entries WHERE domain = ? AND tenant_id = ?', [
      domain,
      tid,
    ]);
  }
}
