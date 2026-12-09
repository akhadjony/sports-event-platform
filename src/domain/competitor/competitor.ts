import type { Instant } from '../shared/instant.js';
import type { SportKey } from '../sport/sport-registry.js';
import type { CompetitorId } from './competitor-id.js';
import type { CompetitorName } from './competitor-name.js';

/**
 * A team (or, in future formats, an athlete) that takes part in events. It belongs to exactly one
 * sport: "Salzburg" in football and "Salzburg" in ice hockey are different competitors.
 */
export interface Competitor {
  readonly id: CompetitorId;
  readonly sport: SportKey;
  readonly name: CompetitorName;
  readonly createdAt: Instant;
}

export interface RegisterCompetitorInput {
  readonly id: CompetitorId;
  readonly sport: SportKey;
  readonly name: CompetitorName;
  readonly now: Instant;
}

export function registerCompetitor(input: RegisterCompetitorInput): Competitor {
  return { id: input.id, sport: input.sport, name: input.name, createdAt: input.now };
}
