/**
 * Builders that persist through the real adapters, for integration tests.
 */
import { parseCompetitorName } from '../../src/domain/competitor/competitor-name.js';
import { registerCompetitor, type Competitor } from '../../src/domain/competitor/competitor.js';
import type { ExternalRef } from '../../src/domain/event/external-ref.js';
import { applyCommand } from '../../src/domain/event/lifecycle.js';
import { parseReason } from '../../src/domain/event/reason.js';
import { scheduleEvent } from '../../src/domain/event/schedule-event.js';
import { parseScore } from '../../src/domain/event/score.js';
import type { EventCommand } from '../../src/domain/event/commands.js';
import type {
  EventStatus,
  ScheduledEvent,
  SportEvent,
} from '../../src/domain/event/sport-event.js';
import { Instant } from '../../src/domain/shared/instant.js';
import { unwrap } from '../../src/domain/shared/result.js';
import type { SportKey } from '../../src/domain/sport/sport-registry.js';
import type { Database } from '../../src/infrastructure/db/database.js';
import { KyselyCompetitorRepository } from '../../src/infrastructure/persistence/competitor-repository.js';
import { KyselyEventRepository } from '../../src/infrastructure/persistence/event-repository.js';
import { anEventId, aCompetitorId, T0 } from './domain-builders.js';

let nameSequence = 0;

export async function persistCompetitor(
  db: Database,
  sport: SportKey = 'football',
  name = `Club ${++nameSequence}`,
): Promise<Competitor> {
  const competitor = registerCompetitor({
    id: aCompetitorId(),
    sport,
    name: unwrap(parseCompetitorName(name)),
    now: T0,
  });
  unwrap(await new KyselyCompetitorRepository(db).insert(competitor));
  return competitor;
}

export interface PersistEventOptions {
  readonly sport?: SportKey;
  readonly startsAt?: Instant;
  readonly home?: Competitor;
  readonly away?: Competitor;
  readonly externalRefs?: readonly ExternalRef[];
}

export async function persistScheduledEvent(
  db: Database,
  options: PersistEventOptions = {},
): Promise<ScheduledEvent> {
  const sport = options.sport ?? 'football';
  const { event } = unwrap(
    scheduleEvent({
      id: anEventId(),
      sport,
      home: options.home ?? (await persistCompetitor(db, sport)),
      away: options.away ?? (await persistCompetitor(db, sport)),
      startsAt: options.startsAt ?? unwrap(Instant.fromIso('2025-07-18T16:30:00Z')),
      externalRefs: options.externalRefs ?? [],
      metadata: { source: 'fixture' },
      now: T0,
    }),
  );
  unwrap(await new KyselyEventRepository(db).insert(event));
  return event;
}

const PATH_TO: Record<EventStatus, readonly EventCommand['type'][]> = {
  scheduled: [],
  postponed: ['postpone'],
  live: ['start'],
  finished: ['start', 'finish'],
  cancelled: ['cancel'],
  abandoned: ['start', 'abandon'],
};

export function commandOf(type: EventCommand['type']): EventCommand {
  const reason = unwrap(parseReason('Fixture reason'));
  switch (type) {
    case 'start':
      return { type };
    case 'postpone':
    case 'cancel':
    case 'abandon':
      return { type, reason };
    case 'reschedule':
      return { type, startsAt: unwrap(Instant.fromIso('2025-09-01T16:30:00Z')) };
    case 'finish':
      return { type, result: { home: unwrap(parseScore(2)), away: unwrap(parseScore(1)) } };
  }
}

/** Persists an event and walks it to `status` through real repository updates. */
export async function persistEventIn(
  db: Database,
  status: EventStatus,
  options: PersistEventOptions = {},
): Promise<SportEvent> {
  let event: SportEvent = await persistScheduledEvent(db, options);
  const repository = new KyselyEventRepository(db);
  let clock = unwrap(Instant.fromIso('2025-07-18T16:30:00Z'));
  for (const type of PATH_TO[status]) {
    clock = unwrap(Instant.fromEpochMs(clock + 60 * 60 * 1000));
    const next: SportEvent = unwrap(applyCommand(event, commandOf(type), clock)).event;
    unwrap(await repository.update(next, event.version));
    event = next;
  }
  return event;
}
