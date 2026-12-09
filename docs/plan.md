# Sports Event Platform — Implementation Plan

Status: **Approved** on 2026-12-09. This is the plan the implementation follows; deviations are noted in the README.

- Project location: `~/Documents/sports-event-platform`
- Toolchain on this machine: Node v24.15.0 (LTS), npm 11.12.1, Docker 29.9.2 + Compose v5.6.1 (daemon running), git 2.54, gh 2.93. No local `psql`/Postgres, so the database runs in Docker.
- Once the repo exists, this plan is copied into it as `docs/plan.md`, so reviewers can see the plan behind the commit history.

---

## 0. Requirements traceability (PDF → where it's covered)

| #     | PDF requirement                                                                                       | How it's satisfied                                                                                                                       | Where                                |
| ----- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| T     | TypeScript on Node.js, relational DB, ORM of your choice, **justify tooling**                         | TS strict-plus, Node 24 LTS, PostgreSQL 18, Kysely; one ADR per decision                                                                 | `tsconfig.json`, `docs/adr/*`        |
| 1a    | Core domain entities & boundaries                                                                     | `Sport`, `Competitor`, `SportEvent` aggregate; layered modules with lint-enforced boundaries                                             | `src/domain/*`, `eslint.config.js`   |
| 1b    | Intentional TS: value objects, discriminated unions, invariants                                       | Branded IDs and value objects with smart constructors, `Result<T,E>`, status union, command union, domain-event union, error union       | `src/domain/*`                       |
| 1c    | Relationships & lifecycle transitions explicit                                                        | Typed transition table + per-state transition functions + runtime dispatcher                                                             | `src/domain/event/lifecycle.ts`      |
| 1d    | Anticipate extensions (sports, metadata, integrations)                                                | Sport registry (`as const satisfies`), typed JSON `metadata`, `externalRefs` (provider ids), transactional outbox                        | §2, §3                               |
| 1-D   | Deliverables: diagram, how types enforce correctness, trade-offs                                      | Mermaid class, state and ER diagrams, plus written rationale                                                                             | `docs/domain-model.md`               |
| 2a    | Schema with explicit constraints                                                                      | Named CHECKs mirroring the status union, composite FKs (sport consistency), partial unique indexes                                       | `src/infrastructure/db/migrations/*` |
| 2b    | Indexing aligned with access patterns                                                                 | Access-pattern → index table (§3.3)                                                                                                      | migrations + `docs/persistence.md`   |
| 2c    | Consistent domain↔persistence mapping                                                                 | Generated DB row types (kysely-codegen) + explicit mappers + round-trip property tests                                                   | `src/infrastructure/persistence/*`   |
| 2d    | Clear transactional boundaries                                                                        | Unit of Work owned by use cases; repositories never open transactions                                                                    | `src/application/*`                  |
| 2e    | No leaky abstractions; state the compromises                                                          | Ports in application layer, pg errors translated at the edge; "Compromises" section                                                      | `docs/persistence.md`                |
| 3a    | Create/retrieve events, single + collections, efficient queries                                       | REST endpoints (§4), keyset pagination, single-query joins                                                                               | `src/http/routes/*`                  |
| 3b    | Separation of concerns                                                                                | Hexagonal layering: domain / application / infrastructure / http                                                                         | §1, §8                               |
| 3c    | API style choice, justified                                                                           | REST + OpenAPI 3.1; ADR on REST vs GraphQL                                                                                               | `docs/adr/0003-*`                    |
| 3d    | Explicit error-handling strategy                                                                      | Typed `Result` errors → one exhaustive map → RFC 9457 Problem Details                                                                    | `src/http/problem-details.ts`        |
| 3e    | Avoid naive data-access & concurrency patterns                                                        | No N+1, no OFFSET, optimistic concurrency (ETag/If-Match), idempotency keys, `SKIP LOCKED` outbox, DB constraints over check-then-insert | §3, §4                               |
| 3f    | Behaviour under increasing load & data volume                                                         | Implemented safeguards (§6) + `docs/scalability.md`                                                                                      |                                      |
| 4     | Consumer interface (minimal UI **or** OpenAPI/curl)                                                   | OpenAPI 3.1 (generated, committed), Swagger UI at `/docs`, curl walkthrough script, `.http` file                                         | `openapi/`, `examples/`              |
| 5a    | Automated tests for core logic & boundaries                                                           | Unit, type-level, integration, API suites                                                                                                | §7                                   |
| 5b    | Show how testing scales with complexity                                                               | Test pyramid, registry-driven parameterised tests, per-file template DBs; `docs/testing.md`                                              |                                      |
| 5c    | TS to reduce runtime uncertainty                                                                      | Strict-plus compiler flags, `strictTypeChecked` lint, parse-don't-validate at every boundary, generated DB types                         |                                      |
| 5-opt | Property-based, contract/API, concurrency/failure-mode tests                                          | fast-check (model-based state machine), OpenAPI contract tests, parallel-request tests, DB-down tests                                    | §7                                   |
| 6a    | README.md: overview/architecture, decisions+alternatives, setup, assumptions/limitations, future work | All five sections, plus links to `docs/`                                                                                                 | `README.md`                          |
| 6b    | AI_Reflection.txt                                                                                     | I draft it from this session's real decisions; **you edit it into your own voice**                                                       | `AI_Reflection.txt`                  |
| S     | Public GitHub repo, incremental deliberate commits                                                    | Conventional commits per milestone (§9); creating and pushing the public repo happens **only after your explicit OK**                    |                                      |

---

## 1. Tooling decisions (each gets a short ADR)

| Concern             | Choice                                                                                                                                                                                                                                                                                | Why                                                                                                                                                                                                                                                                                          | Alternatives rejected                                                                                                                                                                                                                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Runtime             | **Node 24 LTS** (`.nvmrc`, `engines`)                                                                                                                                                                                                                                                 | Installed, current LTS line                                                                                                                                                                                                                                                                  | —                                                                                                                                                                                                                                                                                                      |
| Package manager     | **npm**                                                                                                                                                                                                                                                                               | Ships with Node, zero setup for reviewers                                                                                                                                                                                                                                                    | pnpm (needs corepack enable)                                                                                                                                                                                                                                                                           |
| Language            | **TypeScript (latest version supported by typescript-eslint at install time)**, ESM (`"type":"module"`, `NodeNext`)                                                                                                                                                                   | Required. Flags: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noImplicitReturns`, `noFallthroughCasesInSwitch`, `noPropertyAccessFromIndexSignature`, `verbatimModuleSyntax`, `isolatedModules`, `erasableSyntaxOnly` (no enums or namespaces) | —                                                                                                                                                                                                                                                                                                      |
| Dev runner / build  | `tsx watch` for dev, `tsc -p tsconfig.build.json` → `dist/` for prod                                                                                                                                                                                                                  | Simple and conventional                                                                                                                                                                                                                                                                      | Node native type-stripping (forces `.ts` import specifiers, awkward for emitted builds)                                                                                                                                                                                                                |
| HTTP framework      | **Fastify 5**                                                                                                                                                                                                                                                                         | Schema-first validation/serialisation, built-in pino logging, `inject()` for in-process API tests, plugin encapsulation, high throughput                                                                                                                                                     | Express (no schemas, slower, legacy middleware model); NestJS (decorators and DI container couple domain code to the framework, heavy for this scope); Hono (thinner Node ecosystem for swagger/inject)                                                                                                |
| Boundary validation | **Zod 4** + `fastify-type-provider-zod` + `@fastify/swagger` / `@fastify/swagger-ui`                                                                                                                                                                                                  | One schema gives the runtime validation, the static handler types and the OpenAPI 3.1 document, so the three can't drift                                                                                                                                                                     | TypeBox (good, but faster-moving package split); hand-written JSON Schema                                                                                                                                                                                                                              |
| Domain validation   | **Own smart constructors, no library**                                                                                                                                                                                                                                                | Domain stays dependency-free and framework-agnostic; Zod is used only in the http/config layers                                                                                                                                                                                              | Zod inside domain (couples core to a library)                                                                                                                                                                                                                                                          |
| Database            | **PostgreSQL 18** (Docker, pinned image)                                                                                                                                                                                                                                              | CHECK + composite FKs + partial/expression indexes, transactional DDL for safe migrations, `timestamptz`, JSONB, `FOR UPDATE SKIP LOCKED`, declarative partitioning for growth                                                                                                               | MySQL (no partial indexes, no transactional DDL); SQLite (single writer)                                                                                                                                                                                                                               |
| Query layer         | **Kysely + node-postgres (`pg`)**                                                                                                                                                                                                                                                     | Type-safe SQL builder: the SQL you see is the SQL that runs (no hidden lazy loads or N+1), explicit transactions, no entity classes leaking into the domain, mature migrator                                                                                                                 | Prisma (schema DSL can't express partial/composite constraints without raw SQL, heavy engine, generated model types invite leakage); Drizzle (close second; Kysely chosen for its pure query-builder stance); TypeORM (active-record/decorator leakage, weaker types); raw `pg` (no query type-safety) |
| DB row types        | **kysely-codegen** from the migrated schema, committed; CI regenerates and fails on drift                                                                                                                                                                                             | Row types can't silently diverge from the real schema                                                                                                                                                                                                                                        | Hand-written row interfaces (drift risk)                                                                                                                                                                                                                                                               |
| Migrations          | Kysely `Migrator`, TS files with raw `sql` DDL and **explicitly named constraints**                                                                                                                                                                                                   | Readable DDL; constraint names are stable so the error translator can map them                                                                                                                                                                                                               | ORM auto-sync (unsafe in prod)                                                                                                                                                                                                                                                                         |
| IDs                 | **UUIDv7**, generated in the app (`uuid` pkg) behind an `IdGenerator` port                                                                                                                                                                                                            | Time-ordered, so B-tree inserts stay local; id known before insert (Location header, outbox payload); not enumerable                                                                                                                                                                         | bigserial (enumerable, needs a DB round trip); UUIDv4 (random index writes)                                                                                                                                                                                                                            |
| Logging             | pino (Fastify built-in), request-id propagation (`x-request-id`), redaction                                                                                                                                                                                                           | Structured and fast                                                                                                                                                                                                                                                                          | —                                                                                                                                                                                                                                                                                                      |
| Config              | Env parsed with Zod at startup (fail fast); `.env.example`                                                                                                                                                                                                                            | No undefined-at-runtime config                                                                                                                                                                                                                                                               | dotenv-only                                                                                                                                                                                                                                                                                            |
| Tests               | **Vitest** (projects: unit / types / integration), **fast-check** (+ `@fast-check/vitest`), **Testcontainers** (`@testcontainers/postgresql`), Fastify `inject`, **Ajv** for contract checks, `@vitest/coverage-v8`                                                                   | Fast, native TS/ESM; tests run against real Postgres, not mocks or pg-mem                                                                                                                                                                                                                    | Jest (ESM friction); pg-mem (doesn't honour real constraints or locking)                                                                                                                                                                                                                               |
| Lint                | ESLint 9+ flat config, `typescript-eslint` **strictTypeChecked + stylisticTypeChecked**, `switch-exhaustiveness-check`, `consistent-type-imports`, `no-console` (outside scripts), **`no-restricted-imports` per layer** to enforce architecture boundaries, `eslint-config-prettier` | Architecture rules are enforced by tooling, not only described in docs                                                                                                                                                                                                                       | dependency-cruiser (one more tool for the same job)                                                                                                                                                                                                                                                    |
| Format              | Prettier 3 (`printWidth 100`, single quotes, trailing commas) + `.editorconfig`                                                                                                                                                                                                       | —                                                                                                                                                                                                                                                                                            | —                                                                                                                                                                                                                                                                                                      |
| Git hooks           | husky + lint-staged (eslint --fix + prettier on staged files) + commitlint (Conventional Commits)                                                                                                                                                                                     | Keeps every commit clean and the history readable                                                                                                                                                                                                                                            | —                                                                                                                                                                                                                                                                                                      |
| CI                  | GitHub Actions: format check, lint, typecheck, unit + type tests, integration tests (Testcontainers on ubuntu), OpenAPI drift check, DB-types drift check, build, docker build; Dependabot (npm + actions)                                                                            | —                                                                                                                                                                                                                                                                                            | —                                                                                                                                                                                                                                                                                                      |
| Container           | Multi-stage `Dockerfile` (non-root user, `npm ci --omit=dev`, healthcheck); `docker-compose.yml` with `postgres`, one-shot `migrate`, `api` and `worker`                                                                                                                              | One-command local stack                                                                                                                                                                                                                                                                      | —                                                                                                                                                                                                                                                                                                      |

---

## 2. Domain model

### 2.1 Boundaries

- **This service = the "Event Scheduling" bounded context.** It owns events, a minimal competitor registry and the sport reference data.
- **Adjacent contexts (out of scope; integration seams provided):** live data/scoring, odds, media, competitor master data. Integration happens through `externalRefs` (mapping upstream feed ids) and outbound domain events (transactional outbox).

### 2.2 Entities and value objects

```mermaid
classDiagram
  class Sport { <<reference data>> key: SportKey; name; allowsDraw }
  class Competitor { <<aggregate root>> id: CompetitorId; sport: SportKey; name: CompetitorName; createdAt }
  class SportEvent { <<aggregate root, discriminated union on status>> id: EventId; sport; home: CompetitorId; away: CompetitorId; startsAt: Instant; externalRefs; metadata; version; createdAt; updatedAt }
  class ExternalRef { <<value object>> provider: ProviderKey; externalId }
  class MatchResult { <<value object>> home: Score; away: Score }
  Sport "1" <-- "*" Competitor
  Sport "1" <-- "*" SportEvent
  Competitor "1" <-- "*" SportEvent : home
  Competitor "1" <-- "*" SportEvent : away
  SportEvent "1" *-- "0..*" ExternalRef
  SportEvent "1" *-- "0..1" MatchResult : when finished
```

**Sport registry (code is the source of truth for rules):**

```ts
export const SPORTS = {
  football: { name: 'Football', allowsDraw: true },
  ice_hockey: { name: 'Ice Hockey', allowsDraw: false },
} as const satisfies Record<string, SportDefinition>;
export type SportKey = keyof typeof SPORTS; // 'football' | 'ice_hockey'
```

- The DB `sports` table is seeded by migration and gives referential integrity. At startup the app checks that the registry keys equal the DB rows and refuses to boot otherwise.
- Every `Record<SportKey, …>` in the code base becomes a compile error when a sport is added, so all the places that need a decision get one.

**Value objects (branded types + smart constructors returning `Result`):**

| VO                        | Rule                                                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `EventId`, `CompetitorId` | UUID (v7 when generated); `Brand<string, 'EventId'>` so the two can never be mixed up                               |
| `SportKey`                | must be a key of `SPORTS`                                                                                           |
| `CompetitorName`          | NFC-normalised, trimmed, inner whitespace collapsed, 1–100 chars                                                    |
| `Instant`                 | branded epoch-ms number: immutable, totally ordered, always UTC; converted to and from ISO/`Date` only at the edges |
| `Score`                   | integer 0–999                                                                                                       |
| `Reason`                  | trimmed, 1–500 chars (postpone, cancel, abandon)                                                                    |
| `Version`                 | integer ≥ 1 (optimistic concurrency)                                                                                |
| `ExternalRef`             | `provider` slug `^[a-z][a-z0-9_-]{1,31}$`, `externalId` 1–128 chars                                                 |
| `Metadata`                | JSON object (recursive `JsonValue` type), ≤ 8 KB serialised; **non-queryable** extension data only                  |

### 2.3 The event lifecycle as a discriminated union

```ts
type SportEvent =
  | ScheduledEvent // status: 'scheduled'
  | (PostponedEvent & { reason: Reason; postponedAt: Instant })
  | (LiveEvent & { startedAt: Instant })
  | (FinishedEvent & { startedAt: Instant; finishedAt: Instant; result: MatchResult })
  | (CancelledEvent & { reason: Reason; cancelledAt: Instant })
  | (AbandonedEvent & { startedAt: Instant; reason: Reason; abandonedAt: Instant });
```

Each state carries exactly the fields that are meaningful in it. A `ScheduledEvent` with a `result` cannot be represented.

```mermaid
stateDiagram-v2
  [*] --> scheduled : create
  scheduled --> scheduled : reschedule(startsAt)
  scheduled --> postponed : postpone(reason)
  scheduled --> live : start
  scheduled --> cancelled : cancel(reason)
  postponed --> scheduled : reschedule(startsAt)
  postponed --> cancelled : cancel(reason)
  live --> finished : finish(result)
  live --> abandoned : abandon(reason)
  finished --> [*]
  cancelled --> [*]
  abandoned --> [*]
```

**How types enforce it, in three layers:**

1. **Compile time, internal code:** per-state functions only accept the right state, e.g. `start(e: ScheduledEvent, at: Instant): LiveEvent`. Calling `start(finishedEvent)` is a type error, proven by type-level tests (`*.test-d.ts`).
2. **Transition table as a type:** `TRANSITIONS = {...} as const satisfies Record<EventStatus, readonly CommandType[]>` derives `AllowedCommand<S>`. Adding a status without deciding its transitions fails to compile.
3. **Runtime, untrusted input:** `applyCommand(event, command, now): Result<{ event; domainEvent }, DomainError>` dispatches with an exhaustive `switch` + `assertNever`. Invalid transitions return `InvalidTransition { from, command }`; they never throw.

**Commands (DU on `type`):** `start` | `postpone{reason}` | `reschedule{startsAt}` | `cancel{reason}` | `finish{result}` | `abandon{reason}`.

**Domain events (DU on `type`, emitted by every successful command):** `EventCreated`, `EventRescheduled`, `EventPostponed`, `EventStarted`, `EventFinished`, `EventCancelled`, `EventAbandoned`. Each carries `eventId`, `aggregateVersion`, `occurredAt` and a payload, inside a versioned envelope (`schemaVersion: 1`, CloudEvents-like) so consumers can evolve.

**Invariants:**

| Invariant                                                                                                            | Enforced by                                                                     |
| -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| home ≠ away                                                                                                          | domain constructor **and** DB CHECK                                             |
| both competitors belong to the event's sport                                                                         | use case (clear 422 error) **and** DB composite FK `(competitor_id, sport_key)` |
| draw only if `SPORTS[sport].allowsDraw`                                                                              | domain `finish`                                                                 |
| `startedAt ≤ finishedAt`                                                                                             | domain **and** DB CHECK                                                         |
| state-specific fields present iff in that state                                                                      | DU type **and** DB CHECKs                                                       |
| `startsAt` within sane bounds (year 2000–2100) to catch garbage input; **past dates allowed** (historical backfills) | domain                                                                          |
| version increments by exactly 1 per successful command                                                               | domain, verified by a property test                                             |
| transition timestamps come from the server `Clock` port, not the client                                              | use case                                                                        |

**Errors (DU on `code`):** domain: `INVALID_TRANSITION`, `SAME_COMPETITOR`, `DRAW_NOT_ALLOWED`, `INVALID_VALUE{field}`; application: `EVENT_NOT_FOUND`, `COMPETITOR_NOT_FOUND`, `COMPETITOR_SPORT_MISMATCH`, `VERSION_MISMATCH`, `DUPLICATE_EVENT`, `DUPLICATE_COMPETITOR`, `EXTERNAL_REF_TAKEN`, `IDEMPOTENCY_KEY_REUSED`. A small hand-rolled `Result<T, E>` keeps expected failures as values. Only bugs and infrastructure faults throw.

**Key modelling trade-offs (all written up in `docs/domain-model.md`):**

- Sport rules live in code rather than the DB: new sports need a deploy, but sport rules need code anyway, and the compiler then points at every place a new sport needs a decision.
- Head-to-head only (`home`/`away`): fits both example sports and gives the strongest DB constraints. Multi-competitor formats (F1, golf) are a documented migration to an `event_competitors` join table.
- Competitor is its own aggregate (referenced by id, never embedded). Read responses join the names in.
- `metadata` JSONB is an escape hatch with one rule: anything that ever gets filtered on is promoted to a real column.
- No venue, competition or season entities (YAGNI). They are named as the next extension points.
- Sport-specific result detail (overtime, shootout, penalties, periods) is out of scope. The extension point is `ResultDetails<S>` keyed by the registry.

---

## 3. Persistence

### 3.1 Schema (migration `0001_initial`, all constraints named)

```mermaid
erDiagram
  sports ||--o{ competitors : has
  sports ||--o{ events : has
  competitors ||--o{ events : "home (id, sport_key)"
  competitors ||--o{ events : "away (id, sport_key)"
  events ||--o{ event_external_refs : has
  events ||--o{ outbox_messages : emits
```

- **`sports`**: `key text PK CHECK(slug regex)`, `name text NOT NULL`. Seeded with `football` and `ice_hockey`.
- **`competitors`**: `id uuid PK`, `sport_key FK→sports`, `name text CHECK(length 1–100, trimmed)`, `created_at`.
  - `UNIQUE (id, sport_key)` is the target of the composite FKs.
  - `UNIQUE INDEX (sport_key, lower(name))` gives case-insensitive dedupe and also serves the list ordering.
- **`events`**: `id uuid PK`, `sport_key FK`, `home_competitor_id`, `away_competitor_id`, `starts_at timestamptz NOT NULL`, `status text CHECK IN (6 states)`, `started_at`, `finished_at`, `home_score smallint`, `away_score smallint`, `status_reason text`, `status_changed_at timestamptz NOT NULL`, `metadata jsonb NOT NULL DEFAULT '{}' CHECK(object, ≤8KB)`, `version int NOT NULL CHECK(≥1)`, `created_at`, `updated_at`.
  - `FOREIGN KEY (home_competitor_id, sport_key) REFERENCES competitors(id, sport_key)` (same for away): **the DB guarantees sport consistency.**
  - `CHECK (home_competitor_id <> away_competitor_id)`.
  - **State-shape CHECKs that mirror the union:**
    - `started_at IS NOT NULL ⇔ status IN (live, finished, abandoned)`
    - `finished_at, home_score, away_score NOT NULL ⇔ status = finished`
    - `status_reason NOT NULL ⇔ status IN (postponed, cancelled, abandoned)`
    - `finished_at ≥ started_at`
    - score range 0–999
  - `status` is `text + CHECK` rather than a PG `ENUM`: enums can't drop values and have awkward migrations.
- **`event_external_refs`**: `(event_id FK ON DELETE CASCADE, provider, external_id)`.
  - `PK (event_id, provider)`: at most one id per provider per event.
  - `UNIQUE (provider, external_id)`: an upstream id maps to exactly one event, which makes feed ingestion safe.
- **`outbox_messages`**: `id uuid PK`, `aggregate_type`, `aggregate_id`, `aggregate_version`, `type`, `payload jsonb`, `occurred_at`, `published_at NULL`, `attempts int`, `last_error`.
  - `UNIQUE (aggregate_id, aggregate_version)` doubles as the consumer dedupe key.
- **`idempotency_keys`**: `PK (scope, key)`, `request_hash` (sha256 of the canonicalised body), `response_status`, `response_body jsonb`, `created_at`. Purged after a 24 h TTL by the worker.

### 3.2 Domain ↔ persistence mapping

- **Row types** are generated by kysely-codegen. **Mappers** (`event-row-mapper.ts`) turn the flat row into the correct union member and back.
- A row that breaks an invariant (impossible thanks to the CHECKs; this is defence in depth) raises `PersistenceIntegrityError` with the row id.
- **CQRS-lite:** `EventRepository` loads and saves aggregates (ids only). `EventReadModel` returns `EventView`s with competitor names and external refs joined **in one SQL statement** (joins + `jsonArrayFrom` aggregation). No N+1 queries.
- PostgreSQL error codes (`23505` unique, `23503` FK, `23514` check) are translated **by constraint name** into typed application errors inside the persistence adapter. `pg` errors never leave infrastructure.

### 3.3 Access patterns → indexes

| Access pattern                  | Query shape                                                                        | Index                                                                                                                                                                 |
| ------------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AP1 event by id                 | `id = $1`                                                                          | PK                                                                                                                                                                    |
| AP2 schedule window, all sports | `starts_at ∈ [from,to)` + keyset `(starts_at,id) > cursor`, optional status filter | `events_starts_at_id_idx (starts_at, id)`                                                                                                                             |
| AP3 schedule window by sport    | `sport_key = $1` + the same                                                        | `events_sport_starts_at_id_idx (sport_key, starts_at, id)`                                                                                                            |
| AP4 a competitor's fixtures     | `home = $c OR away = $c` + window                                                  | `events_home_starts_at_idx (home_competitor_id, starts_at, id)`, `events_away_starts_at_idx (away_competitor_id, starts_at, id)` (BitmapOr; these also cover the FKs) |
| AP5 "live now"                  | `status = 'live'`                                                                  | partial `events_live_idx (starts_at, id) WHERE status = 'live'`                                                                                                       |
| AP6 integration lookup          | `(provider, external_id)`                                                          | unique index                                                                                                                                                          |
| AP7 duplicate-fixture guard     | —                                                                                  | partial unique `events_fixture_uq (home, away, starts_at) WHERE status <> 'cancelled'`                                                                                |
| AP8 outbox polling              | `published_at IS NULL ORDER BY occurred_at`                                        | partial `outbox_unpublished_idx (occurred_at, id) WHERE published_at IS NULL`                                                                                         |
| AP9 idempotency TTL purge       | `created_at < now()-ttl`                                                           | `idempotency_keys_created_at_idx`                                                                                                                                     |

### 3.4 Transactional boundaries

All use cases run at READ COMMITTED. Correctness comes from constraints and optimistic versions, not SERIALIZABLE (which would mean retry storms for no gain here).

| Use case         | Inside one transaction                                                                                                                                                           |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CreateEvent      | validate competitors (friendly error) → insert event → insert external refs → insert outbox `EventCreated` → insert idempotency record (if a key was sent). All or nothing.      |
| TransitionEvent  | load aggregate (no lock) → `applyCommand` → `UPDATE … SET …, version = version + 1 WHERE id = $id AND version = $expected` (0 rows ⇒ `VERSION_MISMATCH`) → insert outbox message |
| CreateCompetitor | insert (unique index ⇒ `DUPLICATE_COMPETITOR`)                                                                                                                                   |
| Reads            | single statement, no explicit transaction                                                                                                                                        |
| Outbox relay     | `SELECT … FOR UPDATE SKIP LOCKED LIMIT n` → publish → mark published / record attempt and error                                                                                  |

**Idempotent create, with no check-then-insert race:**

1. Fast path: look up `(scope, key)`. Same hash ⇒ replay the stored response (`Idempotent-Replayed: true`). Different hash ⇒ `422 IDEMPOTENCY_KEY_REUSED`.
2. Otherwise run the create transaction, writing the idempotency row in the same transaction.
3. If two identical requests race, the loser blocks on the unique index, then gets `23505` and rolls back (its event insert is undone too). It then re-reads the key and replays the winner's response.

**Compromises (documented):**

- The read model knows about joins, which the pure aggregate doesn't.
- Generated row types are `string` for constrained text columns, so the mapper narrows them.
- The outbox relay publishes while holding row locks (simple; a lease-based claim is the scale-up path).
- Unique constraints on a future partitioned `events` table would have to include the partition key.

---

## 4. API (REST, `/v1`, JSON; errors as `application/problem+json`)

**Why REST rather than GraphQL (ADR-0003):**

- Consumers (web, mobile, internal) need cacheable, resource-shaped reads; HTTP caching, ETags and CDNs work out of the box.
- The write side is command-shaped.
- GraphQL would add resolver N+1, query-cost limiting and harder caching for no gain at this scope. It can be added later as a BFF over the same application layer.

| Method & path                                                                             | Purpose                  | Notes                                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /health/live`                                                                        | liveness                 | process up                                                                                                                                                                               |
| `GET /health/ready`                                                                       | readiness                | DB ping with timeout; 503 while shutting down                                                                                                                                            |
| `GET /docs`, `GET /docs/json`                                                             | Swagger UI / OpenAPI 3.1 |                                                                                                                                                                                          |
| `GET /v1/sports`                                                                          | list sports              | `Cache-Control: public, max-age=3600`                                                                                                                                                    |
| `POST /v1/competitors`                                                                    | create competitor        | 201 + `Location`; 409 duplicate                                                                                                                                                          |
| `GET /v1/competitors/{id}`                                                                | get competitor           |                                                                                                                                                                                          |
| `GET /v1/competitors?sport=&limit=&cursor=`                                               | list by sport            | keyset on `(lower(name), id)`                                                                                                                                                            |
| `POST /v1/events`                                                                         | create event             | optional `Idempotency-Key`; 201 + `Location` + `ETag`                                                                                                                                    |
| `GET /v1/events/{id}`                                                                     | get event                | `ETag: "<version>"`; `If-None-Match` ⇒ 304                                                                                                                                               |
| `GET /v1/events?sport=&status=a,b&competitorId=&from=&to=&order=asc\|desc&limit=&cursor=` | collection               | keyset pagination; `{ data, page: { limit, nextCursor } }` + `Link: rel="next"`; limit default 20, max 100; `from` inclusive, `to` exclusive                                             |
| `GET /v1/events/by-external-ref/{provider}/{externalId}`                                  | integration lookup       |                                                                                                                                                                                          |
| `POST /v1/events/{id}/transitions`                                                        | lifecycle command        | body is a DU on `action` (`start`/`postpone`/`reschedule`/`cancel`/`finish`/`abandon`); **`If-Match` required** (428 if missing, 412 on mismatch); returns the updated view and new ETag |

**Example create request (from the PDF):**

```json
POST /v1/events
Idempotency-Key: 6f1c…

{ "sport": "football",
  "homeCompetitorId": "<Salzburg id>", "awayCompetitorId": "<Sturm id>",
  "startsAt": "2025-07-18T18:30:00+02:00",
  "externalRefs": [{ "provider": "demo-feed", "externalId": "m-1001" }],
  "metadata": { "round": 1 } }
```

**Representation decisions:**

- Event responses are a DU on `status` in OpenAPI (`oneOf` + `discriminator`), so typed clients get precise types.
- Datetimes are RFC 3339. **Input must carry an explicit offset**; naive local times are rejected as ambiguous. Output is always UTC `Z`.
- The cursor is opaque base64url JSON `{v, sortKey, id, dir, filterHash}`. Reusing a cursor with different filters ⇒ `400 INVALID_CURSOR`.
- Transitions are commands, not `PATCH status`. A generic field patch would allow illegal jumps and lose intent (reason, result).

**Error strategy (HTTP mapping is one exhaustive `Record<ErrorCode, status>`; a new error code without a mapping fails to compile):**

| Status    | Codes                                                                                                                         |
| --------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 400       | `VALIDATION_FAILED` (schema, with `errors[{path,message}]`), `INVALID_CURSOR`, `MALFORMED_JSON`                               |
| 404       | `EVENT_NOT_FOUND`, `COMPETITOR_NOT_FOUND` (path), `ROUTE_NOT_FOUND`                                                           |
| 409       | `INVALID_TRANSITION`, `DUPLICATE_EVENT`, `DUPLICATE_COMPETITOR`, `EXTERNAL_REF_TAKEN`                                         |
| 412       | `VERSION_MISMATCH`                                                                                                            |
| 413 / 415 | `PAYLOAD_TOO_LARGE` (body limit 64 KB) / `UNSUPPORTED_MEDIA_TYPE`                                                             |
| 422       | `SAME_COMPETITOR`, `COMPETITOR_SPORT_MISMATCH`, `UNKNOWN_COMPETITOR` (body ref), `DRAW_NOT_ALLOWED`, `IDEMPOTENCY_KEY_REUSED` |
| 428       | `PRECONDITION_REQUIRED` (missing `If-Match`)                                                                                  |
| 503       | `SERVICE_UNAVAILABLE` (DB down or timeout, under-pressure) + `Retry-After`                                                    |
| 500       | `INTERNAL` (generic message; details only in logs with the request id)                                                        |

Problem body: `{ type, title, status, detail, instance, code, requestId, errors? }`.

---

## 5. Architecture and code layout

```
domain  ←  application (use cases + ports)  ←  infrastructure (Kysely/pg adapters, clock, ids, publisher)
                       ↑
                     http (Fastify routes, Zod schemas, presenters, problem details)
composition-root.ts wires adapters into ports; main.ts / worker.ts / migrate.ts are entrypoints
```

Lint-enforced import rules:

- `domain` imports nothing outside itself: no `node:*`, kysely, pg, fastify or zod.
- `application` may not import infrastructure or http.
- `http` may not import infrastructure.
- `infrastructure` may not import http.

```
sports-event-platform/
├─ .github/workflows/ci.yml · .github/dependabot.yml
├─ .husky/pre-commit · .husky/commit-msg
├─ docs/  architecture.md · domain-model.md · persistence.md · api.md · scalability.md · testing.md · plan.md
│         adr/0001-runtime-and-framework.md · 0002-postgres-and-kysely.md · 0003-rest-over-graphql.md
│             0004-optimistic-concurrency-etags.md · 0005-transactional-outbox.md · 0006-keyset-pagination.md
│             0007-sport-registry-in-code.md · 0008-idempotency-keys.md
├─ openapi/openapi.json              (generated + committed; CI fails on drift)
├─ examples/ demo.sh (curl walkthrough) · api.http (VS Code REST Client / JetBrains)
├─ scripts/ generate-openapi.ts · seed.ts
├─ src/
│  ├─ domain/
│  │  ├─ shared/      brand.ts · result.ts · assert-never.ts · instant.ts · json.ts · errors.ts
│  │  ├─ sport/       sport-registry.ts · match-result.ts
│  │  ├─ competitor/  competitor.ts · competitor-id.ts · competitor-name.ts
│  │  └─ event/       sport-event.ts · event-id.ts · lifecycle.ts · commands.ts · domain-events.ts
│  │                  create-event.ts · external-ref.ts · metadata.ts · reason.ts · score.ts · version.ts · errors.ts
│  ├─ application/
│  │  ├─ ports/       clock · id-generator · unit-of-work · event-repository · event-read-model
│  │  │               competitor-repository · outbox · idempotency-store · message-publisher
│  │  ├─ errors.ts
│  │  ├─ events/      create-event · transition-event · get-event · list-events · get-event-by-external-ref
│  │  ├─ competitors/ create-competitor · get-competitor · list-competitors
│  │  ├─ sports/      list-sports
│  │  └─ outbox/      relay-outbox · purge-idempotency-keys
│  ├─ infrastructure/
│  │  ├─ config/      config.ts
│  │  ├─ db/          database.ts (pool + timeouts) · db-types.ts (generated) · migrator.ts · migrations/ · pg-errors.ts
│  │  ├─ persistence/ unit-of-work · event-repository · event-read-model · event-row-mapper
│  │  │               competitor-repository · outbox-store · idempotency-store · keyset.ts
│  │  ├─ messaging/   logging-publisher.ts
│  │  └─ system/      system-clock.ts · uuid-v7-generator.ts
│  ├─ http/
│  │  ├─ app.ts (buildApp(deps): FastifyInstance)
│  │  ├─ plugins/     error-handler · swagger · under-pressure · request-context
│  │  ├─ problem-details.ts · etag.ts · cursor.ts
│  │  ├─ schemas/     common · sport · competitor · event · problem
│  │  ├─ presenters/  event.presenter · competitor.presenter
│  │  └─ routes/      health · sports · competitors · events
│  ├─ composition-root.ts · main.ts · worker.ts · migrate.ts
├─ test/
│  ├─ support/  postgres.ts (container + template DBs) · app.ts · builders.ts · arbitraries.ts · fixed-clock.ts · openapi-validator.ts
│  ├─ integration/ · api/ · contract/ · concurrency/ · failure/
├─ Dockerfile · .dockerignore · docker-compose.yml · .env.example
├─ .nvmrc · .editorconfig · .gitignore · .prettierrc.json · .prettierignore
├─ eslint.config.js · tsconfig.json · tsconfig.build.json · vitest.config.ts · commitlint.config.js · package.json
├─ README.md · AI_Reflection.txt
```

Unit tests sit next to the code (`*.test.ts`, `*.test-d.ts`); tests that need Postgres or HTTP live in `test/`.

**npm scripts:**

- Run: `dev`, `build`, `start`, `worker`.
- Database: `db:migrate`, `db:migrate:down`, `db:seed`, `db:codegen`.
- Quality: `lint`, `lint:fix`, `format`, `format:check`, `typecheck`.
- Tests: `test`, `test:unit`, `test:types`, `test:integration`, `test:coverage`, `test:watch`.
- API spec: `openapi:generate`, `openapi:check`.
- `check`: everything CI runs, in one command.
- `prepare`: installs the husky hooks.

---

## 6. Behaviour under load and data volume

**Implemented:**

- Stateless API, so it scales horizontally.
- Bounded pg pool (env-tunable), with `connectionTimeoutMillis`, a server-side `statement_timeout` and `idle_in_transaction_session_timeout` set per connection, and `application_name`.
- Fastify `connectionTimeout` / `requestTimeout` and a body limit.
- `@fastify/under-pressure` (event-loop delay and heap): sheds load with 503 + `Retry-After` instead of collapsing.
- Keyset pagination with a hard max page size; indexes per access pattern; single-statement reads (no N+1).
- ETag/304 plus `Cache-Control` (long for sports, short micro-cache for lists, revalidate for single events), so the service is CDN-friendly.
- Graceful shutdown: readiness flips to 503 → in-flight requests drain → pool closes → forced exit after a timeout.
- The outbox relay scales out safely thanks to `SKIP LOCKED`.

**Documented (`docs/scalability.md`):**

- The read/write asymmetry: very read-heavy, with spikes around big matches.
- CDN and micro-caching, read replicas for the read model, PgBouncer in transaction mode (with the prepared-statement caveat).
- Range-partitioning `events` by `starts_at` and archiving finished seasons once the table reaches hundreds of millions of rows (the unique-key caveat).
- Hot-row contention on live events, and why optimistic locking fits (few writers per event).
- Failure modes and their behaviour: DB down, slow DB, pool exhaustion, publisher down (the outbox backs up, nothing is lost), duplicate client retries (idempotency).

---

## 7. Testing strategy (the pyramid + how it scales)

| Layer                       | What                                                                                                                                                                                                                                                                                                                                                              | Tooling                                                                                                                   | Speed |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ----- |
| Type-level                  | illegal transitions don't compile; `Record<ErrorCode,…>` exhaustiveness; branded ids not interchangeable                                                                                                                                                                                                                                                          | Vitest `expectTypeOf` + `@ts-expect-error` (`*.test-d.ts`)                                                                | ms    |
| Unit (pure domain)          | every VO; the **full 6×6 state × command matrix**, table-driven; invariants; cursor codec; problem mapping; config parsing                                                                                                                                                                                                                                        | Vitest                                                                                                                    | ms    |
| Property-based              | **model-based state-machine test** (`fc.commands`): random command sequences never reach an invalid state, terminal states absorb, version +1 per success, `startedAt ≤ finishedAt`; VO parse/normalise idempotence; cursor round-trip and tamper rejection (never throws); row-mapper round-trip                                                                 | fast-check                                                                                                                | ms–s  |
| Integration (real Postgres) | migrations up/down; **raw invalid rows rejected by the CHECKs/FKs** (proves the DB defends itself even if the domain is bypassed); repository round-trip property test; **keyset property test** (pages concatenated = full sorted result, no gaps or dupes, for random data and page sizes); atomicity via fault injection (outbox failure rolls back the event) | Testcontainers, one container per run, **one DB per test file cloned from a migrated template**, so files run in parallel | s     |
| API                         | every endpoint: happy path and each error code; headers (`Location`, `ETag`, 304, 428, 412, `Link`, `Retry-After`); problem+json shape                                                                                                                                                                                                                            | Fastify `inject` + real DB                                                                                                | s     |
| Contract                    | generated OpenAPI equals the committed `openapi.json` (catches accidental breaking changes); live responses validated against the spec's schemas                                                                                                                                                                                                                  | Ajv 2020                                                                                                                  | s     |
| Concurrency                 | N parallel transitions with the same `If-Match` ⇒ exactly 1 × 200 and N−1 × 412; N parallel creates with the same `Idempotency-Key` ⇒ 1 event and identical responses; parallel duplicate fixtures ⇒ 1 × 201, rest 409; parallel relays never double-claim                                                                                                        | Promise.all against real PG                                                                                               | s     |
| Failure modes               | DB unreachable ⇒ `/health/ready` 503 + API 503 problem, process stays up; statement timeout ⇒ 503; malformed JSON ⇒ 400; oversize ⇒ 413; publisher throws ⇒ attempts++, retried, not marked published; startup refuses on registry/DB mismatch                                                                                                                    |                                                                                                                           | s     |

**How it scales (`docs/testing.md`):**

- Registry-driven `describe.each(sportKeys)` means a new sport is covered automatically.
- Shared builders (`aScheduledEvent().forSport('ice_hockey').build()`) and fast-check arbitraries.
- Template-DB isolation keeps integration tests parallel as the suite grows.
- Contract snapshots turn API changes into a deliberate act.
- Coverage thresholds (≥90 % on `src/domain`).
- Deliberate choice: no mocked DB for use cases. The interesting failure modes (constraints, locking, races) live in Postgres, so those tests run against it.

---

## 8. Ops and DX

- `docker compose up` brings up `postgres:18-alpine` (healthcheck, volume) → `migrate` (one-shot) → `api` on :3000 and `worker`.
- The app **never auto-migrates on boot**, to avoid races between replicas.
- `npm run db:seed` loads the PDF examples, assuming Vienna local time:
  - Salzburg, Sturm (football) and KAC, Capitals (ice hockey).
  - `2025-07-18T18:30:00+02:00` Salzburg vs Sturm.
  - `2025-10-23T09:45:00+02:00` KAC vs Capitals.
- `examples/demo.sh`: a curl walkthrough covering create competitors → idempotent create event → list with filters and pagination → get with ETag/304 → start → finish with `If-Match` → stale `If-Match` ⇒ 412 → invalid transition ⇒ 409.
- Worker: polls the outbox (batch 50, 1 s idle backoff), publishes through the `MessagePublisher` port (a logging adapter; Kafka/SNS is out of scope), purges idempotency keys older than 24 h, and shuts down gracefully.

---

## 9. Milestones and commit plan

Every milestone ends green (format + lint + typecheck + tests) and lands as one or more Conventional Commits, authored as you (your global git identity). Git is initialised at M0 and commits happen **as we go**, because the PDF grades on an incremental history.

| M   | Scope                                                                                                                                                                  | Example commit(s)                                                              |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| M0  | Scaffold: package.json, tsconfig(s), ESLint (+ layer rules), Prettier, EditorConfig, nvmrc, gitignore, husky, lint-staged, commitlint, Vitest projects, `docs/plan.md` | `chore: scaffold strict TypeScript project with lint, format and test tooling` |
| M1  | Domain primitives: Brand, Result, assertNever, Instant, Json + tests                                                                                                   | `feat(domain): add branded types, Result and Instant primitives`               |
| M2  | Sport registry, competitor VOs and aggregate + tests                                                                                                                   | `feat(domain): add sport registry and competitor model`                        |
| M3  | SportEvent union, lifecycle, commands, domain events, errors + unit, type-level and property tests                                                                     | `feat(domain): model event lifecycle as a typed state machine`                 |
| M4  | Compose Postgres, migrations (schema, constraints, indexes), migrator CLI, codegen types, Testcontainers harness, constraint tests                                     | `feat(db): add schema with invariant-mirroring constraints and indexes`        |
| M5  | Mappers, repositories, read model, UoW, outbox and idempotency stores, pg-error translation + integration and property tests                                           | `feat(persistence): add Kysely adapters with keyset pagination`                |
| M6  | Application use cases + ports + error union + integration tests                                                                                                        | `feat(app): add event and competitor use cases with transactional boundaries`  |
| M7  | Fastify app, Zod schemas, routes, problem details, ETag/If-Match, idempotency header, Swagger + API tests                                                              | `feat(http): expose REST API with OpenAPI and problem details`                 |
| M8  | Outbox relay worker + idempotency purge + tests                                                                                                                        | `feat(worker): relay outbox with SKIP LOCKED`                                  |
| M9  | Contract, concurrency and failure-mode suites; OpenAPI generation and drift check                                                                                      | `test: add contract, concurrency and failure-mode suites`                      |
| M10 | Health/readiness, under-pressure, timeouts, graceful shutdown, Dockerfile, full compose stack, seed, demo.sh, api.http                                                 | `feat(ops): containerise and harden runtime behaviour`                         |
| M11 | GitHub Actions CI + Dependabot                                                                                                                                         | `ci: add GitHub Actions pipeline`                                              |
| M12 | README, architecture, domain-model, persistence, api, scalability, testing docs, ADRs, AI_Reflection draft                                                             | `docs: document architecture, decisions and trade-offs`                        |
| M13 | Final verification from a clean clone: `npm ci && npm run check`, `docker compose up`, `examples/demo.sh`                                                              | (fixes only, if any)                                                           |

**After M13, and only with your explicit go-ahead:** `gh repo create <name> --public --source . --push`. This publishes the code publicly, so I'll ask first.

---

## 10. Assumptions and non-goals (they go into the README)

- One service owns events and a minimal competitor registry. Competitor master data could become its own service later.
- Head-to-head sports only (football, ice hockey); multi-competitor formats are a documented extension.
- No authN/Z, rate limiting or CORS policy in the app; assumed to sit at the API gateway. Write endpoints are intended for internal services.
- No live-score streaming, no venues, competitions or seasons, no hard deletes (cancel instead), no competitor rename or merge.
- All instants are stored in UTC; the API requires explicit offsets.
- Message broker integration is out of scope; the outbox plus a logging publisher shows the seam.

## 11. Stretch items (only if time allows; not needed for the brief)

- `scripts/seed-bulk.ts` (≈1M events) + `EXPLAIN ANALYZE` evidence for each access pattern in `docs/persistence.md`.
- k6 load script (`load/events-read.js`).
- A typed consumer example generated with `openapi-typescript` (`examples/consumer.ts`).

## 12. Notes

- **kluster:** your global CLAUDE.md requires kluster reviews and dependency checks, but no kluster tools are connected in this session, so they can't run. If you connect them, I'll run `kluster_dependency_check` before `npm install` and reviews after each change.
- **AI_Reflection.txt** must reflect _your_ judgment. I'll draft it from the real decision points in this session and mark the parts you need to put in your own words.
- **Library versions** are resolved to the latest stable releases at install time and pinned through `package-lock.json`.
