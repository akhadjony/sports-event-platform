# 0007. The sport registry lives in code

## Context

Sports differ in rules: football allows a draw, ice hockey does not. More sports will come, each
with rules of its own. Where should "which sports exist and how they behave" live?

## Decision

- A `SPORTS` constant in `src/domain/sport/sport-registry.ts`, declared
  `as const satisfies Record<string, SportDefinition>`. `SportKey` is derived from it.
- Every per-sport decision is a `Record<SportKey, …>` or a lookup in the registry, so adding a
  sport makes the compiler point at every place that must decide something.
- The `sports` table exists for referential integrity (foreign keys from competitors and events)
  and is seeded by a migration.
- On startup the API and worker compare the table with the registry and refuse to start if they
  differ.

## Alternatives

- **Sports as data only** (a table plus an admin endpoint): adding a sport needs no deploy, but any
  sport with a rule of its own needs code anyway, and the type system could no longer list the
  places to change.
- **Rules as data** (`allows_draw boolean` and so on in the table): works for flags. It turns into
  an interpreter once rules have logic (overtime, shoot-outs, period counts).

## Consequences

- A new sport is a code change plus a migration, reviewed and deployed together. For a sports
  platform this is a deliberate, rare product decision.
- The startup check turns a deploy-order mistake (code and schema out of step) into a refused
  start instead of a runtime surprise.
