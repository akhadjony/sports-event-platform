import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CreateEventInput } from '../../../src/application/events/create-event.js';
import { createApplication } from '../../../src/application/application.js';
import type { Competitor } from '../../../src/domain/competitor/competitor.js';
import { unwrap, unwrapErr } from '../../../src/domain/shared/result.js';
import { applicationDependencies } from '../../../src/composition-root.js';
import { aCompetitorId } from '../../support/domain-builders.js';
import { FailingOutboxUnitOfWork } from '../../support/faults.js';
import { persistCompetitor } from '../../support/persistence-fixtures.js';
import { createTestDatabase, type TestDatabase } from '../../support/postgres.js';
import { TestClock } from '../../support/test-clock.js';

let testDb: TestDatabase;
let clock: TestClock;
let salzburg: Competitor;
let sturm: Competitor;
let kac: Competitor;

const app = () => createApplication(applicationDependencies(testDb.db, { clock }));
const countRows = async (table: 'events' | 'outbox_messages') =>
  Number(
    (
      await testDb.db
        .selectFrom(table)
        .select((eb) => eb.fn.countAll().as('n'))
        .executeTakeFirstOrThrow()
    ).n,
  );

let startsAtSequence = 0;
const input = (overrides: Partial<CreateEventInput> = {}): CreateEventInput => ({
  sport: 'football',
  homeCompetitorId: salzburg.id,
  awayCompetitorId: sturm.id,
  // A distinct kick-off per call keeps fixtures unique across tests.
  startsAt: `2026-0${1 + (startsAtSequence++ % 9)}-1${startsAtSequence % 10}T18:30:00+02:00`,
  ...overrides,
});

beforeAll(async () => {
  testDb = await createTestDatabase();
  salzburg = await persistCompetitor(testDb.db, 'football', 'Salzburg');
  sturm = await persistCompetitor(testDb.db, 'football', 'Sturm');
  kac = await persistCompetitor(testDb.db, 'ice_hockey', 'KAC');
});
beforeEach(() => {
  clock = new TestClock('2025-07-01T10:00:00Z');
});
afterAll(async () => {
  await testDb.destroy();
});

describe('createEvent', () => {
  it('schedules an event, returns the consumer view and announces it via the outbox', async () => {
    const outboxBefore = await countRows('outbox_messages');
    const { view, replayed } = unwrap(
      await app().createEvent(
        input({
          startsAt: '2025-07-18T18:30:00+02:00',
          externalRefs: [{ provider: 'demo-feed', externalId: 'm-1001' }],
          metadata: { round: 1 },
        }),
      ),
    );

    expect(replayed).toBe(false);
    expect(view.event).toMatchObject({
      status: 'scheduled',
      sport: 'football',
      version: 1,
      metadata: { round: 1 },
      externalRefs: [{ provider: 'demo-feed', externalId: 'm-1001' }],
    });
    expect(new Date(view.event.startsAt).toISOString()).toBe('2025-07-18T16:30:00.000Z');
    expect(view.home.name).toBe('Salzburg');
    expect(view.away.name).toBe('Sturm');
    expect(await countRows('outbox_messages')).toBe(outboxBefore + 1);
  });

  it('reports every invalid field at once', async () => {
    const error = unwrapErr(
      await app().createEvent(
        input({
          sport: 'cricket',
          homeCompetitorId: 'nope',
          startsAt: '2025-07-18 18:30',
          metadata: [],
        }),
      ),
    );
    expect(error).toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(error.code === 'VALIDATION_FAILED' && error.issues.map((i) => i.path).sort()).toEqual([
      'homeCompetitorId',
      'metadata',
      'sport',
      'startsAt',
    ]);
  });

  it('names the competitor that does not exist', async () => {
    const missing = aCompetitorId();
    expect(unwrapErr(await app().createEvent(input({ awayCompetitorId: missing })))).toEqual({
      code: 'UNKNOWN_COMPETITOR',
      competitorId: missing,
      field: 'awayCompetitorId',
    });
  });

  it('rejects a competitor from another sport', async () => {
    expect(unwrapErr(await app().createEvent(input({ awayCompetitorId: kac.id })))).toMatchObject({
      code: 'COMPETITOR_SPORT_MISMATCH',
      competitorId: kac.id,
    });
  });

  it('rejects the same fixture twice', async () => {
    const fixture = input();
    unwrap(await app().createEvent(fixture));
    expect(unwrapErr(await app().createEvent(fixture))).toEqual({ code: 'DUPLICATE_EVENT' });
  });

  describe('with an idempotency key', () => {
    it('replays the original event instead of creating a second one', async () => {
      const request = input();
      const first = unwrap(await app().createEvent(request, { idempotencyKey: 'retry-1' }));
      const eventsAfterFirst = await countRows('events');
      clock.advance(5_000);
      const retry = unwrap(await app().createEvent(request, { idempotencyKey: 'retry-1' }));

      expect(retry.replayed).toBe(true);
      expect(retry.view.event.id).toBe(first.view.event.id);
      expect(await countRows('events')).toBe(eventsAfterFirst);
    });

    it('treats semantically equal bodies as the same request', async () => {
      const request = input({ startsAt: '2027-03-01T18:30:00+01:00', metadata: { a: 1, b: 2 } });
      const first = unwrap(await app().createEvent(request, { idempotencyKey: 'retry-2' }));
      const equivalent = { ...request, startsAt: '2027-03-01T17:30:00Z', metadata: { b: 2, a: 1 } };
      const retry = unwrap(await app().createEvent(equivalent, { idempotencyKey: 'retry-2' }));
      expect(retry.view.event.id).toBe(first.view.event.id);
    });

    it('refuses a key reused with a different body', async () => {
      unwrap(await app().createEvent(input(), { idempotencyKey: 'retry-3' }));
      expect(unwrapErr(await app().createEvent(input(), { idempotencyKey: 'retry-3' }))).toEqual({
        code: 'IDEMPOTENCY_KEY_REUSED',
      });
    });

    it('does not remember failed requests, so a corrected retry can succeed', async () => {
      const missing = aCompetitorId();
      const request = input({ awayCompetitorId: missing });
      expect((await app().createEvent(request, { idempotencyKey: 'retry-4' })).ok).toBe(false);
      const fixed = unwrap(
        await app().createEvent(
          { ...request, awayCompetitorId: sturm.id },
          { idempotencyKey: 'retry-4' },
        ),
      );
      expect(fixed.replayed).toBe(false);
    });
  });

  it('is atomic: a failure after the insert leaves no event and no idempotency record', async () => {
    const dependencies = applicationDependencies(testDb.db, { clock });
    const faulty = createApplication({
      ...dependencies,
      unitOfWork: new FailingOutboxUnitOfWork(dependencies.unitOfWork),
    });
    const before = await countRows('events');

    await expect(faulty.createEvent(input(), { idempotencyKey: 'atomic-1' })).rejects.toThrow(
      'outbox unavailable',
    );
    expect(await countRows('events')).toBe(before);
    expect(
      await testDb.db
        .selectFrom('idempotency_keys')
        .select('key')
        .where('key', '=', 'atomic-1')
        .executeTakeFirst(),
    ).toBeUndefined();
  });
});
