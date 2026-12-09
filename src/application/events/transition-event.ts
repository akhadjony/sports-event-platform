import type { EventCommand } from '../../domain/event/commands.js';
import type { EventDomainError } from '../../domain/event/errors.js';
import { parseEventId } from '../../domain/event/event-id.js';
import { applyCommand } from '../../domain/event/lifecycle.js';
import type { MatchResult } from '../../domain/event/match-result.js';
import { parseReason } from '../../domain/event/reason.js';
import { parseScore } from '../../domain/event/score.js';
import { parseVersion } from '../../domain/event/version.js';
import { assertNever } from '../../domain/shared/assert-never.js';
import { Instant } from '../../domain/shared/instant.js';
import { err, map, ok, type Result } from '../../domain/shared/result.js';
import {
  validate,
  validationFailed,
  type ValidationFailed,
  type ValidationIssue,
} from '../../domain/shared/validation.js';
import type { DuplicateEvent, EventNotFound, VersionMismatch } from '../errors.js';
import type { Clock } from '../ports/clock.js';
import type { EventReadModel, EventView } from '../ports/event-read-model.js';
import type { UnitOfWork } from '../ports/unit-of-work.js';

/** Wire format of a lifecycle command: a discriminated union on `action`. */
export type TransitionCommandInput =
  | { readonly action: 'start' }
  | { readonly action: 'postpone'; readonly reason: string }
  | { readonly action: 'reschedule'; readonly startsAt: string }
  | { readonly action: 'cancel'; readonly reason: string }
  | { readonly action: 'finish'; readonly result: { readonly home: number; readonly away: number } }
  | { readonly action: 'abandon'; readonly reason: string };

export interface TransitionEventInput {
  readonly eventId: string;
  /** The version the caller last saw (HTTP: If-Match). */
  readonly expectedVersion: number;
  readonly command: TransitionCommandInput;
}

export type TransitionEventError =
  ValidationFailed | EventNotFound | VersionMismatch | DuplicateEvent | EventDomainError;

export interface TransitionEventDependencies {
  readonly unitOfWork: UnitOfWork;
  readonly eventReadModel: EventReadModel;
  readonly clock: Clock;
}

function parseResult(input: {
  home: number;
  away: number;
}): Result<MatchResult, ValidationIssue[]> {
  const parsed = validate({ home: parseScore(input.home), away: parseScore(input.away) });
  return parsed.ok ? ok(parsed.value) : err([...parsed.error.issues]);
}

function parseCommand(input: TransitionCommandInput): Result<EventCommand, ValidationFailed> {
  switch (input.action) {
    case 'start':
      return ok({ type: 'start' });
    case 'postpone':
    case 'cancel':
    case 'abandon': {
      const type = input.action;
      return map(validate({ reason: parseReason(input.reason) }), ({ reason }) => ({
        type,
        reason,
      }));
    }
    case 'reschedule':
      return map(validate({ startsAt: Instant.fromIso(input.startsAt) }), ({ startsAt }) => ({
        type: 'reschedule' as const,
        startsAt,
      }));
    case 'finish':
      return map(validate({ result: parseResult(input.result) }), ({ result }) => ({
        type: 'finish' as const,
        result,
      }));
    default:
      return assertNever(input, 'Unknown transition action');
  }
}

/**
 * Transaction boundary: load -> check version -> apply domain transition -> compare-and-set update
 * -> outbox message. The early version check gives a precise error; the compare-and-set in the
 * UPDATE is what actually guarantees no lost update when two writers race.
 */
export async function transitionEvent(
  deps: TransitionEventDependencies,
  input: TransitionEventInput,
): Promise<Result<EventView, TransitionEventError>> {
  const identity = validate({
    eventId: parseEventId(input.eventId),
    expectedVersion: parseVersion(input.expectedVersion),
  });
  const command = parseCommand(input.command);
  if (!identity.ok || !command.ok) {
    return err(
      validationFailed([
        ...(identity.ok ? [] : identity.error.issues),
        ...(command.ok ? [] : command.error.issues),
      ]),
    );
  }
  const { eventId, expectedVersion } = identity.value;

  const outcome = await deps.unitOfWork.run(
    async (tx): Promise<Result<void, TransitionEventError>> => {
      const event = await tx.events.findById(eventId);
      if (event === undefined) return err({ code: 'EVENT_NOT_FOUND', reference: eventId });
      if (event.version !== expectedVersion) {
        return err({ code: 'VERSION_MISMATCH', expectedVersion, currentVersion: event.version });
      }
      const transition = applyCommand(event, command.value, deps.clock.now());
      if (!transition.ok) return transition;

      const saved = await tx.events.update(transition.value.event, event.version);
      if (!saved.ok) return saved;
      await tx.outbox.append(transition.value.domainEvent);
      return ok(undefined);
    },
  );
  if (!outcome.ok) return outcome;

  const view = await deps.eventReadModel.getById(eventId);
  if (view === undefined) throw new Error(`Event ${eventId} disappeared after an update`);
  return ok(view);
}
