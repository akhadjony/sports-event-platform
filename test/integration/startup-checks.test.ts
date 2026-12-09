import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pingDatabase } from '../../src/infrastructure/db/database.js';
import { verifySportRegistry } from '../../src/infrastructure/db/registry-check.js';
import { createTestDatabase, type TestDatabase } from '../support/postgres.js';

let testDb: TestDatabase;

beforeEach(async () => {
  testDb = await createTestDatabase();
});
afterEach(async () => {
  await testDb.destroy();
});

describe('startup checks', () => {
  it('accepts a database whose sports match the code registry', async () => {
    await expect(verifySportRegistry(testDb.db)).resolves.toBeUndefined();
    expect(await pingDatabase(testDb.db)).toBe(true);
  });

  it('refuses to start when the database knows a sport this build does not', async () => {
    await sql`INSERT INTO sports (key, name) VALUES ('curling', 'Curling')`.execute(testDb.db);
    await expect(verifySportRegistry(testDb.db)).rejects.toThrow(
      /unknown to this build \[curling\]/,
    );
  });

  it('refuses to start when a sport of this build is missing from the database', async () => {
    await sql`DELETE FROM sports WHERE key = 'ice_hockey'`.execute(testDb.db);
    await expect(verifySportRegistry(testDb.db)).rejects.toThrow(
      /missing from the database \[ice_hockey\]/,
    );
  });
});
