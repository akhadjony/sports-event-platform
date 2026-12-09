import type { Kysely } from 'kysely';
import { jsonArrayFrom } from 'kysely/helpers/postgres';
import type {
  DuplicateEvent,
  ExternalRefTaken,
  VersionMismatch,
} from '../../application/errors.js';
import type { EventRepository } from '../../application/ports/event-repository.js';
import type { EventId } from '../../domain/event/event-id.js';
import type { ScheduledEvent, SportEvent } from '../../domain/event/sport-event.js';
import type { Version } from '../../domain/event/version.js';
import { err, ok, type Result } from '../../domain/shared/result.js';
import type { DB } from '../db/db-types.js';
import { violatedUniqueConstraint } from '../db/pg-errors.js';
import { eventToRow, rowToEvent } from './event-row-mapper.js';

/**
 * Write-side repository for the event aggregate. It never opens a transaction itself: the use case
 * passes in a transaction-bound `Kysely` via the unit of work.
 */
export class KyselyEventRepository implements EventRepository {
  readonly #db: Kysely<DB>;

  constructor(db: Kysely<DB>) {
    this.#db = db;
  }

  async findById(id: EventId): Promise<SportEvent | undefined> {
    const row = await this.#db
      .selectFrom('events as e')
      .selectAll('e')
      .select((eb) =>
        jsonArrayFrom(
          eb
            .selectFrom('event_external_refs as r')
            .select(['r.provider', 'r.external_id'])
            .whereRef('r.event_id', '=', 'e.id'),
        ).as('external_refs'),
      )
      .where('e.id', '=', id)
      .executeTakeFirst();
    return row === undefined ? undefined : rowToEvent(row, row.external_refs);
  }

  async insert(event: ScheduledEvent): Promise<Result<void, DuplicateEvent | ExternalRefTaken>> {
    try {
      await this.#db.insertInto('events').values(eventToRow(event)).execute();
      if (event.externalRefs.length > 0) {
        await this.#db
          .insertInto('event_external_refs')
          .values(
            event.externalRefs.map((ref) => ({
              event_id: event.id,
              provider: ref.provider,
              external_id: ref.externalId,
            })),
          )
          .execute();
      }
      return ok(undefined);
    } catch (error) {
      const constraint = violatedUniqueConstraint(error);
      if (constraint === 'events_fixture_uq') return err({ code: 'DUPLICATE_EVENT' });
      if (constraint === 'event_external_refs_provider_external_id_uq') {
        return err({ code: 'EXTERNAL_REF_TAKEN' });
      }
      throw error;
    }
  }

  /**
   * Compare-and-set on `version`. The WHERE clause makes the check and the write one atomic
   * statement, so two concurrent writers holding the same version cannot both succeed.
   */
  async update(
    event: SportEvent,
    expectedVersion: Version,
  ): Promise<Result<void, VersionMismatch | DuplicateEvent>> {
    if (event.version !== expectedVersion + 1) {
      throw new Error(
        `Event ${event.id} must be exactly one version ahead of ${expectedVersion} (got ${event.version})`,
      );
    }
    const row = eventToRow(event);
    try {
      const result = await this.#db
        .updateTable('events')
        .set({
          starts_at: row.starts_at,
          status: row.status,
          started_at: row.started_at,
          finished_at: row.finished_at,
          postponed_at: row.postponed_at,
          cancelled_at: row.cancelled_at,
          abandoned_at: row.abandoned_at,
          home_score: row.home_score,
          away_score: row.away_score,
          status_reason: row.status_reason,
          metadata: row.metadata,
          version: row.version,
          updated_at: row.updated_at,
        })
        .where('id', '=', event.id)
        .where('version', '=', expectedVersion)
        .executeTakeFirst();
      return result.numUpdatedRows === 0n
        ? err({ code: 'VERSION_MISMATCH', expectedVersion })
        : ok(undefined);
    } catch (error) {
      if (violatedUniqueConstraint(error) === 'events_fixture_uq') {
        return err({ code: 'DUPLICATE_EVENT' });
      }
      throw error;
    }
  }
}
