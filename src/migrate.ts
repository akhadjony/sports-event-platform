/**
 * Migration CLI: `node dist/migrate.js [latest|down]`.
 *
 * Migrations run as a separate step (a one-shot container in docker-compose, a pre-deploy job in
 * production), never on API boot: with several replicas starting at once, boot-time migrations
 * race each other.
 */
import { loadConfig } from './infrastructure/config/config.js';
import { createDatabase } from './infrastructure/db/database.js';
import { migrateDown, migrateToLatest } from './infrastructure/db/migrator.js';

const direction = process.argv[2] ?? 'latest';
if (direction !== 'latest' && direction !== 'down') {
  process.stderr.write(`Unknown direction "${direction}". Use "latest" or "down".\n`);
  process.exit(2);
}

const config = loadConfig(process.env, 'sports-event-platform-migrate');
const db = createDatabase(config.database);
try {
  const { results = [] } =
    direction === 'latest' ? await migrateToLatest(db) : await migrateDown(db);
  for (const result of results) {
    process.stdout.write(`${result.direction} ${result.migrationName}: ${result.status}\n`);
  }
  if (results.length === 0) process.stdout.write('Already up to date.\n');
} finally {
  await db.destroy();
}
