# Behaviour under load and growth

## The shape of the load

Sports schedules are read-heavy and spiky. Consumers poll fixtures and "live now" far more often
than events change, and traffic jumps around kick-off and full time of popular matches. Writes are
rare by comparison and come mostly from internal feeds and operators, but they cluster on the same
few live events.

So the design spends its effort on cheap, cacheable, bounded reads, and on making contended writes
safe rather than fast.

## What is implemented

| Concern                    | Mechanism                                                                                                                             | Where                                        |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Horizontal scale           | Stateless API; all shared state in PostgreSQL                                                                                         | `main.ts`, Compose `api`                     |
| Bounded reads              | Keyset pagination (one index range scan at any depth), page size ≤ 100, one SQL statement per request with no N+1                     | read model, [query-plans.md](query-plans.md) |
| Indexes per access pattern | Measured on 200k events; every pattern uses its index                                                                                 | [persistence.md](persistence.md)             |
| HTTP caching               | `ETag` + `If-None-Match` → 304 on events; `public, max-age=3600` on sports; `no-cache` (revalidate) on lists                          | routes                                       |
| Bounded connections        | Pool size, connection-acquire timeout, server-side `statement_timeout` and `idle_in_transaction_session_timeout` on every connection  | `database.ts`, `.env.example`                |
| Bounded requests           | 64 KiB body limit, 10 s request timeout                                                                                               | `app.ts`                                     |
| Load shedding              | `@fastify/under-pressure` answers 503 + `Retry-After` when event-loop delay exceeds `MAX_EVENT_LOOP_DELAY_MS`                         | `app.ts`                                     |
| Contended writes           | Optimistic compare-and-set on `version`: no row locks held across requests, no deadlocks, losers get a fast 412                       | event repository                             |
| Duplicate retries          | `Idempotency-Key` on create, race-safe through the key's primary key                                                                  | create use case                              |
| Asynchronous fan-out       | Transactional outbox; any number of relays with `SKIP LOCKED`; per-aggregate ordering; exponential back-off with jitter; dead letters | `relay-outbox.ts`, `outbox-relay-store.ts`   |
| Housekeeping               | The worker purges expired idempotency keys and published outbox rows in batches of 1,000 every 15 minutes                             | `purge-expired.ts`                           |
| Graceful shutdown          | SIGTERM: readiness turns 503 → in-flight requests finish → pool closes; forced exit after the grace period                            | `shutdown.ts`, `main.ts`                     |

## Failure modes

Each of these is exercised by an automated test (`test/failure`, `test/concurrency`,
`test/integration/outbox-relay.test.ts`) unless marked otherwise.

| Situation                          | Behaviour                                                                                                                                                                                                       |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Database unreachable               | API answers 503 + `Retry-After`; `/health/ready` 503, `/health/live` 200, so the orchestrator stops routing traffic without restarting a healthy process                                                        |
| Query stuck behind a lock          | `statement_timeout` cancels it → 503; the transaction rolls back, so nothing is half-written, and the client's retry succeeds once the lock is gone                                                             |
| Pool exhausted                     | waiting for a connection times out after `DATABASE_CONNECTION_TIMEOUT_MS` → 503 instead of an unbounded queue                                                                                                   |
| Event loop saturated               | under-pressure sheds new requests with 503 (_configuration, not load-tested_)                                                                                                                                   |
| Two writers, one event             | exactly one succeeds; the others get 412 with the current version                                                                                                                                               |
| Client retries a create            | the same event, `Idempotent-Replayed: true`; never a duplicate                                                                                                                                                  |
| Broker down or slow                | messages stay in the outbox and are retried with back-off; after `OUTBOX_MAX_ATTEMPTS` they are dead-lettered (kept, marked, logged) and the aggregate's later messages wait behind them; the API is unaffected |
| Worker crash mid-publish           | the claim transaction rolls back; the message is published again (at-least-once; consumers de-duplicate on aggregate id + version)                                                                              |
| Schema and code disagree on sports | the API and worker refuse to start                                                                                                                                                                              |

## Scaling further

In the order I would expect to need them:

1. **Cache at the edge.** Put a CDN or gateway micro-cache (1–5 s) in front of
   `GET /v1/events` lists. With ETags, revalidation is cheap. This absorbs the kick-off spikes
   before they reach the service.
2. **PgBouncer in transaction mode** when API replicas × pool size approaches PostgreSQL's
   connection limit. The service uses no session state (no `SET`, no advisory locks, no `LISTEN`),
   so it is compatible. node-postgres' unnamed prepared statements are fine; named ones would not be.
3. **Read replicas for the read model.** `EventReadModel` is already a separate port, so it can use
   a replica pool. The trade-off is read-your-writes: send `If-None-Match`/`ETag` revalidation to
   the primary, or read the primary for a few seconds after a client's own write.
4. **Relay throughput.** Run more workers (they share via `SKIP LOCKED`). Past a few thousand
   messages a second, switch the claim to a short lease committed before publishing, so broker
   latency no longer holds row locks, and publish in batches.
5. **Range-partition `events` by `starts_at`** (yearly or by season) once it reaches hundreds of
   millions of rows. Recent partitions stay hot and small; old seasons can be detached and
   archived. Every unique key, the primary key included, must then contain `starts_at`
   (see [persistence.md](persistence.md#compromises)).
6. **Push instead of poll for live data.** If consumers poll "live now" every second, publish the
   outbox stream to them (WebSocket or SSE through a gateway) instead. The outbox already carries
   every change in order.

## Hot rows

During a match a single event may receive several writes a minute (start, a reschedule, finish).
Optimistic concurrency suits this: few writers per event, short transactions, and a conflict costs
one re-read. If high-frequency live data (scores, minute-by-minute) ever moved into this service, it
would belong in a separate append-only table or another bounded context, not in more versions of
the `events` row.

## Known gaps

- No load test has been run. The numbers above come from query plans, not throughput
  measurements. A k6 script against `GET /v1/events` and the transitions endpoint would be the next
  step.
- Shutdown turns readiness to 503 and stops accepting connections at the same moment. Behind a
  load balancer, add a `preStop` delay (a few seconds) so the endpoint is removed before the
  server closes.
- No rate limiting inside the service; that is expected at the gateway.
- Re-driving a dead-lettered message is a manual SQL update today (clear `dead_lettered_at`, reset
  `attempts` and `available_at`). An operator endpoint or CLI for it is future work.
