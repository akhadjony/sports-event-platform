# 0003. REST with OpenAPI 3.1, not GraphQL

## Context

The consumers are web clients, mobile apps and internal services. They mostly read fixtures and
event details, often the same ones, and often around the same moments. Writes are lifecycle
commands from internal callers.

## Decision

Resource-oriented **REST** under `/v1`, described by a generated **OpenAPI 3.1** document that is
committed and checked in CI.

- Reads are resources (`/v1/events`, `/v1/events/{id}`) that work with HTTP caching: `ETag`,
  `If-None-Match`/304, `Cache-Control`, CDNs.
- Writes are **commands** (`POST /v1/events/{id}/transitions` with an `action`), not field updates,
  so intent and data (reason, result) are explicit and illegal jumps are impossible.
- Errors are RFC 9457 problem documents with stable codes.

## Alternatives

- **GraphQL**: flexible reads, but caching moves from HTTP into the client, resolvers invite N+1
  queries, and query cost needs limiting. None of that pays off for a few resource shapes. It can
  be added later as a BFF over the same application layer.
- **`PATCH /events/{id}` with a `status` field**: loses intent and makes illegal transitions
  something to validate after the fact instead of something unrepresentable.
- **gRPC**: good for internal callers, unfriendly to browsers and curl.

## Consequences

- Clients that need several resources make several calls. The read model already embeds competitor
  names and external refs to keep the common screens to one call.
- The `/v1` prefix and the committed contract make breaking changes deliberate: a change to the
  contract shows up in review as a diff to `openapi/openapi.json`.
