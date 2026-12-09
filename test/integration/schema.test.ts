/**
 * The database defends its own invariants. These tests bypass the domain layer entirely and write
 * raw rows, proving that even a buggy code path or a manual script cannot persist a state the
 * domain model considers impossible.
 */
import { randomUUID } from 'node:crypto';
import { sql, type Insertable } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SPORT_KEYS } from '../../src/domain/sport/sport-registry.js';
import type { Events } from '../../src/infrastructure/db/db-types.js';
import { migrateToLatest, migrateToNone } from '../../src/infrastructure/db/migrator.js';
import { createTestDatabase, type TestDatabase } from '../support/postgres.js';

let testDb: TestDatabase;
const competitors = {
  salzburg: randomUUID(),
  sturm: randomUUID(),
  kac: randomUUID(),
};

beforeAll(async () => {
  testDb = await createTestDatabase();
  const createdAt = new Date('2025-07-01T10:00:00Z');
  await testDb.db
    .insertInto('competitors')
    .values([
      { id: competitors.salzburg, sport_key: 'football', name: 'Salzburg', created_at: createdAt },
      { id: competitors.sturm, sport_key: 'football', name: 'Sturm', created_at: createdAt },
      { id: competitors.kac, sport_key: 'ice_hockey', name: 'KAC', created_at: createdAt },
    ])
    .execute();
});

afterAll(async () => {
  await testDb.destroy();
});

/** Resolves with the name of the violated constraint, or fails if the statement succeeds. */
async function violatedConstraint(statement: Promise<unknown>): Promise<string> {
  try {
    await statement;
  } catch (error) {
    return (error as { constraint?: string }).constraint ?? `no constraint: ${String(error)}`;
  }
  throw new Error('Expected the statement to violate a constraint, but it succeeded');
}

const KICK_OFF = new Date('2025-07-18T16:30:00Z');
const LATER = new Date('2025-07-18T18:30:00Z');

function eventRow(overrides: Partial<Insertable<Events>> = {}): Insertable<Events> {
  return {
    id: randomUUID(),
    sport_key: 'football',
    home_competitor_id: competitors.salzburg,
    away_competitor_id: competitors.sturm,
    starts_at: new Date(KICK_OFF.getTime() + Math.floor(Math.random() * 1e9)),
    status: 'scheduled',
    version: 1,
    created_at: KICK_OFF,
    updated_at: KICK_OFF,
    ...overrides,
  };
}

const insertEvent = (overrides: Partial<Insertable<Events>> = {}) =>
  testDb.db.insertInto('events').values(eventRow(overrides)).execute();

describe('schema', () => {
  it('seeds exactly the sports in the code registry', async () => {
    const rows = await testDb.db.selectFrom('sports').select('key').orderBy('key').execute();
    expect(rows.map((row) => row.key)).toEqual([...SPORT_KEYS].sort());
  });

  it('creates the indexes the access patterns rely on', async () => {
    const { rows } = await sql<{ indexname: string }>`
      SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`.execute(testDb.db);
    expect(rows.map((row) => row.indexname)).toEqual(
      expect.arrayContaining([
        'events_starts_at_idx',
        'events_sport_starts_at_idx',
        'events_home_competitor_starts_at_idx',
        'events_away_competitor_starts_at_idx',
        'events_live_idx',
        'events_fixture_uq',
        'competitors_sport_name_uq',
        'event_external_refs_provider_external_id_uq',
        'outbox_messages_due_idx',
        'outbox_messages_published_at_idx',
        'idempotency_keys_created_at_idx',
      ]),
    );
  });

  describe('competitors', () => {
    const insertCompetitor = (sport: string, name: string) =>
      testDb.db
        .insertInto('competitors')
        .values({ id: randomUUID(), sport_key: sport, name, created_at: KICK_OFF })
        .execute();

    it('rejects untrimmed or empty names', async () => {
      expect(await violatedConstraint(insertCompetitor('football', ' Rapid'))).toBe(
        'competitors_name_ck',
      );
      expect(await violatedConstraint(insertCompetitor('football', ''))).toBe(
        'competitors_name_ck',
      );
    });

    it('treats names case-insensitively within a sport', async () => {
      expect(await violatedConstraint(insertCompetitor('football', 'SALZBURG'))).toBe(
        'competitors_sport_name_uq',
      );
    });

    it('allows the same name in a different sport', async () => {
      await expect(insertCompetitor('ice_hockey', 'Salzburg')).resolves.toBeDefined();
    });

    it('rejects unknown sports', async () => {
      expect(await violatedConstraint(insertCompetitor('curling', 'Stones'))).toBe(
        'competitors_sport_fk',
      );
    });
  });

  describe('events', () => {
    it('accepts a well-formed scheduled event', async () => {
      await expect(insertEvent()).resolves.toBeDefined();
    });

    it('rejects a competitor playing itself', async () => {
      const statement = insertEvent({ away_competitor_id: competitors.salzburg });
      expect(await violatedConstraint(statement)).toBe('events_distinct_competitors_ck');
    });

    it('rejects a competitor from another sport (composite foreign key)', async () => {
      const statement = insertEvent({ away_competitor_id: competitors.kac });
      expect(await violatedConstraint(statement)).toBe('events_away_competitor_fk');
    });

    it('rejects unknown statuses', async () => {
      expect(await violatedConstraint(insertEvent({ status: 'paused' }))).toBe('events_status_ck');
    });

    it.each<[string, Partial<Insertable<Events>>, string]>([
      ['scheduled with a start time', { started_at: KICK_OFF }, 'events_started_at_ck'],
      ['live without a start time', { status: 'live' }, 'events_started_at_ck'],
      [
        'finished without a score',
        { status: 'finished', started_at: KICK_OFF, finished_at: LATER },
        'events_finished_ck',
      ],
      ['scheduled with a score', { home_score: 1, away_score: 0 }, 'events_finished_ck'],
      [
        'finished before it started',
        {
          status: 'finished',
          started_at: LATER,
          finished_at: KICK_OFF,
          home_score: 1,
          away_score: 0,
        },
        'events_finished_after_started_ck',
      ],
      [
        'postponed without a reason',
        { status: 'postponed', postponed_at: KICK_OFF },
        'events_status_reason_ck',
      ],
      [
        'postponed without a timestamp',
        { status: 'postponed', status_reason: 'Snow' },
        'events_postponed_at_ck',
      ],
      [
        'cancelled with a start time',
        { status: 'cancelled', cancelled_at: KICK_OFF, status_reason: 'x', started_at: KICK_OFF },
        'events_started_at_ck',
      ],
      [
        'abandoned before it started',
        {
          status: 'abandoned',
          started_at: LATER,
          abandoned_at: KICK_OFF,
          status_reason: 'Fog',
        },
        'events_abandoned_after_started_ck',
      ],
      [
        'a negative score',
        {
          status: 'finished',
          started_at: KICK_OFF,
          finished_at: LATER,
          home_score: -1,
          away_score: 0,
        },
        'events_score_range_ck',
      ],
      [
        'metadata that is not an object',
        { metadata: JSON.stringify([1, 2]) },
        'events_metadata_ck',
      ],
      ['version zero', { version: 0 }, 'events_version_ck'],
    ])('rejects an event %s', async (_description, overrides, constraint) => {
      expect(await violatedConstraint(insertEvent(overrides))).toBe(constraint);
    });

    it('rejects scheduling the same fixture twice, unless the first was cancelled', async () => {
      const startsAt = new Date('2026-03-01T15:00:00Z');
      const first = eventRow({ starts_at: startsAt });
      await testDb.db.insertInto('events').values(first).execute();
      expect(await violatedConstraint(insertEvent({ starts_at: startsAt }))).toBe(
        'events_fixture_uq',
      );

      await testDb.db
        .updateTable('events')
        .set({ status: 'cancelled', cancelled_at: LATER, status_reason: 'Duplicate', version: 2 })
        .where('id', '=', first.id)
        .execute();
      await expect(insertEvent({ starts_at: startsAt })).resolves.toBeDefined();
    });
  });

  describe('external references', () => {
    it('maps one upstream id to at most one event', async () => {
      const [a, b] = [eventRow(), eventRow()];
      await testDb.db.insertInto('events').values([a, b]).execute();
      await testDb.db
        .insertInto('event_external_refs')
        .values({ event_id: a.id, provider: 'demo-feed', external_id: 'm-1' })
        .execute();
      const duplicate = testDb.db
        .insertInto('event_external_refs')
        .values({ event_id: b.id, provider: 'demo-feed', external_id: 'm-1' })
        .execute();
      expect(await violatedConstraint(duplicate)).toBe(
        'event_external_refs_provider_external_id_uq',
      );
    });
  });

  describe('migrations', () => {
    it('can be rolled back and re-applied', async () => {
      const scratch = await createTestDatabase();
      try {
        await migrateToNone(scratch.db);
        const { rows } = await sql<{ count: string }>`
          SELECT count(*) FROM information_schema.tables WHERE table_name = 'events'`.execute(
          scratch.db,
        );
        expect(rows[0]?.count).toBe('0');
        await migrateToLatest(scratch.db);
        await expect(scratch.db.selectFrom('events').select('id').execute()).resolves.toEqual([]);
      } finally {
        await scratch.destroy();
      }
    });
  });
});
