/**
 * API process. Startup order: config (fail fast) -> database pool -> registry check -> HTTP.
 * Shutdown: readiness turns false, the server stops accepting connections and drains in-flight
 * requests (new ones get 503), then the pool closes.
 */
import { createHttpApp } from './composition-root.js';
import { loadConfig } from './infrastructure/config/config.js';
import { createDatabase } from './infrastructure/db/database.js';
import { verifySportRegistry } from './infrastructure/db/registry-check.js';
import { onShutdownSignal } from './shutdown.js';

const config = loadConfig(process.env, 'sports-event-platform-api');
const db = createDatabase(config.database);
await verifySportRegistry(db);

let shuttingDown = false;
const app = await createHttpApp(db, {
  http: config.http,
  logger: {
    level: config.logLevel,
    redact: { paths: ['req.headers.authorization', 'req.headers.cookie'], censor: '[redacted]' },
  },
  isShuttingDown: () => shuttingDown,
});

onShutdownSignal(
  async () => {
    shuttingDown = true;
    await app.close();
    await db.destroy();
  },
  {
    gracePeriodMs: config.http.shutdownGracePeriodMs,
    log: (message) => {
      app.log.info(message);
    },
  },
);

await app.listen({ host: config.http.host, port: config.http.port });
