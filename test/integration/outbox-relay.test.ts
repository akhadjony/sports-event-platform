import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApplication, type Application } from '../../src/application/application.js';
import { purgeExpired } from '../../src/application/maintenance/purge-expired.js';
import { relayOutbox, type RelayPolicy } from '../../src/application/outbox/relay-outbox.js';
import type {
  MessagePublisher,
  OutboundMessage,
} from '../../src/application/ports/outbox-relay.js';
import { unwrap } from '../../src/domain/shared/result.js';
import { applicationDependencies } from '../../src/composition-root.js';
import { KyselyIdempotencyStore } from '../../src/infrastructure/persistence/idempotency-store.js';
import { KyselyOutboxRelayStore } from '../../src/infrastructure/persistence/outbox-relay-store.js';
import { persistCompetitor } from '../support/persistence-fixtures.js';
import { createTestDatabase, type TestDatabase } from '../support/postgres.js';
import { TestClock } from '../support/test-clock.js';

const POLICY: RelayPolicy = {
  batchSize: 10,
  maxAttempts: 3,
  baseBackoffMs: 1_000,
  maxBackoffMs: 60_000,
};

let testDb: TestDatabase;
let clock: TestClock;
let app: Application;

/** Records deliveries; `failing` decides which messages the "broker" rejects. */
class RecordingPublisher implements MessagePublisher {
  readonly delivered: OutboundMessage[] = [];
  failing: (message: OutboundMessage) => boolean = () => false;

  publish(message: OutboundMessage): Promise<void> {
    if (this.failing(message)) return Promise.reject(new Error('broker unavailable'));
    this.delivered.push(message);
    return Promise.resolve();
  }
}

const relay = (publisher: MessagePublisher, store = new KyselyOutboxRelayStore(testDb.db)) =>
  relayOutbox({ store, publisher, clock, random: () => 0 }, POLICY);

/** Relays until nothing is due; returns how many rounds it took. */
async function drain(publisher: MessagePublisher): Promise<number> {
  let rounds = 0;
  while ((await relay(publisher)).claimed > 0) rounds += 1;
  return rounds;
}

/** Creates an event and runs it through start -> finish: three messages, versions 1..3. */
async function playMatch(): Promise<string> {
  const [home, away] = [await persistCompetitor(testDb.db), await persistCompetitor(testDb.db)];
  const { view } = unwrap(
    await app.createEvent({
      sport: 'football',
      homeCompetitorId: home.id,
      awayCompetitorId: away.id,
      startsAt: '2025-07-18T16:30:00Z',
    }),
  );
  const id = view.event.id;
  unwrap(
    await app.transitionEvent({ eventId: id, expectedVersion: 1, command: { action: 'start' } }),
  );
  unwrap(
    await app.transitionEvent({
      eventId: id,
      expectedVersion: 2,
      command: { action: 'finish', result: { home: 1, away: 0 } },
    }),
  );
  return id;
}

const outboxRow = (aggregateId: string, version: number) =>
  testDb.db
    .selectFrom('outbox_messages')
    .selectAll()
    .where('aggregate_id', '=', aggregateId)
    .where('aggregate_version', '=', version)
    .executeTakeFirstOrThrow();

beforeEach(async () => {
  testDb = await createTestDatabase();
  clock = new TestClock('2025-07-18T16:00:00Z');
  app = createApplication(applicationDependencies(testDb.db, { clock }));
});
afterEach(async () => {
  await testDb.destroy();
});

describe('outbox relay', () => {
  it("delivers each aggregate's messages exactly once and in version order", async () => {
    const first = await playMatch();
    const second = await playMatch();
    const publisher = new RecordingPublisher();

    await drain(publisher);

    for (const aggregateId of [first, second]) {
      expect(
        publisher.delivered.filter((m) => m.aggregateId === aggregateId).map((m) => m.type),
      ).toEqual(['sport_event.created', 'sport_event.started', 'sport_event.finished']);
    }
    expect(publisher.delivered).toHaveLength(6);
    expect((await outboxRow(first, 3)).published_at).toEqual(new Date('2025-07-18T16:00:00Z'));
    expect((await relay(publisher)).claimed).toBe(0);
  });

  it('backs off after a failure and retries once the message is due again', async () => {
    const id = await playMatch();
    const publisher = new RecordingPublisher();
    publisher.failing = (m) => m.aggregateId === id && m.aggregateVersion === 1;

    const report = await relay(publisher);
    expect(report.retried).toHaveLength(1);
    const row = await outboxRow(id, 1);
    expect(row).toMatchObject({
      attempts: 1,
      last_error: 'broker unavailable',
      published_at: null,
    });
    // random() = 0 -> half of the 1 s first delay.
    expect(row.available_at).toEqual(new Date('2025-07-18T16:00:00.500Z'));

    publisher.failing = () => false;
    expect((await relay(publisher)).claimed).toBe(0); // not due yet, and v2/v3 wait for v1
    clock.advance(500);
    await drain(publisher);
    expect(publisher.delivered.map((m) => m.aggregateVersion)).toEqual([1, 2, 3]);
    expect(await outboxRow(id, 1)).toMatchObject({ attempts: 2, last_error: null });
  });

  it('parks a poison message, holding back only its own aggregate', async () => {
    const poisoned = await playMatch();
    const healthy = await playMatch();
    const publisher = new RecordingPublisher();
    publisher.failing = (m) => m.aggregateId === poisoned && m.aggregateVersion === 2;

    for (let attempt = 0; attempt < POLICY.maxAttempts; attempt++) {
      await drain(publisher);
      clock.advance(POLICY.maxBackoffMs);
    }

    expect((await outboxRow(poisoned, 2)).dead_lettered_at).not.toBeNull();
    expect((await outboxRow(poisoned, 3)).published_at).toBeNull();
    expect(publisher.delivered.filter((m) => m.aggregateId === poisoned)).toHaveLength(1);
    expect(publisher.delivered.filter((m) => m.aggregateId === healthy)).toHaveLength(3);
  });

  it('lets concurrent relays share the work without delivering anything twice', async () => {
    for (let i = 0; i < 8; i++) await playMatch();
    const publisher = new RecordingPublisher();

    // Four relays polling in parallel, each with its own connection-backed store.
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        for (let round = 0; round < 10; round++) await relay(publisher);
      }),
    );

    const ids = publisher.delivered.map((m) => m.id);
    expect(ids).toHaveLength(24);
    expect(new Set(ids).size).toBe(24);
    for (const aggregate of new Set(publisher.delivered.map((m) => m.aggregateId))) {
      expect(
        publisher.delivered
          .filter((m) => m.aggregateId === aggregate)
          .map((m) => m.aggregateVersion),
      ).toEqual([1, 2, 3]);
    }
  });
});

describe('purgeExpired', () => {
  it('removes expired idempotency keys and old published messages, nothing else', async () => {
    const idempotency = new KyselyIdempotencyStore(testDb.db);
    const store = new KyselyOutboxRelayStore(testDb.db);
    const [home, away] = [await persistCompetitor(testDb.db), await persistCompetitor(testDb.db)];
    const create = (startsAt: string, key: string) =>
      app.createEvent(
        { sport: 'football', homeCompetitorId: home.id, awayCompetitorId: away.id, startsAt },
        { idempotencyKey: key },
      );

    unwrap(await create('2025-08-01T18:00:00Z', 'old-key'));
    await drain(new RecordingPublisher()); // old message published at 16:00
    clock.advance(48 * 3_600_000);
    unwrap(await create('2025-08-02T18:00:00Z', 'fresh-key')); // fresh, unpublished

    const purged = await purgeExpired(
      { idempotency, outbox: store, clock },
      { idempotencyKeyTtlHours: 24, outboxRetentionHours: 24, batchSize: 1 },
    );

    expect(purged).toEqual({ idempotencyKeys: 1, outboxMessages: 1 });
    expect(await idempotency.find('create-event', 'old-key')).toBeUndefined();
    expect(await idempotency.find('create-event', 'fresh-key')).toBeDefined();
    const remaining = await testDb.db
      .selectFrom('outbox_messages')
      .select('published_at')
      .execute();
    expect(remaining).toEqual([{ published_at: null }]);
  });
});
