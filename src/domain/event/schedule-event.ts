import type { Competitor } from '../competitor/competitor.js';
import type { Instant } from '../shared/instant.js';
import { err, ok, type Result } from '../shared/result.js';
import { validate, type ValidationFailed } from '../shared/validation.js';
import type { SportKey } from '../sport/sport-registry.js';
import type { CompetitorSportMismatch, SameCompetitor } from './errors.js';
import type { EventId } from './event-id.js';
import type { ExternalRef } from './external-ref.js';
import type { Transition } from './lifecycle.js';
import type { Metadata } from './metadata.js';
import type { ScheduledEvent } from './sport-event.js';
import { checkStartsAt } from './starts-at.js';
import { INITIAL_VERSION } from './version.js';

export interface ScheduleEventInput {
  readonly id: EventId;
  readonly sport: SportKey;
  /** Loaded competitors, not ids, so the sport-consistency invariant can be checked here. */
  readonly home: Competitor;
  readonly away: Competitor;
  readonly startsAt: Instant;
  readonly externalRefs: readonly ExternalRef[];
  readonly metadata: Metadata;
  readonly now: Instant;
}

export type ScheduleEventError = SameCompetitor | CompetitorSportMismatch | ValidationFailed;

/** The only way an event comes into existence: always `scheduled`, always version 1. */
export function scheduleEvent(
  input: ScheduleEventInput,
): Result<Transition<ScheduledEvent>, ScheduleEventError> {
  if (input.home.id === input.away.id) return err({ code: 'SAME_COMPETITOR' });

  for (const competitor of [input.home, input.away]) {
    if (competitor.sport !== input.sport) {
      return err({
        code: 'COMPETITOR_SPORT_MISMATCH',
        competitorId: competitor.id,
        expectedSport: input.sport,
        actualSport: competitor.sport,
      });
    }
  }

  const checked = validate({ startsAt: checkStartsAt(input.startsAt) });
  if (!checked.ok) return checked;

  const event: ScheduledEvent = {
    id: input.id,
    sport: input.sport,
    status: 'scheduled',
    homeCompetitorId: input.home.id,
    awayCompetitorId: input.away.id,
    startsAt: input.startsAt,
    externalRefs: input.externalRefs,
    metadata: input.metadata,
    version: INITIAL_VERSION,
    createdAt: input.now,
    updatedAt: input.now,
  };
  return ok({
    event,
    domainEvent: {
      type: 'sport_event.created',
      eventId: event.id,
      aggregateVersion: event.version,
      occurredAt: input.now,
      payload: {
        sport: event.sport,
        homeCompetitorId: event.homeCompetitorId,
        awayCompetitorId: event.awayCompetitorId,
        startsAt: event.startsAt,
      },
    },
  });
}
