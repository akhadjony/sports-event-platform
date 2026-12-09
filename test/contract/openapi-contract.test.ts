import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/infrastructure/db/database.js';
import { createTestApp } from '../support/http.js';
import { ContractValidator } from '../support/openapi-validator.js';
import { createTestDatabase, type TestDatabase } from '../support/postgres.js';

/**
 * Exercises every documented (operation, status) pair against a real database and validates each
 * response against the committed OpenAPI document. The final test fails if any documented response
 * was never produced, so the spec cannot promise behaviour nobody has seen.
 */
let testDb: TestDatabase;
let app: FastifyInstance;
const contract = new ContractValidator();
const violations: string[] = [];

async function send(options: InjectOptions, target: FastifyInstance = app) {
  const response = await target.inject(options);
  violations.push(
    ...contract.validate({
      method: options.method ?? 'GET',
      path: typeof options.url === 'string' ? options.url : '',
      status: response.statusCode,
      contentType: response.headers['content-type'],
      body: response.body,
    }),
  );
  return response;
}

const json = (payload: object) => ({ 'content-type': 'application/json', payload });
const idOf = (response: { json: () => unknown }) => (response.json() as { id: string }).id;

beforeAll(async () => {
  testDb = await createTestDatabase();
  app = await createTestApp(testDb.db);
});
afterAll(async () => {
  await app.close();
  await testDb.destroy();
});

describe('OpenAPI contract', () => {
  it('holds for health, sports and competitors', async () => {
    await send({ method: 'GET', url: '/health/live' });
    await send({ method: 'GET', url: '/health/ready' });
    await send({ method: 'GET', url: '/v1/sports' });

    const home = await send({
      method: 'POST',
      url: '/v1/competitors',
      payload: { sport: 'football', name: 'Rapid' },
    });
    expect(home.statusCode).toBe(201);
    await send({
      method: 'POST',
      url: '/v1/competitors',
      payload: { sport: 'football', name: 'rapid' },
    }); // 409
    await send({
      method: 'POST',
      url: '/v1/competitors',
      payload: { sport: 'football', name: '' },
    }); // 400
    await send({ method: 'GET', url: `/v1/competitors/${idOf(home)}` });
    await send({ method: 'GET', url: '/v1/competitors/not-a-uuid' }); // 400
    await send({ method: 'GET', url: '/v1/competitors/0198f7b2-9999-7000-8000-00000000c0de' }); // 404
    await send({ method: 'GET', url: '/v1/competitors?sport=football&limit=1' });
    await send({ method: 'GET', url: '/v1/competitors?limit=0' }); // 400

    // Readiness 503: an app whose database is unreachable.
    const unreachable = createDatabase({
      ...testDb.config,
      url: 'postgres://nobody:nothing@127.0.0.1:1/none',
      connectionTimeoutMs: 200,
    });
    const broken = await createTestApp(unreachable);
    expect((await send({ method: 'GET', url: '/health/ready' }, broken)).statusCode).toBe(503);
    await broken.close();
    await unreachable.destroy();
  });

  it('holds for events: create, read, list, external refs and transitions', async () => {
    const competitor = async (name: string, sport = 'football') =>
      idOf(await send({ method: 'POST', url: '/v1/competitors', payload: { sport, name } }));
    const [home, away, kac, caps] = [
      await competitor('Admira'),
      await competitor('Austria'),
      await competitor('KAC', 'ice_hockey'),
      await competitor('Capitals', 'ice_hockey'),
    ];
    const create = (body: object, headers: Record<string, string> = {}) =>
      send({
        method: 'POST',
        url: '/v1/events',
        headers,
        payload: { sport: 'football', homeCompetitorId: home, awayCompetitorId: away, ...body },
      });

    const created = await create(
      {
        startsAt: '2025-07-18T18:30:00+02:00',
        externalRefs: [{ provider: 'demo-feed', externalId: 'm-1' }],
        metadata: { round: 1 },
      },
      { 'idempotency-key': 'contract-1' },
    );
    expect(created.statusCode).toBe(201);
    const id = idOf(created);
    await create({ startsAt: '2025-07-18T18:30:00+02:00' }); // 409 duplicate fixture
    await create({ startsAt: 'tomorrow' }); // 400
    await create({ startsAt: '2025-07-19T18:30:00Z', awayCompetitorId: home }); // 422
    await send({
      method: 'POST',
      url: '/v1/events',
      ...json({}),
      headers: { 'content-type': 'text/plain' },
      payload: 'x',
    }); // default (415)

    await send({ method: 'GET', url: `/v1/events/${id}` });
    await send({ method: 'GET', url: `/v1/events/${id}`, headers: { 'if-none-match': '"1"' } }); // 304
    await send({ method: 'GET', url: '/v1/events/nope' }); // 400
    await send({ method: 'GET', url: '/v1/events/0198f7b2-9999-7000-8000-00000000beef' }); // 404
    await send({ method: 'GET', url: '/v1/events?limit=1&status=scheduled,live' });
    await send({ method: 'GET', url: '/v1/events?cursor=garbage' }); // 400
    await send({ method: 'GET', url: '/v1/events/by-external-ref/demo-feed/m-1' });
    await send({ method: 'GET', url: '/v1/events/by-external-ref/Not%20Valid/m-1' }); // 400
    await send({ method: 'GET', url: '/v1/events/by-external-ref/demo-feed/missing' }); // 404

    const transition = (eventId: string, ifMatch: string | undefined, payload: object) =>
      send({
        method: 'POST',
        url: `/v1/events/${eventId}/transitions`,
        headers: ifMatch === undefined ? {} : { 'if-match': ifMatch },
        payload,
      });
    await transition(id, undefined, { action: 'start' }); // 428
    await transition(id, '"1"', { action: 'fly' }); // 400
    await transition('0198f7b2-9999-7000-8000-00000000f00d', '"1"', { action: 'start' }); // 404
    await transition(id, '"1"', { action: 'finish', result: { home: 1, away: 0 } }); // 409
    await transition(id, '"1"', { action: 'postpone', reason: 'Storm' }); // 200 postponed
    await transition(id, '"1"', { action: 'cancel', reason: 'Stale' }); // 412
    await transition(id, '"2"', { action: 'reschedule', startsAt: '2025-07-25T18:30:00+02:00' }); // 200
    await transition(id, '"3"', { action: 'start' });
    await transition(id, '"4"', { action: 'finish', result: { home: 2, away: 2 } }); // 200 finished (draw ok)

    // Every other state shape must validate too: cancelled, abandoned, and a 422 (hockey draw).
    const hockey = idOf(
      await send({
        method: 'POST',
        url: '/v1/events',
        payload: {
          sport: 'ice_hockey',
          homeCompetitorId: kac,
          awayCompetitorId: caps,
          startsAt: '2025-10-23T09:45:00+02:00',
        },
      }),
    );
    await transition(hockey, '"1"', { action: 'start' });
    await transition(hockey, '"2"', { action: 'finish', result: { home: 1, away: 1 } }); // 422
    await transition(hockey, '"2"', { action: 'abandon', reason: 'Power cut' });
    const other = idOf(await create({ startsAt: '2025-08-01T18:00:00Z' }));
    await transition(other, '"1"', { action: 'cancel', reason: 'Venue unavailable' });
    await send({ method: 'GET', url: '/v1/events?limit=100' });
  });

  it('produces no response that contradicts the document', () => {
    expect(violations).toEqual([]);
  });

  it('exercises every documented response at least once', () => {
    const missing = contract
      .documentedResponses()
      .filter((response) => !contract.covered.has(response));
    expect(missing).toEqual([]);
  });
});
