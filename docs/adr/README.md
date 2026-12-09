# Architecture decision records

Short records of the decisions that shape this service: the context, the choice, what was rejected
and what it costs. All were accepted on 2026-12-09.

| #                                            | Decision                                                |
| -------------------------------------------- | ------------------------------------------------------- |
| [0001](0001-runtime-and-framework.md)        | Node.js 24, strict TypeScript, Fastify 5 and Zod        |
| [0002](0002-postgres-and-kysely.md)          | PostgreSQL with Kysely, not an ORM                      |
| [0003](0003-rest-over-graphql.md)            | REST with OpenAPI 3.1, not GraphQL                      |
| [0004](0004-optimistic-concurrency-etags.md) | Optimistic concurrency with versions, ETag and If-Match |
| [0005](0005-transactional-outbox.md)         | A transactional outbox for integration events           |
| [0006](0006-keyset-pagination.md)            | Keyset pagination with opaque, filter-bound cursors     |
| [0007](0007-sport-registry-in-code.md)       | The sport registry lives in code                        |
| [0008](0008-idempotency-keys.md)             | Idempotency keys for creates                            |
