import { Instant } from '../../domain/shared/instant.js';
import { unwrap } from '../../domain/shared/result.js';
import type { Clock } from '../ports/clock.js';
import type { IdempotencyStore } from '../ports/idempotency-store.js';
import type { OutboxRelayStore } from '../ports/outbox-relay.js';

export interface PurgePolicy {
  readonly idempotencyKeyTtlHours: number;
  readonly outboxRetentionHours: number;
  /** Rows per DELETE: small batches keep locks and WAL bursts short. */
  readonly batchSize: number;
}

export interface PurgeDependencies {
  readonly idempotency: IdempotencyStore;
  readonly outbox: OutboxRelayStore;
  readonly clock: Clock;
}

const HOUR_MS = 3_600_000;

async function deleteInBatches(
  deleteBatch: (limit: number) => Promise<number>,
  batchSize: number,
): Promise<number> {
  let total = 0;
  for (;;) {
    const deleted = await deleteBatch(batchSize);
    total += deleted;
    if (deleted < batchSize) return total;
  }
}

/**
 * Housekeeping: expired idempotency keys (a retry after the TTL is treated as a new request) and
 * published outbox messages past their retention. Unpublished messages are never purged.
 */
export async function purgeExpired(
  deps: PurgeDependencies,
  policy: PurgePolicy,
): Promise<{ readonly idempotencyKeys: number; readonly outboxMessages: number }> {
  const now = deps.clock.now();
  const before = (hours: number) => unwrap(Instant.fromEpochMs(now - hours * HOUR_MS));
  const keyCutoff = before(policy.idempotencyKeyTtlHours);
  const messageCutoff = before(policy.outboxRetentionHours);
  return {
    idempotencyKeys: await deleteInBatches(
      (limit) => deps.idempotency.deleteCreatedBefore(keyCutoff, limit),
      policy.batchSize,
    ),
    outboxMessages: await deleteInBatches(
      (limit) => deps.outbox.deletePublishedBefore(messageCutoff, limit),
      policy.batchSize,
    ),
  };
}
