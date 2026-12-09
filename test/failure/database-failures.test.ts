import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../../src/infrastructure/db/database.js';
import { persistScheduledEvent } from '../support/persistence-fixtures.js';
import { createTestApp } from '../support/http.js';
import { createTestDatabase, type TestDatabase } from '../support/postgres.js';

/**
 * What clients see when the database misbehaves: a 503 problem with Retry-After (safe to retry),
 * never a hang, a 500 or a half-applied change.
 */
let testDb: TestDatabase;

beforeAll(async () => {
  testDb = await createTestDatabase();
});
afterAll(async () => {
  await testDb.destroy();
});

/** Runs `body` while another transaction holds the locks `hold` takes; releases them afterwards. */
async function whileHeld(
  hold: (db: Database) => Promise<unknown>,
  body: () => Promise<void>,
): Promise<void> {
  const released = Promise.withResolvers<undefined>();
  const acquired = Promise.withResolvers<undefined>();
  const holder = testDb.db.transaction().execute(async (trx) => {
    await hold(trx);
    acquired.resolve(undefined);
    await released.promise;
  });
  await acquired.promise;
  try {
    await body();
  } finally {
    released.resolve(undefined);
    await holder;
  }
}

const expectRetryableProblem = (response: Awaited<ReturnType<FastifyInstance['inject']>>) => {
  expect(response.statusCode).toBe(503);
  expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
  expect(response.headers['retry-after']).toBe('5');
  expect(response.json()).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
};

describe('database failures', () => {
  it('answers 503 with Retry-After while the database is unreachable, and stays live', async () => {
    const db = createDatabase({
      ...testDb.config,
      url: 'postgres://nobody:nothing@127.0.0.1:1/none',
      connectionTimeoutMs: 200,
    });
    const app = await createTestApp(db);
    try {
      expectRetryableProblem(
        await app.inject({ method: 'GET', url: '/v1/events/0198f7b2-0000-7000-8000-000000000001' }),
      );
      expect((await app.inject({ method: 'GET', url: '/health/ready' })).statusCode).toBe(503);
      expect((await app.inject({ method: 'GET', url: '/health/live' })).statusCode).toBe(200);
    } finally {
      await app.close();
      await db.destroy();
    }
  });

  it('times out a write stuck behind a lock with 503, leaving the event untouched', async () => {
    const event = await persistScheduledEvent(testDb.db);
    const db = createDatabase({ ...testDb.config, statementTimeoutMs: 300 });
    const app = await createTestApp(db);
    const start = () =>
      app.inject({
        method: 'POST',
        url: `/v1/events/${event.id}/transitions`,
        headers: { 'if-match': '"1"' },
        payload: { action: 'start' },
      });
    try {
      await whileHeld(
        (trx) =>
          trx.selectFrom('events').select('id').where('id', '=', event.id).forUpdate().execute(),
        async () => {
          const startedAt = Date.now();
          expectRetryableProblem(await start());
          expect(Date.now() - startedAt).toBeLessThan(3_000);
        },
      );
      const after = await testDb.db
        .selectFrom('events')
        .select(['status', 'version'])
        .where('id', '=', event.id)
        .executeTakeFirstOrThrow();
      expect(after).toEqual({ status: 'scheduled', version: 1 });

      // Once the lock is gone, the client's retry succeeds.
      expect((await start()).statusCode).toBe(200);
    } finally {
      await app.close();
      await db.destroy();
    }
  });

  it('sheds requests with 503 when the connection pool is exhausted', async () => {
    const db = createDatabase({ ...testDb.config, poolMax: 1, connectionTimeoutMs: 200 });
    const app = await createTestApp(db);
    const released = Promise.withResolvers<undefined>();
    const taken = Promise.withResolvers<undefined>();
    // Occupy the only connection.
    const occupant = db.connection().execute(async () => {
      taken.resolve(undefined);
      await released.promise;
    });
    try {
      await taken.promise;
      expectRetryableProblem(await app.inject({ method: 'GET', url: '/v1/events?limit=1' }));
    } finally {
      released.resolve(undefined);
      await occupant;
    }
    try {
      expect((await app.inject({ method: 'GET', url: '/v1/events?limit=1' })).statusCode).toBe(200);
    } finally {
      await app.close();
      await db.destroy();
    }
  });
});
