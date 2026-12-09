import type { Kysely } from 'kysely';
import type {
  IdempotencyKeyTaken,
  IdempotencyRecord,
  IdempotencyStore,
} from '../../application/ports/idempotency-store.js';
import { Instant } from '../../domain/shared/instant.js';
import { err, ok, type Result } from '../../domain/shared/result.js';
import type { DB } from '../db/db-types.js';
import { violatedUniqueConstraint } from '../db/pg-errors.js';
import { rowReader } from './integrity-error.js';

export class KyselyIdempotencyStore implements IdempotencyStore {
  readonly #db: Kysely<DB>;

  constructor(db: Kysely<DB>) {
    this.#db = db;
  }

  async find(scope: string, key: string): Promise<IdempotencyRecord | undefined> {
    const row = await this.#db
      .selectFrom('idempotency_keys')
      .selectAll()
      .where('scope', '=', scope)
      .where('key', '=', key)
      .executeTakeFirst();
    if (row === undefined) return undefined;
    const read = rowReader('idempotency_keys', `${scope}/${key}`);
    return {
      scope: row.scope,
      key: row.key,
      requestHash: row.request_hash,
      resourceId: row.resource_id,
      createdAt: read.parse('created_at', Instant.fromDate(row.created_at)),
    };
  }

  /**
   * Relies on the primary key, not on a prior SELECT: two concurrent requests with the same key
   * serialise on the unique index and exactly one of them wins.
   */
  async save(record: IdempotencyRecord): Promise<Result<void, IdempotencyKeyTaken>> {
    try {
      await this.#db
        .insertInto('idempotency_keys')
        .values({
          scope: record.scope,
          key: record.key,
          request_hash: record.requestHash,
          resource_id: record.resourceId,
          created_at: Instant.toDate(record.createdAt),
        })
        .execute();
      return ok(undefined);
    } catch (error) {
      if (violatedUniqueConstraint(error) === 'idempotency_keys_pk') {
        return err({ code: 'IDEMPOTENCY_KEY_TAKEN' });
      }
      throw error;
    }
  }

  async deleteCreatedBefore(cutoff: Instant, limit: number): Promise<number> {
    const result = await this.#db
      .deleteFrom('idempotency_keys')
      .where((eb) =>
        eb(
          eb.refTuple('scope', 'key'),
          'in',
          eb
            .selectFrom('idempotency_keys')
            .select(['scope', 'key'])
            .where('created_at', '<', Instant.toDate(cutoff))
            .limit(limit)
            .$asTuple('scope', 'key'),
        ),
      )
      .executeTakeFirst();
    return Number(result.numDeletedRows);
  }
}
