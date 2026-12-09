import type {
  TransactionalRepositories,
  UnitOfWork,
} from '../../src/application/ports/unit-of-work.js';
import type { Result } from '../../src/domain/shared/result.js';

/** Fault injection: a unit of work whose outbox fails, simulating an error mid-transaction. */
export class FailingOutboxUnitOfWork implements UnitOfWork {
  readonly #inner: UnitOfWork;

  constructor(inner: UnitOfWork) {
    this.#inner = inner;
  }

  run<T, E>(
    work: (repositories: TransactionalRepositories) => Promise<Result<T, E>>,
  ): Promise<Result<T, E>> {
    return this.#inner.run((repositories) =>
      work({
        ...repositories,
        outbox: { append: () => Promise.reject(new Error('outbox unavailable')) },
      }),
    );
  }
}
