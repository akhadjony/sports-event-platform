import type { SportEventDomainEvent } from '../../domain/event/domain-events.js';
import { assertNever } from '../../domain/shared/assert-never.js';
import { Instant } from '../../domain/shared/instant.js';
import type { JsonObject } from '../../domain/shared/json.js';

/**
 * The published contract for downstream consumers. It is versioned (`schemaVersion`) and built
 * field by field rather than by serialising domain objects, so an internal refactoring can never
 * silently change what other teams receive.
 */
export const INTEGRATION_SCHEMA_VERSION = 1;

const iso = Instant.toIso;

export function toIntegrationPayload(event: SportEventDomainEvent): JsonObject {
  const envelope = { schemaVersion: INTEGRATION_SCHEMA_VERSION };
  switch (event.type) {
    case 'sport_event.created':
      return {
        ...envelope,
        sport: event.payload.sport,
        homeCompetitorId: event.payload.homeCompetitorId,
        awayCompetitorId: event.payload.awayCompetitorId,
        startsAt: iso(event.payload.startsAt),
      };
    case 'sport_event.rescheduled':
      return {
        ...envelope,
        previousStartsAt: iso(event.payload.previousStartsAt),
        startsAt: iso(event.payload.startsAt),
        previousStatus: event.payload.previousStatus,
      };
    case 'sport_event.started':
      return { ...envelope, startedAt: iso(event.payload.startedAt) };
    case 'sport_event.finished':
      return {
        ...envelope,
        finishedAt: iso(event.payload.finishedAt),
        result: { home: event.payload.result.home, away: event.payload.result.away },
      };
    case 'sport_event.postponed':
    case 'sport_event.cancelled':
    case 'sport_event.abandoned':
      return { ...envelope, reason: event.payload.reason };
    default:
      return assertNever(event, 'Unhandled domain event');
  }
}
