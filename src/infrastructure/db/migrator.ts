import type { Kysely } from 'kysely';
import { Migrator, type Migration, type MigrationResultSet } from 'kysely/migration';
import * as initialSchema from './migrations/0001_initial_schema.js';

/**
 * Migrations are registered explicitly rather than discovered on disk: the list is type-checked,
 * works the same from `src/` (tsx) and `dist/` (node), and the order is visible in one place.
 * Kysely runs each migration in a transaction; PostgreSQL's transactional DDL makes a failed
 * migration roll back cleanly.
 */
const MIGRATIONS: Readonly<Record<string, Migration>> = {
  '0001_initial_schema': initialSchema,
};

export function createMigrator<T>(db: Kysely<T>): Migrator {
  return new Migrator({
    db,
    provider: { getMigrations: () => Promise.resolve({ ...MIGRATIONS }) },
  });
}

function assertSucceeded(resultSet: MigrationResultSet): void {
  if (resultSet.error !== undefined) {
    const failed = resultSet.results?.find((result) => result.status === 'Error');
    throw new Error(`Migration ${failed?.migrationName ?? '(unknown)'} failed`, {
      cause: resultSet.error,
    });
  }
}

export async function migrateToLatest<T>(db: Kysely<T>): Promise<MigrationResultSet> {
  const resultSet = await createMigrator(db).migrateToLatest();
  assertSucceeded(resultSet);
  return resultSet;
}

export async function migrateDown<T>(db: Kysely<T>): Promise<MigrationResultSet> {
  const resultSet = await createMigrator(db).migrateDown();
  assertSucceeded(resultSet);
  return resultSet;
}
