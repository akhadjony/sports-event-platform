import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import { createHttpApp, type DependencyOverrides } from '../../src/composition-root.js';
import type { Database } from '../../src/infrastructure/db/database.js';

export const TEST_HTTP_CONFIG = {
  host: '127.0.0.1',
  port: 0,
  requestTimeoutMs: 10_000,
  bodyLimitBytes: 64 * 1024,
  shutdownGracePeriodMs: 1_000,
  maxEventLoopDelayMs: 0,
} as const;

/** The real HTTP app (real routes, real adapters, real database), driven in-process via inject. */
export async function createTestApp(
  db: Database,
  overrides: DependencyOverrides & { readonly bodyLimitBytes?: number } = {},
): Promise<FastifyInstance> {
  const app = await createHttpApp(db, {
    http: {
      ...TEST_HTTP_CONFIG,
      bodyLimitBytes: overrides.bodyLimitBytes ?? TEST_HTTP_CONFIG.bodyLimitBytes,
    },
    logger: false,
    overrides,
  });
  await app.ready();
  return app;
}

export interface JsonResponse<T = unknown> {
  readonly status: number;
  readonly headers: LightMyRequestResponse['headers'];
  readonly body: T;
}

/** inject + JSON parsing; the body is `undefined` for empty responses (204/304). */
export async function call<T = Record<string, unknown>>(
  app: FastifyInstance,
  options: InjectOptions,
): Promise<JsonResponse<T>> {
  const response = await app.inject(options);
  return {
    status: response.statusCode,
    headers: response.headers,
    body: (response.body === '' ? undefined : response.json()) as T,
  };
}
