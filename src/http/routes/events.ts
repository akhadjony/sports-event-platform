import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Application } from '../../application/application.js';
import { DEFAULT_PAGE_SIZE } from '../../application/shared/parsing.js';
import { Instant } from '../../domain/shared/instant.js';
import { validationFailed } from '../../domain/shared/validation.js';
import { decodeCursor, encodeCursor } from '../cursor.js';
import { etagFor, matchesIfNoneMatch, parseIfMatch } from '../etag.js';
import { presentEvent } from '../presenters/event-presenter.js';
import { ProblemError } from '../problem-details.js';
import { nextPageLink, orProblem, splitList } from '../results.js';
import { IdParams, jsonResponse, OTHER_ERRORS, problemResponse } from '../schemas/common.js';
import {
  CreateEventBodySchema,
  EventCursorPosition,
  EventPageSchema,
  EventSchema,
  ExternalRefParams,
  IdempotencyHeaders,
  IfMatchHeaders,
  IfNoneMatchHeaders,
  ListEventsQuerySchema,
  TransitionBodySchema,
} from '../schemas/event.js';

export const eventRoutes: FastifyPluginCallbackZod<{ readonly application: Application }> = (
  app,
  { application },
  done,
) => {
  app.post(
    '/v1/events',
    {
      schema: {
        tags: ['events'],
        operationId: 'createEvent',
        summary: 'Schedule a new event',
        description:
          'Creates the event in status `scheduled`. Send an `Idempotency-Key` to make retries safe; a replayed response carries `Idempotent-Replayed: true`.',
        headers: IdempotencyHeaders,
        body: CreateEventBodySchema,
        response: {
          201: jsonResponse('The scheduled event (or the replayed original)', EventSchema),
          400: problemResponse('The request is malformed or invalid'),
          409: problemResponse('Duplicate fixture or external reference'),
          422: problemResponse('A business rule was violated, or the idempotency key was reused'),
          default: problemResponse(OTHER_ERRORS),
        },
      },
    },
    async (request, reply) => {
      const { view, replayed } = orProblem(
        await application.createEvent(request.body, {
          idempotencyKey: request.headers['idempotency-key'],
        }),
      );
      const body = presentEvent(view);
      reply
        .code(201)
        .header('location', `/v1/events/${body.id}`)
        .header('etag', etagFor(body.version));
      if (replayed) reply.header('idempotent-replayed', 'true');
      return body;
    },
  );

  app.get(
    '/v1/events',
    {
      schema: {
        tags: ['events'],
        operationId: 'listEvents',
        summary: 'List events, filtered and ordered by start time',
        description:
          'Keyset-paginated: follow `page.nextCursor` (or the `Link: rel="next"` header) with the same filters.',
        querystring: ListEventsQuerySchema,
        response: {
          200: jsonResponse('One page of events', EventPageSchema),
          400: problemResponse('Invalid filter, limit or cursor'),
          default: problemResponse(OTHER_ERRORS),
        },
      },
    },
    async (request, reply) => {
      const { cursor, limit, ...filters } = request.query;
      // The cursor is bound to every filter and the sort order, but not to the page size.
      const cursorScope = { ...filters, order: filters.order ?? 'asc' };
      const position =
        cursor === undefined ? undefined : decodeCursor(cursor, cursorScope, EventCursorPosition);
      if (position?.ok === false) throw new ProblemError({ code: 'INVALID_CURSOR' });

      const page = orProblem(
        await application.listEvents({
          sport: filters.sport,
          status: splitList(filters.status),
          competitorId: filters.competitorId,
          from: filters.from,
          to: filters.to,
          order: filters.order,
          limit,
          after: position?.ok ? { startsAt: position.value.s, id: position.value.i } : undefined,
        }),
      );

      const nextCursor =
        page.nextCursor === undefined
          ? null
          : encodeCursor(
              { s: Instant.toIso(page.nextCursor.startsAt), i: page.nextCursor.id },
              cursorScope,
            );
      if (nextCursor !== null) reply.header('link', nextPageLink(request.url, nextCursor));
      reply.header('cache-control', 'no-cache');
      return {
        data: page.items.map(presentEvent),
        page: { limit: limit ?? DEFAULT_PAGE_SIZE, nextCursor },
      };
    },
  );

  app.get(
    '/v1/events/:id',
    {
      schema: {
        tags: ['events'],
        operationId: 'getEvent',
        summary: 'Get one event',
        description:
          'Returns an `ETag`; revalidate with `If-None-Match` to get `304 Not Modified` cheaply.',
        params: IdParams,
        headers: IfNoneMatchHeaders,
        response: {
          200: jsonResponse('The event', EventSchema),
          304: z.null().meta({ description: 'Not modified: the cached copy is current' }),
          400: problemResponse('The id is not a valid UUID'),
          404: problemResponse('No such event'),
          default: problemResponse(OTHER_ERRORS),
        },
      },
    },
    async (request, reply) => {
      const body = presentEvent(orProblem(await application.getEvent(request.params.id)));
      const etag = etagFor(body.version);
      reply.header('etag', etag).header('cache-control', 'no-cache');
      if (matchesIfNoneMatch(request.headers['if-none-match'], etag)) {
        return reply.code(304).send(null);
      }
      return body;
    },
  );

  app.get(
    '/v1/events/by-external-ref/:provider/:externalId',
    {
      schema: {
        tags: ['events'],
        operationId: 'getEventByExternalRef',
        summary: "Find an event by an upstream provider's id",
        params: ExternalRefParams,
        response: {
          200: jsonResponse('The event', EventSchema),
          400: problemResponse('Invalid provider or external id'),
          404: problemResponse('No event carries this external reference'),
          default: problemResponse(OTHER_ERRORS),
        },
      },
    },
    async (request, reply) => {
      const { provider, externalId } = request.params;
      const body = presentEvent(
        orProblem(await application.getEventByExternalRef(provider, externalId)),
      );
      reply
        .header('content-location', `/v1/events/${body.id}`)
        .header('etag', etagFor(body.version))
        .header('cache-control', 'no-cache');
      return body;
    },
  );

  app.post(
    '/v1/events/:id/transitions',
    {
      schema: {
        tags: ['events'],
        operationId: 'transitionEvent',
        summary: 'Apply a lifecycle command (start, postpone, reschedule, cancel, finish, abandon)',
        description:
          'Requires `If-Match` with the ETag of the version being changed. A stale version yields 412 with `currentVersion`.',
        params: IdParams,
        headers: IfMatchHeaders,
        body: TransitionBodySchema,
        response: {
          200: jsonResponse('The event after the transition', EventSchema),
          400: problemResponse('Malformed command or If-Match header'),
          404: problemResponse('No such event'),
          409: problemResponse('The lifecycle does not allow this command in the current status'),
          412: problemResponse('Stale version: re-read the event and retry'),
          422: problemResponse('A business rule was violated (for example a draw in ice hockey)'),
          428: problemResponse('If-Match is missing'),
          default: problemResponse(OTHER_ERRORS),
        },
      },
    },
    async (request, reply) => {
      const ifMatch = parseIfMatch(request.headers['if-match']);
      if (ifMatch.kind === 'missing') throw new ProblemError({ code: 'PRECONDITION_REQUIRED' });
      if (ifMatch.kind === 'invalid') {
        throw new ProblemError(
          validationFailed([
            {
              path: 'If-Match',
              message: 'must be one strong entity tag holding the version, e.g. "3"',
            },
          ]),
        );
      }
      const body = presentEvent(
        orProblem(
          await application.transitionEvent({
            eventId: request.params.id,
            expectedVersion: ifMatch.version,
            command: request.body,
          }),
        ),
      );
      reply.header('etag', etagFor(body.version));
      return body;
    },
  );
  done();
};
