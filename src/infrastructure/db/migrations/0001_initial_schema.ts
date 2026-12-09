import { sql, type Kysely } from 'kysely';

/**
 * Initial schema.
 *
 * Principles:
 * - Every constraint is named. The persistence adapter maps violations to typed application errors
 *   by constraint name, so names are part of the contract.
 * - The `events` CHECK constraints mirror the domain's discriminated union: state-specific columns
 *   are non-null exactly in their state. The database rejects impossible states even if a bug or a
 *   manual script bypasses the domain layer.
 * - `status` is `text` + CHECK rather than a PostgreSQL ENUM: enum values cannot be removed or
 *   renamed easily, while a CHECK constraint is replaced in one transactional migration.
 * - Timestamps come from the application clock (no DEFAULT now()), so behaviour is testable and
 *   identical across replicas.
 */
const UP: readonly string[] = [
  `CREATE TABLE sports (
     key        text        PRIMARY KEY,
     name       text        NOT NULL,
     created_at timestamptz NOT NULL DEFAULT now(),
     CONSTRAINT sports_key_ck  CHECK (key ~ '^[a-z][a-z0-9_]{1,31}$'),
     CONSTRAINT sports_name_ck CHECK (char_length(name) BETWEEN 1 AND 100)
   )`,
  `INSERT INTO sports (key, name) VALUES ('football', 'Football'), ('ice_hockey', 'Ice Hockey')`,

  `CREATE TABLE competitors (
     id         uuid        PRIMARY KEY,
     sport_key  text        NOT NULL,
     name       text        NOT NULL,
     created_at timestamptz NOT NULL,
     CONSTRAINT competitors_sport_fk FOREIGN KEY (sport_key) REFERENCES sports (key),
     CONSTRAINT competitors_name_ck  CHECK (char_length(name) BETWEEN 1 AND 100 AND name = btrim(name)),
     -- Target of the composite foreign keys from events: lets the database guarantee that both
     -- competitors of an event play the event's sport.
     CONSTRAINT competitors_id_sport_uq UNIQUE (id, sport_key)
   )`,
  // Case-insensitive uniqueness per sport; also serves the (sport, name) ordered listing.
  `CREATE UNIQUE INDEX competitors_sport_name_uq ON competitors (sport_key, lower(name))`,

  `CREATE TABLE events (
     id                 uuid        PRIMARY KEY,
     sport_key          text        NOT NULL,
     home_competitor_id uuid        NOT NULL,
     away_competitor_id uuid        NOT NULL,
     starts_at          timestamptz NOT NULL,
     status             text        NOT NULL,
     started_at         timestamptz,
     finished_at        timestamptz,
     postponed_at       timestamptz,
     cancelled_at       timestamptz,
     abandoned_at       timestamptz,
     home_score         smallint,
     away_score         smallint,
     status_reason      text,
     metadata           jsonb       NOT NULL DEFAULT '{}'::jsonb,
     version            integer     NOT NULL,
     created_at         timestamptz NOT NULL,
     updated_at         timestamptz NOT NULL,

     CONSTRAINT events_sport_fk FOREIGN KEY (sport_key) REFERENCES sports (key),
     CONSTRAINT events_home_competitor_fk
       FOREIGN KEY (home_competitor_id, sport_key) REFERENCES competitors (id, sport_key),
     CONSTRAINT events_away_competitor_fk
       FOREIGN KEY (away_competitor_id, sport_key) REFERENCES competitors (id, sport_key),
     CONSTRAINT events_distinct_competitors_ck CHECK (home_competitor_id <> away_competitor_id),

     CONSTRAINT events_status_ck CHECK (
       status IN ('scheduled', 'postponed', 'live', 'finished', 'cancelled', 'abandoned')),
     CONSTRAINT events_started_at_ck CHECK (
       (started_at IS NOT NULL) = (status IN ('live', 'finished', 'abandoned'))),
     CONSTRAINT events_finished_ck CHECK (
       (finished_at IS NOT NULL) = (status = 'finished')
       AND (home_score IS NOT NULL) = (status = 'finished')
       AND (away_score IS NOT NULL) = (status = 'finished')),
     CONSTRAINT events_postponed_at_ck CHECK ((postponed_at IS NOT NULL) = (status = 'postponed')),
     CONSTRAINT events_cancelled_at_ck CHECK ((cancelled_at IS NOT NULL) = (status = 'cancelled')),
     CONSTRAINT events_abandoned_at_ck CHECK ((abandoned_at IS NOT NULL) = (status = 'abandoned')),
     CONSTRAINT events_status_reason_ck CHECK (
       (status_reason IS NOT NULL) = (status IN ('postponed', 'cancelled', 'abandoned'))
       AND char_length(status_reason) BETWEEN 1 AND 500),
     CONSTRAINT events_finished_after_started_ck CHECK (finished_at >= started_at),
     CONSTRAINT events_abandoned_after_started_ck CHECK (abandoned_at >= started_at),
     CONSTRAINT events_score_range_ck CHECK (
       home_score BETWEEN 0 AND 999 AND away_score BETWEEN 0 AND 999),
     -- The domain limits metadata to 8 KiB of compact JSON; jsonb's text form adds whitespace,
     -- hence the headroom.
     CONSTRAINT events_metadata_ck CHECK (
       jsonb_typeof(metadata) = 'object' AND octet_length(metadata::text) <= 16384),
     CONSTRAINT events_version_ck CHECK (version >= 1),
     CONSTRAINT events_updated_after_created_ck CHECK (updated_at >= created_at)
   )`,
  // AP2: schedule window across all sports, keyset-paginated by (starts_at, id).
  `CREATE INDEX events_starts_at_idx ON events (starts_at, id)`,
  // AP3: schedule window for one sport.
  `CREATE INDEX events_sport_starts_at_idx ON events (sport_key, starts_at, id)`,
  // AP4: a competitor's fixtures (home OR away -> BitmapOr). Also covers the composite FKs.
  `CREATE INDEX events_home_competitor_starts_at_idx ON events (home_competitor_id, starts_at, id)`,
  `CREATE INDEX events_away_competitor_starts_at_idx ON events (away_competitor_id, starts_at, id)`,
  // AP5: "live now" touches a tiny, hot subset of rows.
  `CREATE INDEX events_live_idx ON events (starts_at, id) WHERE status = 'live'`,
  // AP7: the same fixture cannot be scheduled twice (a cancelled one may be re-created).
  `CREATE UNIQUE INDEX events_fixture_uq ON events (home_competitor_id, away_competitor_id, starts_at)
     WHERE status <> 'cancelled'`,

  `CREATE TABLE event_external_refs (
     event_id    uuid NOT NULL,
     provider    text NOT NULL,
     external_id text NOT NULL,
     CONSTRAINT event_external_refs_pk PRIMARY KEY (event_id, provider),
     CONSTRAINT event_external_refs_event_fk
       FOREIGN KEY (event_id) REFERENCES events (id) ON DELETE CASCADE,
     CONSTRAINT event_external_refs_provider_ck CHECK (provider ~ '^[a-z][a-z0-9_-]{1,31}$'),
     CONSTRAINT event_external_refs_external_id_ck CHECK (char_length(external_id) BETWEEN 1 AND 128),
     -- AP6: one upstream id maps to exactly one event, which makes feed ingestion safe.
     CONSTRAINT event_external_refs_provider_external_id_uq UNIQUE (provider, external_id)
   )`,

  `CREATE TABLE outbox_messages (
     id                uuid        PRIMARY KEY,
     aggregate_type    text        NOT NULL,
     aggregate_id      uuid        NOT NULL,
     aggregate_version integer     NOT NULL,
     type              text        NOT NULL,
     payload           jsonb       NOT NULL,
     occurred_at       timestamptz NOT NULL,
     available_at      timestamptz NOT NULL,
     published_at      timestamptz,
     attempts          integer     NOT NULL DEFAULT 0,
     last_error        text,
     -- One message per aggregate version: doubles as the consumers' de-duplication key.
     CONSTRAINT outbox_messages_aggregate_version_uq
       UNIQUE (aggregate_type, aggregate_id, aggregate_version),
     CONSTRAINT outbox_messages_attempts_ck CHECK (attempts >= 0)
   )`,
  // AP8: the relay only ever scans unpublished messages, oldest first.
  `CREATE INDEX outbox_messages_unpublished_idx ON outbox_messages (occurred_at, id)
     WHERE published_at IS NULL`,

  `CREATE TABLE idempotency_keys (
     scope           text        NOT NULL,
     key             text        NOT NULL,
     request_hash    text        NOT NULL,
     response_status smallint    NOT NULL,
     response_body   jsonb       NOT NULL,
     created_at      timestamptz NOT NULL,
     CONSTRAINT idempotency_keys_pk PRIMARY KEY (scope, key),
     CONSTRAINT idempotency_keys_key_ck CHECK (char_length(key) BETWEEN 1 AND 255)
   )`,
  // AP9: TTL purge.
  `CREATE INDEX idempotency_keys_created_at_idx ON idempotency_keys (created_at)`,
];

const DOWN: readonly string[] = [
  'DROP TABLE idempotency_keys',
  'DROP TABLE outbox_messages',
  'DROP TABLE event_external_refs',
  'DROP TABLE events',
  'DROP TABLE competitors',
  'DROP TABLE sports',
];

export async function up(db: Kysely<unknown>): Promise<void> {
  for (const statement of UP) await sql.raw(statement).execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  for (const statement of DOWN) await sql.raw(statement).execute(db);
}
