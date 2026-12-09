import type { EventDomainError } from '../domain/event/errors.js';
import type { ValidationFailed } from '../domain/shared/validation.js';

export interface EventNotFound {
  readonly code: 'EVENT_NOT_FOUND';
  /** The id or external reference that was looked up. */
  readonly reference: string;
}

export interface CompetitorNotFound {
  readonly code: 'COMPETITOR_NOT_FOUND';
  readonly competitorId: string;
}

/** A competitor referenced in a request body does not exist (as opposed to a missing URL resource). */
export interface UnknownCompetitor {
  readonly code: 'UNKNOWN_COMPETITOR';
  readonly competitorId: string;
  readonly field: 'homeCompetitorId' | 'awayCompetitorId';
}

/** The caller's copy is stale: someone else changed the event since it was read. */
export interface VersionMismatch {
  readonly code: 'VERSION_MISMATCH';
  readonly expectedVersion: number;
  readonly currentVersion?: number;
}

export interface DuplicateEvent {
  readonly code: 'DUPLICATE_EVENT';
}

export interface DuplicateCompetitor {
  readonly code: 'DUPLICATE_COMPETITOR';
}

export interface ExternalRefTaken {
  readonly code: 'EXTERNAL_REF_TAKEN';
}

/** The same Idempotency-Key was sent earlier with a different request body. */
export interface IdempotencyKeyReused {
  readonly code: 'IDEMPOTENCY_KEY_REUSED';
}

/**
 * Every expected failure a use case can return. The HTTP layer maps each `code` to a status in one
 * exhaustive table, so adding a member here without deciding its status does not compile.
 */
export type ApplicationError =
  | EventDomainError
  | ValidationFailed
  | EventNotFound
  | CompetitorNotFound
  | UnknownCompetitor
  | VersionMismatch
  | DuplicateEvent
  | DuplicateCompetitor
  | ExternalRefTaken
  | IdempotencyKeyReused;

export type ApplicationErrorCode = ApplicationError['code'];
