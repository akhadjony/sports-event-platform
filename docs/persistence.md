# Persistence

PostgreSQL 18 through Kysely (a typed SQL builder) and node-postgres. The schema lives in
`src/infrastructure/db/migrations`. Row types in `db-types.ts` are generated from the migrated
schema, and CI fails if they drift (`npm run db:codegen:check`). Why these tools:
[ADR 0002](adr/0002-postgres-and-kysely.md).

## Schema

```mermaid
erDiagram
  sports ||--o{ competitors : "sport_key"
  sports ||--o{ events : "sport_key"
  competitors ||--o{ events : "home (id, sport_key)"
  competitors ||--o{ events : "away (id, sport_key)"
  events ||--o{ event_external_refs : "event_id"
  events ||--o{ outbox_messages : "aggregate_id (no FK)"
  sports {
    text key PK
    text name
  }
  competitors {
    uuid id PK
    text sport_key FK
    text name "unique per sport, case-insensitive"
    timestamptz created_at
  }
  events {
    uuid id PK
    text sport_key FK
    uuid home_competitor_id FK
    uuid away_competitor_id FK
    timestamptz starts_at
    text status "CHECK: 6 states"
    timestamptz started_at "live, finished, abandoned"
    timestamptz finished_at "finished"
    smallint home_score "finished"
    smallint away_score "finished"
    timestamptz postponed_at "postponed"
    timestamptz cancelled_at "cancelled"
    timestamptz abandoned_at "abandoned"
    text status_reason "postponed, cancelled, abandoned"
    jsonb metadata
    int version
    timestamptz created_at
    timestamptz updated_at
  }
  event_external_refs {
    uuid event_id PK
    text provider PK
    text external_id "unique per provider"
  }
  outbox_messages {
    uuid id PK
    text type
    jsonb payload
    int aggregate_version "unique per aggregate"
    timestamptz occurred_at
    timestamptz available_at
    timestamptz published_at
    timestamptz dead_lettered_at
    int attempts
  }
  idempotency_keys {
    text scope PK
    text key PK
    text request_hash
    uuid resource_id
    timestamptz created_at
  }
```

### Constraints mirror the domain

Every constraint is named, so the persistence adapters can turn a violation into a typed error by
name. The `events` table repeats the domain union as CHECKs:

| Constraint                                                                                            | Rule                                                                                                                         |
| ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `events_status_ck`                                                                                    | status is one of the six states                                                                                              |
| `events_started_at_ck`                                                                                | `started_at` is set exactly when status is live, finished or abandoned                                                       |
| `events_finished_ck`                                                                                  | `finished_at` and both scores are set exactly when status is finished                                                        |
| `events_postponed_at_ck`, `events_cancelled_at_ck`, `events_abandoned_at_ck`                          | each timestamp is set exactly in its state                                                                                   |
| `events_status_reason_ck`                                                                             | a reason (1–500 characters) is set exactly when postponed, cancelled or abandoned                                            |
| `events_finished_after_started_ck`, `events_abandoned_after_started_ck`                               | timestamps are ordered                                                                                                       |
| `events_distinct_competitors_ck`                                                                      | home ≠ away                                                                                                                  |
| `events_home_competitor_fk`, `events_away_competitor_fk`                                              | `(competitor_id, sport_key)` references `competitors (id, sport_key)`, so a competitor can only play events of its own sport |
| `events_score_range_ck`, `events_version_ck`, `events_metadata_ck`, `events_updated_after_created_ck` | value ranges                                                                                                                 |
| `events_fixture_uq` (partial unique index)                                                            | one event per (home, away, starts_at) unless it was cancelled                                                                |
| `event_external_refs_provider_external_id_uq`                                                         | an upstream id points at exactly one event                                                                                   |
| `outbox_messages_aggregate_version_uq`                                                                | one message per aggregate version, which doubles as the consumers' de-duplication key                                        |

`status` is `text` with a CHECK rather than a PostgreSQL `ENUM`, because enum values cannot be
dropped and are awkward to migrate.

## Access patterns and indexes

Every index exists for a named access pattern, and every pattern has a measured plan.
[query-plans.md](query-plans.md) is generated by `npm run db:explain`. That command loads 200,000
events into a disposable container and runs `EXPLAIN (ANALYZE, BUFFERS)` on the exact SQL the
adapters send.

| #   | Access pattern                                                   | Index                                                                                                                              | Measured (200k events)          |
| --- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| AP1 | event by id                                                      | `events_pkey`                                                                                                                      | 0.04 ms                         |
| AP2 | time window across sports, keyset-paginated by `(starts_at, id)` | `events_starts_at_idx (starts_at, id)`                                                                                             | 0.1 ms, page 1 and page n alike |
| AP3 | time window for one sport (plus status filter)                   | `events_sport_starts_at_idx (sport_key, starts_at, id)`                                                                            | 0.15 ms                         |
| AP4 | a competitor's fixtures, home **or** away                        | `events_home_competitor_starts_at_idx`, `events_away_competitor_starts_at_idx` (BitmapOr)                                          | 1 ms                            |
| AP5 | live now                                                         | partial `events_live_idx … WHERE status = 'live'`                                                                                  | 0.05 ms                         |
| AP6 | lookup by upstream id                                            | `event_external_refs_provider_external_id_uq`                                                                                      | 0.05 ms                         |
| AP7 | duplicate-fixture guard                                          | partial unique `events_fixture_uq`                                                                                                 | n/a                             |
| AP8 | outbox relay: due, unpublished, oldest first                     | partial `outbox_messages_due_idx (occurred_at, id) INCLUDE (available_at) WHERE published_at IS NULL AND dead_lettered_at IS NULL` | 0.1 ms                          |
| AP9 | idempotency TTL purge, outbox retention purge                    | `idempotency_keys_created_at_idx`, partial `outbox_messages_published_at_idx`                                                      | n/a                             |
| —   | competitors of a sport, by name                                  | unique `competitors_sport_name_uq (sport_key, lower(name))`                                                                        | 0.02 ms                         |

Notes from the plans:

- **Keyset pagination costs the same on every page.** The cursor becomes the row-value predicate
  `(starts_at, id) > ($1, $2)`, which reads straight off the index. `OFFSET` would scan and
  discard every earlier row.
- **AP4 is the one pattern that sorts.** `home = $c OR away = $c` cannot be read in index order, so
  PostgreSQL combines both indexes with a BitmapOr and keeps a top-N heap. The cost grows with one
  competitor's total fixtures (a few hundred over many seasons), not with the table. If that ever
  matters, the query can become a `UNION ALL` of two ordered index scans with a `LIMIT` on each.
  At this size the planner also prefers hashing the small `competitors` table to index lookups.
- **Composite FKs are covered.** The competitor indexes lead with `home_competitor_id` /
  `away_competitor_id`, so deleting or updating a competitor never scans `events`.

## Mapping between rows and the domain

- `event-row-mapper.ts` converts both ways. `eventToRow` writes a flat row with `NULL` in every
  column that does not apply to the state. `rowToEvent` rebuilds the right union member and
  **re-parses every column through the domain's smart constructors**. A row that somehow breaks an
  invariant raises `PersistenceIntegrityError` with the table, row id and column, instead of
  leaking a half-valid object. A property test round-trips every state reachable by random command
  sequences through a real database.
- **CQRS-lite.** `EventRepository` loads and saves aggregates by id for commands.
  `EventReadModel` serves queries: one SQL statement joins both competitors' names and gathers the
  external refs with a correlated `json_agg` subquery (Kysely's `jsonArrayFrom`), which is an index
  lookup per returned row. There is no N+1, and no lazy loading that could introduce it.
- **Database errors stay in infrastructure.** `23505` unique violations are translated into typed
  application errors by constraint name (`events_fixture_uq` → `DUPLICATE_EVENT`, and so on).
  Connection, timeout and lock errors are classified as transient (`isTransientDatabaseError`),
  and the HTTP layer answers those with 503 and `Retry-After`. Application code never sees a `pg`
  error.

## Transaction boundaries

Use cases own their transactions through the `UnitOfWork` port. Repositories never open one. A use
case returning an error `Result` rolls the transaction back, so a business error can never leave a
partial write behind. Everything runs at PostgreSQL's default `READ COMMITTED`. Correctness comes
from constraints and compare-and-set, not from `SERIALIZABLE`, which would turn ordinary contention
into retry loops.

| Use case          | One transaction                                                                                                                                                                                                |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create event      | claim the idempotency key (if sent) → load both competitors in one query → `scheduleEvent` → insert event and refs → append `sport_event.created` to the outbox                                                |
| Transition event  | load the aggregate → check the expected version → `applyCommand` → `UPDATE … SET version = $next WHERE id = $id AND version = $expected` (0 rows → `VERSION_MISMATCH`) → append the domain event to the outbox |
| Create competitor | insert (unique index → `DUPLICATE_COMPETITOR`)                                                                                                                                                                 |
| Reads             | one statement, no explicit transaction                                                                                                                                                                         |
| Outbox relay      | `SELECT … FOR UPDATE SKIP LOCKED` → publish → mark published, or schedule a retry, or dead-letter                                                                                                              |

**No lost updates without row locks.** A transition reads without locking and writes with a
compare-and-set on `version`. Of two writers that read the same version, exactly one update matches
`WHERE version = $expected`. The other gets 0 rows and a 412. The concurrency suite races 12
clients against one event to prove it ([ADR 0004](adr/0004-optimistic-concurrency-etags.md)).

**Idempotent create, with no check-then-insert race.** The idempotency key is inserted _first_ in
the create transaction. A concurrent duplicate blocks on the primary key until the first
transaction finishes. If the first commits, the duplicate gets a unique violation, rolls back
(undoing anything it did), re-reads the key and replays the result. If the first rolls back, the
duplicate simply proceeds. See [ADR 0008](adr/0008-idempotency-keys.md).

**The outbox makes publishing atomic with the change.** The domain event row commits or rolls back
with the state change it describes, so there is never an event without a change, or a change
without an event ([ADR 0005](adr/0005-transactional-outbox.md)).

## Migrations

| Migration                             | Change                                                                                                                                                                                                |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0001_initial_schema`                 | tables, constraints and indexes above; seeds `sports`                                                                                                                                                 |
| `0002_idempotency_resource_reference` | idempotency records store the created `resource_id` instead of a serialised HTTP response, so the application layer no longer depends on the HTTP representation and replays return the current state |
| `0003_outbox_dead_letters`            | `dead_lettered_at`, retry scheduling via `available_at`, the `due` and `published_at` partial indexes                                                                                                 |

Migrations run as their own step (`npm run db:migrate`, or the one-shot `migrate` service in
Compose), never on application start. Replicas booting at the same moment would otherwise race each
other. Every migration has a `down`, and the schema suite migrates all the way down and back up.

## Compromises

- **The read model knows about joins** that the pure aggregate does not. That is the CQRS
  trade-off: reads are shaped for consumers, writes for invariants.
- **Generated row types are wide** (`string` for a constrained `text` column). The mapper narrows
  them by parsing, which is also what catches corrupted rows.
- **The relay publishes while holding row locks.** A slow broker holds those locks for the publish
  timeout. That is simple and correct for one relay or a few. At high volume the claim would become
  a short lease (`claimed_until`) committed before publishing.
- **Delivery is at-least-once.** A crash between publish and commit re-publishes. Consumers
  de-duplicate on `(aggregate_id, aggregate_version)`, which the outbox guarantees to be unique.
- **Partitioning is not done yet.** If `events` is range-partitioned by `starts_at` later, every
  unique constraint must include the partition key. `events_fixture_uq` already does. The primary
  key would become `(id, starts_at)`, and the foreign key from `event_external_refs` would have to
  carry `starts_at` too. See [scalability.md](scalability.md).
