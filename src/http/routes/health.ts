import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { ProblemError } from '../problem-details.js';
import { jsonResponse, OTHER_ERRORS, problemResponse } from '../schemas/common.js';

export interface HealthOptions {
  /** Resolves when the service can take traffic (database reachable, not shutting down). */
  readonly readiness: () => Promise<boolean>;
}

export const healthRoutes: FastifyPluginCallbackZod<HealthOptions> = (app, { readiness }, done) => {
  app.get(
    '/health/live',
    {
      config: { underPressure: false },
      schema: {
        tags: ['health'],
        summary: 'Liveness: the process is up',
        response: {
          200: jsonResponse('The process is up', z.object({ status: z.literal('ok') })),
          default: problemResponse(OTHER_ERRORS),
        },
      },
    },
    () => ({ status: 'ok' as const }),
  );

  app.get(
    '/health/ready',
    {
      schema: {
        tags: ['health'],
        summary: 'Readiness: the database is reachable and the instance is not shutting down',
        response: {
          200: jsonResponse('Ready for traffic', z.object({ status: z.literal('ready') })),
          503: problemResponse('Not ready: database unreachable or shutting down'),
          default: problemResponse(OTHER_ERRORS),
        },
      },
    },
    async () => {
      if (!(await readiness())) throw new ProblemError({ code: 'SERVICE_UNAVAILABLE' });
      return { status: 'ready' as const };
    },
  );
  done();
};
