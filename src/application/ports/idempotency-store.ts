import type { Instant } from '../../domain/shared/instant.js';
import type { Result } from '../../domain/shared/result.js';

export interface IdempotencyRecord {
  readonly scope: string;
  readonly key: string;
  /** Fingerprint of the original request, to detect a key reused with a different body. */
  readonly requestHash: string;
  /** The resource the original request created. */
  readonly resourceId: string;
  readonly createdAt: Instant;
}

export interface IdempotencyKeyTaken {
  readonly code: 'IDEMPOTENCY_KEY_TAKEN';
}

export interface IdempotencyStore {
  find(scope: string, key: string): Promise<IdempotencyRecord | undefined>;
  /** Fails if another request (possibly concurrent) already claimed the key. */
  save(record: IdempotencyRecord): Promise<Result<void, IdempotencyKeyTaken>>;
  /** Deletes up to `limit` records created before `cutoff`; returns how many were deleted. */
  deleteCreatedBefore(cutoff: Instant, limit: number): Promise<number>;
}
