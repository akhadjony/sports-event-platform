import type { Instant } from '../../domain/shared/instant.js';
import type { JsonObject } from '../../domain/shared/json.js';

/** A message read back from the outbox, ready for delivery. */
export interface OutboundMessage {
  /** Unique and stable across redeliveries: consumers de-duplicate on it. */
  readonly id: string;
  readonly aggregateType: string;
  readonly aggregateId: string;
  /** Strictly increasing per aggregate: consumers can detect gaps and reordering. */
  readonly aggregateVersion: number;
  readonly type: string;
  readonly payload: JsonObject;
  readonly occurredAt: Instant;
  /** Delivery attempts made before this one. */
  readonly attempts: number;
}

export type DeliveryOutcome =
  | { readonly kind: 'published' }
  | { readonly kind: 'retry'; readonly error: string; readonly retryAt: Instant }
  | { readonly kind: 'dead-letter'; readonly error: string };

export interface OutboxRelayStore {
  /**
   * Claims up to `limit` due messages, hands them to `deliver` and records each outcome, as one
   * unit: claimed rows stay locked (other relays skip them) until the outcomes are stored. Only the
   * oldest unpublished message of each aggregate is due, which keeps every aggregate's messages in
   * version order. Returns the number of messages claimed.
   */
  claimAndDeliver(
    limit: number,
    now: Instant,
    deliver: (
      messages: readonly OutboundMessage[],
    ) => Promise<ReadonlyMap<string, DeliveryOutcome>>,
  ): Promise<number>;

  /** Deletes up to `limit` messages published before `cutoff`; returns how many were deleted. */
  deletePublishedBefore(cutoff: Instant, limit: number): Promise<number>;
}

/** Where outbox messages go: a broker, a webhook, a log. Must throw if delivery failed. */
export interface MessagePublisher {
  publish(message: OutboundMessage): Promise<void>;
}
