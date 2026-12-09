import { fc } from '@fast-check/vitest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Competitor } from '../../src/domain/competitor/competitor.js';
import {
  parseExternalId,
  parseExternalRefs,
  parseProviderKey,
} from '../../src/domain/event/external-ref.js';
import type { SportEvent } from '../../src/domain/event/sport-event.js';
import { Instant } from '../../src/domain/shared/instant.js';
import { unwrap } from '../../src/domain/shared/result.js';
import type {
  EventListQuery,
  EventView,
  SortOrder,
} from '../../src/application/ports/event-read-model.js';
import { KyselyEventReadModel } from '../../src/infrastructure/persistence/event-read-model.js';
import { anEventId } from '../support/domain-builders.js';
import {
  persistCompetitor,
  persistEventIn,
  persistScheduledEvent,
} from '../support/persistence-fixtures.js';
import { createTestDatabase, type TestDatabase } from '../support/postgres.js';

let testDb: TestDatabase;
let readModel: KyselyEventReadModel;
const at = (iso: string) => unwrap(Instant.fromIso(iso));

beforeAll(async () => {
  testDb = await createTestDatabase();
  readModel = new KyselyEventReadModel(testDb.db);
});
afterAll(async () => {
  await testDb.destroy();
});

describe('KyselyEventReadModel', () => {
  describe('single event', () => {
    it('joins competitor names and external references', async () => {
      const home = await persistCompetitor(testDb.db, 'football', 'Salzburg');
      const away = await persistCompetitor(testDb.db, 'football', 'Sturm');
      const externalRefs = unwrap(
        parseExternalRefs([{ provider: 'demo-feed', externalId: 'm-1' }]),
      );
      const event = await persistScheduledEvent(testDb.db, { home, away, externalRefs });

      expect(await readModel.getById(event.id)).toEqual({
        event,
        home: { id: home.id, name: 'Salzburg' },
        away: { id: away.id, name: 'Sturm' },
      });
    });

    it('finds an event by an upstream provider id', async () => {
      const externalRefs = unwrap(parseExternalRefs([{ provider: 'odds', externalId: 'X-9' }]));
      const event = await persistScheduledEvent(testDb.db, { externalRefs });
      const found = await readModel.getByExternalRef(
        unwrap(parseProviderKey('odds')),
        unwrap(parseExternalId('X-9')),
      );
      expect(found?.event.id).toBe(event.id);
    });

    it('returns undefined for unknown ids', async () => {
      expect(await readModel.getById(anEventId())).toBeUndefined();
      expect(
        await readModel.getByExternalRef(
          unwrap(parseProviderKey('odds')),
          unwrap(parseExternalId('missing')),
        ),
      ).toBeUndefined();
    });
  });

  describe('collections', () => {
    let isolatedDb: TestDatabase;
    let model: KyselyEventReadModel;
    let salzburg: Competitor;
    let fixtures: Record<
      'homeGame' | 'awayGame' | 'otherGame' | 'hockey' | 'liveHockey',
      SportEvent
    >;

    beforeAll(async () => {
      isolatedDb = await createTestDatabase();
      model = new KyselyEventReadModel(isolatedDb.db);
      const db = isolatedDb.db;
      salzburg = await persistCompetitor(db, 'football', 'Salzburg');
      const sturm = await persistCompetitor(db, 'football', 'Sturm');
      const rapid = await persistCompetitor(db, 'football', 'Rapid');
      const kac = await persistCompetitor(db, 'ice_hockey', 'KAC');
      const capitals = await persistCompetitor(db, 'ice_hockey', 'Capitals');
      fixtures = {
        homeGame: await persistScheduledEvent(db, {
          home: salzburg,
          away: sturm,
          startsAt: at('2025-07-18T16:30:00Z'),
        }),
        awayGame: await persistScheduledEvent(db, {
          home: rapid,
          away: salzburg,
          startsAt: at('2025-07-25T16:30:00Z'),
        }),
        otherGame: await persistScheduledEvent(db, {
          home: sturm,
          away: rapid,
          startsAt: at('2025-07-20T16:30:00Z'),
        }),
        hockey: await persistScheduledEvent(db, {
          home: kac,
          away: capitals,
          sport: 'ice_hockey',
          startsAt: at('2025-10-23T07:45:00Z'),
        }),
        liveHockey: await persistEventIn(db, 'live', {
          home: capitals,
          away: kac,
          sport: 'ice_hockey',
          startsAt: at('2025-10-24T07:45:00Z'),
        }),
      };
    });
    afterAll(async () => {
      await isolatedDb.destroy();
    });

    const ids = async (query: Partial<EventListQuery>) =>
      (await model.list({ order: 'asc', limit: 100, ...query })).items.map((view) => view.event.id);

    it('orders by start time', async () => {
      expect(await ids({})).toEqual([
        fixtures.homeGame.id,
        fixtures.otherGame.id,
        fixtures.awayGame.id,
        fixtures.hockey.id,
        fixtures.liveHockey.id,
      ]);
      expect((await ids({ order: 'desc' }))[0]).toBe(fixtures.liveHockey.id);
    });

    it('filters by sport', async () => {
      expect(await ids({ sport: 'ice_hockey' })).toEqual([
        fixtures.hockey.id,
        fixtures.liveHockey.id,
      ]);
    });

    it('filters by status', async () => {
      expect(await ids({ statuses: ['live'] })).toEqual([fixtures.liveHockey.id]);
      expect(await ids({ statuses: ['live', 'scheduled'], sport: 'ice_hockey' })).toHaveLength(2);
    });

    it("lists a competitor's home and away fixtures", async () => {
      expect(await ids({ competitorId: salzburg.id })).toEqual([
        fixtures.homeGame.id,
        fixtures.awayGame.id,
      ]);
    });

    it('filters by a half-open time window [from, to)', async () => {
      expect(
        await ids({ from: at('2025-07-18T16:30:00Z'), to: at('2025-07-25T16:30:00Z') }),
      ).toEqual([fixtures.homeGame.id, fixtures.otherGame.id]);
    });
  });

  describe('keyset pagination', () => {
    it('visits every matching event exactly once, in order, for any page size', async () => {
      const db = (await createTestDatabase()).db;
      const model = new KyselyEventReadModel(db);
      const [home, away] = [await persistCompetitor(db), await persistCompetitor(db)];
      // Several events share a start time to exercise the id tie-breaker.
      const base = Date.UTC(2026, 0, 1);
      const events: SportEvent[] = [];
      for (let i = 0; i < 37; i++) {
        const startsAt = unwrap(Instant.fromEpochMs(base + Math.floor(i / 3) * 86_400_000));
        // Alternate sides so (home, away, starts_at) stays unique.
        const pair = i % 2 === 0 ? { home, away } : { home: away, away: home };
        events.push(
          await persistScheduledEvent(db, {
            ...pair,
            startsAt: unwrap(Instant.fromEpochMs(startsAt + (i % 3))),
          }),
        );
      }

      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 1, max: 15 }),
          fc.constantFrom<SortOrder>('asc', 'desc'),
          async (limit, order) => {
            const seen: EventView[] = [];
            let after: EventListQuery['after'];
            for (let pages = 0; pages < 100; pages++) {
              const page = await model.list({ order, limit, ...(after ? { after } : {}) });
              expect(page.items.length).toBeLessThanOrEqual(limit);
              seen.push(...page.items);
              if (page.nextCursor === undefined) break;
              after = page.nextCursor;
            }
            const expected = [...events]
              .sort((a, b) => a.startsAt - b.startsAt || (a.id < b.id ? -1 : 1))
              .map((event) => event.id);
            if (order === 'desc') expected.reverse();
            expect(seen.map((view) => view.event.id)).toEqual(expected);
          },
        ),
        { numRuns: 25 },
      );
    });
  });
});
