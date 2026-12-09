/**
 * The only place that knows every concrete class. Entry points (API server, worker, scripts) and
 * integration tests build the object graph here; nothing else imports adapters directly.
 */
import type { ApplicationDependencies } from './application/application.js';
import type { Clock } from './application/ports/clock.js';
import type { IdGenerator } from './application/ports/id-generator.js';
import type { Database } from './infrastructure/db/database.js';
import { KyselyCompetitorRepository } from './infrastructure/persistence/competitor-repository.js';
import { KyselyEventReadModel } from './infrastructure/persistence/event-read-model.js';
import { KyselyIdempotencyStore } from './infrastructure/persistence/idempotency-store.js';
import { KyselyUnitOfWork } from './infrastructure/persistence/unit-of-work.js';
import { systemClock } from './infrastructure/system/system-clock.js';
import { uuidV7IdGenerator } from './infrastructure/system/uuid-v7-id-generator.js';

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
