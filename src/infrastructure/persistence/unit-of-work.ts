import type { Kysely } from 'kysely';
import type {
  TransactionalRepositories,
  UnitOfWork,
} from '../../application/ports/unit-of-work.js';
import type { Err, Result } from '../../domain/shared/result.js';
import type { DB } from '../db/db-types.js';
import { KyselyCompetitorRepository } from './competitor-repository.js';
import { KyselyEventRepository } from './event-repository.js';
import { KyselyIdempotencyStore } from './idempotency-store.js';
import { KyselyOutboxWriter } from './outbox-writer.js';

/** Carries an error result out of Kysely's transaction callback so the transaction rolls back. */
class RollbackSignal extends Error {
  readonly result: Err<unknown>;

  constructor(result: Err<unknown>) {
    super('Unit of work returned an error result; rolling back');
    this.result = result;
  }
}

export class KyselyUnitOfWork implements UnitOfWork {
  readonly #db: Kysely<DB>;

  constructor(db: Kysely<DB>) {
    this.#db = db;
  }

  async run<T, E>(
    work: (repositories: TransactionalRepositories) => Promise<Result<T, E>>,
  ): Promise<Result<T, E>> {
    try {
      return await this.#db.transaction().execute(async (trx) => {
        const result = await work({
          events: new KyselyEventRepository(trx),
          competitors: new KyselyCompetitorRepository(trx),
          outbox: new KyselyOutboxWriter(trx),
          idempotency: new KyselyIdempotencyStore(trx),
        });
        if (!result.ok) throw new RollbackSignal(result);
        return result;
      });
    } catch (error) {
      // The work produced this error result; its type is E by construction.
      if (error instanceof RollbackSignal) return error.result as Err<E>;
      throw error;
    }
  }
}
