import type { CompetitorId } from '../../domain/competitor/competitor-id.js';
import type { Competitor } from '../../domain/competitor/competitor.js';
import type { Result } from '../../domain/shared/result.js';
import type { SportKey } from '../../domain/sport/sport-registry.js';
import type { DuplicateCompetitor } from '../errors.js';
import type { Page } from './page.js';

export interface CompetitorCursor {
  readonly sport: SportKey;
  /** The database's case-folded name, so the cursor matches the index ordering exactly. */
  readonly nameKey: string;
}

export interface CompetitorListQuery {
  readonly sport?: SportKey;
  readonly limit: number;
  readonly after?: CompetitorCursor;
}

export interface CompetitorRepository {
  findById(id: CompetitorId): Promise<Competitor | undefined>;
  /** One round trip for several ids (never N queries for N ids). */
  findByIds(ids: readonly CompetitorId[]): Promise<readonly Competitor[]>;
  insert(competitor: Competitor): Promise<Result<void, DuplicateCompetitor>>;
  /** Ordered by sport, then case-insensitive name. */
  list(query: CompetitorListQuery): Promise<Page<Competitor, CompetitorCursor>>;
}
