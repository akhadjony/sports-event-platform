/**
 * Competitor repository, unit of work, idempotency store and outbox writer.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseCompetitorName } from '../../src/domain/competitor/competitor-name.js';
import { registerCompetitor } from '../../src/domain/competitor/competitor.js';
import { err, ok, unwrap, unwrapErr } from '../../src/domain/shared/result.js';
import { KyselyCompetitorRepository } from '../../src/infrastructure/persistence/competitor-repository.js';
import { KyselyIdempotencyStore } from '../../src/infrastructure/persistence/idempotency-store.js';
import { KyselyOutboxWriter } from '../../src/infrastructure/persistence/outbox-writer.js';
import { KyselyUnitOfWork } from '../../src/infrastructure/persistence/unit-of-work.js';
import { aCompetitorId, anEventId, aScheduledEvent, at, T0 } from '../support/domain-builders.js';
import { persistCompetitor } from '../support/persistence-fixtures.js';
import { createTestDatabase, type TestDatabase } from '../support/postgres.js';

let testDb: TestDatabase;

beforeAll(async () => {
  testDb = await createTestDatabase();
});
afterAll(async () => {
  await testDb.destroy();
});

describe('KyselyCompetitorRepository', () => {
  it('loads several competitors in one call', async () => {
    const repository = new KyselyCompetitorRepository(testDb.db);
    const a = await persistCompetitor(testDb.db);
    const b = await persistCompetitor(testDb.db);
    const found = await repository.findByIds([a.id, b.id, aCompetitorId()]);
    expect(found).toHaveLength(2);
    expect(found).toEqual(expect.arrayContaining([a, b]));
    expect(await repository.findById(a.id)).toEqual(a);
  });

  it('reports a duplicate name within a sport, ignoring case', async () => {
    const repository = new KyselyCompetitorRepository(testDb.db);
    await persistCompetitor(testDb.db, 'football', 'Austria Wien');
    const duplicate = registerCompetitor({
      id: aCompetitorId(),
      sport: 'football',
      name: unwrap(parseCompetitorName('AUSTRIA WIEN')),
      now: T0,
    });
    expect(unwrapErr(await repository.insert(duplicate))).toEqual({ code: 'DUPLICATE_COMPETITOR' });
  });

  it('lists by sport then name, page by page', async () => {
    const db = (await createTestDatabase()).db;
    const repository = new KyselyCompetitorRepository(db);
    for (const name of ['Sturm', 'admira', 'Rapid']) await persistCompetitor(db, 'football', name);
    for (const name of ['KAC', 'Capitals']) await persistCompetitor(db, 'ice_hockey', name);

    const names: string[] = [];
    let page = await repository.list({ limit: 2 });
    names.push(...page.items.map((c) => `${c.sport}:${c.name}`));
    while (page.nextCursor) {
      page = await repository.list({ limit: 2, after: page.nextCursor });
      names.push(...page.items.map((c) => `${c.sport}:${c.name}`));
    }
    expect(names).toEqual([
      'football:admira',
      'football:Rapid',
      'football:Sturm',
      'ice_hockey:Capitals',
      'ice_hockey:KAC',
    ]);

    const hockey = await repository.list({ sport: 'ice_hockey', limit: 10 });
    expect(hockey.items.map((c) => c.name)).toEqual(['Capitals', 'KAC']);
    expect(hockey.nextCursor).toBeUndefined();
  });
});

describe('KyselyUnitOfWork', () => {
  const unitOfWork = () => new KyselyUnitOfWork(testDb.db);

  it('commits when the work succeeds', async () => {
    const competitor = registerCompetitor({
      id: aCompetitorId(),
      sport: 'football',
      name: unwrap(parseCompetitorName('Committed FC')),
      now: T0,
    });
    await unitOfWork().run(async ({ competitors }) => competitors.insert(competitor));
    expect(await new KyselyCompetitorRepository(testDb.db).findById(competitor.id)).toEqual(
      competitor,
    );
  });

  it('rolls back when the work returns an error result', async () => {
    const competitor = registerCompetitor({
      id: aCompetitorId(),
      sport: 'football',
      name: unwrap(parseCompetitorName('Rolled Back FC')),
      now: T0,
    });
    const outcome = await unitOfWork().run(async ({ competitors }) => {
      unwrap(await competitors.insert(competitor));
      return err({ code: 'BUSINESS_RULE_FAILED' });
    });
    expect(outcome).toEqual(err({ code: 'BUSINESS_RULE_FAILED' }));
    expect(await new KyselyCompetitorRepository(testDb.db).findById(competitor.id)).toBeUndefined();
  });

  it('rolls back and rethrows when the work throws', async () => {
    const competitor = registerCompetitor({
      id: aCompetitorId(),
      sport: 'football',
      name: unwrap(parseCompetitorName('Crashed FC')),
      now: T0,
    });
    await expect(
      unitOfWork().run(async ({ competitors }) => {
        unwrap(await competitors.insert(competitor));
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await new KyselyCompetitorRepository(testDb.db).findById(competitor.id)).toBeUndefined();
  });
});

describe('KyselyIdempotencyStore', () => {
  it('saves a key once and finds it again', async () => {
    const store = new KyselyIdempotencyStore(testDb.db);
    const record = {
      scope: 'POST /v1/events',
      key: 'key-1',
      requestHash: 'hash-1',
      resourceId: anEventId(),
      createdAt: T0,
    };
    expect(await store.save(record)).toEqual(ok(undefined));
    expect(await store.find(record.scope, record.key)).toEqual(record);
    expect(await store.find(record.scope, 'other')).toBeUndefined();
    expect(unwrapErr(await store.save({ ...record, requestHash: 'hash-2' }))).toEqual({
      code: 'IDEMPOTENCY_KEY_TAKEN',
    });
  });
});

describe('KyselyOutboxWriter', () => {
  it('stores a domain event with an ISO-8601, versioned payload', async () => {
    const event = aScheduledEvent();
    const occurredAt = at('2025-07-01T10:00:00Z');
    await new KyselyOutboxWriter(testDb.db).append({
      type: 'sport_event.rescheduled',
      eventId: event.id,
      aggregateVersion: event.version,
      occurredAt,
      payload: {
        previousStartsAt: event.startsAt,
        startsAt: at('2025-08-01T16:30:00Z'),
        previousStatus: 'scheduled',
      },
    });
    const row = await testDb.db
      .selectFrom('outbox_messages')
      .selectAll()
      .where('aggregate_id', '=', event.id)
      .executeTakeFirstOrThrow();
    expect(row).toMatchObject({
      aggregate_type: 'sport_event',
      aggregate_version: 1,
      type: 'sport_event.rescheduled',
      occurred_at: new Date('2025-07-01T10:00:00Z'),
      available_at: new Date('2025-07-01T10:00:00Z'),
      published_at: null,
      attempts: 0,
      payload: {
        schemaVersion: 1,
        previousStartsAt: '2025-07-18T16:30:00.000Z',
        startsAt: '2025-08-01T16:30:00.000Z',
        previousStatus: 'scheduled',
      },
    });
  });
});
