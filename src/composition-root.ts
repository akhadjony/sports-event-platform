/**
 * The only place that knows every concrete class. Entry points (API server, worker, scripts) and
 * integration tests build the object graph here; nothing else imports adapters directly.
 */
import type { FastifyInstance, FastifyServerOptions } from 'fastify';
import type { Logger } from 'pino';
import { createApplication, type ApplicationDependencies } from './application/application.js';
import type { Clock } from './application/ports/clock.js';
import type { IdGenerator } from './application/ports/id-generator.js';
import { purgeExpired } from './application/maintenance/purge-expired.js';
import { relayOutbox } from './application/outbox/relay-outbox.js';
import type { MessagePublisher } from './application/ports/outbox-relay.js';
import { buildHttpApp, type HttpAppOptions } from './http/app.js';
import { pingDatabase, type Database } from './infrastructure/db/database.js';
import { isTransientDatabaseError } from './infrastructure/db/pg-errors.js';
import { KyselyCompetitorRepository } from './infrastructure/persistence/competitor-repository.js';
import { KyselyEventReadModel } from './infrastructure/persistence/event-read-model.js';
import type { Config } from './infrastructure/config/config.js';
import { LoggingPublisher } from './infrastructure/messaging/logging-publisher.js';
import { KyselyIdempotencyStore } from './infrastructure/persistence/idempotency-store.js';
import { KyselyOutboxRelayStore } from './infrastructure/persistence/outbox-relay-store.js';
import { KyselyUnitOfWork } from './infrastructure/persistence/unit-of-work.js';
import { systemClock } from './infrastructure/system/system-clock.js';
import { uuidV7IdGenerator } from './infrastructure/system/uuid-v7-id-generator.js';
import { startOutboxWorker, type OutboxWorker } from './worker/outbox-worker.js';

export interface DependencyOverrides {
  readonly clock?: Clock;
  readonly ids?: IdGenerator;
}

export function applicationDependencies(
  db: Database,
  overrides: DependencyOverrides = {},
): ApplicationDependencies {
  return {
    unitOfWork: new KyselyUnitOfWork(db),
    eventReadModel: new KyselyEventReadModel(db),
    competitors: new KyselyCompetitorRepository(db),
    idempotency: new KyselyIdempotencyStore(db),
    clock: overrides.clock ?? systemClock,
    ids: overrides.ids ?? uuidV7IdGenerator,
  };
}

export interface HttpAppSettings {
  readonly http: HttpAppOptions['http'];
  readonly logger: Exclude<FastifyServerOptions['logger'], undefined>;
  readonly overrides?: DependencyOverrides;
  /** Readiness turns false as soon as shutdown starts, so load balancers stop routing here. */
  readonly isShuttingDown?: () => boolean;
}

export function createHttpApp(db: Database, settings: HttpAppSettings): Promise<FastifyInstance> {
  return buildHttpApp({
    application: createApplication(applicationDependencies(db, settings.overrides)),
    readiness: async () => !(settings.isShuttingDown?.() ?? false) && (await pingDatabase(db)),
    isUnavailable: isTransientDatabaseError,
    http: settings.http,
    logger: settings.logger,
  });
}

const PURGE_BATCH_SIZE = 1_000;
const PURGE_INTERVAL_MS = 15 * 60_000;

export interface WorkerSettings {
  readonly outbox: Config['outbox'];
  readonly idempotencyKeyTtlHours: number;
  readonly logger: Logger;
  readonly publisher?: MessagePublisher;
  readonly clock?: Clock;
}

export function createOutboxWorker(db: Database, settings: WorkerSettings): OutboxWorker {
  const clock = settings.clock ?? systemClock;
  const store = new KyselyOutboxRelayStore(db);
  const publisher = settings.publisher ?? new LoggingPublisher(settings.logger);
  const { outbox } = settings;
  return startOutboxWorker({
    relay: () =>
      relayOutbox(
        { store, publisher, clock },
        {
          batchSize: outbox.batchSize,
          maxAttempts: outbox.maxAttempts,
          baseBackoffMs: outbox.baseBackoffMs,
          maxBackoffMs: outbox.maxBackoffMs,
        },
      ),
    purge: () =>
      purgeExpired(
        { idempotency: new KyselyIdempotencyStore(db), outbox: store, clock },
        {
          idempotencyKeyTtlHours: settings.idempotencyKeyTtlHours,
          outboxRetentionHours: outbox.retentionHours,
          batchSize: PURGE_BATCH_SIZE,
        },
      ),
    logger: settings.logger,
    pollIntervalMs: outbox.pollIntervalMs,
    purgeIntervalMs: PURGE_INTERVAL_MS,
    maxIdleBackoffMs: 30_000,
  });
}
