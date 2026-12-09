import { assertNever } from '../shared/assert-never.js';
import { Instant } from '../shared/instant.js';
import { err, ok, type Result } from '../shared/result.js';
import { validate, type ValidationFailed } from '../shared/validation.js';
import type { CommandType, EventCommand } from './commands.js';
import type { SportEventDomainEvent } from './domain-events.js';
import type { DrawNotAllowed, EventDomainError, InvalidTransition } from './errors.js';
import { checkResult, type MatchResult } from './match-result.js';
import type { Reason } from './reason.js';
import type {
  AbandonedEvent,
  CancelledEvent,
  EventInStatus,
  EventStatus,
  FinishedEvent,
  LiveEvent,
  PostponedEvent,
  ScheduledEvent,
  SportEvent,
  SportEventBase,
} from './sport-event.js';
import { checkStartsAt } from './starts-at.js';
import { nextVersion } from './version.js';

/**
 * The lifecycle, as data. Everything else is derived from this table:
 * - the parameter type of each transition function (`AcceptingEvent<C>`),
 * - the runtime guard used for untrusted commands (`accepts`),
 * - which statuses are terminal.
 *
 * `satisfies` makes forgetting a status, or naming a command that does not exist, a compile error.
 */
export const TRANSITIONS = {
  scheduled: ['start', 'postpone', 'reschedule', 'cancel'],
  postponed: ['reschedule', 'cancel'],
  live: ['finish', 'abandon'],
  finished: [],
  cancelled: [],
  abandoned: [],
} as const satisfies Readonly<Record<EventStatus, readonly CommandType[]>>;

type TransitionTable = typeof TRANSITIONS;

/** The statuses in which command `C` is legal, e.g. `StatusesAccepting<'cancel'>` = 'scheduled' | 'postponed'. */
export type StatusesAccepting<C extends CommandType> = {
  [S in EventStatus]: C extends TransitionTable[S][number] ? S : never;
}[EventStatus];

/** The event types command `C` can be applied to. */
export type AcceptingEvent<C extends CommandType> = EventInStatus<StatusesAccepting<C>>;

export type TerminalStatus = {
  [S in EventStatus]: TransitionTable[S]['length'] extends 0 ? S : never;
}[EventStatus];

// Object.keys is typed as string[]; the table is a closed literal keyed by EventStatus.
export const EVENT_STATUSES: readonly EventStatus[] = Object.freeze(
  Object.keys(TRANSITIONS) as EventStatus[],
);

export function accepts<C extends CommandType>(
  event: SportEvent,
  command: C,
): event is AcceptingEvent<C> {
  const allowed: readonly CommandType[] = TRANSITIONS[event.status];
  return allowed.includes(command);
}

export const isTerminal = (status: EventStatus): boolean => TRANSITIONS[status].length === 0;

export interface Transition<E extends SportEvent = SportEvent> {
  readonly event: E;
  readonly domainEvent: SportEventDomainEvent;
}

/**
 * Carries over the fields every state shares and advances version and update time. Fields are
 * picked explicitly (not spread) so state-specific data never leaks into the next state.
 */
function evolve(event: SportEvent, now: Instant): SportEventBase {
  return {
    id: event.id,
    sport: event.sport,
    homeCompetitorId: event.homeCompetitorId,
    awayCompetitorId: event.awayCompetitorId,
    startsAt: event.startsAt,
    externalRefs: event.externalRefs,
    metadata: event.metadata,
    version: nextVersion(event.version),
    createdAt: event.createdAt,
    updatedAt: now,
  };
}

export function start(event: AcceptingEvent<'start'>, now: Instant): Transition<LiveEvent> {
  const next: LiveEvent = { ...evolve(event, now), status: 'live', startedAt: now };
  return {
    event: next,
    domainEvent: {
      type: 'sport_event.started',
      eventId: next.id,
      aggregateVersion: next.version,
      occurredAt: now,
      payload: { startedAt: now },
    },
  };
}

export function postpone(
  event: AcceptingEvent<'postpone'>,
  reason: Reason,
  now: Instant,
): Transition<PostponedEvent> {
  const next: PostponedEvent = {
    ...evolve(event, now),
    status: 'postponed',
    reason,
    postponedAt: now,
  };
  return {
    event: next,
    domainEvent: {
      type: 'sport_event.postponed',
      eventId: next.id,
      aggregateVersion: next.version,
      occurredAt: now,
      payload: { reason },
    },
  };
}

export function reschedule(
  event: AcceptingEvent<'reschedule'>,
  startsAt: Instant,
  now: Instant,
): Result<Transition<ScheduledEvent>, ValidationFailed> {
  const checked = validate({ startsAt: checkStartsAt(startsAt) });
  if (!checked.ok) return checked;
  const next: ScheduledEvent = { ...evolve(event, now), status: 'scheduled', startsAt };
  return ok({
    event: next,
    domainEvent: {
      type: 'sport_event.rescheduled',
      eventId: next.id,
      aggregateVersion: next.version,
      occurredAt: now,
      payload: { previousStartsAt: event.startsAt, startsAt, previousStatus: event.status },
    },
  });
}

export function cancel(
  event: AcceptingEvent<'cancel'>,
  reason: Reason,
  now: Instant,
): Transition<CancelledEvent> {
  const next: CancelledEvent = {
    ...evolve(event, now),
    status: 'cancelled',
    reason,
    cancelledAt: now,
  };
  return {
    event: next,
    domainEvent: {
      type: 'sport_event.cancelled',
      eventId: next.id,
      aggregateVersion: next.version,
      occurredAt: now,
      payload: { reason },
    },
  };
}

/**
 * `finishedAt` is clamped to `startedAt`: with several API replicas a slightly skewed clock could
 * otherwise produce a finish before the start, which the database would (rightly) reject.
 */
export function finish(
  event: AcceptingEvent<'finish'>,
  result: MatchResult,
  now: Instant,
): Result<Transition<FinishedEvent>, DrawNotAllowed> {
  const checked = checkResult(event.sport, result);
  if (!checked.ok) return checked;
  const finishedAt = Instant.max(now, event.startedAt);
  const next: FinishedEvent = {
    ...evolve(event, now),
    status: 'finished',
    startedAt: event.startedAt,
    finishedAt,
    result: checked.value,
  };
  return ok({
    event: next,
    domainEvent: {
      type: 'sport_event.finished',
      eventId: next.id,
      aggregateVersion: next.version,
      occurredAt: now,
      payload: { result: checked.value, finishedAt },
    },
  });
}

export function abandon(
  event: AcceptingEvent<'abandon'>,
  reason: Reason,
  now: Instant,
): Transition<AbandonedEvent> {
  const next: AbandonedEvent = {
    ...evolve(event, now),
    status: 'abandoned',
    startedAt: event.startedAt,
    reason,
    abandonedAt: Instant.max(now, event.startedAt),
  };
  return {
    event: next,
    domainEvent: {
      type: 'sport_event.abandoned',
      eventId: next.id,
      aggregateVersion: next.version,
      occurredAt: now,
      payload: { reason },
    },
  };
}

const invalidTransition = (event: SportEvent, command: EventCommand): InvalidTransition => ({
  code: 'INVALID_TRANSITION',
  from: event.status,
  command: command.type,
});

/**
 * Entry point for commands from untrusted sources (the API), where the event's status is only known
 * at runtime. Illegal transitions come back as values, never as exceptions.
 */
export function applyCommand(
  event: SportEvent,
  command: EventCommand,
  now: Instant,
): Result<Transition, EventDomainError> {
  switch (command.type) {
    case 'start':
      return accepts(event, 'start')
        ? ok(start(event, now))
        : err(invalidTransition(event, command));
    case 'postpone':
      return accepts(event, 'postpone')
        ? ok(postpone(event, command.reason, now))
        : err(invalidTransition(event, command));
    case 'reschedule':
      return accepts(event, 'reschedule')
        ? reschedule(event, command.startsAt, now)
        : err(invalidTransition(event, command));
    case 'cancel':
      return accepts(event, 'cancel')
        ? ok(cancel(event, command.reason, now))
        : err(invalidTransition(event, command));
    case 'finish':
      return accepts(event, 'finish')
        ? finish(event, command.result, now)
        : err(invalidTransition(event, command));
    case 'abandon':
      return accepts(event, 'abandon')
        ? ok(abandon(event, command.reason, now))
        : err(invalidTransition(event, command));
    default:
      return assertNever(command, 'Unknown event command');
  }
}
