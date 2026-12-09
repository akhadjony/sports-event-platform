import { Instant } from '../../domain/shared/instant.js';
import { unwrap } from '../../domain/shared/result.js';
import type { Clock } from '../ports/clock.js';
import type { DeliveryOutcome, MessagePublisher, OutboxRelayStore } from '../ports/outbox-relay.js';

export interface RelayPolicy {
  readonly batchSize: number;
  /** Total delivery attempts before a message is dead-lettered. */
  readonly maxAttempts: number;
  readonly baseBackoffMs: number;
  readonly maxBackoffMs: number;
}

export interface RelayDependencies {
  readonly store: OutboxRelayStore;
  readonly publisher: MessagePublisher;
  readonly clock: Clock;
  /** Source of jitter; injectable for deterministic tests. */
  readonly random?: () => number;
}

export interface RelayReport {
  readonly claimed: number;
  readonly published: number;
  readonly retried: readonly {
    readonly id: string;
    readonly error: string;
    readonly retryAt: Instant;
  }[];
  readonly deadLettered: readonly { readonly id: string; readonly error: string }[];
}

/**
 * Exponential backoff with "equal jitter": half of the delay is fixed, half random. The fixed half
 * guarantees spacing; the random half stops many failed messages from retrying in lock-step when
 * the broker comes back.
 */
export function retryDelayMs(
  failedAttempts: number,
  policy: Pick<RelayPolicy, 'baseBackoffMs' | 'maxBackoffMs'>,
  random: () => number,
): number {
  const exponential = Math.min(
    policy.maxBackoffMs,
    policy.baseBackoffMs * 2 ** Math.max(0, failedAttempts - 1),
  );
  return Math.round(exponential / 2 + (random() * exponential) / 2);
}

const describeFailure = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).slice(0, 1_000);

/**
 * One relay round: claim due messages, publish them, record what happened. Delivery is
 * at-least-once (a crash after publishing but before recording means a redelivery), so consumers
 * de-duplicate on the message id or on (aggregate, version).
 */
export async function relayOutbox(
  deps: RelayDependencies,
  policy: RelayPolicy,
): Promise<RelayReport> {
  const random = deps.random ?? Math.random;
  const now = deps.clock.now();
  let published = 0;
  const retried: { id: string; error: string; retryAt: Instant }[] = [];
  const deadLettered: { id: string; error: string }[] = [];

  const claimed = await deps.store.claimAndDeliver(policy.batchSize, now, async (messages) => {
    const outcomes = new Map<string, DeliveryOutcome>();
    // Messages in one batch belong to different aggregates, so they may be published in parallel.
    await Promise.all(
      messages.map(async (message) => {
        try {
          await deps.publisher.publish(message);
          outcomes.set(message.id, { kind: 'published' });
          published += 1;
        } catch (error) {
          const failedAttempts = message.attempts + 1;
          const reason = describeFailure(error);
          if (failedAttempts >= policy.maxAttempts) {
            outcomes.set(message.id, { kind: 'dead-letter', error: reason });
            deadLettered.push({ id: message.id, error: reason });
          } else {
            const retryAt = unwrap(
              Instant.fromEpochMs(now + retryDelayMs(failedAttempts, policy, random)),
            );
            outcomes.set(message.id, { kind: 'retry', error: reason, retryAt });
            retried.push({ id: message.id, error: reason, retryAt });
          }
        }
      }),
    );
    return outcomes;
  });

  return { claimed, published, retried, deadLettered };
}
