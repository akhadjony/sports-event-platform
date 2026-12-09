import { sql, Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { DatabaseConfig } from '../config/config.js';
import type { DB } from './db-types.js';

export type Database = Kysely<DB>;

/**
 * One bounded pool per process. Every connection is created with server-side safety limits so a
 * slow query or a stuck transaction fails fast instead of pinning a connection indefinitely:
 * - statement_timeout: caps any single statement,
 * - idle_in_transaction_session_timeout: kills a transaction left open by a crashed handler,
 * - connectionTimeoutMillis: a request waiting for a pooled connection gives up (-> 503).
 */
export function createDatabase(config: DatabaseConfig): Database {
  const pool = new pg.Pool({
    connectionString: config.url,
    max: config.poolMax,
    connectionTimeoutMillis: config.connectionTimeoutMs,
    idleTimeoutMillis: 30_000,
    statement_timeout: config.statementTimeoutMs,
    idle_in_transaction_session_timeout: config.idleInTransactionTimeoutMs,
    application_name: config.applicationName,
  });
  return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
}

/** True if the database answers a trivial query (bounded by the pool's connection timeout). */
export async function pingDatabase(db: Database): Promise<boolean> {
  try {
    await sql`select 1`.execute(db);
    return true;
  } catch {
    return false;
  }
}
