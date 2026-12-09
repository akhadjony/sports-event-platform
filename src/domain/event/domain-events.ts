import type { CompetitorId } from '../competitor/competitor-id.js';
import type { Instant } from '../shared/instant.js';
import type { SportKey } from '../sport/sport-registry.js';
import type { EventId } from './event-id.js';
import type { MatchResult } from './match-result.js';
import type { Reason } from './reason.js';
import type { Version } from './version.js';

/**
 * Facts announced to the rest of the platform. They are written to the transactional outbox in the
 * same transaction as the state change, so consumers never miss a change and never see one that was
 * rolled back. `aggregateVersion` lets consumers discard stale or duplicate deliveries.
 */
interface DomainEventOf<Type extends string, Payload> {
  readonly type: Type;
  readonly eventId: EventId;
  readonly aggregateVersion: Version;
  readonly occurredAt: Instant;
  readonly payload: Payload;
}

export type SportEventCreated = DomainEventOf<
  'sport_event.created',
  {
    readonly sport: SportKey;
    readonly homeCompetitorId: CompetitorId;
    readonly awayCompetitorId: CompetitorId;
    readonly startsAt: Instant;
  }
>;
export type SportEventRescheduled = DomainEventOf<
  'sport_event.rescheduled',
  {
    readonly previousStartsAt: Instant;
    readonly startsAt: Instant;
    readonly previousStatus: 'scheduled' | 'postponed';
  }
>;
export type SportEventPostponed = DomainEventOf<
  'sport_event.postponed',
  { readonly reason: Reason }
>;
export type SportEventStarted = DomainEventOf<
  'sport_event.started',
  { readonly startedAt: Instant }
>;
export type SportEventFinished = DomainEventOf<
  'sport_event.finished',
  { readonly result: MatchResult; readonly finishedAt: Instant }
>;
export type SportEventCancelled = DomainEventOf<
  'sport_event.cancelled',
  { readonly reason: Reason }
>;
export type SportEventAbandoned = DomainEventOf<
  'sport_event.abandoned',
  { readonly reason: Reason }
>;

export type SportEventDomainEvent =
  | SportEventCreated
  | SportEventRescheduled
  | SportEventPostponed
  | SportEventStarted
  | SportEventFinished
  | SportEventCancelled
  | SportEventAbandoned;

export type DomainEventType = SportEventDomainEvent['type'];
