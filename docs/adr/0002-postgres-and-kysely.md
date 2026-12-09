# 0002. PostgreSQL with Kysely, not an ORM

## Context

The brief asks for a relational database with explicit constraints, indexes that match access
patterns, clear transaction boundaries and no leaky abstractions. The domain is a state machine
whose invariants should hold even if some code bypasses it.

## Decision

- **PostgreSQL 18.** CHECK constraints, composite foreign keys, partial and expression indexes,
  transactional DDL, `timestamptz`, `jsonb`, row-value comparison for keyset pagination,
  `FOR UPDATE SKIP LOCKED` for the outbox, and declarative partitioning for later growth.
- **Kysely** (a typed SQL builder) on **node-postgres**. The SQL you read is the SQL that runs:
  there are no entities, no lazy loading and no implicit N+1. Queries are type-checked against row
  types **generated from the migrated schema** (kysely-codegen), and CI fails if those types drift.
- **Migrations are SQL with named constraints.** The adapters translate violations into typed
  errors by constraint name.
- **Domain objects are not row objects.** Explicit mappers convert between them and re-parse every
  column on the way in.

## Alternatives

- **Prisma**: its schema language cannot express the CHECKs, composite FKs or partial unique
  indexes without raw SQL. Its generated model types invite persistence shapes into the domain,
  and it adds a query engine.
- **Drizzle**: a close second. Kysely won for being purely a query builder with no schema DSL of
  its own.
- **TypeORM**: active record and decorators leak persistence into the model, and its types are
  weaker.
- **Raw `pg`**: no type safety for queries.
- **MySQL**: no partial indexes and no transactional DDL. **SQLite**: a single writer.

## Consequences

- Mapping code is written by hand. It is small, and it is where corrupted rows get caught.
- The read model depends on joins and on Kysely's PostgreSQL JSON helpers. Moving to another
  database would mean rewriting the adapters, though not the domain or application.
