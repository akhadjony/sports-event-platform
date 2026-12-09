import type { CompetitorId } from '../competitor/competitor-id.js';
import type { ValidationFailed } from '../shared/validation.js';
import type { SportKey } from '../sport/sport-registry.js';
import type { CommandType } from './commands.js';
import type { EventStatus } from './sport-event.js';

export interface InvalidTransition {
  readonly code: 'INVALID_TRANSITION';
  readonly from: EventStatus;
  readonly command: CommandType;
}

export interface SameCompetitor {
  readonly code: 'SAME_COMPETITOR';
}

export interface CompetitorSportMismatch {
  readonly code: 'COMPETITOR_SPORT_MISMATCH';
  readonly competitorId: CompetitorId;
  readonly expectedSport: SportKey;
  readonly actualSport: SportKey;
}

export interface DrawNotAllowed {
  readonly code: 'DRAW_NOT_ALLOWED';
  readonly sport: SportKey;
}

/** Every business-rule violation the event aggregate can report. */
export type EventDomainError =
  InvalidTransition | SameCompetitor | CompetitorSportMismatch | DrawNotAllowed | ValidationFailed;
