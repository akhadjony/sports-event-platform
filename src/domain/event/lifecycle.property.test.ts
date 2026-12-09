import { fc, test } from '@fast-check/vitest';
import { describe, expect } from 'vitest';
import { aScheduledEvent, at } from '../../../test/support/domain-builders.js';
import { Instant } from '../shared/instant.js';
import { unwrap } from '../shared/result.js';
import { SPORT_KEYS, sportDefinition, type SportKey } from '../sport/sport-registry.js';
import type { EventCommand } from './commands.js';
import { applyCommand } from './lifecycle.js';
import { parseReason } from './reason.js';
import { parseScore } from './score.js';
import type { EventStatus, SportEvent } from './sport-event.js';

/**
 * Model-based test: a deliberately naive model of the lifecycle (a status and a version counter)
 * is run side by side with the real implementation over random command sequences. Any
 * disagreement, or any reachable state that breaks a structural invariant, fails the property.
 */
interface Model {
  status: EventStatus;
  version: number;
}

const MODEL_TRANSITIONS: Record<string, EventStatus | undefined> = {
  'scheduled:start': 'live',
  'scheduled:postpone': 'postponed',
  'scheduled:reschedule': 'scheduled',
  'scheduled:cancel': 'cancelled',
  'postponed:reschedule': 'scheduled',
  'postponed:cancel': 'cancelled',
  'live:finish': 'finished',
  'live:abandon': 'abandoned',
};

const reasonArb = fc
  .string({ minLength: 1, maxLength: 40 })
  .map((text) => parseReason(`Reason ${text}`))
  .filter((result) => result.ok)
  .map(unwrap);
const scoreArb = fc.integer({ min: 0, max: 15 }).map((n) => unwrap(parseScore(n)));
const startsAtArb = fc
  .integer({ min: Date.UTC(2000, 0, 1), max: Date.UTC(2099, 11, 31) })
  .map((ms) => unwrap(Instant.fromEpochMs(ms)));

const commandArb: fc.Arbitrary<EventCommand> = fc.oneof(
  fc.constant({ type: 'start' as const }),
  reasonArb.map((reason) => ({ type: 'postpone' as const, reason })),
  startsAtArb.map((startsAt) => ({ type: 'reschedule' as const, startsAt })),
  reasonArb.map((reason) => ({ type: 'cancel' as const, reason })),
  fc.tuple(scoreArb, scoreArb).map(([home, away]) => ({
    type: 'finish' as const,
    result: { home, away },
  })),
  reasonArb.map((reason) => ({ type: 'abandon' as const, reason })),
);

/** Each step happens 0 to 6 hours after the previous one. */
const stepArb = fc.tuple(commandArb, fc.integer({ min: 0, max: 6 * 3_600_000 }));

function assertStructuralInvariants(event: SportEvent): void {
  expect(event.homeCompetitorId).not.toBe(event.awayCompetitorId);
  switch (event.status) {
    case 'scheduled':
      expect(event).not.toHaveProperty('startedAt');
      expect(event).not.toHaveProperty('result');
      break;
    case 'postponed':
    case 'cancelled':
      expect(event.reason.length).toBeGreaterThan(0);
      expect(event).not.toHaveProperty('startedAt');
      break;
    case 'live':
      expect(event).not.toHaveProperty('finishedAt');
      break;
    case 'finished':
      expect(event.finishedAt).toBeGreaterThanOrEqual(event.startedAt);
      if (!sportDefinition(event.sport).allowsDraw) {
        expect(event.result.home).not.toBe(event.result.away);
      }
      break;
    case 'abandoned':
      expect(event.abandonedAt).toBeGreaterThanOrEqual(event.startedAt);
      break;
  }
}

describe('event lifecycle (model-based)', () => {
  test.prop([fc.constantFrom<SportKey>(...SPORT_KEYS), fc.array(stepArb, { maxLength: 25 })], {
    numRuns: 300,
  })('agrees with the model for any command sequence', (sport, steps) => {
    let event: SportEvent = aScheduledEvent({ sport });
    const model: Model = { status: 'scheduled', version: 1 };
    let clock: number = at('2025-07-18T12:00:00Z');

    for (const [command, elapsedMs] of steps) {
      clock += elapsedMs;
      const now = unwrap(Instant.fromEpochMs(clock));
      const before = event;
      const outcome = applyCommand(event, command, now);
      const expectedStatus = MODEL_TRANSITIONS[`${model.status}:${command.type}`];
      const isRejectedDraw =
        command.type === 'finish' &&
        expectedStatus !== undefined &&
        !sportDefinition(sport).allowsDraw &&
        command.result.home === command.result.away;

      if (expectedStatus === undefined || isRejectedDraw) {
        expect(outcome.ok).toBe(false);
        expect(event).toBe(before);
      } else {
        expect(outcome.ok).toBe(true);
        event = unwrap(outcome).event;
        model.status = expectedStatus;
        model.version += 1;
      }

      expect(event.status).toBe(model.status);
      expect(event.version).toBe(model.version);
      assertStructuralInvariants(event);
    }
  });
});
