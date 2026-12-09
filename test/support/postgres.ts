import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import { inject } from 'vitest';
import type { DatabaseConfig } from '../../src/infrastructure/config/config.js';
import { createDatabase, type Database } from '../../src/infrastructure/db/database.js';
import { connectionUrl } from './postgres-image.js';

export interface TestDatabase {
  readonly db: Database;
  readonly config: DatabaseConfig;
  destroy(): Promise<void>;
}

const OBJECT_IN_USE = '55006';

async function withAdminClient<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: connectionUrl(inject('postgres'), 'postgres') });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** Clones the migrated template into a fresh database owned by one test file. */
export async function createTestDatabase(
  overrides: Partial<DatabaseConfig> = {},
): Promise<TestDatabase> {
  const connection = inject('postgres');
  const name = `test_${randomUUID().replaceAll('-', '')}`;

  // Two clones of the same template can collide briefly; retry the specific "in use" error.
  for (let attempt = 1; ; attempt++) {
    try {
      await withAdminClient((client) =>
        client.query(`CREATE DATABASE ${name} TEMPLATE ${connection.templateDatabase}`),
      );
      break;
    } catch (error) {
      if (attempt >= 10 || (error as { code?: string }).code !== OBJECT_IN_USE) throw error;
      await sleep(50 * attempt);
    }
  }

  const config: DatabaseConfig = {
    url: connectionUrl(connection, name),
    poolMax: 10,
    connectionTimeoutMs: 5_000,
    statementTimeoutMs: 10_000,
    idleInTransactionTimeoutMs: 10_000,
    applicationName: 'integration-tests',
    ...overrides,
  };
  const db = createDatabase(config);

  return {
    db,
    config,
    async destroy() {
      await db.destroy();
      await withAdminClient((client) =>
        client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`),
      );
    },
  };
}
