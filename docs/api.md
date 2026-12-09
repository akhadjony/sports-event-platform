# API

REST over JSON, versioned under `/v1`. The contract is
[`openapi/openapi.json`](../openapi/openapi.json) (OpenAPI 3.1). It is generated from the same Zod
schemas that validate requests and serialise responses, committed, and checked for drift in CI.
A running server also serves Swagger UI at `/docs` and the document at `/docs/json`. Why REST:
[ADR 0003](adr/0003-rest-over-graphql.md).

Try it: [`examples/demo.sh`](../examples/demo.sh) (curl) or
[`examples/api.http`](../examples/api.http) (VS Code REST Client, JetBrains HTTP Client).

## Endpoints

| Method and path                                          | Purpose                                                   | Success   | Notable headers                                               |
| -------------------------------------------------------- | --------------------------------------------------------- | --------- | ------------------------------------------------------------- |
| `GET /health/live`                                       | the process is up                                         | 200       |                                                               |
| `GET /health/ready`                                      | the database answers and the process is not shutting down | 200 / 503 |                                                               |
| `GET /v1/sports`                                         | supported sports and their rules                          | 200       | `Cache-Control: public, max-age=3600`                         |
| `POST /v1/competitors`                                   | register a competitor                                     | 201       | `Location`                                                    |
| `GET /v1/competitors?sport=&limit=&cursor=`              | competitors, by sport then name                           | 200       | `Link: rel="next"`                                            |
| `GET /v1/competitors/{id}`                               | one competitor                                            | 200       |                                                               |
| `POST /v1/events`                                        | schedule an event                                         | 201       | `Idempotency-Key` → `Location`, `ETag`, `Idempotent-Replayed` |
| `GET /v1/events?…`                                       | the collection (filters below)                            | 200       | `Link: rel="next"`, `Cache-Control: no-cache`                 |
| `GET /v1/events/{id}`                                    | one event                                                 | 200 / 304 | `ETag`, `If-None-Match`                                       |
| `GET /v1/events/by-external-ref/{provider}/{externalId}` | look up by upstream feed id                               | 200       | `Content-Location`, `ETag`                                    |
| `POST /v1/events/{id}/transitions`                       | a lifecycle command                                       | 200       | `If-Match` (required) → `ETag`                                |

## Representations

An event is a discriminated union on `status`. Each variant carries only the fields that apply
(`result` only when finished, `reason` only when postponed, cancelled or abandoned). The OpenAPI
document expresses this as `oneOf` with an explicit `discriminator` mapping, so generated clients
get precise types.

```json
{
  "id": "01a25b4c-7889-77c2-b0ee-6ae304262c82",
  "sport": "football",
  "status": "finished",
  "startsAt": "2025-07-18T16:30:00.000Z",
  "home": { "id": "01a25b4c-7823-…", "name": "Salzburg" },
  "away": { "id": "01a25b4c-7840-…", "name": "Sturm" },
  "startedAt": "2025-07-18T16:31:02.000Z",
  "finishedAt": "2025-07-18T18:24:40.000Z",
  "result": { "home": 2, "away": 1 },
  "externalRefs": [{ "provider": "demo-feed", "externalId": "m-1001" }],
  "metadata": { "round": 1 },
  "version": 3,
  "createdAt": "2025-07-01T09:00:00.000Z",
  "updatedAt": "2025-07-18T18:24:40.000Z"
}
```

- **Times** are RFC 3339. Input must carry an explicit offset (`2025-07-18T18:30:00+02:00`); a
  naive local time is ambiguous and is rejected. Output is always UTC (`Z`).
- **Transition timestamps** (`startedAt`, `finishedAt`, …) come from the server clock, never from
  the client.

## Creating an event

```bash
curl -i http://localhost:3000/v1/events \
  -H 'content-type: application/json' \
  -H 'idempotency-key: 7d4c9b9e-6c38-4c4f-9a59-3c0e0d0f1a11' \
  -d '{
    "sport": "football",
    "homeCompetitorId": "<Salzburg id>",
    "awayCompetitorId": "<Sturm id>",
    "startsAt": "2025-07-18T18:30:00+02:00",
    "externalRefs": [{ "provider": "demo-feed", "externalId": "m-1001" }],
    "metadata": { "round": 1 }
  }'
```

`201 Created` with `Location: /v1/events/{id}` and `ETag: "1"`.

**Idempotency.** `Idempotency-Key` is optional: 1–255 visible ASCII characters, kept for 24 hours.
Repeating the same request with the same key returns the same event, with `201` and
`Idempotent-Replayed: true`, instead of creating a duplicate. This holds even when the retries
arrive concurrently. Reusing a key with a _different_ body returns `422 IDEMPOTENCY_KEY_REUSED`.
A replay returns the event's current representation, not a stored snapshot.

## Changing state: commands with optimistic concurrency

State changes are commands posted to `/transitions`, never field updates. The body is a union on
`action`:

| `action`     | Body                     | Allowed from         |
| ------------ | ------------------------ | -------------------- |
| `start`      | none                     | scheduled            |
| `postpone`   | `reason`                 | scheduled            |
| `reschedule` | `startsAt`               | scheduled, postponed |
| `cancel`     | `reason`                 | scheduled, postponed |
| `finish`     | `result: { home, away }` | live                 |
| `abandon`    | `reason`                 | live                 |

```bash
curl -i -X POST http://localhost:3000/v1/events/$ID/transitions \
  -H 'content-type: application/json' \
  -H 'if-match: "2"' \
  -d '{"action":"finish","result":{"home":2,"away":1}}'
```

`If-Match` must carry the version you read (the `ETag`). Without it the API answers
`428 PRECONDITION_REQUIRED`. If someone else changed the event first, it answers
`412 VERSION_MISMATCH` with the current version in the body and in the `ETag` header: re-read and
decide again. A lost update is therefore impossible, not merely unlikely
([ADR 0004](adr/0004-optimistic-concurrency-etags.md)).

## Collections

`GET /v1/events` filters, all optional and combinable:

| Parameter      | Meaning                                                                   |
| -------------- | ------------------------------------------------------------------------- |
| `sport`        | `football`, `ice_hockey`                                                  |
| `status`       | comma-separated, e.g. `scheduled,live`                                    |
| `competitorId` | events where the competitor plays home or away                            |
| `from`, `to`   | `from <= startsAt < to` (RFC 3339 with offset); `to` must be after `from` |
| `order`        | `asc` (default, soonest first) or `desc`                                  |
| `limit`        | 1–100, default 20                                                         |
| `cursor`       | from the previous page                                                    |

```json
{ "data": [ … ], "page": { "limit": 20, "nextCursor": "eyJ2IjoxLCJwIjp7…" } }
```

The `Link: <…&cursor=…>; rel="next"` header carries the full URL of the next page. Pagination is
**keyset**, by `(startsAt, id)`. Every page costs one index range scan however deep you go, and
rows inserted or changed while you page neither shift nor duplicate results
([ADR 0006](adr/0006-keyset-pagination.md)). Cursors are opaque and bound to their filters: reusing
a cursor with different filters returns `400 INVALID_CURSOR`. The last page has
`nextCursor: null` and no `Link` header.

## Errors

Every error is an [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problem document with
`Content-Type: application/problem+json`. The stable `code` field is meant for programs; `title`
and `detail` are for people.

```json
{
  "type": "urn:sports-event-platform:problem:version-mismatch",
  "title": "The event was modified by someone else",
  "status": 412,
  "code": "VERSION_MISMATCH",
  "detail": "Expected version 1, but the event is at version 2. Re-read it and retry.",
  "instance": "/v1/events/01a25b4c-78f2-76f0-a142-1be0b4a91792/transitions",
  "requestId": "4c0e4a7e-0f3b-4b0e-9a63-5f1c2d9e8b77",
  "currentVersion": 2
}
```

| Status   | Codes                                                                                                                              | What the client should do                                        |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| 400      | `VALIDATION_FAILED` (with `errors: [{ path, message }]`, every problem at once), `MALFORMED_JSON`, `INVALID_CURSOR`, `BAD_REQUEST` | fix the request                                                  |
| 404      | `EVENT_NOT_FOUND`, `COMPETITOR_NOT_FOUND`, `ROUTE_NOT_FOUND`                                                                       |                                                                  |
| 409      | `INVALID_TRANSITION`, `DUPLICATE_EVENT`, `DUPLICATE_COMPETITOR`, `EXTERNAL_REF_TAKEN`                                              | the request conflicts with current state                         |
| 412      | `VERSION_MISMATCH`                                                                                                                 | re-read, then retry with the new `ETag`                          |
| 413, 415 | `PAYLOAD_TOO_LARGE` (64 KiB), `UNSUPPORTED_MEDIA_TYPE`                                                                             |                                                                  |
| 422      | `SAME_COMPETITOR`, `COMPETITOR_SPORT_MISMATCH`, `UNKNOWN_COMPETITOR`, `DRAW_NOT_ALLOWED`, `IDEMPOTENCY_KEY_REUSED`                 | a business rule refused it                                       |
| 428      | `PRECONDITION_REQUIRED`                                                                                                            | send `If-Match`                                                  |
| 503      | `SERVICE_UNAVAILABLE`                                                                                                              | retry after `Retry-After` seconds; the request had no effect     |
| 500      | `INTERNAL`                                                                                                                         | a bug: quote the `requestId`; details are only in the server log |

Each code has a fixed status and title in one table, `ERROR_CATALOGUE`, typed
`satisfies Record<ErrorCode, …>`: a new error code without an HTTP mapping does not compile.
Responses are validated against their schema before they are sent, and the contract suite checks
real responses against the committed OpenAPI document with an independent validator (Ajv).

## Cross-cutting behaviour

- **Request ids.** A valid incoming `X-Request-Id` (`[\w.:-]{1,128}`) is reused, otherwise one is
  generated. It is echoed in the response, written on every log line and included in problems.
- **Caching.** Sports are cacheable for an hour. A single event has an `ETag`, and
  `If-None-Match` gets `304 Not Modified`. Lists and events use `no-cache` (revalidate) because
  their state changes during a match.
- **Limits.** 64 KiB bodies, a 10-second request timeout, at most 100 items per page, cursors up to
  1,024 characters, at most 10 external refs per event, metadata up to 8 KiB.
- **Overload.** When event-loop delay exceeds its threshold, or the database is unreachable, slow
  or out of pooled connections, the API answers `503` with `Retry-After` instead of queueing
  without bound. See [scalability.md](scalability.md).
- **Not in this service:** authentication, authorisation, rate limiting and CORS are expected at
  the API gateway. Write endpoints are meant for internal callers.
