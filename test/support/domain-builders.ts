/**
 * Test-data builders. They go through the real domain functions (never object literals cast to a
 * type), so every fixture is a state the domain can actually reach.
 */
import { parseCompetitorId, type CompetitorId } from '../../src/domain/competitor/competitor-id.js';
import { parseCompetitorName } from '../../src/domain/competitor/competitor-name.js';
import { registerCompetitor, type Competitor } from '../../src/domain/competitor/competitor.js';
import { parseEventId, type EventId } from '../../src/domain/event/event-id.js';
import { abandon, cancel, finish, postpone, start } from '../../src/domain/event/lifecycle.js';
import { parseReason, type Reason } from '../../src/domain/event/reason.js';
import { scheduleEvent } from '../../src/domain/event/schedule-event.js';
import { parseScore } from '../../src/domain/event/score.js';
import type {
  EventInStatus,
  EventStatus,
  ScheduledEvent,
} from '../../src/domain/event/sport-event.js';
import { Instant } from '../../src/domain/shared/instant.js';
import { unwrap } from '../../src/domain/shared/result.js';
import type { SportKey } from '../../src/domain/sport/sport-registry.js';

let sequence = 0;
const nextHex = (): string => (++sequence).toString(16).padStart(12, '0');

export const anEventId = (): EventId =>
  unwrap(parseEventId(`0198f7b2-0000-7000-8000-${nextHex()}`));
export const aCompetitorId = (): CompetitorId =>
  unwrap(parseCompetitorId(`0198f7b2-1111-7000-8000-${nextHex()}`));

export const at = (iso: string): Instant => unwrap(Instant.fromIso(iso));
export const aReason = (text = 'Waterlogged pitch'): Reason => unwrap(parseReason(text));

export const T0 = at('2025-07-01T10:00:00Z');
export const KICK_OFF = at('2025-07-18T16:30:00Z');

export function aCompetitor(
  sport: SportKey = 'football',
  name = `Team ${sequence + 1}`,
): Competitor {
  return registerCompetitor({
    id: aCompetitorId(),
    sport,
    name: unwrap(parseCompetitorName(name)),
    now: T0,
  });
}

export interface ScheduledEventOptions {
  readonly sport?: SportKey;
  readonly startsAt?: Instant;
  readonly now?: Instant;
}

export function aScheduledEvent(options: ScheduledEventOptions = {}): ScheduledEvent {
  const sport = options.sport ?? 'football';
  return unwrap(
    scheduleEvent({
      id: anEventId(),
      sport,
      home: aCompetitor(sport),
      away: aCompetitor(sport),
      startsAt: options.startsAt ?? KICK_OFF,
      externalRefs: [],
      metadata: {},
      now: options.now ?? T0,
    }),
  ).event;
}

/** Builds an event in any status by walking the lifecycle from `scheduled`. */
export function anEventIn<S extends EventStatus>(
  status: S,
  options: ScheduledEventOptions = {},
): EventInStatus<S> {
  const scheduled = aScheduledEvent(options);
  const now = KICK_OFF;
  const later = at('2025-07-18T18:30:00Z');
  const reached = (() => {
    switch (status) {
      case 'scheduled':
        return scheduled;
      case 'postponed':
        return postpone(scheduled, aReason(), now).event;
      case 'live':
        return start(scheduled, now).event;
      case 'finished': {
        const result = { home: unwrap(parseScore(2)), away: unwrap(parseScore(1)) };
        return unwrap(finish(start(scheduled, now).event, result, later)).event;
      }
      case 'cancelled':
        return cancel(scheduled, aReason('Security concerns'), now).event;
      case 'abandoned':
        return abandon(start(scheduled, now).event, aReason('Floodlight failure'), later).event;
      default:
        throw new Error(`Unknown status ${String(status)}`);
    }
  })();
  if (reached.status !== status)
    throw new Error(`Builder reached ${reached.status}, not ${status}`);
  return reached as EventInStatus<S>;
}
