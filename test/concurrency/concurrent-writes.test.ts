import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Competitor } from '../../src/domain/competitor/competitor.js';
import { persistCompetitor } from '../support/persistence-fixtures.js';
import { createTestApp } from '../support/http.js';
import { createTestDatabase, type TestDatabase } from '../support/postgres.js';

/**
 * Races real requests against each other through the full stack. The guarantees under test come
 * from the database (unique constraints, compare-and-set on version), not from in-process locks,
 * so they hold across any number of API replicas.
 */
const PARALLEL = 12;

let testDb: TestDatabase;
let app: FastifyInstance;
let home: Competitor;
let away: Competitor;
let day = 0;

beforeAll(async () => {
  testDb = await createTestDatabase({ poolMax: PARALLEL });
  app = await createTestApp(testDb.db);
  home = await persistCompetitor(testDb.db);
  away = await persistCompetitor(testDb.db);
  // Open every pooled connection up front. Otherwise the first request finishes on a warm
  // connection while the others are still connecting, and the "race" never overlaps.
  await inParallel(() => sql`SELECT pg_sleep(0.05)`.execute(testDb.db));
});
afterAll(async () => {
  await app.close();
  await testDb.destroy();
});

const fixture = () => ({
  sport: 'football',
  homeCompetitorId: home.id,
  awayCompetitorId: away.id,
  startsAt: new Date(Date.UTC(2027, 0, ++day, 18)).toISOString(),
});

const inParallel = <T>(task: (index: number) => Promise<T>) =>
  Promise.all(Array.from({ length: PARALLEL }, (_, index) => task(index)));

const countBy = (values: readonly (string | number)[]) =>
  values.reduce<Record<string, number>>((counts, value) => {
    counts[value] = (counts[value] ?? 0) + 1;
    return counts;
  }, {});

const createEvent = (payload: object, headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url: '/v1/events', payload, headers });

describe('concurrent writes', () => {
  it('lets exactly one of many racing transitions win; the rest get 412', async () => {
    const id = (await createEvent(fixture())).json<{ id: string }>().id;

    const responses = await inParallel(() =>
      app.inject({
        method: 'POST',
        url: `/v1/events/${id}/transitions`,
        headers: { 'if-match': '"1"' },
        payload: { action: 'start' },
      }),
    );

    expect(countBy(responses.map((r) => r.statusCode))).toEqual({ 200: 1, 412: PARALLEL - 1 });
    const outbox = await testDb.db
      .selectFrom('outbox_messages')
      .select('type')
      .where('aggregate_id', '=', id)
      .orderBy('aggregate_version')
      .execute();
    expect(outbox.map((m) => m.type)).toEqual(['sport_event.created', 'sport_event.started']);
  });

  it('turns racing retries with one idempotency key into one event', async () => {
    const body = fixture();
    const responses = await inParallel(() => createEvent(body, { 'idempotency-key': 'race-key' }));

    expect(responses.every((r) => r.statusCode === 201)).toBe(true);
    expect(new Set(responses.map((r) => r.json<{ id: string }>().id)).size).toBe(1);
    expect(responses.filter((r) => r.headers['idempotent-replayed'] === 'true')).toHaveLength(
      PARALLEL - 1,
    );
    const stored = await testDb.db
      .selectFrom('events')
      .select('id')
      .where('starts_at', '=', new Date(body.startsAt))
      .execute();
    expect(stored).toHaveLength(1);
  });

  it('creates a fixture once when the same request races without a key', async () => {
    const body = fixture();
    const responses = await inParallel(() => createEvent(body));
    expect(countBy(responses.map((r) => r.statusCode))).toEqual({ 201: 1, 409: PARALLEL - 1 });
    expect(
      new Set(
        responses.filter((r) => r.statusCode === 409).map((r) => r.json<{ code: string }>().code),
      ),
    ).toEqual(new Set(['DUPLICATE_EVENT']));
  });

  it('gives an external reference to exactly one of many racing events', async () => {
    const responses = await inParallel(() =>
      createEvent({ ...fixture(), externalRefs: [{ provider: 'feed', externalId: 'contested' }] }),
    );
    expect(countBy(responses.map((r) => r.statusCode))).toEqual({ 201: 1, 409: PARALLEL - 1 });
  });

  it('never loses an update when many clients each retry until they succeed', async () => {
    // Each client reads the current version and reschedules; on 412 it re-reads and retries.
    const id = (await createEvent(fixture())).json<{ id: string }>().id;
    await inParallel(async (client) => {
      for (;;) {
        const current = await app.inject({ method: 'GET', url: `/v1/events/${id}` });
        const response = await app.inject({
          method: 'POST',
          url: `/v1/events/${id}/transitions`,
          headers: { 'if-match': current.headers.etag ?? '' },
          payload: {
            action: 'reschedule',
            startsAt: new Date(Date.UTC(2028, 0, 1, 12, client)).toISOString(),
          },
        });
        if (response.statusCode === 200) return;
        expect(response.statusCode).toBe(412);
      }
    });

    const final = await app.inject({ method: 'GET', url: `/v1/events/${id}` });
    // Every client's change was applied exactly once on top of the previous one.
    expect(final.json<{ version: number }>().version).toBe(1 + PARALLEL);
    const versions = await testDb.db
      .selectFrom('outbox_messages')
      .select('aggregate_version')
      .where('aggregate_id', '=', id)
      .orderBy('aggregate_version')
      .execute();
    expect(versions.map((v) => v.aggregate_version)).toEqual(
      Array.from({ length: PARALLEL + 1 }, (_, index) => index + 1),
    );
  });
});
