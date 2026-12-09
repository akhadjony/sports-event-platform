import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApplication } from '../../../src/application/application.js';
import type { SportEvent } from '../../../src/domain/event/sport-event.js';
import { unwrap, unwrapErr } from '../../../src/domain/shared/result.js';
import { applicationDependencies } from '../../../src/composition-root.js';
import { anEventId } from '../../support/domain-builders.js';
import { persistCompetitor, persistScheduledEvent } from '../../support/persistence-fixtures.js';
import { createTestDatabase, type TestDatabase } from '../../support/postgres.js';
import { TestClock } from '../../support/test-clock.js';

let testDb: TestDatabase;
const clock = new TestClock('2025-07-18T16:00:00Z');
const app = () => createApplication(applicationDependencies(testDb.db, { clock }));

beforeAll(async () => {
  testDb = await createTestDatabase();
});
afterAll(async () => {
  await testDb.destroy();
});

describe('transitionEvent', () => {
  it('walks an event through its lifecycle, one version at a time', async () => {
    const scheduled = await persistScheduledEvent(testDb.db);
    const started = unwrap(
      await app().transitionEvent({
        eventId: scheduled.id,
        expectedVersion: 1,
        command: { action: 'start' },
      }),
    );
    expect(started.event).toMatchObject({ status: 'live', version: 2 });

    clock.advance(105 * 60_000);
    const finished = unwrap(
      await app().transitionEvent({
        eventId: scheduled.id,
        expectedVersion: 2,
        command: { action: 'finish', result: { home: 2, away: 1 } },
      }),
    );
    expect(finished.event).toMatchObject({
      status: 'finished',
      version: 3,
      result: { home: 2, away: 1 },
    });

    const messages = await testDb.db
      .selectFrom('outbox_messages')
      .select(['type', 'aggregate_version'])
      .where('aggregate_id', '=', scheduled.id)
      .orderBy('aggregate_version')
      .execute();
    expect(messages).toEqual([
      { type: 'sport_event.started', aggregate_version: 2 },
      { type: 'sport_event.finished', aggregate_version: 3 },
    ]);
  });

  it('rejects a stale version and tells the caller the current one', async () => {
    const scheduled = await persistScheduledEvent(testDb.db);
    unwrap(
      await app().transitionEvent({
        eventId: scheduled.id,
        expectedVersion: 1,
        command: { action: 'start' },
      }),
    );
    expect(
      unwrapErr(
        await app().transitionEvent({
          eventId: scheduled.id,
          expectedVersion: 1,
          command: { action: 'cancel', reason: 'Too late' },
        }),
      ),
    ).toEqual({ code: 'VERSION_MISMATCH', expectedVersion: 1, currentVersion: 2 });
  });

  it('rejects a transition the lifecycle does not allow', async () => {
    const scheduled = await persistScheduledEvent(testDb.db);
    expect(
      unwrapErr(
        await app().transitionEvent({
          eventId: scheduled.id,
          expectedVersion: 1,
          command: { action: 'finish', result: { home: 1, away: 0 } },
        }),
      ),
    ).toEqual({ code: 'INVALID_TRANSITION', from: 'scheduled', command: 'finish' });
  });

  it('applies sport rules: no draws in ice hockey', async () => {
    const event = await persistScheduledEvent(testDb.db, { sport: 'ice_hockey' });
    unwrap(
      await app().transitionEvent({
        eventId: event.id,
        expectedVersion: 1,
        command: { action: 'start' },
      }),
    );
    expect(
      unwrapErr(
        await app().transitionEvent({
          eventId: event.id,
          expectedVersion: 2,
          command: { action: 'finish', result: { home: 3, away: 3 } },
        }),
      ),
    ).toEqual({ code: 'DRAW_NOT_ALLOWED', sport: 'ice_hockey' });
  });

  it('validates command payloads with field paths', async () => {
    const error = unwrapErr(
      await app().transitionEvent({
        eventId: anEventId(),
        expectedVersion: 1,
        command: { action: 'finish', result: { home: -1, away: 1.5 } },
      }),
    );
    expect(error).toEqual({
      code: 'VALIDATION_FAILED',
      issues: [
        { path: 'result.home', message: expect.any(String) as string },
        { path: 'result.away', message: expect.any(String) as string },
      ],
    });
  });

  it('reports an unknown event', async () => {
    const id = anEventId();
    expect(
      unwrapErr(
        await app().transitionEvent({
          eventId: id,
          expectedVersion: 1,
          command: { action: 'start' },
        }),
      ),
    ).toEqual({ code: 'EVENT_NOT_FOUND', reference: id });
  });
});

describe('queries', () => {
  let event: SportEvent;

  beforeAll(async () => {
    event = await persistScheduledEvent(testDb.db, {
      externalRefs: [],
    });
  });

  it('gets one event by id', async () => {
    expect(unwrap(await app().getEvent(event.id)).event.id).toBe(event.id);
    expect(unwrapErr(await app().getEvent(anEventId()))).toMatchObject({ code: 'EVENT_NOT_FOUND' });
    expect(unwrapErr(await app().getEvent('nope'))).toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('lists events and validates the query', async () => {
    const page = unwrap(await app().listEvents({ limit: 5 }));
    expect(page.items.length).toBeGreaterThan(0);

    const error = unwrapErr(
      await app().listEvents({
        limit: 500,
        statuses: ['live', 'paused'],
        from: '2025-08-01T00:00:00Z',
        to: '2025-07-01T00:00:00Z',
      }),
    );
    expect(error.issues.map((i) => i.path).sort()).toEqual(['limit', 'statuses[1]', 'to']);
  });

  it('finds an event by an external reference', async () => {
    const view = unwrap(
      await app().createEvent({
        sport: 'football',
        homeCompetitorId: (await persistCompetitor(testDb.db)).id,
        awayCompetitorId: (await persistCompetitor(testDb.db)).id,
        startsAt: '2025-09-01T18:00:00Z',
        externalRefs: [{ provider: 'feed', externalId: 'abc' }],
      }),
    ).view;
    expect(unwrap(await app().getEventByExternalRef('feed', 'abc')).event.id).toBe(view.event.id);
    expect(unwrapErr(await app().getEventByExternalRef('feed', 'zzz'))).toEqual({
      code: 'EVENT_NOT_FOUND',
      reference: 'feed/zzz',
    });
  });
});

describe('competitors and sports', () => {
  it('creates, gets and lists competitors', async () => {
    const created = unwrap(
      await app().createCompetitor({ sport: 'ice_hockey', name: '  Black   Wings ' }),
    );
    expect(created.name).toBe('Black Wings');
    expect(unwrap(await app().getCompetitor(created.id))).toEqual(created);
    expect(
      unwrapErr(await app().createCompetitor({ sport: 'ice_hockey', name: 'black wings' })),
    ).toEqual({
      code: 'DUPLICATE_COMPETITOR',
    });
    const page = unwrap(await app().listCompetitors({ sport: 'ice_hockey', limit: 50 }));
    expect(page.items.map((c) => c.id)).toContain(created.id);
  });

  it('lists the sports from the registry', () => {
    expect(app().listSports()).toEqual([
      { key: 'football', name: 'Football', allowsDraw: true },
      { key: 'ice_hockey', name: 'Ice Hockey', allowsDraw: false },
    ]);
  });
});
