/**
 * Writes openapi/openapi.json from the route schemas (the same Zod schemas that validate requests
 * and responses at runtime). `--check` fails if the committed file is stale, so CI catches a
 * contract change that was not reviewed as one.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { buildHttpApp } from '../src/http/app.js';
import { createApplication } from '../src/application/application.js';
import { applicationDependencies } from '../src/composition-root.js';
import { createDatabase } from '../src/infrastructure/db/database.js';

const OUTPUT = new URL('../openapi/openapi.json', import.meta.url);
const check = process.argv.includes('--check');

// Building the document needs no database: the pool connects lazily and nothing is queried.
const db = createDatabase({
  url: 'postgres://unused:unused@127.0.0.1:1/unused',
  poolMax: 1,
  connectionTimeoutMs: 1,
  statementTimeoutMs: 1,
  idleInTransactionTimeoutMs: 1,
  applicationName: 'openapi-generator',
});
const app = await buildHttpApp({
  application: createApplication(applicationDependencies(db)),
  readiness: () => Promise.resolve(true),
  isUnavailable: () => false,
  http: { requestTimeoutMs: 1_000, bodyLimitBytes: 1_024, maxEventLoopDelayMs: 0 },
  logger: false,
});
await app.ready();
const document = `${JSON.stringify(app.swagger(), null, 2)}\n`;
await app.close();
await db.destroy();

if (check) {
  const committed = await readFile(OUTPUT, 'utf8').catch(() => '');
  if (committed !== document) {
    console.error(
      'openapi/openapi.json is out of date. Run `npm run openapi:generate` and commit it.',
    );
    process.exit(1);
  }
  console.log('openapi/openapi.json is up to date.');
} else {
  await writeFile(OUTPUT, document);
  console.log(`Wrote ${OUTPUT.pathname}`);
}
