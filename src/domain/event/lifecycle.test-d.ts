/**
 * Compile-time guarantees. Each `@ts-expect-error` line is a misuse the compiler must reject;
 * if one ever compiles, this file fails the `types` test project.
 */
import { describe, expectTypeOf, it } from 'vitest';
import type { CompetitorId } from '../competitor/competitor-id.js';
import type { Instant } from '../shared/instant.js';
import type { EventId } from './event-id.js';
import {
  abandon,
  cancel,
  finish,
  reschedule,
  start,
  type StatusesAccepting,
  type TerminalStatus,
  type Transition,
} from './lifecycle.js';
import type { MatchResult } from './match-result.js';
import type { Reason } from './reason.js';
import type {
  EventStatus,
  FinishedEvent,
  LiveEvent,
  PostponedEvent,
  ScheduledEvent,
  SportEvent,
} from './sport-event.js';

declare const now: Instant;
declare const reason: Reason;
declare const result: MatchResult;
declare const scheduled: ScheduledEvent;
declare const postponed: PostponedEvent;
declare const live: LiveEvent;
declare const finished: FinishedEvent;
declare const anyEvent: SportEvent;

describe('lifecycle types', () => {
  it('derives which statuses accept a command from the transition table', () => {
    expectTypeOf<StatusesAccepting<'start'>>().toEqualTypeOf<'scheduled'>();
    expectTypeOf<StatusesAccepting<'finish'>>().toEqualTypeOf<'live'>();
    expectTypeOf<StatusesAccepting<'cancel'>>().toEqualTypeOf<'scheduled' | 'postponed'>();
    expectTypeOf<StatusesAccepting<'reschedule'>>().toEqualTypeOf<'scheduled' | 'postponed'>();
    expectTypeOf<TerminalStatus>().toEqualTypeOf<'finished' | 'cancelled' | 'abandoned'>();
    expectTypeOf<SportEvent['status']>().toEqualTypeOf<EventStatus>();
  });

  it('only lets a transition function receive events in an accepting status', () => {
    expectTypeOf(start(scheduled, now)).toEqualTypeOf<Transition<LiveEvent>>();
    cancel(postponed, reason, now);
    reschedule(postponed, now, now);
    abandon(live, reason, now);

    // @ts-expect-error a finished match cannot start again
    start(finished, now);
    // @ts-expect-error a match that has not started cannot finish
    finish(scheduled, result, now);
    // @ts-expect-error a live match is abandoned, not cancelled
    cancel(live, reason, now);
    // @ts-expect-error an event of unknown status must be narrowed first
    start(anyEvent, now);
  });

  it('makes state-specific fields exist only in their state', () => {
    expectTypeOf<FinishedEvent>().toHaveProperty('result');
    expectTypeOf<ScheduledEvent>().not.toHaveProperty('result');
    expectTypeOf<LiveEvent>().not.toHaveProperty('finishedAt');

    const badScheduled: ScheduledEvent = {
      ...scheduled,
      // @ts-expect-error a scheduled event cannot carry a result
      result,
    };
    expectTypeOf(badScheduled).toEqualTypeOf<ScheduledEvent>();
  });

  it('keeps identifiers of different entities apart', () => {
    const competitorId = '0198f7b2-6c1a-7d3e-9a4b-1c2d3e4f5a6b' as CompetitorId;
    // @ts-expect-error a CompetitorId is not an EventId
    const eventId: EventId = competitorId;
    // @ts-expect-error a plain string is not an EventId
    const raw: EventId = 'not validated';
    expectTypeOf(eventId).toEqualTypeOf<EventId>();
    expectTypeOf(raw).toEqualTypeOf<EventId>();
  });
});
