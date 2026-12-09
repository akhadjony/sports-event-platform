import type { EventId } from '../../domain/event/event-id.js';
import type { ScheduledEvent, SportEvent } from '../../domain/event/sport-event.js';
import type { Version } from '../../domain/event/version.js';
import type { Result } from '../../domain/shared/result.js';
import type { DuplicateEvent, ExternalRefTaken, VersionMismatch } from '../errors.js';

/** Write-side access to the event aggregate. Always used inside a unit of work. */
export interface EventRepository {
  findById(id: EventId): Promise<SportEvent | undefined>;
  insert(event: ScheduledEvent): Promise<Result<void, DuplicateEvent | ExternalRefTaken>>;
  /**
   * Optimistic concurrency: succeeds only if the stored version still equals `expectedVersion`.
   * Never "last write wins".
   */
  update(
    event: SportEvent,
    expectedVersion: Version,
  ): Promise<Result<void, VersionMismatch | DuplicateEvent>>;
}
