import type { Result } from '../../domain/shared/result.js';
import type { CompetitorRepository } from './competitor-repository.js';
import type { EventRepository } from './event-repository.js';
import type { IdempotencyStore } from './idempotency-store.js';
import type { OutboxWriter } from './outbox.js';

/** Repositories bound to one database transaction. */
export interface TransactionalRepositories {
  readonly events: EventRepository;
  readonly competitors: CompetitorRepository;
  readonly outbox: OutboxWriter;
  readonly idempotency: IdempotencyStore;
}

/**
 * The transactional boundary is owned by the use case, never by a repository.
 *
 * `run` commits when the work returns an ok result and rolls back when it returns an error result
 * or throws. A use case can therefore return a business error after partial writes without leaving
 * anything behind.
 */
export interface UnitOfWork {
  run<T, E>(
    work: (repositories: TransactionalRepositories) => Promise<Result<T, E>>,
  ): Promise<Result<T, E>>;
}
