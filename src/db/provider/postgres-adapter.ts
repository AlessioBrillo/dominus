// SPDX-License-Identifier: AGPL-3.0-only
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import type { Pool, PoolClient, QueryResult } from 'pg';
import { getLogger } from '../../logger.js';
import { getTenantId } from '../../utils/tenant-context.js';
import type { DatabaseProvider, ExecResult, BackupResult } from './interface.js';
import { DatabaseError } from './interface.js';
import { getPgMigrations } from '../migrations/registry.js';

const logger = getLogger();

/** Convert SQLite `?` placeholders to PostgreSQL `$1`..`$n`. */
function convertPlaceholders(sql: string): string {
  let idx = 0;
  return sql.replace(/\?/g, () => `$${++idx}`);
}

/** Detect if an INSERT statement already has a RETURNING clause. */
function hasReturning(sql: string): boolean {
  return /\bRETURNING\b/i.test(sql);
}

// ─────────────────────────────────────────────────────────────
//  PgExecutor — shared query-level implementation
//  Used by both PostgresAdapter (pool) and PostgresTransactionAdapter (client).
//  Tenant config is managed externally — this class only runs queries.
// ─────────────────────────────────────────────────────────────

type QueryFn = (text: string, values: unknown[]) => Promise<QueryResult>;

interface PgExecutor {
  exec(sql: string, params?: unknown[]): Promise<ExecResult>;
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
  queryOne<T>(sql: string, params?: unknown[]): Promise<T | null>;
  tryLock(lockName: string, ttlMs: number): Promise<boolean>;
  renewLock(lockName: string, ttlMs: number): Promise<boolean>;
  unlock(lockName: string): Promise<void>;
  tryLockWithFence(
    lockName: string,
    ttlMs: number,
  ): Promise<{ acquired: boolean; fenceToken: string | undefined }>;
  renewLockWithFence(lockName: string, ttlMs: number, fenceToken: string): Promise<boolean>;
  unlockWithFence(lockName: string, fenceToken: string): Promise<void>;
}

/**
 * node-postgres returns an ARRAY of results for multi-statement queries
 * (migrations bundle CREATE TABLE + CREATE INDEX + DO blocks in one exec).
 * Normalize to the last statement's result so exec/query/queryOne never
 * crash on `result.rows` being undefined. Single-statement callers are
 * unaffected (non-array passes through).
 */
// ponytail: last-result wins for multi-statement batches; split DDL per exec if per-statement rowCounts ever matter
function lastResult<T>(result: T | T[]): T {
  return Array.isArray(result) ? result[result.length - 1]! : result;
}

/** table name → has an `id` column. Schema is fixed per process, so cache for life. */
const idColumnCache = new Map<string, boolean>();

const INSERT_TARGET = /^\s*INSERT\s+INTO\s+"?([A-Za-z_][\w]*)"?/i;

function createPgExecutor(queryFn: QueryFn): PgExecutor {
  /**
   * `lastInsertRowid` parity with SQLite needs `RETURNING id`, but appending it
   * blindly makes every INSERT into an id-less table (auth_rate_limits,
   * onboarding_state, tenant_admin_flags, ...) fail with "column id does not
   * exist". Only ask for it when the target table actually has one.
   */
  async function wantsReturningId(sql: string): Promise<boolean> {
    if (!/^\s*INSERT\s/i.test(sql) || hasReturning(sql)) return false;
    const table = INSERT_TARGET.exec(sql)?.[1]?.toLowerCase();
    if (!table) return false;
    const cached = idColumnCache.get(table);
    if (cached !== undefined) return cached;
    // to_regclass resolves through search_path (incl. pg_temp) like the INSERT will.
    const probe = lastResult(
      await queryFn(
        `SELECT (SELECT 1 FROM pg_attribute
                  WHERE attrelid = to_regclass($1) AND attname = 'id' AND NOT attisdropped) AS has_id,
                to_regclass($1) IS NOT NULL AS found`,
        [table],
      ),
    );
    const row = probe.rows[0] as { has_id: number | null; found: boolean } | undefined;
    const has = row?.has_id != null;
    if (row?.found) idColumnCache.set(table, has);
    return has;
  }

  async function exec(sql: string, params?: unknown[]): Promise<ExecResult> {
    try {
      const text = (await wantsReturningId(sql))
        ? `${convertPlaceholders(sql)} RETURNING id`
        : convertPlaceholders(sql);
      const result = lastResult(await queryFn(text, params ?? []));
      return {
        changes: result.rowCount ?? 0,
        lastInsertRowid: result.rows[0]?.id != null ? Number(result.rows[0].id) : undefined,
      };
    } catch (err) {
      throw wrapError(err);
    }
  }

  async function query<T>(sql: string, params?: unknown[]): Promise<T[]> {
    try {
      const result = lastResult(await queryFn(convertPlaceholders(sql), params ?? []));
      return result.rows as unknown as T[];
    } catch (err) {
      throw wrapError(err);
    }
  }

  async function queryOne<T>(sql: string, params?: unknown[]): Promise<T | null> {
    try {
      const result = lastResult(await queryFn(convertPlaceholders(sql), params ?? []));
      if (result.rows.length === 0) return null;
      return result.rows[0] as unknown as T;
    } catch (err) {
      throw wrapError(err);
    }
  }

  function workerId(lockName: string): string {
    const pid = typeof process !== 'undefined' ? process.pid : 0;
    return `${lockName}:worker:${pid}`;
  }

  async function tryLock(lockName: string, ttlMs: number): Promise<boolean> {
    try {
      await queryFn(`DELETE FROM pipeline_locks WHERE lock_name = $1 AND expires_at < NOW()`, [
        lockName,
      ]);
      const result = await queryFn(
        `INSERT INTO pipeline_locks (lock_name, locked_at, expires_at, worker_id)
         VALUES ($1, NOW(), NOW() + $2::integer * INTERVAL '1 millisecond', $3)
         ON CONFLICT (lock_name) DO NOTHING`,
        [lockName, ttlMs, workerId(lockName)],
      );
      return (result.rowCount ?? 0) > 0;
    } catch {
      return false;
    }
  }

  async function renewLock(lockName: string, ttlMs: number): Promise<boolean> {
    try {
      const result = await queryFn(
        `UPDATE pipeline_locks SET expires_at = NOW() + $2::integer * INTERVAL '1 millisecond', renewed_count = renewed_count + 1, last_renewed_at = NOW() WHERE lock_name = $1 AND expires_at >= NOW() AND worker_id = $3`,
        [lockName, ttlMs, workerId(lockName)],
      );
      return (result.rowCount ?? 0) > 0;
    } catch {
      return false;
    }
  }

  async function unlock(lockName: string): Promise<void> {
    try {
      await queryFn('DELETE FROM pipeline_locks WHERE lock_name = $1 AND worker_id = $2', [
        lockName,
        workerId(lockName),
      ]);
    } catch {
      // Non-fatal
    }
  }

  async function tryLockWithFence(
    lockName: string,
    ttlMs: number,
  ): Promise<{ acquired: boolean; fenceToken: string | undefined }> {
    try {
      await queryFn(`DELETE FROM pipeline_locks WHERE lock_name = $1 AND expires_at < NOW()`, [
        lockName,
      ]);
      const fenceToken = randomUUID();
      const result = await queryFn(
        `INSERT INTO pipeline_locks (lock_name, locked_at, expires_at, worker_id, fence_token)
         VALUES ($1, NOW(), NOW() + $2::integer * INTERVAL '1 millisecond', $3, $4)
         ON CONFLICT (lock_name) DO NOTHING`,
        [lockName, ttlMs, workerId(lockName), fenceToken],
      );
      if ((result.rowCount ?? 0) > 0) {
        return { acquired: true, fenceToken } as {
          acquired: boolean;
          fenceToken: string | undefined;
        };
      }
      // Check if we already hold this lock
      const existing = await queryFn(
        'SELECT fence_token FROM pipeline_locks WHERE lock_name = $1 AND worker_id = $2 AND expires_at >= NOW()',
        [lockName, workerId(lockName)],
      );
      if (existing.rows.length > 0 && existing.rows[0].fence_token) {
        return { acquired: true, fenceToken: existing.rows[0].fence_token } as {
          acquired: boolean;
          fenceToken: string | undefined;
        };
      }
      return { acquired: false, fenceToken: undefined } as {
        acquired: boolean;
        fenceToken: string | undefined;
      };
    } catch {
      return { acquired: false, fenceToken: undefined } as {
        acquired: boolean;
        fenceToken: string | undefined;
      };
    }
  }

  async function renewLockWithFence(
    lockName: string,
    ttlMs: number,
    fenceToken: string,
  ): Promise<boolean> {
    try {
      const result = await queryFn(
        `UPDATE pipeline_locks SET expires_at = NOW() + $2::integer * INTERVAL '1 millisecond', renewed_count = renewed_count + 1, last_renewed_at = NOW() WHERE lock_name = $1 AND expires_at >= NOW() AND worker_id = $3 AND fence_token = $4`,
        [lockName, ttlMs, workerId(lockName), fenceToken],
      );
      return (result.rowCount ?? 0) > 0;
    } catch {
      return false;
    }
  }

  async function unlockWithFence(lockName: string, fenceToken: string): Promise<void> {
    try {
      await queryFn(
        'DELETE FROM pipeline_locks WHERE lock_name = $1 AND worker_id = $2 AND fence_token = $3',
        [lockName, workerId(lockName), fenceToken],
      );
    } catch {
      // Non-fatal
    }
  }

  return {
    exec,
    query,
    queryOne,
    tryLock,
    renewLock,
    unlock,
    tryLockWithFence,
    renewLockWithFence,
    unlockWithFence,
  };
}

function wrapError(err: unknown): DatabaseError {
  if (err instanceof DatabaseError) return err;
  const message = err instanceof Error ? err.message : String(err);
  const code =
    err instanceof Error && 'code' in err ? String((err as { code: unknown }).code) : 'UNKNOWN';
  const pgCode = code || 'UNKNOWN';
  const isRetryable =
    pgCode === '40001' ||
    pgCode === '40P01' ||
    pgCode === '57P01' ||
    pgCode === '53300' ||
    pgCode === 'XX000';
  return new DatabaseError(message, pgCode, isRetryable);
}

// ─────────────────────────────────────────────────────────────
//  PostgresAdapter — pool-based DatabaseProvider
// ─────────────────────────────────────────────────────────────

export class PostgresAdapter implements DatabaseProvider {
  readonly dialect = 'postgres' as const;
  readonly #pool: Pool;
  readonly #connectionString: string;
  readonly #schema: string | undefined;
  #open: boolean;

  constructor(pool: Pool, connectionString: string, schema?: string) {
    this.#pool = pool;
    this.#connectionString = connectionString;
    this.#schema = schema;
    this.#open = true;
  }

  static async create(
    connectionString: string,
    options: { max?: number; schema?: string } = {},
  ): Promise<PostgresAdapter> {
    const { default: Pg } = await import('pg');
    // SQLite hands back JS numbers for COUNT(*) and REAL columns; node-postgres
    // returns int8 (COUNT, bigserial) and numeric as strings. Repositories are
    // dialect-agnostic, so normalise here. Safe: counts and money amounts stay
    // far below 2^53.
    Pg.types.setTypeParser(20, (v: string) => Number(v));
    Pg.types.setTypeParser(1700, (v: string) => Number(v));
    // SQLite hands back date strings; node-postgres builds Date objects, and it
    // reads a zoneless timestamp in the local time zone of the process. The
    // row types say string: return ISO 8601 in UTC, which is what was stored.
    const toIso = (utc: string, raw: string): string => {
      const date = new Date(utc);
      return Number.isNaN(date.getTime()) ? raw : date.toISOString();
    };
    Pg.types.setTypeParser(1114, (v: string) => toIso(`${v.replace(' ', 'T')}Z`, v));
    Pg.types.setTypeParser(1184, (v: string) =>
      toIso(v.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00'), v),
    );
    const pool = new Pg.Pool({
      connectionString,
      max: options.max ?? 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
    }) as Pool;
    const adapter = new PostgresAdapter(pool, connectionString, options.schema);

    const client = await pool.connect();
    try {
      await client.query('SELECT 1');
      if (options.schema) {
        await client.query(`SET search_path TO "${options.schema}"`);
      }
      logger.info({ schema: options.schema ?? 'public' }, 'PostgreSQL connection established');
    } finally {
      client.release();
    }

    return adapter;
  }

  /**
   * Create a dedicated bulk-write adapter with a smaller connection pool.
   * Prevents large pipeline transactions from starving read queries on the
   * main pool. Mirrors the SQLite bulk-write pattern (dedicated connection).
   */
  static async createBulkWrite(
    connectionString: string,
    options: { max?: number; schema?: string } = {},
  ): Promise<PostgresAdapter> {
    return PostgresAdapter.create(connectionString, { ...options, max: options.max ?? 3 });
  }

  /**
   * Create a read-optimized replica with a dedicated connection pool.
   * - Pool size: 10 (default) for read concurrency
   * - Intended for API read paths, candidate/scoring/portfolio lookups.
   */
  static async createReadReplica(
    connectionString: string,
    options: { max?: number; schema?: string } = {},
  ): Promise<PostgresAdapter> {
    return PostgresAdapter.create(connectionString, { ...options, max: options.max ?? 10 });
  }

  /**
   * Create a write-optimized connection pool for bulk operations.
   * - Pool size: 3 (smaller to avoid starving read pool)
   * - Intended for pipeline persistence, provider_cache writes, job queue.
   */
  static async createWriteConnection(
    connectionString: string,
    options: { max?: number; schema?: string } = {},
  ): Promise<PostgresAdapter> {
    return PostgresAdapter.create(connectionString, { ...options, max: options.max ?? 3 });
  }

  get pool(): Pool {
    return this.#pool;
  }

  /**
   * Acquire a dedicated client from the pool, set the tenant config at
   * session level (is_local=false), run the work, RESET it, and release
   * the client. This safely scopes the tenant to a single connection
   * lease without multi-statement protocol limitations.
   *
   * The reset is a real RESET, not `set_config(..., 'default')`: the RLS
   * policies of migration 0070 deny only when `current_setting` is NULL.
   * Leaving the string 'default' behind would give the next consumer of
   * this connection a visible tenant instead of no tenant at all, and a
   * query made without a tenant context could read or write that tenant's
   * rows. A failed reset destroys the connection rather than recycling it.
   */
  async #withConnection<T>(fn: (executor: PgExecutor) => Promise<T>): Promise<T> {
    const client = await this.#pool.connect();
    const executor = createPgExecutor((text: string, values: unknown[]) =>
      client.query({ text, values }),
    );
    // True while the session-level tenant GUC may still be set on this
    // connection. The reset runs in `finally` so a failing query cannot hand
    // a tenant-scoped connection back to the pool; if the reset itself fails
    // the connection is destroyed instead of recycled.
    let tenantMayBeSet = false;
    try {
      const tenantId = getTenantId();
      if (tenantId) {
        tenantMayBeSet = true;
        await client.query('SELECT set_config($1, $2, false)', ['app.tenant_id', tenantId]);
      }
      return await fn(executor);
    } finally {
      if (tenantMayBeSet) {
        try {
          await client.query('RESET app.tenant_id');
          tenantMayBeSet = false;
        } catch {
          // keep tenantMayBeSet: the connection is destroyed below
        }
      }
      client.release(tenantMayBeSet ? true : undefined);
    }
  }

  async exec(sql: string, params?: unknown[]): Promise<ExecResult> {
    try {
      return await this.#withConnection((e) => e.exec(sql, params));
    } catch (err) {
      throw wrapError(err);
    }
  }

  async query<T>(sql: string, params?: unknown[]): Promise<T[]> {
    try {
      return await this.#withConnection((e) => e.query<T>(sql, params));
    } catch (err) {
      throw wrapError(err);
    }
  }

  async queryOne<T>(sql: string, params?: unknown[]): Promise<T | null> {
    try {
      return await this.#withConnection((e) => e.queryOne<T>(sql, params));
    } catch (err) {
      throw wrapError(err);
    }
  }

  async transaction<T>(fn: (db: DatabaseProvider) => Promise<T>): Promise<T> {
    const client = await this.#pool.connect();
    const txAdapter = new PostgresTransactionAdapter(client, this.#schema);
    try {
      await client.query('BEGIN');
      const result = await fn(txAdapter);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackErr) {
        logger.error({ rollbackErr, originalErr: err }, 'Transaction rollback failed');
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async backup(destinationPath: string): Promise<BackupResult> {
    const start = Date.now();
    const absPath = resolve(destinationPath);
    const dir = dirname(absPath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }

    const connString = this.#connectionString;
    const dumpArgs = ['--format=custom', `--file=${absPath}`, '--no-owner', '--no-privileges'];
    const env = { ...process.env };

    // Keep the password out of argv: process listings are world-readable on
    // a shared host. Pass structured connection fields and PGPASSWORD instead.
    // execFile (no shell) also removes command injection through the path.
    try {
      const url = new URL(connString);
      dumpArgs.unshift(
        '--host',
        url.hostname,
        '--port',
        url.port === '' ? '5432' : url.port,
        '--username',
        decodeURIComponent(url.username || 'postgres'),
        '--dbname',
        decodeURIComponent(url.pathname.slice(1) || 'postgres'),
      );
      if (url.password !== '') env['PGPASSWORD'] = decodeURIComponent(url.password);
    } catch {
      // A non-URL connection string is still passed as one argument, never
      // through a shell.
      dumpArgs.unshift(connString);
    }

    try {
      // Awaiting is essential: the previous callback-style `exec` returned
      // immediately, reporting a backup complete before pg_dump wrote it.
      await new Promise<void>((resolve, reject) => {
        execFile('pg_dump', dumpArgs, { timeout: 120_000, env }, (err) =>
          err === null ? resolve() : reject(err),
        );
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new DatabaseError(`pg_dump backup failed: ${message}`, 'BACKUP_FAILED');
    }

    const s = statSync(absPath);
    return { path: absPath, sizeBytes: s.size, durationMs: Date.now() - start };
  }

  async runMigrations(): Promise<void> {
    await this.#pool.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id SERIAL PRIMARY KEY,
        migration_name TEXT NOT NULL UNIQUE,
        applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);

    const result = await this.#pool.query<{ migration_name: string }>(
      'SELECT migration_name FROM schema_migrations ORDER BY id',
    );
    const applied = new Set(result.rows.map((r) => r.migration_name));

    const migrations = getPgMigrations();
    for (const migration of migrations) {
      if (!applied.has(migration.name) && migration.upPg) {
        await migration.upPg(this);
        await this.#pool.query('INSERT INTO schema_migrations (migration_name) VALUES ($1)', [
          migration.name,
        ]);
        logger.info({ migration: migration.name }, 'Applied PostgreSQL migration');
      }
    }
  }

  async tryLock(lockName: string, ttlMs: number): Promise<boolean> {
    try {
      return await this.#withConnection((e) => e.tryLock(lockName, ttlMs));
    } catch {
      return false;
    }
  }

  async renewLock(lockName: string, ttlMs: number): Promise<boolean> {
    try {
      return await this.#withConnection((e) => e.renewLock(lockName, ttlMs));
    } catch {
      return false;
    }
  }

  async tryLockWithFence(
    lockName: string,
    ttlMs: number,
  ): Promise<{ acquired: boolean; fenceToken: string | undefined }> {
    try {
      return await this.#withConnection((e) => e.tryLockWithFence(lockName, ttlMs));
    } catch {
      return { acquired: false, fenceToken: undefined } as {
        acquired: boolean;
        fenceToken: string | undefined;
      };
    }
  }

  async renewLockWithFence(lockName: string, ttlMs: number, fenceToken: string): Promise<boolean> {
    try {
      return await this.#withConnection((e) => e.renewLockWithFence(lockName, ttlMs, fenceToken));
    } catch {
      return false;
    }
  }

  async unlockWithFence(lockName: string, fenceToken: string): Promise<void> {
    try {
      await this.#withConnection((e) => e.unlockWithFence(lockName, fenceToken));
    } catch {
      // Non-fatal
    }
  }

  async unlock(lockName: string): Promise<void> {
    try {
      await this.#withConnection((e) => e.unlock(lockName));
    } catch {
      // Non-fatal
    }
  }

  async close(): Promise<void> {
    if (this.#open) {
      await this.#pool.end();
      this.#open = false;
    }
  }

  isOpen(): boolean {
    return this.#open;
  }

  /** Set busy timeout — no-op on PostgreSQL (no busy_timeout concept). */
  async setBusyTimeout(_timeoutMs: number): Promise<void> {
    // PostgreSQL doesn't have a busy_timeout pragma; lock contention is handled differently.
  }

  /** Instance method to create a read-optimized replica (uses same connection string). */
  async createReadReplica(): Promise<DatabaseProvider> {
    const options: { max?: number; schema?: string } = { max: 10 };
    if (this.#schema !== undefined) options.schema = this.#schema;
    return PostgresAdapter.createReadReplica(this.#connectionString, options);
  }

  /** Instance method to create a write-optimized connection (uses same connection string). */
  async createWriteConnection(): Promise<DatabaseProvider> {
    const options: { max?: number; schema?: string } = { max: 3 };
    if (this.#schema !== undefined) options.schema = this.#schema;
    return PostgresAdapter.createWriteConnection(this.#connectionString, options);
  }
}

// ─────────────────────────────────────────────────────────────
//  PostgresTransactionAdapter — client-scoped DatabaseProvider
//  Used within a transaction. Tenant config is set once at
//  transaction begin (by the owning PostgresAdapter) and is
//  transaction-local (is_local=true), so no cleanup is needed.
// ─────────────────────────────────────────────────────────────

class PostgresTransactionAdapter implements DatabaseProvider {
  readonly dialect = 'postgres' as const;
  readonly #executor: PgExecutor;
  readonly #client: PoolClient;

  constructor(client: PoolClient, _schema?: string) {
    this.#client = client;
    this.#executor = createPgExecutor((text: string, values: unknown[]) =>
      client.query({ text, values }),
    );
  }

  async exec(sql: string, params?: unknown[]): Promise<ExecResult> {
    try {
      // Set tenant config within the transaction (is_local=true)
      // before each logical query group. The setting is scoped to
      // the already-open transaction so no extra cleanup is needed.
      await this.#ensureTenantConfig();
      return await this.#executor.exec(sql, params);
    } catch (err) {
      throw wrapError(err);
    }
  }

  async query<T>(sql: string, params?: unknown[]): Promise<T[]> {
    try {
      await this.#ensureTenantConfig();
      return await this.#executor.query<T>(sql, params);
    } catch (err) {
      throw wrapError(err);
    }
  }

  async queryOne<T>(sql: string, params?: unknown[]): Promise<T | null> {
    try {
      await this.#ensureTenantConfig();
      return await this.#executor.queryOne<T>(sql, params);
    } catch (err) {
      throw wrapError(err);
    }
  }

  async transaction<T>(fn: (db: DatabaseProvider) => Promise<T>): Promise<T> {
    return fn(this);
  }

  async backup(_destinationPath: string): Promise<BackupResult> {
    throw new DatabaseError('Cannot backup within a transaction', 'TX_BACKUP');
  }

  async runMigrations(): Promise<void> {
    throw new DatabaseError('Cannot run migrations within a transaction', 'TX_MIGRATIONS');
  }

  async tryLock(lockName: string, ttlMs: number): Promise<boolean> {
    try {
      await this.#ensureTenantConfig();
      return await this.#executor.tryLock(lockName, ttlMs);
    } catch {
      return false;
    }
  }

  async renewLock(lockName: string, ttlMs: number): Promise<boolean> {
    try {
      await this.#ensureTenantConfig();
      return await this.#executor.renewLock(lockName, ttlMs);
    } catch {
      return false;
    }
  }

  async unlock(lockName: string): Promise<void> {
    try {
      await this.#ensureTenantConfig();
      await this.#executor.unlock(lockName);
    } catch {
      // Non-fatal
    }
  }

  async tryLockWithFence(
    lockName: string,
    ttlMs: number,
  ): Promise<{ acquired: boolean; fenceToken: string | undefined }> {
    try {
      await this.#ensureTenantConfig();
      return await this.#executor.tryLockWithFence(lockName, ttlMs);
    } catch {
      return { acquired: false, fenceToken: undefined } as {
        acquired: boolean;
        fenceToken: string | undefined;
      };
    }
  }

  async renewLockWithFence(lockName: string, ttlMs: number, fenceToken: string): Promise<boolean> {
    try {
      await this.#ensureTenantConfig();
      return await this.#executor.renewLockWithFence(lockName, ttlMs, fenceToken);
    } catch {
      return false;
    }
  }

  async unlockWithFence(lockName: string, fenceToken: string): Promise<void> {
    try {
      await this.#ensureTenantConfig();
      await this.#executor.unlockWithFence(lockName, fenceToken);
    } catch {
      // Non-fatal
    }
  }

  async close(): Promise<void> {
    // Transaction adapter does not own the client; close is a no-op.
  }

  isOpen(): boolean {
    return true;
  }

  /**
   * Set the tenant config for the current transaction. Uses is_local=true
   * so the setting is scoped to this transaction and cannot leak to other
   * consumers.
   *
   * When there is no tenant context the GUC is explicitly cleared at
   * transaction level. Without this, a transaction that borrows a client
   * whose session still carries a tenant from an earlier lease would see
   * that tenant's rows even though no tenant context is active.
   */
  async #ensureTenantConfig(): Promise<void> {
    const tenantId = getTenantId();
    await this.#client.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId ?? '']);
  }
}
