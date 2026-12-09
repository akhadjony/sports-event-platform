import type { CompetitorId } from '../../domain/competitor/competitor-id.js';
import type { CompetitorName } from '../../domain/competitor/competitor-name.js';
import type { EventId } from '../../domain/event/event-id.js';
import type { ExternalId, ProviderKey } from '../../domain/event/external-ref.js';
import type { EventStatus, SportEvent } from '../../domain/event/sport-event.js';
import type { Instant } from '../../domain/shared/instant.js';
import type { SportKey } from '../../domain/sport/sport-registry.js';
import type { Page } from './page.js';

export interface CompetitorSummary {
  readonly id: CompetitorId;
  readonly name: CompetitorName;
}

/**
 * Read model for consumers: the aggregate plus the data a client needs to render it (competitor
 * names), fetched in ONE query. The aggregate itself only references competitors by id.
 */
export interface EventView {
  readonly event: SportEvent;
  readonly home: CompetitorSummary;
  readonly away: CompetitorSummary;
}

export type SortOrder = 'asc' | 'desc';

/** Position after the last row of a page, by the (starts_at, id) sort key. */
export interface EventCursor {
  readonly startsAt: Instant;
  readonly id: EventId;
}

export interface EventListQuery {
  readonly sport?: SportKey;
  readonly statuses?: readonly EventStatus[];
  readonly competitorId?: CompetitorId;
  /** Inclusive lower bound on startsAt. */
  readonly from?: Instant;
  /** Exclusive upper bound on startsAt. */
  readonly to?: Instant;
  readonly order: SortOrder;
  readonly limit: number;
  readonly after?: EventCursor;
}

export interface EventReadModel {
  getById(id: EventId): Promise<EventView | undefined>;
  getByExternalRef(provider: ProviderKey, externalId: ExternalId): Promise<EventView | undefined>;
  list(query: EventListQuery): Promise<Page<EventView, EventCursor>>;
}
