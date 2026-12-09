import { z } from 'zod';

/**
 * Configuration is parsed once at startup. A missing or malformed variable stops the process
 * immediately with a readable message, instead of surfacing as `undefined` deep inside a request.
 */
const positiveInt = (fallback: number) => z.coerce.number().int().positive().default(fallback);

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(0).max(65_535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  DATABASE_POOL_MAX: positiveInt(10),
  DATABASE_CONNECTION_TIMEOUT_MS: positiveInt(2_000),
  DATABASE_STATEMENT_TIMEOUT_MS: positiveInt(5_000),
  DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS: positiveInt(10_000),

  HTTP_REQUEST_TIMEOUT_MS: positiveInt(10_000),
  HTTP_BODY_LIMIT_BYTES: positiveInt(64 * 1024),
  SHUTDOWN_GRACE_PERIOD_MS: positiveInt(10_000),
  /** Event-loop delay above which the API sheds load with 503 instead of queueing requests. */
  MAX_EVENT_LOOP_DELAY_MS: positiveInt(1_000),

  OUTBOX_BATCH_SIZE: positiveInt(50),
  OUTBOX_POLL_INTERVAL_MS: positiveInt(1_000),
  OUTBOX_MAX_ATTEMPTS: positiveInt(10),
  /** Retry backoff grows exponentially from the base to the cap (with jitter). */
  OUTBOX_BASE_BACKOFF_MS: positiveInt(1_000),
  OUTBOX_MAX_BACKOFF_MS: positiveInt(5 * 60_000),
  /** Published messages are kept this long for inspection and replay, then purged. */
  OUTBOX_RETENTION_HOURS: positiveInt(7 * 24),
  IDEMPOTENCY_KEY_TTL_HOURS: positiveInt(24),
});

export interface Config {
  readonly env: 'development' | 'test' | 'production';
  readonly http: {
    readonly host: string;
    readonly port: number;
    readonly requestTimeoutMs: number;
    readonly bodyLimitBytes: number;
    readonly shutdownGracePeriodMs: number;
    readonly maxEventLoopDelayMs: number;
  };
  readonly logLevel: string;
  readonly database: DatabaseConfig;
  readonly outbox: {
    readonly batchSize: number;
    readonly pollIntervalMs: number;
    readonly maxAttempts: number;
    readonly baseBackoffMs: number;
    readonly maxBackoffMs: number;
    readonly retentionHours: number;
  };
  readonly idempotencyKeyTtlHours: number;
}

export interface DatabaseConfig {
  readonly url: string;
  readonly poolMax: number;
  readonly connectionTimeoutMs: number;
  readonly statementTimeoutMs: number;
  readonly idleInTransactionTimeoutMs: number;
  readonly applicationName: string;
}

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

export function loadConfig(
  env: Readonly<Record<string, string | undefined>>,
  applicationName = 'sports-event-platform',
): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `  ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new ConfigError(`Invalid configuration:\n${details}`);
  }
  const e = parsed.data;
  return {
    env: e.NODE_ENV,
    http: {
      host: e.HOST,
      port: e.PORT,
      requestTimeoutMs: e.HTTP_REQUEST_TIMEOUT_MS,
      bodyLimitBytes: e.HTTP_BODY_LIMIT_BYTES,
      shutdownGracePeriodMs: e.SHUTDOWN_GRACE_PERIOD_MS,
      maxEventLoopDelayMs: e.MAX_EVENT_LOOP_DELAY_MS,
    },
    logLevel: e.LOG_LEVEL,
    database: {
      url: e.DATABASE_URL,
      poolMax: e.DATABASE_POOL_MAX,
      connectionTimeoutMs: e.DATABASE_CONNECTION_TIMEOUT_MS,
      statementTimeoutMs: e.DATABASE_STATEMENT_TIMEOUT_MS,
      idleInTransactionTimeoutMs: e.DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS,
      applicationName,
    },
    outbox: {
      batchSize: e.OUTBOX_BATCH_SIZE,
      pollIntervalMs: e.OUTBOX_POLL_INTERVAL_MS,
      maxAttempts: e.OUTBOX_MAX_ATTEMPTS,
      baseBackoffMs: e.OUTBOX_BASE_BACKOFF_MS,
      maxBackoffMs: e.OUTBOX_MAX_BACKOFF_MS,
      retentionHours: e.OUTBOX_RETENTION_HOURS,
    },
    idempotencyKeyTtlHours: e.IDEMPOTENCY_KEY_TTL_HOURS,
  };
}
