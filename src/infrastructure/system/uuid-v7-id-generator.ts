import { v7 as uuidv7 } from 'uuid';
import type { IdGenerator } from '../../application/ports/id-generator.js';
import type { CompetitorId } from '../../domain/competitor/competitor-id.js';
import type { EventId } from '../../domain/event/event-id.js';

/**
 * UUIDv7: time-ordered, so new rows land at the right-hand edge of B-tree indexes (no random page
 * splits as with v4), yet still globally unique and not enumerable like a serial counter.
 */
export const uuidV7IdGenerator: IdGenerator = {
  eventId: () => uuidv7() as EventId,
  competitorId: () => uuidv7() as CompetitorId,
};
