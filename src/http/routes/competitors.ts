import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import type { Application } from '../../application/application.js';
import { DEFAULT_PAGE_SIZE } from '../../application/shared/parsing.js';
import { decodeCursor, encodeCursor } from '../cursor.js';
import { presentCompetitor } from '../presenters/event-presenter.js';
import { ProblemError } from '../problem-details.js';
import { nextPageLink, orProblem } from '../results.js';
import { IdParams, jsonResponse, OTHER_ERRORS, problemResponse } from '../schemas/common.js';
import {
  CompetitorCursorPosition,
  CompetitorPageSchema,
  CompetitorSchema,
  CreateCompetitorBodySchema,
  ListCompetitorsQuerySchema,
} from '../schemas/competitor.js';

export const competitorRoutes: FastifyPluginCallbackZod<{
  readonly application: Application;
}> = (app, { application }, done) => {
  app.post(
    '/v1/competitors',
    {
      schema: {
        tags: ['competitors'],
        operationId: 'createCompetitor',
        summary: 'Register a competitor (team or athlete) for a sport',
        body: CreateCompetitorBodySchema,
        response: {
          201: jsonResponse('The registered competitor', CompetitorSchema),
          400: problemResponse('The request is malformed or invalid'),
          409: problemResponse('A competitor with this name already exists in the sport'),
          default: problemResponse(OTHER_ERRORS),
        },
      },
    },
    async (request, reply) => {
      const body = presentCompetitor(orProblem(await application.createCompetitor(request.body)));
      reply.code(201).header('location', `/v1/competitors/${body.id}`);
      return body;
    },
  );

  app.get(
    '/v1/competitors',
    {
      schema: {
        tags: ['competitors'],
        operationId: 'listCompetitors',
        summary: 'List competitors, ordered by sport then name',
        querystring: ListCompetitorsQuerySchema,
        response: {
          200: jsonResponse('One page of competitors', CompetitorPageSchema),
          400: problemResponse('Invalid filter, limit or cursor'),
          default: problemResponse(OTHER_ERRORS),
        },
      },
    },
    async (request, reply) => {
      const { cursor, limit, sport } = request.query;
      const cursorScope = { sport };
      const position =
        cursor === undefined
          ? undefined
          : decodeCursor(cursor, cursorScope, CompetitorCursorPosition);
      if (position?.ok === false) throw new ProblemError({ code: 'INVALID_CURSOR' });

      const page = orProblem(
        await application.listCompetitors({
          sport,
          limit,
          after: position?.ok ? { sport: position.value.s, nameKey: position.value.n } : undefined,
        }),
      );
      const nextCursor =
        page.nextCursor === undefined
          ? null
          : encodeCursor({ s: page.nextCursor.sport, n: page.nextCursor.nameKey }, cursorScope);
      if (nextCursor !== null) reply.header('link', nextPageLink(request.url, nextCursor));
      return {
        data: page.items.map(presentCompetitor),
        page: { limit: limit ?? DEFAULT_PAGE_SIZE, nextCursor },
      };
    },
  );

  app.get(
    '/v1/competitors/:id',
    {
      schema: {
        tags: ['competitors'],
        operationId: 'getCompetitor',
        summary: 'Get one competitor',
        params: IdParams,
        response: {
          200: jsonResponse('The competitor', CompetitorSchema),
          400: problemResponse('The id is not a valid UUID'),
          404: problemResponse('No such competitor'),
          default: problemResponse(OTHER_ERRORS),
        },
      },
    },
    async (request) =>
      presentCompetitor(orProblem(await application.getCompetitor(request.params.id))),
  );
  done();
};
