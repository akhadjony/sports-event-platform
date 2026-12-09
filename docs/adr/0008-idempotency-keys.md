# 0008. Idempotency keys for creates

## Context

Creating an event is not naturally idempotent. A client whose request times out cannot know
whether the event exists, and a blind retry creates a second one. Feeds and mobile clients retry
often. The fixture unique index catches exact duplicates, but not a retry that a gateway delivers
twice concurrently, or a create whose body changed slightly.

## Decision

- `POST /v1/events` accepts an optional `Idempotency-Key` (1–255 visible ASCII characters).
- The record, `(scope, key) → request hash, resource id`, is inserted **first** inside the create
  transaction. A concurrent request with the same key blocks on the primary key. If the first
  commits, the second gets a unique violation, rolls back, re-reads the key and replays. If the
  first rolls back, the second proceeds. There is no check-then-insert window.
- The request hash is SHA-256 over canonical JSON (sorted keys), so semantically equal bodies
  match. The same key with a different body → `422 IDEMPOTENCY_KEY_REUSED`.
- A replay returns `201` with the event's **current** representation and `Idempotent-Replayed:
true`. The record stores the resource id, not a serialised HTTP response (migration 0002).
- Failed requests are not remembered, so a corrected retry with the same key can succeed.
- Keys expire after `IDEMPOTENCY_KEY_TTL_HOURS` (24); the worker purges them.

## Alternatives

- **Store and replay the original response body**: byte-identical replays, but it makes the
  application layer depend on the HTTP representation, and it replays a stale snapshot after the
  event has changed. The first implementation did this; migration 0002 replaced it.
- **Client-generated event ids (PUT-to-create)**: idempotent by construction, but it hands id
  generation to clients and complicates the UUIDv7 ordering guarantees.
- **Rely on the fixture unique index**: catches true duplicates, but returns 409 to a retry that
  should have succeeded, and does nothing for events without a natural key.

## Consequences

- Clients that want safe retries must send a key. The demo and the seed script do.
- Idempotency is per operation scope (`create-event`). Transitions do not need it: `If-Match`
  already makes a retried transition fail safely with 412 instead of applying twice.
