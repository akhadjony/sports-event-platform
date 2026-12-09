# 0005. A transactional outbox for integration events

## Context

Other systems (odds, notifications, search, live data) need to learn about schedule changes.
Publishing to a broker directly from a request handler has two failure windows: the database
commits and the publish fails (consumers miss a change), or the publish succeeds and the
transaction rolls back (consumers see a change that never happened).

## Decision

- Every successful command appends its domain event to `outbox_messages` **in the same
  transaction** as the state change.
- A separate worker relays messages:
  `SELECT … WHERE published_at IS NULL AND dead_lettered_at IS NULL AND available_at <= now() …
FOR UPDATE SKIP LOCKED LIMIT n`.
- **Per-aggregate ordering**: a message is only eligible when no earlier version of the same event
  is still unpublished, so consumers see versions in order even with several relays and retries.
- Failures retry with exponential back-off and equal jitter. After `OUTBOX_MAX_ATTEMPTS` the
  message is dead-lettered: kept, marked and logged. It then holds back only its own aggregate.
- Payloads are versioned (`schemaVersion: 1`), and `(aggregate_id, aggregate_version)` is unique:
  the consumers' de-duplication key.
- The worker purges published messages after `OUTBOX_RETENTION_HOURS`.
- The broker is a port (`MessagePublisher`). The shipped adapter logs; Kafka, SNS and the like are
  out of scope.

## Alternatives

- **Publish in the request**: the dual-write problem above.
- **Change data capture (Debezium on the WAL)**: robust and fast, but it is a whole platform
  component, and it publishes table rows rather than intentional domain events.
- **`LISTEN/NOTIFY`**: not durable. A notification sent while no listener is connected is lost.

## Consequences

- Delivery is **at least once**. A crash after publishing but before commit publishes again, so
  consumers must de-duplicate. The unique `(aggregate_id, aggregate_version)` makes that easy.
- Delivery is asynchronous, typically within one poll interval (1 s by default).
- The relay publishes while holding its row locks, which is simple and correct. At high volume it
  would claim with a short lease instead ([scalability.md](../scalability.md)).
