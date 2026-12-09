import type { Selectable } from 'kysely';
import { parseCompetitorId } from '../../domain/competitor/competitor-id.js';
import { parseEventId } from '../../domain/event/event-id.js';
import { parseExternalRefs } from '../../domain/event/external-ref.js';
import { EVENT_STATUSES } from '../../domain/event/lifecycle.js';
import { parseMetadata } from '../../domain/event/metadata.js';
import { parseReason } from '../../domain/event/reason.js';
import { parseScore } from '../../domain/event/score.js';
import type { EventStatus, SportEvent, SportEventBase } from '../../domain/event/sport-event.js';
import { parseVersion } from '../../domain/event/version.js';
import { assertNever } from '../../domain/shared/assert-never.js';
import { Instant } from '../../domain/shared/instant.js';
import { err, ok, type Result } from '../../domain/shared/result.js';
import { parseSportKey } from '../../domain/sport/sport-registry.js';
import type { Events, Json } from '../db/db-types.js';
import { rowReader } from './integrity-error.js';

export { PersistenceIntegrityError } from './integrity-error.js';

export type EventRow = Selectable<Events>;

export interface ExternalRefRow {
  readonly provider: string;
  readonly external_id: string;
}

const parseStatus = (raw: string): Result<EventStatus, string> =>
  (EVENT_STATUSES as readonly string[]).includes(raw)
    ? ok(raw as EventStatus)
    : err(`unknown status "${raw}"`);

const toDate = (instant: Instant): Date => Instant.toDate(instant);

/**
 * Domain -> row. The flat row has one nullable column per state-specific field; every column that
 * does not belong to the event's state is written as NULL, which the CHECK constraints verify.
 */
export function eventToRow(event: SportEvent): EventRow {
  const row: EventRow = {
    id: event.id,
    sport_key: event.sport,
    home_competitor_id: event.homeCompetitorId,
    away_competitor_id: event.awayCompetitorId,
    starts_at: toDate(event.startsAt),
    status: event.status,
    started_at: null,
    finished_at: null,
    postponed_at: null,
    cancelled_at: null,
    abandoned_at: null,
    home_score: null,
    away_score: null,
    status_reason: null,
    // The domain's JSON type is deeply readonly; the driver only serialises it.
    metadata: event.metadata as Json,
    version: event.version,
    created_at: toDate(event.createdAt),
    updated_at: toDate(event.updatedAt),
  };
  switch (event.status) {
    case 'scheduled':
      return row;
    case 'postponed':
      return { ...row, postponed_at: toDate(event.postponedAt), status_reason: event.reason };
    case 'live':
      return { ...row, started_at: toDate(event.startedAt) };
    case 'finished':
      return {
        ...row,
        started_at: toDate(event.startedAt),
        finished_at: toDate(event.finishedAt),
        home_score: event.result.home,
        away_score: event.result.away,
      };
    case 'cancelled':
      return { ...row, cancelled_at: toDate(event.cancelledAt), status_reason: event.reason };
    case 'abandoned':
      return {
        ...row,
        started_at: toDate(event.startedAt),
        abandoned_at: toDate(event.abandonedAt),
        status_reason: event.reason,
      };
    default:
      return assertNever(event, 'Unhandled event status');
  }
}

/**
 * Row -> domain. Every column is re-parsed through the domain's smart constructors, so a row that
 * somehow violates an invariant fails loudly here instead of propagating as a corrupt aggregate.
 */
export function rowToEvent(row: EventRow, refs: readonly ExternalRefRow[]): SportEvent {
  const read = rowReader('events', row.id);
  const instant = (column: string, value: Date | null): Instant =>
    read.parse(column, Instant.fromDate(read.required(column, value)));
  const reason = () =>
    read.parse('status_reason', parseReason(read.required('status_reason', row.status_reason)));

  const base: SportEventBase = {
    id: read.parse('id', parseEventId(row.id)),
    sport: read.parse('sport_key', parseSportKey(row.sport_key)),
    homeCompetitorId: read.parse('home_competitor_id', parseCompetitorId(row.home_competitor_id)),
    awayCompetitorId: read.parse('away_competitor_id', parseCompetitorId(row.away_competitor_id)),
    startsAt: instant('starts_at', row.starts_at),
    externalRefs: read.parse(
      'event_external_refs',
      parseExternalRefs(
        refs.map((ref) => ({ provider: ref.provider, externalId: ref.external_id })),
      ),
    ),
    metadata: read.parse('metadata', parseMetadata(row.metadata)),
    version: read.parse('version', parseVersion(row.version)),
    createdAt: instant('created_at', row.created_at),
    updatedAt: instant('updated_at', row.updated_at),
  };

  const status = read.parse('status', parseStatus(row.status));
  switch (status) {
    case 'scheduled':
      return { ...base, status };
    case 'postponed':
      return {
        ...base,
        status,
        reason: reason(),
        postponedAt: instant('postponed_at', row.postponed_at),
      };
    case 'live':
      return { ...base, status, startedAt: instant('started_at', row.started_at) };
    case 'finished':
      return {
        ...base,
        status,
        startedAt: instant('started_at', row.started_at),
        finishedAt: instant('finished_at', row.finished_at),
        result: {
          home: read.parse('home_score', parseScore(read.required('home_score', row.home_score))),
          away: read.parse('away_score', parseScore(read.required('away_score', row.away_score))),
        },
      };
    case 'cancelled':
      return {
        ...base,
        status,
        reason: reason(),
        cancelledAt: instant('cancelled_at', row.cancelled_at),
      };
    case 'abandoned':
      return {
        ...base,
        status,
        startedAt: instant('started_at', row.started_at),
        reason: reason(),
        abandonedAt: instant('abandoned_at', row.abandoned_at),
      };
    default:
      return assertNever(status, 'Unhandled event status');
  }
}
