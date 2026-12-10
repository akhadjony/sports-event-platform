# Testing

**298 tests**: 175 unit, 4 type-level (in one file), 119 against real PostgreSQL. `npm test` runs them all
in under 5 seconds on a laptop once the PostgreSQL image is pulled. Coverage: 90% of statements and 86% of branches
overall. `src/domain` has a 90% threshold that fails the run.

The guiding choice: **no mocked database.** The behaviour that matters most here (constraints,
races, locks, timeouts, transactions) lives in PostgreSQL, so every test that touches persistence
runs against a real PostgreSQL 18 in Docker. Pure logic gets fast unit tests with no I/O at all.

## Layers

| Layer              | What it proves                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Where                                | Tooling                                   |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ----------------------------------------- |
| **Type-level**     | Illegal transitions do not compile (`start(finishedEvent)`), command and status sets are derived from the transition table, branded ids are not interchangeable                                                                                                                                                                                                                                                                                                                                          | `*.test-d.ts`                        | Vitest `expectTypeOf`, `@ts-expect-error` |
| **Unit**           | Every value object (valid, invalid, normalisation); the full **6 states × 6 commands** matrix; draw rules per sport; config parsing; the row mapper for every state; retry back-off; the worker loop                                                                                                                                                                                                                                                                                                     | `src/**/*.test.ts`                   | Vitest                                    |
| **Property-based** | A **model-based** lifecycle test runs a naive model (status + version counter) beside the real implementation over random command sequences: they never disagree, terminal states absorb, the version grows by one per success, timestamps stay ordered. Also: name normalisation is idempotent, `Instant` round-trips, back-off stays within bounds                                                                                                                                                     | `lifecycle.property.test.ts`, others | fast-check                                |
| **Integration**    | The schema rejects invalid rows written directly, bypassing the domain; migrations go down and up; repositories round-trip every reachable state (property test); **keyset pagination** concatenates to exactly the sorted result for random data, page sizes and directions; use cases are atomic (fault injection after the insert leaves nothing behind); the outbox relay keeps order, backs off, dead-letters and shares work across 4 concurrent relays; startup refuses a sport registry mismatch | `test/integration`                   | Testcontainers                            |
| **API**            | Every endpoint, every error code, every header (`Location`, `ETag`/304, 428, 412, `Link`, `Retry-After`, `Idempotent-Replayed`, `X-Request-Id`), problem+json shapes, validation paths such as `status[1]`                                                                                                                                                                                                                                                                                               | `test/api`                           | Fastify `inject` + real DB                |
| **Contract**       | Every response is checked against the **committed** `openapi.json` with Ajv, a validator independent of the server's Zod schemas; any undocumented status or media type fails; every documented response must be produced at least once                                                                                                                                                                                                                                                                  | `test/contract`                      | Ajv 2020                                  |
| **Concurrency**    | 12 racing transitions with the same `If-Match` → exactly one 200; 12 racing idempotent retries → one event; racing duplicate fixtures and external refs → one 201; 12 clients retrying until they succeed lose no update (final version = 1 + 12, outbox versions 1..13 with no gaps)                                                                                                                                                                                                                    | `test/concurrency`                   | `Promise.all` against a warmed pool       |
| **Failure modes**  | Unreachable database, a statement timeout behind a held row lock, an exhausted pool: each gives 503 + `Retry-After`, nothing is half-written, and the retry succeeds afterwards                                                                                                                                                                                                                                                                                                                          | `test/failure`                       | real lock and pool contention             |

Drift checks run alongside the tests in CI: the generated OpenAPI document and the generated row
types must match what is committed (`openapi:check`, `db:codegen:check`).

## Do the tests catch bugs?

A test that cannot fail proves nothing. During development each suite was checked by deliberately
breaking the guarantee it covers and watching it go red:

| Sabotage                                                     | Result                                                                 |
| ------------------------------------------------------------ | ---------------------------------------------------------------------- |
| Remove `AND version = $expected` from the update             | the concurrency suite fails: several writers win and versions are lost |
| Skip the idempotency request-hash comparison                 | "refuses a key reused with a different body" fails                     |
| Treat transient database errors as ordinary errors           | all three failure-mode tests fail (500 instead of 503)                 |
| Make problem documents violate their schema                  | 6 API tests fail, because responses are validated before sending       |
| Add a required property to an event schema in `openapi.json` | the contract suite reports the violation on all three event endpoints  |
| Reword a problem detail                                      | the API test that pins the human-readable text fails                   |

The concurrency suite opens every pooled connection before it races (`SELECT pg_sleep(0.05)` × N).
Without that, the first request finished on a warm connection while the others were still
connecting, the requests never overlapped, and a broken compare-and-set could still pass.

## Fast and isolated as the suite grows

- **One container, one database per test file.** Global setup starts PostgreSQL once and migrates a
  template database. Each file clones it (`CREATE DATABASE … TEMPLATE`, a file-level copy in
  milliseconds), so files run in parallel without sharing state. The container runs with
  `fsync=off`.
- **The test pyramid holds.** The rules (lifecycle, value objects, sport rules) are tested in
  milliseconds without I/O. Only the questions that need PostgreSQL use it.
- **Registry-driven tests.** `describe.each(SPORT_KEYS)` and the state × command matrix are
  generated from the code's own tables, so adding a sport or a state adds test cases automatically,
  and the compiler points at the expectations that need deciding.
- **Shared builders and fixtures** (`test/support`) keep each test to its point:
  `aScheduledEvent()`, `persistEventIn(db, 'live')`, a controllable `TestClock`.
- **Deterministic time.** Use cases take a `Clock`, so the tests control time (back-off,
  dead-lettering, TTLs) instead of sleeping. The one timing-based test (the worker drain loop)
  asserts on gaps between calls rather than call counts.

## Running

```bash
npm test                    # everything (Docker must be running)
npm run test:unit           # no Docker needed
npm run test:types
npm run test:integration
npm run test:coverage
npm run check               # format, lint, typecheck, all tests: what CI runs
```

## Not covered

- Throughput and latency under sustained load; no load test exists yet (see
  [scalability.md](scalability.md#known-gaps)).
- The Docker image and Compose stack are exercised by CI's image build and by hand
  (`examples/demo.sh` against `docker compose up`), not by an automated end-to-end test.
- `@fastify/under-pressure` load shedding is configured but not provoked in a test.
