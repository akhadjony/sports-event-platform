# Architecture

A hexagonal (ports and adapters) service. The domain is plain TypeScript. The application layer
defines use cases and the ports they need. Infrastructure and HTTP sit at the edge, and the import
rules between them are enforced by ESLint, not only described here.

```mermaid
flowchart LR
  subgraph edge[Edges]
    http[http<br/>Fastify routes, Zod schemas,<br/>presenters, problem details]
    infra[infrastructure<br/>Kysely adapters, config,<br/>clock, ids, publisher]
  end
  subgraph core[Core]
    app[application<br/>use cases + ports]
    domain[domain<br/>aggregates, value objects,<br/>lifecycle, domain events]
  end
  http --> app
  infra -. implements ports .-> app
  app --> domain
  root[composition-root.ts] --> http
  root --> infra
```

| Layer            | May import              | Must not import                                           |
| ---------------- | ----------------------- | --------------------------------------------------------- |
| `domain`         | itself                  | Node built-ins, kysely, pg, fastify, zod, any other layer |
| `application`    | `domain`                | `infrastructure`, `http`                                  |
| `infrastructure` | `application`, `domain` | `http`                                                    |
| `http`           | `application`, `domain` | `infrastructure`                                          |

`composition-root.ts` is the only module that knows both the ports and their adapters. The entry
points call it: `main.ts` (API), `worker.ts` (outbox relay and purge) and `migrate.ts`.

## Processes

```mermaid
flowchart LR
  client([Consumers]) -->|HTTPS| api[api<br/>stateless, N replicas]
  api -->|pool| pg[(PostgreSQL)]
  worker[worker<br/>1..N replicas] -->|FOR UPDATE SKIP LOCKED| pg
  worker -->|integration events| broker([Broker<br/>logging adapter today])
  migrate[migrate<br/>one-shot] -->|DDL| pg
```

- **api** is stateless and scales horizontally. Its only shared state is PostgreSQL.
- **worker** relays the outbox and purges expired idempotency keys and old published messages. Any
  number of replicas can run: `SKIP LOCKED` keeps them from claiming the same message, and a
  per-aggregate ordering rule keeps each event's messages in version order.
- **migrate** runs once per deploy, before the new version starts. The application never migrates
  on boot.

One image runs all three with different commands. `docker compose up` starts the whole set.

## A request, end to end

`POST /v1/events/{id}/transitions` with `If-Match: "2"` and `{"action":"finish", …}`:

1. **HTTP.** Fastify validates the body against the Zod schema (a union on `action`) and parses
   `If-Match`. Missing → 428, malformed → 400.
2. **Application.** `transitionEvent` parses the raw input into domain types and opens a unit of
   work.
3. **Inside one transaction:** load the aggregate → compare versions (`412` on mismatch) →
   `applyCommand` (pure domain: `409` illegal transition, `422` draw not allowed) → compare-and-set
   `UPDATE` → append the domain event to the outbox.
4. **HTTP.** The presenter maps the view to the response union, the serializer validates it against
   the schema, and the route sets `ETag: "3"`.
5. **Later, asynchronously.** A worker claims the outbox row and publishes
   `sport_event.finished` v3.

Errors travel as `Result` values through steps 2–3 and become problem documents in one place
(`problem-details.ts`). Thrown errors mean a bug (500) or a transient infrastructure fault (503),
classified once in the error-handling plugin.

## Source layout

```
src/
  domain/          shared/ (Brand, Result, Instant, Json), sport/, competitor/, event/ (union, lifecycle, commands, domain events)
  application/     ports/, events/, competitors/, sports/, outbox/ (relay policy), maintenance/ (purge), application.ts (the facade the HTTP layer sees)
  infrastructure/  config/, db/ (pool, migrations, generated row types, pg error classification), persistence/ (adapters), messaging/, system/
  http/            app.ts, routes/, schemas/, presenters/, plugins/error-handling.ts, problem-details.ts, etag.ts, cursor.ts, openapi.ts
  worker/          outbox-worker.ts (polling loop with back-off)
  composition-root.ts · main.ts · worker.ts · migrate.ts · shutdown.ts
test/              api/, contract/, concurrency/, failure/, integration/, support/
scripts/           generate-openapi.ts, generate-db-types.ts, seed.ts, explain-access-patterns.ts
```

Unit tests sit next to the code (`*.test.ts`, `*.test-d.ts`); tests that need PostgreSQL or HTTP
live in `test/`. See [testing.md](testing.md).

## Related documents

- [domain-model.md](domain-model.md): entities, the lifecycle, how the types enforce it
- [persistence.md](persistence.md): schema, constraints, indexes, transactions
- [query-plans.md](query-plans.md): measured plans for every access pattern
- [api.md](api.md): the HTTP contract, errors, concurrency, pagination
- [scalability.md](scalability.md): behaviour under load and failure
- [testing.md](testing.md): what is tested, how, and why
- [adr/](adr/): one record per significant decision
- [plan.md](plan.md): the approved implementation plan
