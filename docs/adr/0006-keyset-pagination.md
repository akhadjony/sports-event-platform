# 0006. Keyset pagination with opaque, filter-bound cursors

## Context

`GET /v1/events` serves schedules that consumers page through. The table grows without bound, and
the rows near "now" change status while someone is paging.

## Decision

- Sort by `(starts_at, id)`, ascending or descending. `id` breaks ties, so the order is total.
- The next page starts strictly after the last row: `WHERE (starts_at, id) > ($1, $2)`, a row-value
  comparison that reads straight off `events_starts_at_idx (starts_at, id)` (and the per-sport and
  per-competitor variants).
- The cursor is **opaque** base64url JSON: `{ v: 1, p: { s, i }, f: <hash of the filters> }`.
  Using it with different filters returns `400 INVALID_CURSOR`, instead of silently returning
  pages from another query.
- Responses carry `page.nextCursor` and a `Link: <…>; rel="next"` header. Page size defaults to 20
  and is capped at 100.

## Alternatives

- **`LIMIT/OFFSET`**: every page scans and discards all earlier rows, so the cost grows with page
  depth. Concurrent inserts shift rows between pages, producing duplicates and gaps.
- **Page numbers and total counts**: `count(*)` over a large filtered set is expensive and goes
  stale immediately. Clients of a schedule need "next", not "page 4,711 of 9,000".

## Consequences

- No jumping to an arbitrary page. That fits a feed; an admin UI with page numbers would need
  something else.
- Cursors are not signed. A client can decode one, but tampering can only move its own position
  within its own filters, and malformed cursors are rejected. Signing would be cheap to add if
  cursors ever carried anything sensitive.
- A property test proves that concatenated pages equal the full sorted result, with no gaps or
  duplicates, for random data, page sizes and both directions.
