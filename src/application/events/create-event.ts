import { parseCompetitorId, type CompetitorId } from '../../domain/competitor/competitor-id.js';
import type { CompetitorSportMismatch, SameCompetitor } from '../../domain/event/errors.js';
import type { EventId } from '../../domain/event/event-id.js';
import { parseExternalRefs, type ExternalRefInput } from '../../domain/event/external-ref.js';
import { parseMetadata } from '../../domain/event/metadata.js';
import { scheduleEvent } from '../../domain/event/schedule-event.js';
import { Instant } from '../../domain/shared/instant.js';
import { err, ok, type Result } from '../../domain/shared/result.js';
import { validate, type ValidationFailed } from '../../domain/shared/validation.js';
import { parseSportKey } from '../../domain/sport/sport-registry.js';
import type {
  DuplicateEvent,
  ExternalRefTaken,
  IdempotencyKeyReused,
  UnknownCompetitor,
} from '../errors.js';
import type { Clock } from '../ports/clock.js';
import type { EventReadModel, EventView } from '../ports/event-read-model.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type {
  IdempotencyKeyTaken,
  IdempotencyRecord,
  IdempotencyStore,
} from '../ports/idempotency-store.js';
import type { UnitOfWork } from '../ports/unit-of-work.js';
import { fingerprint } from '../shared/fingerprint.js';

/** Primitive input, as received from a transport. Everything is parsed before use. */
export interface CreateEventInput {
  readonly sport: string;
  readonly homeCompetitorId: string;
  readonly awayCompetitorId: string;
  /** RFC 3339 with an explicit offset. */
  readonly startsAt: string;
  readonly externalRefs?: readonly ExternalRefInput[] | undefined;
  readonly metadata?: unknown;
}

export interface CreateEventOptions {
  /** Makes retries safe: the same key + same request returns the originally created event. */
  readonly idempotencyKey?: string | undefined;
}

export interface CreateEventOutput {
  readonly view: EventView;
  /** True when this call replayed an earlier request with the same idempotency key. */
  readonly replayed: boolean;
}

export type CreateEventError =
  | ValidationFailed
  | UnknownCompetitor
  | SameCompetitor
  | CompetitorSportMismatch
  | DuplicateEvent
  | ExternalRefTaken
  | IdempotencyKeyReused;

export interface CreateEventDependencies {
  readonly unitOfWork: UnitOfWork;
  readonly idempotency: IdempotencyStore;
  readonly eventReadModel: EventReadModel;
  readonly clock: Clock;
  readonly ids: IdGenerator;
}

const IDEMPOTENCY_SCOPE = 'create-event';
const IDEMPOTENCY_KEY_MAX_LENGTH = 255;

const parseIdempotencyKey = (raw: string): Result<string, string> =>
  raw.length >= 1 && raw.length <= IDEMPOTENCY_KEY_MAX_LENGTH && /^[\x21-\x7e]+$/.test(raw)
    ? ok(raw)
    : err(`must be 1-${IDEMPOTENCY_KEY_MAX_LENGTH} visible ASCII characters`);

/**
 * Transaction boundary: idempotency claim + competitor check + event insert + outbox message, all
 * or nothing.
 *
 * Concurrency: the idempotency record is inserted FIRST. Two identical requests racing each other
 * serialise on its primary key; the loser's transaction fails, rolls back (taking nothing with it),
 * and then replays the winner's result. No check-then-insert race, no duplicate events.
 */
export async function createEvent(
  deps: CreateEventDependencies,
  input: CreateEventInput,
  options: CreateEventOptions = {},
): Promise<Result<CreateEventOutput, CreateEventError>> {
  const parsed = validate({
    sport: parseSportKey(input.sport),
    homeCompetitorId: parseCompetitorId(input.homeCompetitorId),
    awayCompetitorId: parseCompetitorId(input.awayCompetitorId),
    startsAt: Instant.fromIso(input.startsAt),
    externalRefs: parseExternalRefs(input.externalRefs ?? []),
    metadata: parseMetadata(input.metadata ?? {}),
    idempotencyKey:
      options.idempotencyKey === undefined
        ? ok(undefined)
        : parseIdempotencyKey(options.idempotencyKey),
  });
  if (!parsed.ok) return parsed;
  const { idempotencyKey, ...request } = parsed.value;

  const requestHash = fingerprint({ ...request, startsAt: Instant.toIso(request.startsAt) });
  const replay = async (
    record: IdempotencyRecord,
  ): Promise<Result<CreateEventOutput, IdempotencyKeyReused>> => {
    if (record.requestHash !== requestHash) return err({ code: 'IDEMPOTENCY_KEY_REUSED' });
    return ok({ view: await loadView(deps, record.resourceId as EventId), replayed: true });
  };

  if (idempotencyKey !== undefined) {
    const existing = await deps.idempotency.find(IDEMPOTENCY_SCOPE, idempotencyKey);
    if (existing !== undefined) return replay(existing);
  }

  const eventId = deps.ids.eventId();
  const now = deps.clock.now();
  const outcome = await deps.unitOfWork.run(
    async (tx): Promise<Result<EventId, CreateEventError | IdempotencyKeyTaken>> => {
      if (idempotencyKey !== undefined) {
        const claimed = await tx.idempotency.save({
          scope: IDEMPOTENCY_SCOPE,
          key: idempotencyKey,
          requestHash,
          resourceId: eventId,
          createdAt: now,
        });
        if (!claimed.ok) return claimed;
      }

      const competitors = await tx.competitors.findByIds([
        request.homeCompetitorId,
        request.awayCompetitorId,
      ]);
      const find = (id: CompetitorId) => competitors.find((competitor) => competitor.id === id);
      const home = find(request.homeCompetitorId);
      if (home === undefined) {
        return err(unknownCompetitor(request.homeCompetitorId, 'homeCompetitorId'));
      }
      const away = find(request.awayCompetitorId);
      if (away === undefined) {
        return err(unknownCompetitor(request.awayCompetitorId, 'awayCompetitorId'));
      }

      const scheduled = scheduleEvent({ id: eventId, ...request, home, away, now });
      if (!scheduled.ok) return scheduled;

      const inserted = await tx.events.insert(scheduled.value.event);
      if (!inserted.ok) return inserted;
      await tx.outbox.append(scheduled.value.domainEvent);
      return ok(eventId);
    },
  );

  if (!outcome.ok) {
    if (outcome.error.code !== 'IDEMPOTENCY_KEY_TAKEN') return err(outcome.error);
    // A concurrent request with the same key committed first: answer as it did.
    const winner = await deps.idempotency.find(IDEMPOTENCY_SCOPE, idempotencyKey ?? '');
    if (winner === undefined) throw new Error('Idempotency key reported taken but not found');
    return replay(winner);
  }
  return ok({ view: await loadView(deps, outcome.value), replayed: false });
}

const unknownCompetitor = (
  competitorId: CompetitorId,
  field: UnknownCompetitor['field'],
): UnknownCompetitor => ({ code: 'UNKNOWN_COMPETITOR', competitorId, field });

async function loadView(deps: CreateEventDependencies, id: EventId): Promise<EventView> {
  const view = await deps.eventReadModel.getById(id);
  if (view === undefined) throw new Error(`Event ${id} was created but cannot be read back`);
  return view;
}
