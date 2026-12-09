import { sql, type Kysely } from 'kysely';

/**
 * Outbox delivery bookkeeping.
 *
 * - `dead_lettered_at`: a message that failed `OUTBOX_MAX_ATTEMPTS` times is parked instead of being
 *   retried forever. Because the relay publishes each aggregate's messages strictly in version
 *   order, a parked message also holds back the later messages of the SAME aggregate (never of
 *   others) until an operator requeues it: consumers never see "finished" before "started".
 * - The relay's partial index now excludes parked messages, and gains `available_at` so retry
 *   backoff does not have to filter rows out after the index scan.
 * - Published messages are purged after a retention period; their index makes that a range scan.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE outbox_messages
              ADD COLUMN dead_lettered_at timestamptz,
              ADD CONSTRAINT outbox_messages_dead_letter_ck
                CHECK (published_at IS NULL OR dead_lettered_at IS NULL)`.execute(db);
  await sql`DROP INDEX outbox_messages_unpublished_idx`.execute(db);
  await sql`CREATE INDEX outbox_messages_due_idx ON outbox_messages (occurred_at, id)
              INCLUDE (available_at)
              WHERE published_at IS NULL AND dead_lettered_at IS NULL`.execute(db);
  await sql`CREATE INDEX outbox_messages_published_at_idx ON outbox_messages (published_at)
              WHERE published_at IS NOT NULL`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP INDEX outbox_messages_published_at_idx`.execute(db);
  await sql`DROP INDEX outbox_messages_due_idx`.execute(db);
  await sql`CREATE INDEX outbox_messages_unpublished_idx ON outbox_messages (occurred_at, id)
              WHERE published_at IS NULL`.execute(db);
  await sql`ALTER TABLE outbox_messages
              DROP CONSTRAINT outbox_messages_dead_letter_ck,
              DROP COLUMN dead_lettered_at`.execute(db);
}
