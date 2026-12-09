import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import type { Application } from '../../application/application.js';
import { jsonResponse } from '../schemas/common.js';
import { SportListSchema } from '../schemas/sport.js';

export const sportRoutes: FastifyPluginCallbackZod<{ readonly application: Application }> = (
  app,
  { application },
  done,
) => {
  app.get(
    '/v1/sports',
    {
      schema: {
        tags: ['sports'],
        operationId: 'listSports',
        summary: 'List the supported sports',
        response: { 200: jsonResponse('All supported sports', SportListSchema) },
      },
    },
    async (_request, reply) => {
      // Reference data that only changes with a deploy: let clients and CDNs cache it.
      reply.header('cache-control', 'public, max-age=3600');
      return { data: [...application.listSports()] };
    },
  );
  done();
};
