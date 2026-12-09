import type { SportEventDomainEvent } from '../../domain/event/domain-events.js';

/** Appends domain events to the transactional outbox, inside the caller's unit of work. */
export interface OutboxWriter {
  append(event: SportEventDomainEvent): Promise<void>;
}
