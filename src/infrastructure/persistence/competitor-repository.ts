import { sql, type Kysely, type Selectable, type SqlBool } from 'kysely';
import type { DuplicateCompetitor } from '../../application/errors.js';
import type {
  CompetitorCursor,
  CompetitorListQuery,
  CompetitorRepository,
} from '../../application/ports/competitor-repository.js';
import type { Page } from '../../application/ports/page.js';
import { parseCompetitorId, type CompetitorId } from '../../domain/competitor/competitor-id.js';
import { parseCompetitorName } from '../../domain/competitor/competitor-name.js';
import type { Competitor } from '../../domain/competitor/competitor.js';
import { Instant } from '../../domain/shared/instant.js';
import { err, ok, type Result } from '../../domain/shared/result.js';
import { parseSportKey } from '../../domain/sport/sport-registry.js';
import type { Competitors, DB } from '../db/db-types.js';
import { violatedUniqueConstraint } from '../db/pg-errors.js';
import { rowReader } from './integrity-error.js';

function rowToCompetitor(row: Selectable<Competitors>): Competitor {
  const read = rowReader('competitors', row.id);
  return {
    id: read.parse('id', parseCompetitorId(row.id)),
    sport: read.parse('sport_key', parseSportKey(row.sport_key)),
    name: read.parse('name', parseCompetitorName(row.name)),
    createdAt: read.parse('created_at', Instant.fromDate(row.created_at)),
  };
}

export class KyselyCompetitorRepository implements CompetitorRepository {
  readonly #db: Kysely<DB>;

  constructor(db: Kysely<DB>) {
    this.#db = db;
  }

  async findById(id: CompetitorId): Promise<Competitor | undefined> {
    const row = await this.#db
      .selectFrom('competitors')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row === undefined ? undefined : rowToCompetitor(row);
  }

  async findByIds(ids: readonly CompetitorId[]): Promise<readonly Competitor[]> {
    if (ids.length === 0) return [];
    const rows = await this.#db
      .selectFrom('competitors')
      .selectAll()
      .where('id', 'in', ids)
      .execute();
    return rows.map(rowToCompetitor);
  }

  async insert(competitor: Competitor): Promise<Result<void, DuplicateCompetitor>> {
    try {
      await this.#db
        .insertInto('competitors')
        .values({
          id: competitor.id,
          sport_key: competitor.sport,
          name: competitor.name,
          created_at: Instant.toDate(competitor.createdAt),
        })
        .execute();
      return ok(undefined);
    } catch (error) {
      if (violatedUniqueConstraint(error) === 'competitors_sport_name_uq') {
        return err({ code: 'DUPLICATE_COMPETITOR' });
      }
      throw error;
    }
  }

  /**
   * Ordered by (sport_key, lower(name)), which is exactly the unique index, so every page is an
   * index range scan. The cursor carries the database's own case-folded name rather than a
   * JavaScript `toLowerCase()`, which can disagree with PostgreSQL for some Unicode input.
   */
  async list(query: CompetitorListQuery): Promise<Page<Competitor, CompetitorCursor>> {
    let select = this.#db
      .selectFrom('competitors')
      .selectAll()
      .select(sql<string>`lower(name)`.as('name_key'));
    if (query.sport !== undefined) select = select.where('sport_key', '=', query.sport);
    if (query.after !== undefined) {
      select = select.where(
        sql<SqlBool>`(sport_key, lower(name)) > (${query.after.sport}, ${query.after.nameKey})`,
      );
    }
    const rows = await select
      .orderBy('sport_key')
      .orderBy(sql`lower(name)`)
      .limit(query.limit + 1)
      .execute();

    const pageRows = rows.slice(0, query.limit);
    const items = pageRows.map(rowToCompetitor);
    const last = pageRows.at(-1);
    const lastItem = items.at(-1);
    return rows.length > query.limit && last !== undefined && lastItem !== undefined
      ? { items, nextCursor: { sport: lastItem.sport, nameKey: last.name_key } }
      : { items };
  }
}
