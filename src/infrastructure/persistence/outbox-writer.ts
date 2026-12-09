import type { Kysely } from 'kysely';
import { v7 as uuidv7 } from 'uuid';
import type { OutboxWriter } from '../../application/ports/outbox.js';
import type { SportEventDomainEvent } from '../../domain/event/domain-events.js';
import { Instant } from '../../domain/shared/instant.js';
import type { DB, Json } from '../db/db-types.js';
import { toIntegrationPayload } from '../messaging/integration-event.js';

/**
 * Transactional outbox. Writing the message in the same transaction as the state change removes the
 * dual-write problem: there is no window in which the database changed but the message was lost,
 * or a message was published for a change that rolled back.
 */
export class KyselyOutboxWriter implements OutboxWriter {
  readonly #db: Kysely<DB>;

  constructor(db: Kysely<DB>) {
    this.#db = db;
  }

  async append(event: SportEventDomainEvent): Promise<void> {
    const occurredAt = Instant.toDate(event.occurredAt);
    await this.#db
      .insertInto('outbox_messages')
      .values({
        id: uuidv7(),
        aggregate_type: 'sport_event',
        aggregate_id: event.eventId,
        aggregate_version: event.aggregateVersion,
        type: event.type,
        payload: toIntegrationPayload(event) as Json,
        occurred_at: occurredAt,
        available_at: occurredAt,
      })
      .execute();
  }
}
