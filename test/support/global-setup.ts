import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import { migrateToLatest } from '../../src/infrastructure/db/migrator.js';
import { POSTGRES_IMAGE, type PostgresConnection } from './postgres-image.js';

declare module 'vitest' {
  export interface ProvidedContext {
    postgres: PostgresConnection;
  }
}

/**
 * Starts ONE PostgreSQL container for the whole integration run and migrates a template database
 * once. Each test file then clones the template (`CREATE DATABASE ... TEMPLATE`, a fast file-level
 * copy), so files are isolated from each other and can run in parallel.
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const templateDatabase = 'app_template';
  const container = await new PostgreSqlContainer(POSTGRES_IMAGE)
    .withDatabase(templateDatabase)
    .withUsername('test')
    .withPassword('test')
    // Durability is irrelevant for throwaway test data; skipping fsync makes tests much faster.
    .withCommand([
      'postgres',
      '-c',
      'fsync=off',
      '-c',
      'synchronous_commit=off',
      '-c',
      'full_page_writes=off',
    ])
    .start();

  const db = new Kysely<unknown>({
    dialect: new PostgresDialect({
      pool: new pg.Pool({ connectionString: container.getConnectionUri(), max: 1 }),
    }),
  });
  try {
    await migrateToLatest(db);
  } finally {
    await db.destroy();
  }

  project.provide('postgres', {
    host: container.getHost(),
    port: container.getPort(),
    user: container.getUsername(),
    password: container.getPassword(),
    templateDatabase,
  });

  return async () => {
    await container.stop();
  };
}
