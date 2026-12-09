import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Competitor } from '../../src/domain/competitor/competitor.js';
import { persistCompetitor } from '../support/persistence-fixtures.js';
import { call, createTestApp } from '../support/http.js';
import { createTestDatabase, type TestDatabase } from '../support/postgres.js';
import { TestClock } from '../support/test-clock.js';

interface EventBody {
  readonly id: string;
  readonly status: string;
  readonly sport: string;
  readonly startsAt: string;
  readonly version: number;
  readonly home: { readonly id: string; readonly name: string };
  readonly away: { readonly id: string; readonly name: string };
  readonly externalRefs: readonly { readonly provider: string; readonly externalId: string }[];
  readonly metadata: Record<string, unknown>;
  readonly [field: string]: unknown;
}

interface ProblemBody {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly detail: string;
  readonly instance: string;
  readonly code: string;
  readonly requestId: string;
  readonly errors?: readonly { readonly path: string; readonly message: string }[];
  readonly currentVersion?: number;
}

interface PageBody<T> {
  readonly data: readonly T[];
  readonly page: { readonly limit: number; readonly nextCursor: string | null };
}

let testDb: TestDatabase;
let app: FastifyInstance;
const clock = new TestClock('2025-07-01T10:00:00Z');
let salzburg: Competitor;
let sturm: Competitor;
let rapid: Competitor;
let kac: Competitor;
let capitals: Competitor;

let kickOffDay = 0;
/** A unique kick-off per call, so fixtures never collide on (home, away, startsAt). */
const nextKickOff = () => {
  kickOffDay += 1;
  return new Date(Date.UTC(2026, 0, kickOffDay, 18, 30)).toISOString();
};

const createEvent = async (
  body: Record<string, unknown> = {},
  headers: Record<string, string> = {},
) =>
  call<EventBody>(app, {
    method: 'POST',
    url: '/v1/events',
    headers,
    payload: {
      sport: 'football',
      homeCompetitorId: salzburg.id,
      awayCompetitorId: sturm.id,
      startsAt: nextKickOff(),
      ...body,
    },
  });

const transition = (id: string, ifMatch: string | undefined, payload: Record<string, unknown>) =>
  call<EventBody>(app, {
    method: 'POST',
    url: `/v1/events/${id}/transitions`,
    headers: ifMatch === undefined ? {} : { 'if-match': ifMatch },
    payload,
  });

const problem = (body: unknown) => body as ProblemBody;

beforeAll(async () => {
  testDb = await createTestDatabase();
  app = await createTestApp(testDb.db, { clock });
  salzburg = await persistCompetitor(testDb.db, 'football', 'Salzburg');
  sturm = await persistCompetitor(testDb.db, 'football', 'Sturm');
  rapid = await persistCompetitor(testDb.db, 'football', 'Rapid');
  kac = await persistCompetitor(testDb.db, 'ice_hockey', 'KAC');
  capitals = await persistCompetitor(testDb.db, 'ice_hockey', 'Capitals');
});
afterAll(async () => {
  await app.close();
  await testDb.destroy();
});

describe('POST /v1/events', () => {
  it('creates the example event from the brief', async () => {
    const response = await createEvent({
      startsAt: '2025-07-18T18:30:00+02:00',
      externalRefs: [{ provider: 'demo-feed', externalId: 'm-1001' }],
      metadata: { round: 1, venue: 'Red Bull Arena' },
    });

    expect(response.status).toBe(201);
    expect(response.headers.location).toBe(`/v1/events/${response.body.id}`);
    expect(response.headers.etag).toBe('"1"');
    expect(response.body).toEqual({
      id: expect.any(String) as string,
      sport: 'football',
      status: 'scheduled',
      startsAt: '2025-07-18T16:30:00.000Z',
      home: { id: salzburg.id, name: 'Salzburg' },
      away: { id: sturm.id, name: 'Sturm' },
      externalRefs: [{ provider: 'demo-feed', externalId: 'm-1001' }],
      metadata: { round: 1, venue: 'Red Bull Arena' },
      version: 1,
      createdAt: '2025-07-01T10:00:00.000Z',
      updatedAt: '2025-07-01T10:00:00.000Z',
    });
  });

  it('returns every validation problem at once as problem+json', async () => {
    const response = await createEvent({ sport: 'cricket', startsAt: '2025-07-18T18:30:00' });
    expect(response.status).toBe(400);
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
    const body = problem(response.body);
    expect(body).toMatchObject({ status: 400, code: 'VALIDATION_FAILED', instance: '/v1/events' });
    expect(body.errors?.map((issue) => issue.path).sort()).toEqual(['sport', 'startsAt']);
    expect(body.errors?.find((issue) => issue.path === 'startsAt')?.message).toMatch(/offset/);
  });

  it('rejects a body of the wrong shape with field paths', async () => {
    const response = await createEvent({ homeCompetitorId: 42, externalRefs: [{ provider: 'x' }] });
    expect(response.status).toBe(400);
    expect(
      problem(response.body)
        .errors?.map((issue) => issue.path)
        .sort(),
    ).toEqual(['externalRefs[0].externalId', 'homeCompetitorId']);
  });

  it('maps business-rule violations to 422', async () => {
    const sameTeam = await createEvent({ awayCompetitorId: salzburg.id });
    expect(sameTeam.status).toBe(422);
    expect(problem(sameTeam.body).code).toBe('SAME_COMPETITOR');

    const wrongSport = await createEvent({ awayCompetitorId: kac.id });
    expect(problem(wrongSport.body)).toMatchObject({
      status: 422,
      code: 'COMPETITOR_SPORT_MISMATCH',
      detail: `Competitor ${kac.id} plays Ice Hockey, not Football.`,
    });

    const unknown = await createEvent({ awayCompetitorId: '0198f7b2-9999-7000-8000-000000000001' });
    expect(problem(unknown.body)).toMatchObject({ status: 422, code: 'UNKNOWN_COMPETITOR' });
  });

  it('answers 409 for a duplicate fixture or a taken external id', async () => {
    const startsAt = nextKickOff();
    expect((await createEvent({ startsAt })).status).toBe(201);
    expect(problem((await createEvent({ startsAt })).body)).toMatchObject({
      status: 409,
      code: 'DUPLICATE_EVENT',
    });

    const externalRefs = [{ provider: 'feed', externalId: 'dup-1' }];
    expect((await createEvent({ externalRefs })).status).toBe(201);
    expect(problem((await createEvent({ externalRefs })).body).code).toBe('EXTERNAL_REF_TAKEN');
  });

  it('replays an idempotent retry and flags it', async () => {
    const body = { startsAt: nextKickOff() };
    const first = await createEvent(body, { 'idempotency-key': 'api-retry-1' });
    const retry = await createEvent(body, { 'idempotency-key': 'api-retry-1' });
    expect(retry.status).toBe(201);
    expect(retry.body.id).toBe(first.body.id);
    expect(retry.headers['idempotent-replayed']).toBe('true');
    expect(first.headers['idempotent-replayed']).toBeUndefined();

    const reused = await createEvent(
      { startsAt: nextKickOff() },
      { 'idempotency-key': 'api-retry-1' },
    );
    expect(problem(reused.body)).toMatchObject({ status: 422, code: 'IDEMPOTENCY_KEY_REUSED' });
  });

  it('rejects malformed JSON, other media types and oversized bodies', async () => {
    const malformed = await call(app, {
      method: 'POST',
      url: '/v1/events',
      headers: { 'content-type': 'application/json' },
      payload: '{"sport": ',
    });
    expect(problem(malformed.body)).toMatchObject({ status: 400, code: 'MALFORMED_JSON' });

    const text = await call(app, {
      method: 'POST',
      url: '/v1/events',
      headers: { 'content-type': 'text/plain' },
      payload: 'hello',
    });
    expect(problem(text.body)).toMatchObject({ status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' });

    const huge = await createEvent({ metadata: { blob: 'x'.repeat(70 * 1024) } });
    expect(problem(huge.body)).toMatchObject({ status: 413, code: 'PAYLOAD_TOO_LARGE' });
  });
});

describe('GET /v1/events/{id}', () => {
  it('returns the event with an ETag and honours If-None-Match', async () => {
    const created = await createEvent();
    const response = await call<EventBody>(app, {
      method: 'GET',
      url: `/v1/events/${created.body.id}`,
    });
    expect(response.status).toBe(200);
    expect(response.body).toEqual(created.body);
    expect(response.headers.etag).toBe('"1"');
    expect(response.headers['cache-control']).toBe('no-cache');

    const notModified = await call(app, {
      method: 'GET',
      url: `/v1/events/${created.body.id}`,
      headers: { 'if-none-match': '"1"' },
    });
    expect(notModified.status).toBe(304);
    expect(notModified.body).toBeUndefined();
  });

  it('answers 404 problem for an unknown id and 400 for a malformed one', async () => {
    const missing = await call(app, {
      method: 'GET',
      url: '/v1/events/0198f7b2-9999-7000-8000-000000000002',
    });
    expect(problem(missing.body)).toMatchObject({ status: 404, code: 'EVENT_NOT_FOUND' });
    const malformed = await call(app, { method: 'GET', url: '/v1/events/not-a-uuid' });
    expect(problem(malformed.body)).toMatchObject({ status: 400, code: 'VALIDATION_FAILED' });
  });

  it('finds an event by an upstream provider id', async () => {
    const created = await createEvent({
      externalRefs: [{ provider: 'opta', externalId: 'g/123' }],
    });
    const response = await call<EventBody>(app, {
      method: 'GET',
      url: '/v1/events/by-external-ref/opta/g%2F123',
    });
    expect(response.status).toBe(200);
    expect(response.body.id).toBe(created.body.id);
  });
});

describe('POST /v1/events/{id}/transitions', () => {
  it('moves an event through its lifecycle with optimistic concurrency', async () => {
    const { body: event } = await createEvent();
    const started = await transition(event.id, '"1"', { action: 'start' });
    expect(started.status).toBe(200);
    expect(started.headers.etag).toBe('"2"');
    expect(started.body).toMatchObject({
      status: 'live',
      version: 2,
      startedAt: expect.any(String) as string,
    });

    const finished = await transition(event.id, '"2"', {
      action: 'finish',
      result: { home: 2, away: 0 },
    });
    expect(finished.body).toMatchObject({
      status: 'finished',
      result: { home: 2, away: 0 },
      version: 3,
    });
  });

  it('requires If-Match (428) and rejects a stale one (412) with the current version', async () => {
    const { body: event } = await createEvent();
    const missing = await transition(event.id, undefined, { action: 'start' });
    expect(problem(missing.body)).toMatchObject({ status: 428, code: 'PRECONDITION_REQUIRED' });

    await transition(event.id, '"1"', { action: 'postpone', reason: 'Waterlogged pitch' });
    const stale = await transition(event.id, '"1"', { action: 'cancel', reason: 'Too late' });
    expect(problem(stale.body)).toMatchObject({
      status: 412,
      code: 'VERSION_MISMATCH',
      currentVersion: 2,
    });
    expect(stale.headers.etag).toBe('"2"');

    const malformed = await transition(event.id, 'W/"2"', { action: 'start' });
    expect(problem(malformed.body)).toMatchObject({ status: 400, code: 'VALIDATION_FAILED' });
  });

  it('maps lifecycle and sport-rule violations', async () => {
    const { body: event } = await createEvent();
    const illegal = await transition(event.id, '"1"', {
      action: 'finish',
      result: { home: 1, away: 0 },
    });
    expect(problem(illegal.body)).toMatchObject({ status: 409, code: 'INVALID_TRANSITION' });

    const { body: game } = await createEvent({
      sport: 'ice_hockey',
      homeCompetitorId: kac.id,
      awayCompetitorId: capitals.id,
    });
    await transition(game.id, '"1"', { action: 'start' });
    const draw = await transition(game.id, '"2"', {
      action: 'finish',
      result: { home: 2, away: 2 },
    });
    expect(problem(draw.body)).toMatchObject({
      status: 422,
      code: 'DRAW_NOT_ALLOWED',
      detail: 'Ice Hockey matches cannot end in a draw.',
    });
  });

  it('rejects an unknown action', async () => {
    const { body: event } = await createEvent();
    const response = await transition(event.id, '"1"', { action: 'pause' });
    expect(problem(response.body)).toMatchObject({ status: 400, code: 'VALIDATION_FAILED' });
  });
});

describe('GET /v1/events', () => {
  let isolated: TestDatabase;
  let listApp: FastifyInstance;

  beforeAll(async () => {
    isolated = await createTestDatabase();
    listApp = await createTestApp(isolated.db, { clock });
    const [a, b] = [
      await persistCompetitor(isolated.db, 'football', 'A'),
      await persistCompetitor(isolated.db, 'football', 'B'),
    ];
    for (let day = 1; day <= 7; day++) {
      const response = await call(listApp, {
        method: 'POST',
        url: '/v1/events',
        payload: {
          sport: 'football',
          homeCompetitorId: a.id,
          awayCompetitorId: b.id,
          startsAt: `2026-03-0${day}T19:00:00Z`,
        },
      });
      expect(response.status).toBe(201);
    }
  });
  afterAll(async () => {
    await listApp.close();
    await isolated.destroy();
  });

  it('pages through a collection by following the Link header', async () => {
    const seen: string[] = [];
    let url: string | undefined = '/v1/events?limit=3&order=desc';
    while (url !== undefined) {
      const response: Awaited<ReturnType<typeof call<PageBody<EventBody>>>> = await call<
        PageBody<EventBody>
      >(listApp, { method: 'GET', url });
      expect(response.status).toBe(200);
      expect(response.body.page.limit).toBe(3);
      seen.push(...response.body.data.map((event) => event.startsAt.slice(0, 10)));
      const link = response.headers.link;
      url = typeof link === 'string' ? /^<([^>]+)>; rel="next"$/.exec(link)?.[1] : undefined;
      if (url === undefined) expect(response.body.page.nextCursor).toBeNull();
    }
    expect(seen).toEqual([
      '2026-03-07',
      '2026-03-06',
      '2026-03-05',
      '2026-03-04',
      '2026-03-03',
      '2026-03-02',
      '2026-03-01',
    ]);
  });

  it('filters by status, sport and time window', async () => {
    const response = await call<PageBody<EventBody>>(listApp, {
      method: 'GET',
      url: '/v1/events?status=scheduled,live&sport=football&from=2026-03-02T00:00:00Z&to=2026-03-04T00:00:00Z',
    });
    expect(response.body.data.map((event) => event.startsAt)).toEqual([
      '2026-03-02T19:00:00.000Z',
      '2026-03-03T19:00:00.000Z',
    ]);
  });

  it('refuses a cursor reused with different filters or tampered with', async () => {
    const first = await call<PageBody<EventBody>>(listApp, {
      method: 'GET',
      url: '/v1/events?limit=2',
    });
    const cursor = first.body.page.nextCursor ?? '';
    const otherFilters = await call(listApp, {
      method: 'GET',
      url: `/v1/events?limit=2&order=desc&cursor=${cursor}`,
    });
    expect(problem(otherFilters.body)).toMatchObject({ status: 400, code: 'INVALID_CURSOR' });
    const garbage = await call(listApp, { method: 'GET', url: '/v1/events?cursor=bm9wZQ' });
    expect(problem(garbage.body)).toMatchObject({ status: 400, code: 'INVALID_CURSOR' });
  });

  it('validates query parameters', async () => {
    const response = await call(listApp, {
      method: 'GET',
      url: '/v1/events?limit=1000&status=paused&order=sideways',
    });
    expect(
      problem(response.body)
        .errors?.map((issue) => issue.path)
        .sort(),
    ).toEqual(['limit', 'order', 'status[0]']);
  });
});

describe('cross-cutting HTTP behaviour', () => {
  it('answers unknown routes with a problem document', async () => {
    const response = await call(app, { method: 'GET', url: '/v1/nope' });
    expect(problem(response.body)).toMatchObject({ status: 404, code: 'ROUTE_NOT_FOUND' });
  });

  it('propagates a sane caller-supplied request id and generates one otherwise', async () => {
    const echoed = await call(app, {
      method: 'GET',
      url: '/v1/nope',
      headers: { 'x-request-id': 'trace-abc-123' },
    });
    expect(echoed.headers['x-request-id']).toBe('trace-abc-123');
    expect(problem(echoed.body).requestId).toBe('trace-abc-123');

    const generated = await call(app, {
      method: 'GET',
      url: '/v1/nope',
      headers: { 'x-request-id': 'bad id with spaces' },
    });
    expect(generated.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('serves the OpenAPI document and the sports reference data', async () => {
    const spec = await call<{ openapi: string; paths: Record<string, unknown> }>(app, {
      method: 'GET',
      url: '/docs/json',
    });
    expect(spec.body.openapi).toMatch(/^3\./);
    expect(Object.keys(spec.body.paths)).toEqual(
      expect.arrayContaining(['/v1/events', '/v1/events/{id}', '/v1/events/{id}/transitions']),
    );

    const sports = await call<{ data: unknown[] }>(app, { method: 'GET', url: '/v1/sports' });
    expect(sports.headers['cache-control']).toBe('public, max-age=3600');
    expect(sports.body.data).toHaveLength(2);
  });

  it('reports liveness and readiness', async () => {
    expect((await call(app, { method: 'GET', url: '/health/live' })).status).toBe(200);
    expect((await call(app, { method: 'GET', url: '/health/ready' })).body).toEqual({
      status: 'ready',
    });
  });
});

describe('competitors', () => {
  it('creates, fetches and lists competitors', async () => {
    const created = await call<{ id: string; name: string; sport: string }>(app, {
      method: 'POST',
      url: '/v1/competitors',
      payload: { sport: 'football', name: '  LASK  ' },
    });
    expect(created.status).toBe(201);
    expect(created.headers.location).toBe(`/v1/competitors/${created.body.id}`);
    expect(created.body).toMatchObject({ sport: 'football', name: 'LASK' });

    const fetched = await call(app, { method: 'GET', url: `/v1/competitors/${created.body.id}` });
    expect(fetched.body).toEqual(created.body);

    const duplicate = await call(app, {
      method: 'POST',
      url: '/v1/competitors',
      payload: { sport: 'football', name: 'lask' },
    });
    expect(problem(duplicate.body)).toMatchObject({ status: 409, code: 'DUPLICATE_COMPETITOR' });

    const page = await call<PageBody<{ name: string }>>(app, {
      method: 'GET',
      url: '/v1/competitors?sport=football&limit=2',
    });
    expect(page.body.data.map((competitor) => competitor.name)).toEqual(['LASK', rapid.name]);
    expect(page.body.page.nextCursor).toEqual(expect.any(String));

    const missing = await call(app, {
      method: 'GET',
      url: '/v1/competitors/0198f7b2-9999-7000-8000-000000000003',
    });
    expect(problem(missing.body)).toMatchObject({ status: 404, code: 'COMPETITOR_NOT_FOUND' });
  });
});
