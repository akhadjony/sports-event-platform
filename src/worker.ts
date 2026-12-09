/**
 * Worker process: relays the transactional outbox and purges expired rows. It runs separately from
 * the API so each can scale (and fail) on its own; several workers can run at once.
 */
import pino from 'pino';
import { createOutboxWorker } from './composition-root.js';
import { loadConfig } from './infrastructure/config/config.js';
import { createDatabase } from './infrastructure/db/database.js';
import { verifySportRegistry } from './infrastructure/db/registry-check.js';
import { onShutdownSignal } from './shutdown.js';

const config = loadConfig(process.env, 'sports-event-platform-worker');
const logger = pino({ level: config.logLevel, base: { service: 'outbox-worker' } });
const db = createDatabase(config.database);
await verifySportRegistry(db);

const worker = createOutboxWorker(db, {
  outbox: config.outbox,
  idempotencyKeyTtlHours: config.idempotencyKeyTtlHours,
  logger,
});
logger.info({ pollIntervalMs: config.outbox.pollIntervalMs }, 'outbox worker started');

onShutdownSignal(
  async () => {
    await worker.stop();
    await db.destroy();
  },
  {
    gracePeriodMs: config.http.shutdownGracePeriodMs,
    log: (message) => {
      logger.info(message);
    },
  },
);
