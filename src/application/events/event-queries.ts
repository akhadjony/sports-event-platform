import { parseCompetitorId } from '../../domain/competitor/competitor-id.js';
import { parseEventId } from '../../domain/event/event-id.js';
import { parseExternalId, parseProviderKey } from '../../domain/event/external-ref.js';
import { EVENT_STATUSES } from '../../domain/event/lifecycle.js';
import type { EventStatus } from '../../domain/event/sport-event.js';
import { Instant } from '../../domain/shared/instant.js';
import { err, ok, type Result } from '../../domain/shared/result.js';
import {
  validate,
  validationFailed,
  type ValidationFailed,
  type ValidationIssue,
} from '../../domain/shared/validation.js';
import { parseSportKey } from '../../domain/sport/sport-registry.js';
import type { EventNotFound } from '../errors.js';
import type {
  EventCursor,
  EventReadModel,
  EventView,
  SortOrder,
} from '../ports/event-read-model.js';
import type { Page } from '../ports/page.js';
import {
  DEFAULT_PAGE_SIZE,
  optional,
  parseEach,
  parseLimit,
  withoutUndefined,
} from '../shared/parsing.js';

export interface EventQueryDependencies {
  readonly eventReadModel: EventReadModel;
}

export async function getEvent(
  deps: EventQueryDependencies,
  id: string,
): Promise<Result<EventView, ValidationFailed | EventNotFound>> {
  const parsed = validate({ id: parseEventId(id) });
  if (!parsed.ok) return parsed;
  const view = await deps.eventReadModel.getById(parsed.value.id);
  return view === undefined
    ? err({ code: 'EVENT_NOT_FOUND', reference: parsed.value.id })
    : ok(view);
}

export async function getEventByExternalRef(
  deps: EventQueryDependencies,
  provider: string,
  externalId: string,
): Promise<Result<EventView, ValidationFailed | EventNotFound>> {
  const parsed = validate({
    provider: parseProviderKey(provider),
    externalId: parseExternalId(externalId),
  });
  if (!parsed.ok) return parsed;
  const view = await deps.eventReadModel.getByExternalRef(
    parsed.value.provider,
    parsed.value.externalId,
  );
  return view === undefined
    ? err({ code: 'EVENT_NOT_FOUND', reference: `${provider}/${externalId}` })
    : ok(view);
}

export interface ListEventsInput {
  readonly sport?: string | undefined;
  /** Statuses to include (any of). */
  readonly status?: readonly string[] | undefined;
  readonly competitorId?: string | undefined;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly order?: string | undefined;
  readonly limit?: number | undefined;
  /** Decoded pagination cursor. */
  readonly after?: { readonly startsAt: string; readonly id: string } | undefined;
}

const parseStatus = (raw: string): Result<EventStatus, string> =>
  (EVENT_STATUSES as readonly string[]).includes(raw)
    ? ok(raw as EventStatus)
    : err(`must be one of: ${EVENT_STATUSES.join(', ')}`);

const parseOrder = (raw: string): Result<SortOrder, string> =>
  raw === 'asc' || raw === 'desc' ? ok(raw) : err('must be "asc" or "desc"');

function parseCursor(raw: { startsAt: string; id: string }): Result<EventCursor, string> {
  const startsAt = Instant.fromIso(raw.startsAt);
  const id = parseEventId(raw.id);
  return startsAt.ok && id.ok ? ok({ startsAt: startsAt.value, id: id.value }) : err('is invalid');
}

export async function listEvents(
  deps: EventQueryDependencies,
  input: ListEventsInput,
): Promise<Result<Page<EventView, EventCursor>, ValidationFailed>> {
  const fields = validate({
    sport: optional(input.sport, parseSportKey),
    status: optional(input.status, (values) => parseEach(values, parseStatus)),
    competitorId: optional(input.competitorId, parseCompetitorId),
    from: optional(input.from, Instant.fromIso),
    to: optional(input.to, Instant.fromIso),
    order: optional(input.order, parseOrder),
    limit: optional(input.limit, parseLimit),
    cursor: optional(input.after, parseCursor),
  });

  // Cross-field rule, reported together with the per-field issues.
  const from = optional(input.from, Instant.fromIso);
  const to = optional(input.to, Instant.fromIso);
  const rangeIssues: ValidationIssue[] =
    from.ok && to.ok && from.value !== undefined && to.value !== undefined && to.value <= from.value
      ? [{ path: 'to', message: 'must be later than "from"' }]
      : [];

  if (!fields.ok || rangeIssues.length > 0) {
    return err(validationFailed([...(fields.ok ? [] : fields.error.issues), ...rangeIssues]));
  }
  const { cursor, order, limit, status, ...filters } = fields.value;
  const page = await deps.eventReadModel.list({
    ...withoutUndefined(filters),
    ...(status === undefined ? {} : { statuses: status }),
    ...(cursor === undefined ? {} : { after: cursor }),
    order: order ?? 'asc',
    limit: limit ?? DEFAULT_PAGE_SIZE,
  });
  return ok(page);
}
