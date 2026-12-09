/**
 * Evidence that every access pattern is served by the index designed for it.
 *
 * Starts a DISPOSABLE PostgreSQL container (Testcontainers: it never touches your database),
 * migrates it, loads a realistic volume, runs ANALYZE, then runs EXPLAIN (ANALYZE, BUFFERS) on the
 * exact SQL the application issues. The SQL is captured through Kysely's log hook while calling
 * the real adapters, so the plans cannot drift from the code. Writes docs/query-plans.md.
 *
 *   npm run db:explain                      # 200k events
 *   npm run db:explain -- --events 1000000  # bigger: slower to load, same plans
 */
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Kysely, PostgresDialect, sql, type CompiledQuery } from 'kysely';
import pg from 'pg';
import type { EventListQuery } from '../src/application/ports/event-read-model.js';
import { parseCompetitorId } from '../src/domain/competitor/competitor-id.js';
import { parseEventId } from '../src/domain/event/event-id.js';
import { parseExternalId, parseProviderKey } from '../src/domain/event/external-ref.js';
import { Instant } from '../src/domain/shared/instant.js';
import { unwrap } from '../src/domain/shared/result.js';
import type { DB } from '../src/infrastructure/db/db-types.js';
import { migrateToLatest } from '../src/infrastructure/db/migrator.js';
import { KyselyCompetitorRepository } from '../src/infrastructure/persistence/competitor-repository.js';
import { KyselyEventReadModel } from '../src/infrastructure/persistence/event-read-model.js';
import { KyselyOutboxRelayStore } from '../src/infrastructure/persistence/outbox-relay-store.js';
import { POSTGRES_IMAGE } from '../test/support/postgres-image.js';

const { values: args } = parseArgs({
  options: {
    events: { type: 'string', default: '200000' },
    competitors: { type: 'string', default: '2000' },
    out: { type: 'string', default: 'docs/query-plans.md' },
  },
});
const EVENTS = Number(args.events);
const COMPETITORS_PER_SPORT = Number(args.competitors);

const captured: CompiledQuery[] = [];
const container = await new PostgreSqlContainer(POSTGRES_IMAGE)
  .withCommand(['postgres', '-c', 'fsync=off', '-c', 'synchronous_commit=off'])
  .start();
const pool = new pg.Pool({ connectionString: container.getConnectionUri(), max: 2 });
const db = new Kysely<DB>({
  dialect: new PostgresDialect({ pool }),
  log: (event) => {
    if (event.level === 'query') captured.push(event.query);
  },
});

/** Runs `action` through the real adapter and returns the last SQL statement it issued. */
async function capture(action: () => Promise<unknown>, pick: (q: CompiledQuery) => boolean) {
  captured.length = 0;
  await action().catch(() => undefined);
  const query = captured.findLast(pick);
  if (query === undefined) throw new Error('no matching SQL statement was captured');
  return query;
}

async function explain(query: CompiledQuery): Promise<string> {
  const result = await pool.query<{ 'QUERY PLAN': string }>(
    `EXPLAIN (ANALYZE, BUFFERS) ${query.sql}`,
    [...query.parameters],
  );
  return result.rows.map((row) => row['QUERY PLAN']).join('\n');
}

try {
  const started = Date.now();
  await migrateToLatest(db as unknown as Kysely<unknown>);
  await sql`
    INSERT INTO competitors (id, sport_key, name, created_at)
    SELECT uuidv7(), s.key, initcap(replace(s.key, '_', ' ')) || ' Club ' || g, now()
    FROM sports s CROSS JOIN generate_series(1, ${COMPETITORS_PER_SPORT}) g`.execute(db);

  // Ten years of fixtures around "now": past ones are finished (a few cancelled or abandoned),
  // the last three hours are live, future ones are scheduled (a few postponed or cancelled).
  await sql`
    WITH pools AS (
      SELECT sport_key, array_agg(id ORDER BY id) AS ids, count(*)::int AS size
      FROM competitors GROUP BY sport_key
    ), fixtures AS (
      SELECT CASE WHEN n % 3 = 0 THEN 'ice_hockey' ELSE 'football' END AS sport_key,
             now() - interval '7 years' + random() * interval '10 years' AS starts_at,
             random() AS r, floor(random() * 6)::int AS hs, floor(random() * 6)::int AS aws
      FROM generate_series(1, ${EVENTS}) n
    ), shaped AS (
      SELECT f.*, p.ids, p.size,
             floor(random() * p.size)::int AS h, floor(random() * (p.size - 1))::int AS o,
             CASE
               WHEN f.starts_at < now() - interval '3 hours' THEN
                 CASE WHEN f.r < 0.97 THEN 'finished' WHEN f.r < 0.985 THEN 'cancelled' ELSE 'abandoned' END
               WHEN f.starts_at < now() THEN 'live'
               ELSE CASE WHEN f.r < 0.97 THEN 'scheduled' WHEN f.r < 0.99 THEN 'postponed' ELSE 'cancelled' END
             END AS status,
             least(f.starts_at - interval '30 days', now() - interval '1 hour') AS created_at
      FROM fixtures f JOIN pools p USING (sport_key)
    )
    INSERT INTO events (id, sport_key, home_competitor_id, away_competitor_id, starts_at, status,
      started_at, finished_at, postponed_at, cancelled_at, abandoned_at, home_score, away_score,
      status_reason, metadata, version, created_at, updated_at)
    SELECT uuidv7(), sport_key, ids[h + 1], ids[(h + 1 + o) % size + 1], starts_at, status,
      CASE WHEN status IN ('live', 'finished', 'abandoned') THEN starts_at END,
      CASE WHEN status = 'finished' THEN starts_at + interval '2 hours' END,
      CASE WHEN status = 'postponed' THEN created_at END,
      CASE WHEN status = 'cancelled' THEN created_at END,
      CASE WHEN status = 'abandoned' THEN starts_at + interval '1 hour' END,
      CASE WHEN status = 'finished' THEN hs END,
      CASE WHEN status = 'finished' THEN
        CASE WHEN sport_key = 'ice_hockey' AND aws = hs THEN hs + 1 ELSE aws END END,
      CASE WHEN status IN ('postponed', 'cancelled', 'abandoned') THEN 'Weather' END,
      jsonb_build_object('round', 1 + floor(random() * 34)::int), 1, created_at, created_at
    FROM shaped
    ON CONFLICT DO NOTHING`.execute(db);

  await sql`
    INSERT INTO event_external_refs (event_id, provider, external_id)
    SELECT id, 'feed-a', 'm-' || row_number() OVER (ORDER BY id) FROM events`.execute(db);
  // One created-message per event; all but ~0.5% already relayed.
  await sql`
    INSERT INTO outbox_messages (id, aggregate_type, aggregate_id, aggregate_version, type, payload,
      occurred_at, available_at, published_at, attempts)
    SELECT uuidv7(), 'sport_event', id, 1, 'sport_event.created', '{}'::jsonb, created_at, created_at,
      CASE WHEN random() < 0.995 THEN created_at + interval '1 second' END, 1
    FROM events`.execute(db);
  await sql`ANALYZE`.execute(db);

  const counts = await sql<{ events: string; competitors: string; live: string; due: string }>`
    SELECT (SELECT count(*) FROM events) AS events,
           (SELECT count(*) FROM competitors) AS competitors,
           (SELECT count(*) FROM events WHERE status = 'live') AS live,
           (SELECT count(*) FROM outbox_messages WHERE published_at IS NULL) AS due`.execute(db);
  const sample = await sql<{ id: string; home: string }>`
    SELECT id, home_competitor_id AS home FROM events
    WHERE status = 'finished' ORDER BY random() LIMIT 1`.execute(db);
  const row = sample.rows[0];
  const stats = counts.rows[0];
  if (row === undefined || stats === undefined) throw new Error('no data was loaded');
  const loadSeconds = ((Date.now() - started) / 1000).toFixed(0);

  const events = new KyselyEventReadModel(db);
  const competitors = new KyselyCompetitorRepository(db);
  const outbox = new KyselyOutboxRelayStore(db);
  const now = unwrap(Instant.fromDate(new Date()));
  const week = unwrap(Instant.fromEpochMs(now + 7 * 24 * 3600 * 1000));
  const firstPage: EventListQuery = { from: now, to: week, order: 'asc', limit: 20 };
  const page = await events.list(firstPage);
  const isEventSelect = (q: CompiledQuery) => q.sql.includes('from "events"');

  const patterns: { name: string; call: string; query: CompiledQuery }[] = [
    {
      name: 'AP1 · one event by id',
      call: 'GET /v1/events/{id}',
      query: await capture(() => events.getById(unwrap(parseEventId(row.id))), isEventSelect),
    },
    {
      name: 'AP2 · next 7 days, all sports, first page',
      call: 'GET /v1/events?from=now&to=+7d&limit=20',
      query: await capture(() => events.list(firstPage), isEventSelect),
    },
    {
      name: 'AP2 · same window, second page (keyset cursor)',
      call: 'GET /v1/events?…&cursor=…',
      query: await capture(
        () => events.list({ ...firstPage, ...(page.nextCursor ? { after: page.nextCursor } : {}) }),
        isEventSelect,
      ),
    },
    {
      name: 'AP3 · one sport, upcoming or live',
      call: 'GET /v1/events?sport=ice_hockey&status=scheduled,live&from=now',
      query: await capture(
        () =>
          events.list({
            sport: 'ice_hockey',
            statuses: ['scheduled', 'live'],
            from: now,
            order: 'asc',
            limit: 20,
          }),
        isEventSelect,
      ),
    },
    {
      name: "AP4 · a competitor's latest fixtures (home or away)",
      call: 'GET /v1/events?competitorId=…&order=desc',
      query: await capture(
        () =>
          events.list({
            competitorId: unwrap(parseCompetitorId(row.home)),
            order: 'desc',
            limit: 20,
          }),
        isEventSelect,
      ),
    },
    {
      name: 'AP5 · live now',
      call: 'GET /v1/events?status=live',
      query: await capture(
        () => events.list({ statuses: ['live'], order: 'asc', limit: 50 }),
        isEventSelect,
      ),
    },
    {
      name: 'AP6 · lookup by upstream provider id',
      call: 'GET /v1/events/by-external-ref/feed-a/m-4242',
      query: await capture(
        () =>
          events.getByExternalRef(
            unwrap(parseProviderKey('feed-a')),
            unwrap(parseExternalId('m-4242')),
          ),
        isEventSelect,
      ),
    },
    {
      name: 'Competitors of one sport, by name',
      call: 'GET /v1/competitors?sport=football',
      query: await capture(
        () => competitors.list({ sport: 'football', limit: 20 }),
        (q) => q.sql.includes('from "competitors"'),
      ),
    },
    {
      name: 'AP8 · outbox relay claims due messages',
      call: 'worker (FOR UPDATE SKIP LOCKED)',
      // The deliver callback throws, so the claim transaction rolls back and nothing changes.
      query: await capture(
        () => outbox.claimAndDeliver(50, now, () => Promise.reject(new Error('explain only'))),
        (q) => q.sql.includes('skip locked'),
      ),
    },
  ];

  const sections: string[] = [];
  const summary: string[] = [];
  for (const pattern of patterns) {
    const plan = await explain(pattern.query);
    const indexes = [
      ...new Set(
        [
          ...plan.matchAll(
            /(?:Index(?: Only)? Scan|Bitmap Index Scan)(?: Backward)? (?:using|on) (\w+)/g,
          ),
        ].map((m) => m[1]),
      ),
    ];
    const seqScans = [...new Set([...plan.matchAll(/Seq Scan on (\w+)/g)].map((m) => m[1]))];
    const time = /Execution Time: ([\d.]+) ms/.exec(plan)?.[1] ?? '?';
    summary.push(
      `| ${pattern.name} | \`${pattern.call}\` | ${indexes.map((i) => `\`${i}\``).join(', ') || '—'} | ${seqScans.length > 0 ? seqScans.join(', ') : 'none'} | ${time} |`,
    );
    sections.push(
      `### ${pattern.name}\n\n\`${pattern.call}\`\n\n<details><summary>SQL issued by the adapter</summary>\n\n\`\`\`sql\n${pattern.query.sql}\n\`\`\`\n\nParameters: \`${JSON.stringify(pattern.query.parameters)}\`\n\n</details>\n\n\`\`\`text\n${plan}\n\`\`\``,
    );
  }

  const version = await sql<{ version: string }>`SHOW server_version`.execute(db);
  writeFileSync(
    args.out,
    `# Query plans

Generated by \`npm run db:explain\` (\`scripts/explain-access-patterns.ts\`); do not edit by hand.

The script starts a throwaway PostgreSQL ${version.rows[0]?.version ?? ''} container, applies the
migrations and loads **${Number(stats.events).toLocaleString('en')} events** over ten years,
${Number(stats.competitors).toLocaleString('en')} competitors, one external reference per event and
one outbox message per event (${Number(stats.due).toLocaleString('en')} still unpublished;
${stats.live} events live). It then calls the real adapters, captures the SQL they send and runs
\`EXPLAIN (ANALYZE, BUFFERS)\` on it. Timings come from a laptop with a cold-ish cache; the plan
*shapes* are the point, not the milliseconds. Load took ${loadSeconds} s.

| Access pattern | Request | Indexes used | Sequential scans | Execution (ms) |
| --- | --- | --- | --- | --- |
${summary.join('\n')}

${sections.join('\n\n')}
`,
  );
  console.log(`Wrote ${args.out}\n\n${summary.join('\n')}`);
} finally {
  await db.destroy();
  await container.stop();
}
