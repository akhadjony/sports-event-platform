import { describe, expect, it } from 'vitest';
import {
  aReason,
  anEventIn,
  aScheduledEvent,
  at,
  KICK_OFF,
} from '../../../test/support/domain-builders.js';
import { unwrap, unwrapErr } from '../shared/result.js';
import { SPORT_KEYS, sportDefinition } from '../sport/sport-registry.js';
import type { CommandType, EventCommand } from './commands.js';
import {
  applyCommand,
  EVENT_STATUSES,
  finish,
  isTerminal,
  postpone,
  reschedule,
  start,
} from './lifecycle.js';
import { parseScore } from './score.js';
import type { EventStatus } from './sport-event.js';

const NOW = at('2025-07-18T17:00:00Z');
const score = (home: number, away: number) => ({
  home: unwrap(parseScore(home)),
  away: unwrap(parseScore(away)),
});

const COMMANDS: Record<CommandType, EventCommand> = {
  start: { type: 'start' },
  postpone: { type: 'postpone', reason: aReason() },
  reschedule: { type: 'reschedule', startsAt: at('2025-08-01T16:30:00Z') },
  cancel: { type: 'cancel', reason: aReason() },
  finish: { type: 'finish', result: score(1, 0) },
  abandon: { type: 'abandon', reason: aReason() },
};

/**
 * The lifecycle specification written out independently of the implementation's transition table,
 * so the test does not simply restate the code it checks.
 */
const EXPECTED_NEXT_STATUS: Record<EventStatus, Partial<Record<CommandType, EventStatus>>> = {
  scheduled: { start: 'live', postpone: 'postponed', reschedule: 'scheduled', cancel: 'cancelled' },
  postponed: { reschedule: 'scheduled', cancel: 'cancelled' },
  live: { finish: 'finished', abandon: 'abandoned' },
  finished: {},
  cancelled: {},
  abandoned: {},
};

describe('event lifecycle', () => {
  const matrix = EVENT_STATUSES.flatMap((status) =>
    (Object.keys(COMMANDS) as CommandType[]).map((command) => ({
      status,
      command,
      expected: EXPECTED_NEXT_STATUS[status][command],
    })),
  );

  it('covers every status', () => {
    expect([...EVENT_STATUSES].sort()).toEqual(Object.keys(EXPECTED_NEXT_STATUS).sort());
  });

  describe.each(matrix)('$status + $command', ({ status, command, expected }) => {
    const event = anEventIn(status);
    const outcome = applyCommand(event, COMMANDS[command], NOW);

    if (expected === undefined) {
      it('is rejected as an invalid transition and leaves the event untouched', () => {
        expect(unwrapErr(outcome)).toEqual({ code: 'INVALID_TRANSITION', from: status, command });
        expect(event.status).toBe(status);
      });
    } else {
      it(`moves to ${expected}, bumps the version and emits a domain event`, () => {
        const { event: next, domainEvent } = unwrap(outcome);
        expect(next.status).toBe(expected);
        expect(next.version).toBe(event.version + 1);
        expect(next.updatedAt).toBe(NOW);
        expect(domainEvent.aggregateVersion).toBe(next.version);
        expect(domainEvent.eventId).toBe(event.id);
      });
    }
  });

  it('marks exactly finished, cancelled and abandoned as terminal', () => {
    expect(EVENT_STATUSES.filter(isTerminal).sort()).toEqual([
      'abandoned',
      'cancelled',
      'finished',
    ]);
  });

  describe('start', () => {
    it('records when the event actually started', () => {
      const { event, domainEvent } = start(aScheduledEvent(), NOW);
      expect(event.startedAt).toBe(NOW);
      expect(domainEvent).toMatchObject({
        type: 'sport_event.started',
        payload: { startedAt: NOW },
      });
    });
  });

  describe('finish', () => {
    describe.each(SPORT_KEYS)('in %s', (sport) => {
      it('records a decisive result', () => {
        const live = anEventIn('live', { sport });
        const { event } = unwrap(finish(live, score(3, 2), NOW));
        expect(event.result).toEqual(score(3, 2));
        expect(event.finishedAt).toBe(NOW);
      });

      const allowsDraw = sportDefinition(sport).allowsDraw;
      it(`${allowsDraw ? 'accepts' : 'rejects'} a draw`, () => {
        const outcome = finish(anEventIn('live', { sport }), score(1, 1), NOW);
        if (allowsDraw) {
          expect(outcome.ok).toBe(true);
        } else {
          expect(unwrapErr(outcome)).toEqual({ code: 'DRAW_NOT_ALLOWED', sport });
        }
      });
    });

    it('never records a finish before the start, even if the clock is skewed', () => {
      const live = start(aScheduledEvent(), NOW).event;
      const skewed = at('2025-07-18T16:59:59Z');
      const { event } = unwrap(finish(live, score(1, 0), skewed));
      expect(event.finishedAt).toBe(NOW);
    });
  });

  describe('reschedule', () => {
    it('moves the start time and reports the previous one', () => {
      const scheduled = aScheduledEvent();
      const newTime = at('2025-08-01T16:30:00Z');
      const { event, domainEvent } = unwrap(reschedule(scheduled, newTime, NOW));
      expect(event.startsAt).toBe(newTime);
      expect(domainEvent).toMatchObject({
        type: 'sport_event.rescheduled',
        payload: { previousStartsAt: KICK_OFF, startsAt: newTime, previousStatus: 'scheduled' },
      });
    });

    it('brings a postponed event back to scheduled and drops the postponement details', () => {
      const postponed = postpone(aScheduledEvent(), aReason(), NOW).event;
      const { event } = unwrap(reschedule(postponed, at('2025-08-01T16:30:00Z'), NOW));
      expect(event.status).toBe('scheduled');
      expect(event).not.toHaveProperty('reason');
      expect(event).not.toHaveProperty('postponedAt');
    });

    it('rejects an implausible new start time', () => {
      const outcome = reschedule(aScheduledEvent(), at('2150-01-01T00:00:00Z'), NOW);
      expect(unwrapErr(outcome)).toMatchObject({ code: 'VALIDATION_FAILED' });
    });
  });
});
