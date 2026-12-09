import { randomUUID } from 'node:crypto';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import underPressure from '@fastify/under-pressure';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import type { Application } from '../application/application.js';
import { transformOpenApiObject } from './openapi.js';
import { installErrorHandling } from './plugins/error-handling.js';
import { competitorRoutes } from './routes/competitors.js';
import { eventRoutes } from './routes/events.js';
import { healthRoutes } from './routes/health.js';
import { sportRoutes } from './routes/sports.js';

export interface HttpAppOptions {
  readonly application: Application;
  readonly readiness: () => Promise<boolean>;
  readonly isUnavailable: (error: unknown) => boolean;
  readonly http: {
    readonly requestTimeoutMs: number;
    readonly bodyLimitBytes: number;
    /** 0 disables load shedding. */
    readonly maxEventLoopDelayMs: number;
  };
  readonly logger: Exclude<FastifyServerOptions['logger'], undefined>;
}

const RETRY_AFTER_SECONDS = 5;
const SAFE_REQUEST_ID = /^[\w.:-]{1,128}$/;

export const OPENAPI_INFO = {
  title: 'Sports Event Platform API',
  version: '1.0.0',
  description:
    'Schedule sport events, move them through their lifecycle and query them. Errors are RFC 9457 problem documents; writes use optimistic concurrency (ETag / If-Match) and optional idempotency keys.',
} as const;

export async function buildHttpApp(options: HttpAppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger,
    bodyLimit: options.http.bodyLimitBytes,
    requestTimeout: options.http.requestTimeoutMs,
    // Honour a caller's request id for end-to-end tracing, but only if it is safe to log and echo.
    requestIdHeader: false,
    genReqId: (request) => {
      const supplied = request.headers['x-request-id'];
      return typeof supplied === 'string' && SAFE_REQUEST_ID.test(supplied)
        ? supplied
        : randomUUID();
    },
    return503OnClosing: true,
  }).withTypeProvider<ZodTypeProvider>();

  // JSON only: without this, Fastify's built-in text/plain parser would let plain-text bodies through
  // to validation instead of answering 415.
  app.removeContentTypeParser('text/plain');
  app.setValidatorCompiler(validatorCompiler);
  // Responses are validated against the same schemas the OpenAPI document is generated from, so
  // the published contract cannot drift from what the server actually sends.
  app.setSerializerCompiler(serializerCompiler);
  installErrorHandling(app, {
    isUnavailable: options.isUnavailable,
    retryAfterSeconds: RETRY_AFTER_SECONDS,
  });
  app.addHook('onSend', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });

  if (options.http.maxEventLoopDelayMs > 0) {
    // Shed load early (503 + Retry-After) instead of letting latency grow without bound.
    await app.register(underPressure, {
      maxEventLoopDelay: options.http.maxEventLoopDelayMs,
      retryAfter: RETRY_AFTER_SECONDS,
    });
  }

  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: OPENAPI_INFO,
      tags: [
        { name: 'events', description: 'Sport events and their lifecycle' },
        { name: 'competitors', description: 'Teams and athletes' },
        { name: 'sports', description: 'Supported sports (reference data)' },
        { name: 'health', description: 'Probes for orchestrators' },
      ],
    },
    transform: jsonSchemaTransform,
    transformObject: transformOpenApiObject,
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  await app.register(healthRoutes, { readiness: options.readiness });
  await app.register(sportRoutes, { application: options.application });
  await app.register(competitorRoutes, { application: options.application });
  await app.register(eventRoutes, { application: options.application });
  return app;
}
