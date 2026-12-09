# Sports Event Platform

A TypeScript backend that manages scheduled sports events (football, ice hockey, and more to come)
and serves them to web, mobile and internal consumers. It covers the scheduling side of a sports
platform: fixtures, their lifecycle from scheduled to finished, and a reliable stream of changes
for the systems around it.

- **A domain model where illegal states do not compile.** An event is a discriminated union on
  `status`, transitions are derived from one typed table, and the database repeats the same rules
  as constraints.
- **Safe under concurrency.** Optimistic concurrency (`ETag` / `If-Match`) makes lost updates
  impossible, idempotency keys make retries safe, and a transactional outbox publishes every change
  exactly when it commits.
- **Built for read-heavy, spiky traffic.** Keyset pagination, one SQL statement per read, an index
  per access pattern with [measured query plans](docs/query-plans.md), HTTP caching, bounded pools
  and timeouts, and clean 503s when overloaded.
- **Proven by tests.** 298 tests: type-level, unit, property-based, integration against real
  PostgreSQL, API, contract (Ajv against the committed OpenAPI), concurrency races and database
  failure modes.

```bash
docker compose up --build --wait   # PostgreSQL, migrations, API on :3000, outbox worker
./examples/demo.sh                 # a guided curl tour (needs jq)
# Swagger UI: http://localhost:3000/docs
```

## Contents

- [Architecture](#architecture)
- [Design decisions and alternatives](#design-decisions-and-alternatives)
- [Setup and running](#setup-and-running)
- [Testing](#testing)
- [Assumptions](#assumptions)
- [Known limitations](#known-limitations)
- [With more time](#with-more-time)
- [How the brief maps to this repository](#how-the-brief-maps-to-this-repository)

## Architecture

```mermaid
flowchart LR
  client([Web · Mobile · Internal services]) -->|REST /v1| api
  subgraph service[Sports Event Platform]
    api[API<br/>Fastify · Zod · OpenAPI 3.1]
    worker[Outbox worker]
    subgraph core[Core: no framework imports]
      app[Application<br/>use cases + ports]
      domain[Domain<br/>events · competitors · sports]
    end
    api --> app --> domain
    worker --> app
  end
  app -->|ports implemented by Kysely adapters| pg[(PostgreSQL 18)]
  worker -->|integration events, at least once| broker([Message broker<br/>logging adapter today])
```

Hexagonal layering (`domain ← application ← infrastructure / http`), enforced by ESLint import
rules. The **domain** is plain TypeScript with no dependencies. The **application** layer holds use
cases, owns transaction boundaries through a `UnitOfWork` port, and returns typed `Result` errors.
**Infrastructure** implements the ports with Kysely and PostgreSQL. **HTTP** translates between
JSON and use cases, and turns every error into an RFC 9457 problem document. One image runs three
processes: the stateless API, the outbox worker and a one-shot migrator.

The core model:

```mermaid
stateDiagram-v2
  [*] --> scheduled : create
  scheduled --> scheduled : reschedule
  scheduled --> postponed : postpone(reason)
  scheduled --> live : start
  scheduled --> cancelled : cancel(reason)
  postponed --> scheduled : reschedule
  postponed --> cancelled : cancel(reason)
  live --> finished : finish(result)
  live --> abandoned : abandon(reason)
  finished --> [*]
  cancelled --> [*]
  abandoned --> [*]
```

More detail:

| Document                                     | Covers                                                                                                                |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| [docs/architecture.md](docs/architecture.md) | layers, processes, a request end to end, source layout                                                                |
| [docs/domain-model.md](docs/domain-model.md) | entities and value objects (diagram), the lifecycle union, how the types enforce it, invariants, modelling trade-offs |
| [docs/persistence.md](docs/persistence.md)   | schema (ER diagram), constraints, access patterns and indexes, mapping, transaction boundaries, compromises           |
| [docs/query-plans.md](docs/query-plans.md)   | `EXPLAIN ANALYZE` for every access pattern on 200k events (generated)                                                 |
| [docs/api.md](docs/api.md)                   | endpoints, representations, concurrency, idempotency, pagination, errors, curl examples                               |
| [docs/scalability.md](docs/scalability.md)   | behaviour under load and failure, what to scale next                                                                  |
| [docs/testing.md](docs/testing.md)           | the test layers, how they scale, evidence that they catch bugs                                                        |
| [docs/adr/](docs/adr/README.md)              | eight decision records                                                                                                |
| [docs/plan.md](docs/plan.md)                 | the plan approved before implementation                                                                               |
| [openapi/openapi.json](openapi/openapi.json) | the API contract                                                                                                      |

## Design decisions and alternatives

| Decision                                                                                                    | Why                                                                                                                                            | Rejected                                                                                 |
| ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| **Fastify 5 + Zod 4**, strict TypeScript 6 ([ADR 0001](docs/adr/0001-runtime-and-framework.md))             | One schema gives validation, handler types and the OpenAPI document; `inject()` for fast HTTP tests                                            | Express (no schemas), NestJS (decorators leak into the domain), Hono (thinner ecosystem) |
| **PostgreSQL 18 + Kysely** ([ADR 0002](docs/adr/0002-postgres-and-kysely.md))                               | CHECKs, composite FKs, partial indexes, `SKIP LOCKED`, row-value keysets; a typed query builder with generated row types and no hidden queries | Prisma (cannot express the constraints, model types leak), TypeORM, raw `pg`             |
| **Event as a discriminated union** + transition table ([domain model](docs/domain-model.md))                | Each state carries only its own fields; transition function parameters are derived from the table, so illegal transitions are compile errors   | A flat entity with nullable fields and runtime checks                                    |
| **Invariants in both domain and database**                                                                  | The domain gives precise errors; the database keeps rules true under races and for code paths that bypass the domain                           | Either one alone                                                                         |
| **REST with commands for transitions** ([ADR 0003](docs/adr/0003-rest-over-graphql.md))                     | Cacheable resources for read-heavy consumers; `POST /transitions {action}` keeps intent and makes illegal jumps impossible                     | GraphQL (caching, N+1, cost limits), `PATCH status`                                      |
| **Optimistic concurrency, `If-Match` required** ([ADR 0004](docs/adr/0004-optimistic-concurrency-etags.md)) | Compare-and-set on `version`: no lost updates, no locks across requests, a 412 tells the client exactly what happened                          | Last write wins, `SELECT FOR UPDATE`, `SERIALIZABLE`                                     |
| **Transactional outbox** ([ADR 0005](docs/adr/0005-transactional-outbox.md))                                | A change and its event commit together; relays scale with `SKIP LOCKED`, keep per-event order, back off and dead-letter                        | Publishing in the request (dual write), CDC, `LISTEN/NOTIFY`                             |
| **Keyset pagination** ([ADR 0006](docs/adr/0006-keyset-pagination.md))                                      | Constant cost per page; stable under concurrent inserts; cursors bound to their filters                                                        | `OFFSET` (cost grows with depth, rows shift between pages)                               |
| **Sport registry in code** ([ADR 0007](docs/adr/0007-sport-registry-in-code.md))                            | Sport rules need code anyway; `Record<SportKey, …>` makes the compiler list every place a new sport must be decided                            | Sports as data only                                                                      |
| **Idempotency keys on create** ([ADR 0008](docs/adr/0008-idempotency-keys.md))                              | Safe client retries, race-free because the key is claimed first in the transaction                                                             | Response snapshots (stale, couple layers), client-generated ids                          |
| **UUIDv7 ids, generated in the app**                                                                        | Time-ordered (local B-tree inserts), known before insert (outbox payload, `Location`), not enumerable                                          | `bigserial` (enumerable), UUIDv4 (random index writes)                                   |
| **No mocked database in tests** ([testing](docs/testing.md))                                                | Constraints, locks and races are the interesting behaviour, and they live in PostgreSQL; template databases keep it fast and parallel          | pg-mem (does not honour real constraints or locking), repository mocks                   |

## Setup and running

**Prerequisites:** Node.js 24 (`.nvmrc`), Docker with Compose, and `jq` for the demo script.

### The whole stack in Docker

```bash
docker compose up --build --wait
```

This starts PostgreSQL, applies migrations once (the `migrate` service), then the API on
<http://localhost:3000> and the outbox worker. If ports are taken, set `API_PORT=3001` or
`POSTGRES_PORT=55432`. Then:

```bash
./examples/demo.sh
```

The demo creates competitors and the example fixture from the brief, retries it idempotently,
shows a conditional GET (304), runs the lifecycle, provokes a stale write (412), a forbidden ice
hockey draw (422) and a validation error, then pages through a filtered list. The worker's log
shows the integration events: `docker compose logs -f worker`.

```bash
docker compose down -v
```

### Local development

```bash
npm ci
cp .env.example .env
docker compose up -d postgres
npm run db:migrate
npm run db:seed          # the brief's two fixtures, safe to re-run
npm run dev              # API with reload on :3000
npm run dev:worker       # in another terminal
```

`db:seed` reads the brief's local times as Vienna time: Salzburg vs Sturm at
`2025-07-18T18:30:00+02:00`, KAC vs Capitals at `2025-10-23T09:45:00+02:00`.

### Scripts

| Script                                                                         | Does                                                                                                |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `npm run check`                                                                | format check, lint, typecheck, all tests (what CI runs, minus the drift checks and the image build) |
| `npm test` · `test:unit` · `test:types` · `test:integration` · `test:coverage` | tests (integration needs Docker)                                                                    |
| `npm run lint` · `format` · `typecheck`                                        | quality gates; also enforced on commit by husky and lint-staged                                     |
| `npm run build` · `start` · `start:worker`                                     | production build to `dist/` and run it                                                              |
| `npm run db:migrate` · `db:migrate:down` · `db:seed`                           | database                                                                                            |
| `npm run db:codegen` · `db:codegen:check`                                      | regenerate or verify row types from the migrated schema                                             |
| `npm run openapi:generate` · `openapi:check`                                   | regenerate or verify `openapi/openapi.json`                                                         |
| `npm run db:explain`                                                           | load 200k events into a throwaway container and regenerate `docs/query-plans.md`                    |

Configuration is environment variables, parsed and validated at startup, so a bad value fails
fast. Every variable and its default is in [`.env.example`](.env.example).

## Testing

```bash
npm test
```

All 298 tests run in a few seconds. Tests that need PostgreSQL share one container and get their
own database per file, cloned from a migrated template. See [docs/testing.md](docs/testing.md) for
the layers. Highlights:

- **Type-level tests** fail the build if an illegal transition ever compiles.
- **A model-based property test** runs random command sequences against the lifecycle and a naive
  model side by side.
- **A keyset pagination property test** checks that pages concatenate to exactly the sorted result.
- **Contract tests** validate real responses against the committed OpenAPI document with Ajv, and
  require every documented response to be produced.
- **Concurrency tests** race 12 writers: exactly one wins per version, and nothing is lost or
  duplicated.
- **Failure-mode tests** cover the database down, a statement timeout behind a lock and an
  exhausted pool: clean 503s, nothing half-written.

Each suite was checked by breaking what it protects and watching it fail.

CI (GitHub Actions) runs format, lint, typecheck, all tests, the OpenAPI and row-type drift checks,
the build and the Docker image build. Dependabot keeps npm packages, Actions and the base image
current.

## Assumptions

- This service is the **scheduling bounded context**. It owns events, a minimal competitor
  registry and sport reference data. Competitor master data, live scoring, odds and media are
  other contexts, connected through external references and integration events.
- Sports are **head-to-head** (home vs away), like both examples in the brief.
- The brief's times have no offset. They are read as **Europe/Vienna** local time, because the
  fixtures are Austrian. The API rejects timestamps without an offset and returns UTC.
- **Authentication, authorisation, rate limiting and CORS** belong to the API gateway in front of
  the service. Write endpoints are meant for internal callers.
- **Past start dates are valid** (historical backfills). Only implausible values (before 2000, after 2099) are rejected.
- Events are **never deleted**: they are cancelled. A cancelled fixture can be scheduled again.
- **A broker is out of scope.** The worker publishes through a port, and the shipped adapter logs
  each message.

## Known limitations

- **Delivery is at least once.** A worker crash between publishing and committing re-sends a
  message. Consumers de-duplicate on `(aggregateId, aggregateVersion)`, which is unique.
- **The relay holds row locks while publishing.** That is fine at modest volume; high volume calls
  for a lease-based claim ([scalability](docs/scalability.md)).
- **Dead letters are re-driven by hand** (SQL). They hold back only their own event's later
  messages.
- **Cursors are opaque but not signed.** Tampering can only move a client within its own filters;
  malformed cursors are rejected.
- **No load test yet.** Behaviour under load is designed and partly tested (failure modes, races,
  query plans), not benchmarked.
- **Graceful shutdown** turns readiness to 503 and closes the server at the same moment. Behind a
  load balancer, add a short `preStop` delay.
- **Thin competitor management:** no rename, merge or delete. No venues, competitions or seasons.
  No sport-specific result detail (overtime, shoot-outs).
- **Dev-only audit findings:** `npm audit` reports 7 moderate issues (glob, minimatch) reached only
  through the Testcontainers toolchain. The production dependency tree is clean
  (`npm audit --omit=dev`: 0). The only available fix downgrades Testcontainers.

### Deviations from the approved plan

- **TypeScript 6.0, not 7.** typescript-eslint supports TypeScript below 6.1, and the plan said to
  use the newest version the linting setup supports.
- **Idempotency records store the created resource id, not the HTTP response** (migration 0002). A
  replay returns the current state, and the application layer no longer depends on the HTTP
  representation ([ADR 0008](docs/adr/0008-idempotency-keys.md)).
- **The outbox gained more than planned** (migration 0003): retry scheduling with exponential
  back-off and jitter, dead letters, per-aggregate ordering, and retention purging of published
  messages.
- **Competitors are listed by sport, then name**, with a `(sport, lower(name))` cursor, which the
  existing unique index serves.
- **Lists use `no-cache` instead of a micro-cache.** A short shared cache belongs at the CDN or
  gateway, where it can be tuned per consumer.
- **Added:** `npm run db:explain` and [docs/query-plans.md](docs/query-plans.md), from the plan's
  stretch list.

## With more time

Roughly in priority order:

1. **A real broker adapter** (Kafka or SNS/SQS) behind `MessagePublisher`, an AsyncAPI document
   for the integration events, and an operator command to re-drive dead letters.
2. **A load test** (k6) of the read paths and the transitions endpoint, with the results in
   `docs/scalability.md`.
3. **Authentication and authorisation** if the service ever faces clients directly: OAuth2 client
   credentials for internal writers, scopes per command.
4. **Richer domain:** competitions, seasons and venues as their own aggregates; sport-specific
   results (`ResultDetails<S>` keyed by the sport registry); multi-competitor events through an
   `event_participants` table.
5. **Feed ingestion:** an upsert-by-external-ref endpoint for data providers, building on the
   existing `(provider, external_id)` uniqueness.
6. **Operations:** OpenTelemetry traces and metrics (outbox lag, 412 rate, pool saturation), a
   `preStop` hook, and Kubernetes manifests.
7. **Growth:** read replicas for the read model, PgBouncer, range partitioning of `events` by
   `starts_at` (see [scalability](docs/scalability.md)).
8. **Client SDK:** generate a typed client from `openapi.json` and use it in the contract tests.

## How the brief maps to this repository

| Brief                                                                                                     | Where                                                                                                                                |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Domain model: entities, value objects, unions, invariants, lifecycle, extensibility, diagram, trade-offs  | [`src/domain`](src/domain), [docs/domain-model.md](docs/domain-model.md)                                                             |
| Persistence: constraints, indexes per access pattern, mapping, transaction boundaries, compromises        | [`src/infrastructure`](src/infrastructure), [docs/persistence.md](docs/persistence.md), [docs/query-plans.md](docs/query-plans.md)   |
| API: create, retrieve one and many, efficient queries, explicit errors, concurrency, behaviour under load | [`src/http`](src/http), [`src/application`](src/application), [docs/api.md](docs/api.md), [docs/scalability.md](docs/scalability.md) |
| Consumer interface: OpenAPI and curl                                                                      | [openapi/openapi.json](openapi/openapi.json), `/docs`, [examples/](examples)                                                         |
| Tests: core logic and boundaries; property-based, contract, concurrency and failure-mode tests            | `src/**/*.test.ts`, [test/](test), [docs/testing.md](docs/testing.md)                                                                |
| Tooling justified                                                                                         | [ADRs](docs/adr/README.md), [docs/plan.md](docs/plan.md#1-tooling-decisions-each-gets-a-short-adr)                                   |
| README and AI reflection                                                                                  | this file, [AI_Reflection.txt](AI_Reflection.txt)                                                                                    |
