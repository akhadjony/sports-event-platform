# Domain model

This service is the **event scheduling** bounded context. It owns sports events, a minimal
competitor registry and the sport reference data. Live scoring, odds, media and competitor master
data are adjacent contexts. Two seams connect them: external references (mapping upstream feed ids
to events) and integration events published through the transactional outbox.

The domain layer (`src/domain`) depends on nothing outside itself: no Node built-ins, no database,
HTTP or validation library. ESLint enforces this with `no-restricted-imports`.

## Entities and value objects

```mermaid
classDiagram
  direction LR
  class Sport {
    <<reference data, in code>>
    key: SportKey
    name
    allowsDraw
  }
  class Competitor {
    <<aggregate root>>
    id: CompetitorId
    sport: SportKey
    name: CompetitorName
    createdAt: Instant
  }
  class SportEvent {
    <<aggregate root, union on status>>
    id: EventId
    sport: SportKey
    homeCompetitorId: CompetitorId
    awayCompetitorId: CompetitorId
    startsAt: Instant
    externalRefs: ExternalRef[]
    metadata: Metadata
    version: Version
    createdAt / updatedAt: Instant
  }
  class ExternalRef {
    <<value object>>
    provider: ProviderKey
    externalId: ExternalId
  }
  class MatchResult {
    <<value object>>
    home: Score
    away: Score
  }
  Sport "1" <-- "*" Competitor
  Sport "1" <-- "*" SportEvent
  Competitor "1" <-- "*" SportEvent : home / away (by id)
  SportEvent "1" *-- "0..10" ExternalRef
  SportEvent "1" *-- "0..1" MatchResult : only when finished
```

`SportEvent` and `Competitor` are separate aggregates. An event refers to its competitors by id
only and never embeds them; consumers get the names from the read model, which joins them in.

### Value objects

Each is a branded type (`Brand<string, 'EventId'>` and so on) built only by a smart constructor
that returns a `Result`. Once you hold an `EventId`, it is a valid UUID and cannot be mixed up with
a `CompetitorId`.

| Value object              | Rule                                                                                                                              |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `EventId`, `CompetitorId` | UUID; generated as UUIDv7 behind the `IdGenerator` port                                                                           |
| `SportKey`                | a key of the `SPORTS` registry (`'football' \| 'ice_hockey'`)                                                                     |
| `CompetitorName`          | NFC-normalised, trimmed, inner whitespace collapsed, 1–100 characters                                                             |
| `Instant`                 | branded epoch milliseconds, always UTC; converted to ISO strings or `Date` only at the edges                                      |
| `startsAt`                | an `Instant` between 2000-01-01 and 2099-12-31. Past dates are allowed for backfills; the bounds catch garbage such as epoch zero |
| `Score`                   | integer 0–999                                                                                                                     |
| `Reason`                  | trimmed, 1–500 characters (postpone, cancel, abandon)                                                                             |
| `Version`                 | integer ≥ 1, used for optimistic concurrency                                                                                      |
| `ExternalRef`             | `provider` slug `^[a-z][a-z0-9_-]{1,31}$`, `externalId` 1–128 characters, at most 10 per event, one per provider                  |
| `Metadata`                | a JSON object (recursive `JsonValue` type), at most 8 KiB and 5 levels deep. Opaque extension data, never filtered on             |

## The lifecycle as a discriminated union

```ts
type SportEvent =
  | ScheduledEvent // status: 'scheduled'
  | PostponedEvent // + reason, postponedAt
  | LiveEvent // + startedAt
  | FinishedEvent // + startedAt, finishedAt, result
  | CancelledEvent // + reason, cancelledAt
  | AbandonedEvent; // + startedAt, reason, abandonedAt
```

Each state carries exactly the fields that mean something in that state. A scheduled event with a
result, or a finished event without a start time, cannot be constructed. The database CHECK
constraints mirror the same shapes, so such a row cannot be stored either.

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

### How the types enforce it

1. **The transition table is the single source.** It lives in `src/domain/event/lifecycle.ts`:

   ```ts
   export const TRANSITIONS = {
     scheduled: ['start', 'postpone', 'reschedule', 'cancel'],
     postponed: ['reschedule', 'cancel'],
     live: ['finish', 'abandon'],
     finished: [],
     cancelled: [],
     abandoned: [],
   } as const satisfies Readonly<Record<EventStatus, readonly CommandType[]>>;
   ```

   `satisfies Record<EventStatus, …>` means a new status cannot compile until someone decides
   its transitions.

2. **Transition functions only accept states that allow them.** The parameter types are _derived_
   from the table: `start(event: AcceptingEvent<'start'>, now)` resolves to `ScheduledEvent`, and
   `cancel` accepts `ScheduledEvent | PostponedEvent`. Calling `start(finishedEvent, now)` is a
   compile error. `lifecycle.test-d.ts` proves this with `@ts-expect-error` lines that fail the
   `types` test project if they ever compile.

3. **Untrusted input goes through one dispatcher.** Commands from HTTP are a discriminated union
   (`start | postpone | reschedule | cancel | finish | abandon`). `applyCommand(event, command,
now)` narrows with the runtime table, dispatches with an exhaustive `switch` ending in
   `assertNever`, and returns `Result<Transition, EventDomainError>`. An illegal transition is a
   value (`INVALID_TRANSITION { from, command }`), never an exception.

4. **Every success produces a domain event.** `SportEventCreated`, `…Rescheduled`, `…Postponed`,
   `…Started`, `…Finished`, `…Cancelled` and `…Abandoned` form a union on `type`. Each carries the
   aggregate version it produced, and the application writes it to the outbox in the same
   transaction.

5. **Exhaustiveness reaches the edges.** Error codes map to HTTP through
   `ERROR_CATALOGUE satisfies Record<ErrorCode, …>`, the row mapper switches on status, and the
   presenter builds each union member field by field. A new state or error code breaks the build in
   every place that has to handle it.

### Invariants and where they are enforced

| Invariant                                                        | Domain                                     | Database                                                                |
| ---------------------------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------------------- |
| home ≠ away                                                      | `scheduleEvent` → `SAME_COMPETITOR`        | `events_distinct_competitors_ck`                                        |
| both competitors play the event's sport                          | use case → `COMPETITOR_SPORT_MISMATCH`     | composite FKs `(competitor_id, sport_key)`                              |
| a draw only where `SPORTS[sport].allowsDraw`                     | `finish` → `DRAW_NOT_ALLOWED`              | n/a (a sport rule, so it lives in code)                                 |
| state-specific fields present exactly in their state             | the union                                  | `events_*_ck` shape constraints                                         |
| `startedAt ≤ finishedAt`, `startedAt ≤ abandonedAt`              | transition functions                       | `events_finished_after_started_ck`, `events_abandoned_after_started_ck` |
| version grows by exactly 1 per successful command                | transition functions (property-tested)     | compare-and-set `UPDATE … WHERE version = $expected`                    |
| transition timestamps come from the server clock                 | use cases take `Clock`, never client input | n/a                                                                     |
| one event per fixture (same home, away, start), unless cancelled | n/a                                        | partial unique `events_fixture_uq`                                      |
| an upstream id maps to one event                                 | n/a                                        | `event_external_refs_provider_external_id_uq`                           |

Rules that need no other data live in the domain. Rules that span rows or races live in the
database, because only the database can enforce them under concurrency. Several rules are enforced
in both places: the domain gives a precise error, and the database makes the rule hold even if
some future code path bypasses the domain. `test/integration/schema.test.ts` writes invalid rows
directly, without the domain, to prove the database rejects them on its own.

## Sports: a registry in code

```ts
export const SPORTS = {
  football: { name: 'Football', allowsDraw: true },
  ice_hockey: { name: 'Ice Hockey', allowsDraw: false },
} as const satisfies Readonly<Record<string, SportDefinition>>;
export type SportKey = keyof typeof SPORTS;
```

The `sports` table exists for referential integrity and is seeded by a migration. At startup the
API and worker compare it with the registry and refuse to start if they differ
(`verifySportRegistry`). See [ADR 0007](adr/0007-sport-registry-in-code.md).

## Modelling trade-offs

- **Sport rules in code, not data.** Adding a sport needs a deploy, but any sport-specific rule
  needs code anyway, and the compiler then lists every place that must decide something about the
  new sport. Sport-specific result detail (overtime, shoot-outs, periods) is a deliberate gap. The
  extension point is a `ResultDetails<S extends SportKey>` keyed by the registry.
- **Head-to-head only.** `home`/`away` columns fit both example sports and allow the strongest
  constraints (composite FKs, distinct-competitor CHECK, fixture uniqueness). Multi-competitor
  formats (motorsport, golf) would move participants to an `event_participants` table; the domain
  union would not change.
- **Commands instead of `PATCH status`.** A generic field patch would allow illegal jumps and lose
  intent (the reason, the result). Each command names the transition and carries its data.
- **`startsAt` is kept after kick-off.** The planned start and the actual `startedAt` are different
  facts, and both matter to consumers.
- **`metadata` is an escape hatch with one rule.** Anything that is ever filtered or sorted on gets
  promoted to a real, typed, indexed column.
- **No venues, competitions or seasons.** These are the next aggregates to add and were left out on
  purpose (YAGNI). Competitors cannot be renamed or merged yet, and events are cancelled, never
  deleted.
- **Errors are values.** Expected failures are `Result` errors in a union on `code`. Only bugs and
  infrastructure faults throw, so the HTTP layer can map every expected failure exhaustively and
  treat anything thrown as a 500 or 503.
