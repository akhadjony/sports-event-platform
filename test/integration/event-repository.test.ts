import { fc } from '@fast-check/vitest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EventCommand } from '../../src/domain/event/commands.js';
import { parseExternalRefs } from '../../src/domain/event/external-ref.js';
import { applyCommand, EVENT_STATUSES } from '../../src/domain/event/lifecycle.js';
import type { SportEvent } from '../../src/domain/event/sport-event.js';
import { Instant } from '../../src/domain/shared/instant.js';
import { unwrap, unwrapErr } from '../../src/domain/shared/result.js';
import { KyselyEventRepository } from '../../src/infrastructure/persistence/event-repository.js';
import { anEventId } from '../support/domain-builders.js';
import {
  commandOf,
  persistCompetitor,
  persistEventIn,
  persistScheduledEvent,
} from '../support/persistence-fixtures.js';
import { createTestDatabase, type TestDatabase } from '../support/postgres.js';

let testDb: TestDatabase;
let repository: KyselyEventRepository;

beforeAll(async () => {
  testDb = await createTestDatabase();
  repository = new KyselyEventRepository(testDb.db);
});
afterAll(async () => {
  await testDb.destroy();
});

describe('KyselyEventRepository', () => {
  it.each(EVENT_STATUSES)('stores and loads a %s event unchanged', async (status) => {
    const event = await persistEventIn(testDb.db, status);
    expect(await repository.findById(event.id)).toEqual(event);
  });

  it('returns undefined for an unknown id', async () => {
    expect(await repository.findById(anEventId())).toBeUndefined();
  });

  it('persists external references with the event', async () => {
    const externalRefs = unwrap(
      parseExternalRefs([
        { provider: 'feed-b', externalId: 'B-7' },
        { provider: 'feed-a', externalId: 'A-7' },
      ]),
    );
    const event = await persistScheduledEvent(testDb.db, { externalRefs });
    expect((await repository.findById(event.id))?.externalRefs).toEqual(externalRefs);
  });

  it('reports an external reference that already belongs to another event', async () => {
    const externalRefs = unwrap(parseExternalRefs([{ provider: 'feed', externalId: 'taken' }]));
    await persistScheduledEvent(testDb.db, { externalRefs });
    const error = await persistScheduledEvent(testDb.db, { externalRefs }).catch((e: unknown) => e);
    expect(String(error)).toContain('EXTERNAL_REF_TAKEN');
  });

  it('reports a duplicate fixture', async () => {
    const home = await persistCompetitor(testDb.db);
    const away = await persistCompetitor(testDb.db);
    const startsAt = unwrap(Instant.fromIso('2025-11-01T14:00:00Z'));
    await persistScheduledEvent(testDb.db, { home, away, startsAt });
    const error = await persistScheduledEvent(testDb.db, { home, away, startsAt }).catch(
      (e: unknown) => e,
    );
    expect(String(error)).toContain('DUPLICATE_EVENT');
  });

  describe('update', () => {
    it('refuses a write based on a stale version (no lost updates)', async () => {
      const scheduled = await persistScheduledEvent(testDb.db);
      const now = unwrap(Instant.fromIso('2025-07-18T16:30:00Z'));
      const started = unwrap(applyCommand(scheduled, commandOf('start'), now)).event;
      const postponed = unwrap(applyCommand(scheduled, commandOf('postpone'), now)).event;

      unwrap(await repository.update(started, scheduled.version));
      expect(unwrapErr(await repository.update(postponed, scheduled.version))).toEqual({
        code: 'VERSION_MISMATCH',
        expectedVersion: scheduled.version,
      });
      expect((await repository.findById(scheduled.id))?.status).toBe('live');
    });

    it('reports a reschedule onto an already scheduled fixture', async () => {
      const home = await persistCompetitor(testDb.db);
      const away = await persistCompetitor(testDb.db);
      const taken = unwrap(Instant.fromIso('2025-12-01T19:00:00Z'));
      await persistScheduledEvent(testDb.db, { home, away, startsAt: taken });
      const other = await persistScheduledEvent(testDb.db, { home, away });
      const moved = unwrap(
        applyCommand(other, { type: 'reschedule', startsAt: taken }, taken),
      ).event;
      expect(unwrapErr(await repository.update(moved, other.version))).toEqual({
        code: 'DUPLICATE_EVENT',
      });
    });
  });

  it('round-trips every state reachable by random command sequences', async () => {
    const commandTypes: EventCommand['type'][] = [
      'start',
      'postpone',
      'reschedule',
      'cancel',
      'finish',
      'abandon',
    ];
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom(...commandTypes), { maxLength: 6 }),
        async (types) => {
          let event: SportEvent = await persistScheduledEvent(testDb.db, {
            startsAt: unwrap(
              Instant.fromEpochMs(Date.UTC(2030, 0, 1) + Math.floor(Math.random() * 1e10)),
            ),
          });
          let clock = Date.UTC(2031, 0, 1);
          for (const type of types) {
            clock += 3_600_000;
            const outcome = applyCommand(
              event,
              commandOf(type),
              unwrap(Instant.fromEpochMs(clock)),
            );
            if (!outcome.ok) continue;
            const saved = await repository.update(outcome.value.event, event.version);
            if (!saved.ok) continue; // e.g. a reschedule collided with another random fixture
            event = outcome.value.event;
          }
          expect(await repository.findById(event.id)).toEqual(event);
        },
      ),
      { numRuns: 40 },
    );
  });
});
