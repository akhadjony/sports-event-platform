import type { EventView } from '../../application/ports/event-read-model.js';
import type { Competitor } from '../../domain/competitor/competitor.js';
import { assertNever } from '../../domain/shared/assert-never.js';
import { Instant } from '../../domain/shared/instant.js';
import type { CompetitorResponse } from '../schemas/competitor.js';
import type { EventResponse } from '../schemas/event.js';

const iso = Instant.toIso;

/**
 * Domain -> wire format. Written out field by field (no spreading of domain objects), so internal
 * fields can never leak into the public contract by accident.
 */
export function presentEvent({ event, home, away }: EventView): EventResponse {
  const base = {
    id: event.id,
    sport: event.sport,
    startsAt: iso(event.startsAt),
    home: { id: home.id, name: home.name },
    away: { id: away.id, name: away.name },
    externalRefs: event.externalRefs.map((ref) => ({
      provider: ref.provider,
      externalId: ref.externalId,
    })),
    metadata: event.metadata,
    version: event.version,
    createdAt: iso(event.createdAt),
    updatedAt: iso(event.updatedAt),
  };
  switch (event.status) {
    case 'scheduled':
      return { ...base, status: event.status };
    case 'postponed':
      return {
        ...base,
        status: event.status,
        reason: event.reason,
        postponedAt: iso(event.postponedAt),
      };
    case 'live':
      return { ...base, status: event.status, startedAt: iso(event.startedAt) };
    case 'finished':
      return {
        ...base,
        status: event.status,
        startedAt: iso(event.startedAt),
        finishedAt: iso(event.finishedAt),
        result: { home: event.result.home, away: event.result.away },
      };
    case 'cancelled':
      return {
        ...base,
        status: event.status,
        reason: event.reason,
        cancelledAt: iso(event.cancelledAt),
      };
    case 'abandoned':
      return {
        ...base,
        status: event.status,
        startedAt: iso(event.startedAt),
        reason: event.reason,
        abandonedAt: iso(event.abandonedAt),
      };
    default:
      return assertNever(event, 'Unhandled event status');
  }
}

export const presentCompetitor = (competitor: Competitor): CompetitorResponse => ({
  id: competitor.id,
  sport: competitor.sport,
  name: competitor.name,
  createdAt: iso(competitor.createdAt),
});
