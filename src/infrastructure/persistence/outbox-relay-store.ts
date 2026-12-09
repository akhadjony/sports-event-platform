import { sql, type Kysely, type Selectable } from 'kysely';
import type {
  DeliveryOutcome,
  OutboundMessage,
  OutboxRelayStore,
} from '../../application/ports/outbox-relay.js';
import { Instant } from '../../domain/shared/instant.js';
import type { JsonObject } from '../../domain/shared/json.js';
import type { DB, OutboxMessages } from '../db/db-types.js';
import { rowReader } from './integrity-error.js';

function toMessage(row: Selectable<OutboxMessages>): OutboundMessage {
  const read = rowReader('outbox_messages', row.id);
  return {
    id: row.id,
    aggregateType: row.aggregate_type,
    aggregateId: row.aggregate_id,
    aggregateVersion: row.aggregate_version,
    type: row.type,
    // Written by KyselyOutboxWriter from a JsonObject; jsonb preserves it.
    payload: row.payload as JsonObject,
    occurredAt: read.parse('occurred_at', Instant.fromDate(row.occurred_at)),
    attempts: row.attempts,
  };
}

export class KyselyOutboxRelayStore implements OutboxRelayStore {
  readonly #db: Kysely<DB>;

  constructor(db: Kysely<DB>) {
    this.#db = db;
  }

  /**
   * `FOR UPDATE SKIP LOCKED` lets any number of relays poll the same table: each claims a disjoint
   * set of rows without blocking on the others. The NOT EXISTS clause makes only the oldest
   * unpublished message of an aggregate eligible, so versions are delivered in order even across
   * relays, retries and dead letters.
   */
  claimAndDeliver(
    limit: number,
    now: Instant,
    deliver: (
      messages: readonly OutboundMessage[],
    ) => Promise<ReadonlyMap<string, DeliveryOutcome>>,
  ): Promise<number> {
    const nowDate = Instant.toDate(now);
    return this.#db.transaction().execute(async (trx) => {
      const rows = await trx
        .selectFrom('outbox_messages as m')
        .selectAll('m')
        .where('m.published_at', 'is', null)
        .where('m.dead_lettered_at', 'is', null)
        .where('m.available_at', '<=', nowDate)
        .where((eb) =>
          eb.not(
            eb.exists(
              eb
                .selectFrom('outbox_messages as earlier')
                .select(sql<number>`1`.as('one'))
                .whereRef('earlier.aggregate_type', '=', 'm.aggregate_type')
                .whereRef('earlier.aggregate_id', '=', 'm.aggregate_id')
                .whereRef('earlier.aggregate_version', '<', 'm.aggregate_version')
                .where('earlier.published_at', 'is', null),
            ),
          ),
        )
        .orderBy('m.occurred_at')
        .orderBy('m.id')
        .limit(limit)
        .forUpdate()
        .skipLocked()
        .execute();
      if (rows.length === 0) return 0;

      const outcomes = await deliver(rows.map(toMessage));

      const published = rows.filter((row) => outcomes.get(row.id)?.kind === 'published');
      if (published.length > 0) {
        await trx
          .updateTable('outbox_messages')
          .set((eb) => ({
            published_at: nowDate,
            attempts: eb('attempts', '+', 1),
            last_error: null,
          }))
          .where(
            'id',
            'in',
            published.map((row) => row.id),
          )
          .execute();
      }
      for (const row of rows) {
        const outcome = outcomes.get(row.id);
        if (outcome === undefined || outcome.kind === 'published') continue;
        await trx
          .updateTable('outbox_messages')
          .set((eb) => ({
            attempts: eb('attempts', '+', 1),
            last_error: outcome.error,
            ...(outcome.kind === 'retry'
              ? { available_at: Instant.toDate(outcome.retryAt) }
              : { dead_lettered_at: nowDate }),
          }))
          .where('id', '=', row.id)
          .execute();
      }
      return rows.length;
    });
  }

  async deletePublishedBefore(cutoff: Instant, limit: number): Promise<number> {
    const result = await this.#db
      .deleteFrom('outbox_messages')
      .where('id', 'in', (eb) =>
        eb
          .selectFrom('outbox_messages')
          .select('id')
          .where('published_at', '<', Instant.toDate(cutoff))
          .limit(limit),
      )
      .executeTakeFirst();
    return Number(result.numDeletedRows);
  }
}
