# 0004. Optimistic concurrency with versions, ETag and If-Match

## Context

Several actors can change the same event: an operator, a data feed, an automated scheduler. Read,
decide, write is the natural flow, and without protection the second writer silently overwrites the
first (a lost update). Contention is low per event, but it is real around kick-off and full time.

## Decision

- Every event has a `version`, starting at 1 and incremented by exactly one on every successful
  command.
- The HTTP representation exposes it as a strong `ETag: "<version>"`.
- `POST /transitions` **requires** `If-Match`. Missing → `428 PRECONDITION_REQUIRED`.
- The write is a compare-and-set:
  `UPDATE events SET …, version = $expected + 1 WHERE id = $id AND version = $expected`. Zero rows
  updated → `412 VERSION_MISMATCH` with the current version, so the client can re-read and decide
  again.
- No row lock is held between the read and the write. The conditional `UPDATE` is atomic on its
  own.

## Alternatives

- **Last write wins**: loses updates silently.
- **Pessimistic locking (`SELECT … FOR UPDATE`) across the request**: holds locks while
  application code runs, serialises readers behind writers and risks deadlocks. It does not even
  help across HTTP requests, where the read happened in an earlier request.
- **`SERIALIZABLE` isolation**: correct, but it turns ordinary contention into serialization
  failures that every caller must retry, and the conflict is not visible to the HTTP client as a
  precondition.
- **Making `If-Match` optional**: convenient, but every client that forgets it reintroduces lost
  updates.

## Consequences

- Clients must send `If-Match`, which makes the API a little stricter to use. Problem responses
  carry `currentVersion` and an `ETag` to make recovery a single step.
- The concurrency suite proves it: 12 racing writers on one version get exactly one success, and 12
  clients retrying until they succeed lose no update.
