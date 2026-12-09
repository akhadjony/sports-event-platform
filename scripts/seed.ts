/**
 * Seeds the example fixtures from the brief through the application layer (so every rule applies).
 * Safe to run repeatedly: competitors are looked up when they already exist, and events are
 * created with idempotency keys, so a re-run replays instead of duplicating.
 *
 * The brief gives local kick-off times without an offset; they are Austrian fixtures, so they are
 * read as Europe/Vienna time (CEST, +02:00, on both dates).
 */
import { createApplication, type Application } from '../src/application/application.js';
import { applicationDependencies } from '../src/composition-root.js';
import { loadConfig } from '../src/infrastructure/config/config.js';
import { createDatabase } from '../src/infrastructure/db/database.js';

const COMPETITORS = [
  { sport: 'football', name: 'Salzburg' },
  { sport: 'football', name: 'Sturm' },
  { sport: 'ice_hockey', name: 'KAC' },
  { sport: 'ice_hockey', name: 'Capitals' },
] as const;

const EVENTS = [
  { sport: 'football', home: 'Salzburg', away: 'Sturm', startsAt: '2025-07-18T18:30:00+02:00' },
  { sport: 'ice_hockey', home: 'KAC', away: 'Capitals', startsAt: '2025-10-23T09:45:00+02:00' },
] as const;

async function competitorId(app: Application, sport: string, name: string): Promise<string> {
  const created = await app.createCompetitor({ sport, name });
  if (created.ok) return created.value.id;
  if (created.error.code !== 'DUPLICATE_COMPETITOR') {
    throw new Error(`Cannot seed ${name}: ${JSON.stringify(created.error)}`);
  }
  let after: { sport: string; nameKey: string } | undefined;
  for (;;) {
    const page = await app.listCompetitors({ sport, limit: 100, after });
    if (!page.ok) throw new Error(JSON.stringify(page.error));
    const match = page.value.items.find((c) => c.name.toLowerCase() === name.toLowerCase());
    if (match !== undefined) return match.id;
    if (page.value.nextCursor === undefined) throw new Error(`${name} exists but was not found`);
    after = page.value.nextCursor;
  }
}

const config = loadConfig(process.env, 'sports-event-platform-seed');
const db = createDatabase(config.database);
try {
  const app = createApplication(applicationDependencies(db));
  const ids = new Map<string, string>();
  for (const { sport, name } of COMPETITORS) ids.set(name, await competitorId(app, sport, name));

  for (const event of EVENTS) {
    const result = await app.createEvent(
      {
        sport: event.sport,
        homeCompetitorId: ids.get(event.home) ?? '',
        awayCompetitorId: ids.get(event.away) ?? '',
        startsAt: event.startsAt,
      },
      { idempotencyKey: `seed:${event.home}-${event.away}-${event.startsAt}` },
    );
    if (!result.ok) {
      // The fixture may already exist without this seed's key (e.g. created through the API).
      if (result.error.code === 'DUPLICATE_EVENT') {
        console.log(`exists   ${event.home} vs ${event.away}  (created elsewhere)`);
        continue;
      }
      throw new Error(
        `Cannot seed ${event.home} vs ${event.away}: ${JSON.stringify(result.error)}`,
      );
    }
    const { view, replayed } = result.value;
    console.log(
      `${replayed ? 'exists ' : 'created'} ${view.event.id}  ${event.home} vs ${event.away}  ${new Date(view.event.startsAt).toISOString()}`,
    );
  }
} finally {
  await db.destroy();
}
