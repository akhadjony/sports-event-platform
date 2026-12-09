import type { CompetitorId } from '../competitor/competitor-id.js';
import type { Instant } from '../shared/instant.js';
import type { SportKey } from '../sport/sport-registry.js';
import type { EventId } from './event-id.js';
import type { ExternalRef } from './external-ref.js';
import type { MatchResult } from './match-result.js';
import type { Metadata } from './metadata.js';
import type { Reason } from './reason.js';
import type { Version } from './version.js';

/** Fields every event has, whatever its status. */
export interface SportEventBase {
  readonly id: EventId;
  readonly sport: SportKey;
  readonly homeCompetitorId: CompetitorId;
  readonly awayCompetitorId: CompetitorId;
  /** Planned start. Stays meaningful after the event starts (scheduled vs. actual kick-off). */
  readonly startsAt: Instant;
  readonly externalRefs: readonly ExternalRef[];
  readonly metadata: Metadata;
  readonly version: Version;
  readonly createdAt: Instant;
  readonly updatedAt: Instant;
}

export interface ScheduledEvent extends SportEventBase {
  readonly status: 'scheduled';
}

/** Will not take place at `startsAt`; a new date is not known yet. */
export interface PostponedEvent extends SportEventBase {
  readonly status: 'postponed';
  readonly reason: Reason;
  readonly postponedAt: Instant;
}

export interface LiveEvent extends SportEventBase {
  readonly status: 'live';
  readonly startedAt: Instant;
}

export interface FinishedEvent extends SportEventBase {
  readonly status: 'finished';
  readonly startedAt: Instant;
  readonly finishedAt: Instant;
  readonly result: MatchResult;
}

/** Called off before it started. Terminal. */
export interface CancelledEvent extends SportEventBase {
  readonly status: 'cancelled';
  readonly reason: Reason;
  readonly cancelledAt: Instant;
}

/** Started but never completed (weather, crowd trouble). Terminal. */
export interface AbandonedEvent extends SportEventBase {
  readonly status: 'abandoned';
  readonly startedAt: Instant;
  readonly reason: Reason;
  readonly abandonedAt: Instant;
}

/**
 * The event aggregate as a discriminated union on `status`. Each state carries exactly the data
 * that is meaningful in it, so "a scheduled event with a result" or "a finished event without a
 * start time" cannot be constructed, let alone persisted.
 */
export type SportEvent =
  ScheduledEvent | PostponedEvent | LiveEvent | FinishedEvent | CancelledEvent | AbandonedEvent;

export type EventStatus = SportEvent['status'];

export type EventInStatus<S extends EventStatus> = Extract<SportEvent, { readonly status: S }>;
