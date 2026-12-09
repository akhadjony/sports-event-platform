import { sql, type Kysely } from 'kysely';

/**
 * Idempotency records now point at the resource the original request created instead of storing a
 * serialized HTTP response.
 *
 * Why: storing response bodies made the application layer depend on the HTTP representation, and a
 * replay would return a stale snapshot. With a resource reference, a retried create returns the
 * event's current representation with `Idempotent-Replayed: true`.
 *
 * Forward-only in spirit: `down` restores the columns for local development, but data written
 * after this migration cannot be converted back.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`DELETE FROM idempotency_keys`.execute(db);
  await sql`ALTER TABLE idempotency_keys
              DROP COLUMN response_status,
              DROP COLUMN response_body,
              ADD COLUMN resource_id uuid NOT NULL`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DELETE FROM idempotency_keys`.execute(db);
  await sql`ALTER TABLE idempotency_keys
              DROP COLUMN resource_id,
              ADD COLUMN response_status smallint NOT NULL,
              ADD COLUMN response_body jsonb NOT NULL`.execute(db);
}
