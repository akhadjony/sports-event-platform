import { sql, type Kysely, type SqlBool } from 'kysely';
import { jsonArrayFrom } from 'kysely/helpers/postgres';
import type {
  EventCursor,
  EventListQuery,
  EventReadModel,
  EventView,
} from '../../application/ports/event-read-model.js';
import type { Page } from '../../application/ports/page.js';
import { parseCompetitorName } from '../../domain/competitor/competitor-name.js';
import type { EventId } from '../../domain/event/event-id.js';
import type { ExternalId, ProviderKey } from '../../domain/event/external-ref.js';
import { Instant } from '../../domain/shared/instant.js';
import type { DB } from '../db/db-types.js';
import { rowToEvent, type EventRow, type ExternalRefRow } from './event-row-mapper.js';
import { rowReader } from './integrity-error.js';

/**
 * Read model for consumers. Every method is ONE SQL statement: competitor names come from joins
 * and external references from a correlated `json_agg` subquery, so reading a page of N events never
 * costs N+1 round trips.
 *
 * Pagination is keyset-based on (starts_at, id): the cost of a page is independent of its depth,
 * and rows inserted concurrently never shift or duplicate entries on later pages (OFFSET would).
 */
export class KyselyEventReadModel implements EventReadModel {
  readonly #db: Kysely<DB>;

  constructor(db: Kysely<DB>) {
    this.#db = db;
  }

  async getById(id: EventId): Promise<EventView | undefined> {
    const row = await this.#views().where('e.id', '=', id).executeTakeFirst();
    return row === undefined ? undefined : toView(row);
  }

  async getByExternalRef(
    provider: ProviderKey,
    externalId: ExternalId,
  ): Promise<EventView | undefined> {
    const row = await this.#views()
      .where('e.id', 'in', (eb) =>
        eb
          .selectFrom('event_external_refs')
          .select('event_id')
          .where('provider', '=', provider)
          .where('external_id', '=', externalId),
      )
      .executeTakeFirst();
    return row === undefined ? undefined : toView(row);
  }

  async list(query: EventListQuery): Promise<Page<EventView, EventCursor>> {
    const { sport, statuses, competitorId, from, to, after, order, limit } = query;
    let select = this.#views();
    if (sport !== undefined) select = select.where('e.sport_key', '=', sport);
    if (statuses !== undefined && statuses.length > 0) {
      select = select.where('e.status', 'in', statuses);
    }
    if (competitorId !== undefined) {
      select = select.where((eb) =>
        eb.or([
          eb('e.home_competitor_id', '=', competitorId),
          eb('e.away_competitor_id', '=', competitorId),
        ]),
      );
    }
    if (from !== undefined) select = select.where('e.starts_at', '>=', Instant.toDate(from));
    if (to !== undefined) select = select.where('e.starts_at', '<', Instant.toDate(to));
    if (after !== undefined) {
      // Row-value comparison matches the composite index order exactly.
      const comparison = order === 'asc' ? sql.raw('>') : sql.raw('<');
      select = select.where(
        sql<SqlBool>`(e.starts_at, e.id) ${comparison} (${Instant.toDate(after.startsAt)}::timestamptz, ${after.id}::uuid)`,
      );
    }

    // Fetch one extra row to learn whether another page exists, without a COUNT(*).
    const rows = await select
      .orderBy('e.starts_at', order)
      .orderBy('e.id', order)
      .limit(limit + 1)
      .execute();

    const items = rows.slice(0, limit).map(toView);
    const last = items.at(-1);
    return rows.length > limit && last !== undefined
      ? { items, nextCursor: { startsAt: last.event.startsAt, id: last.event.id } }
      : { items };
  }

  #views() {
    return this.#db
      .selectFrom('events as e')
      .innerJoin('competitors as h', 'h.id', 'e.home_competitor_id')
      .innerJoin('competitors as a', 'a.id', 'e.away_competitor_id')
      .selectAll('e')
      .select(['h.name as home_name', 'a.name as away_name'])
      .select((eb) =>
        jsonArrayFrom(
          eb
            .selectFrom('event_external_refs as r')
            .select(['r.provider', 'r.external_id'])
            .whereRef('r.event_id', '=', 'e.id'),
        ).as('external_refs'),
      );
  }
}

type ViewRow = EventRow & {
  readonly home_name: string;
  readonly away_name: string;
  readonly external_refs: readonly ExternalRefRow[];
};

function toView(row: ViewRow): EventView {
  const event = rowToEvent(row, row.external_refs);
  const read = rowReader('competitors', `${event.homeCompetitorId}/${event.awayCompetitorId}`);
  return {
    event,
    home: {
      id: event.homeCompetitorId,
      name: read.parse('name', parseCompetitorName(row.home_name)),
    },
    away: {
      id: event.awayCompetitorId,
      name: read.parse('name', parseCompetitorName(row.away_name)),
    },
  };
}
