import { setTimeout as sleep } from 'node:timers/promises';
import type { RelayReport } from '../application/outbox/relay-outbox.js';

/** The subset of pino's API the worker needs. */
export interface WorkerLogger {
  info(details: object, message: string): void;
  warn(details: object, message: string): void;
  error(details: object, message: string): void;
  debug(details: object, message: string): void;
}

export interface OutboxWorkerOptions {
  readonly relay: () => Promise<RelayReport>;
  readonly purge: () => Promise<{
    readonly idempotencyKeys: number;
    readonly outboxMessages: number;
  }>;
  readonly logger: WorkerLogger;
  readonly pollIntervalMs: number;
  readonly purgeIntervalMs: number;
  /** Upper bound for the wait after repeated failures (e.g. while the database is down). */
  readonly maxIdleBackoffMs: number;
}

export interface OutboxWorker {
  /** Finishes the current round, then resolves. */
  stop(): Promise<void>;
}

/**
 * The relay loop. While there is work it relays back to back (throughput); when a round claims
 * nothing it sleeps for the poll interval (no busy loop); after failures it backs off exponentially
 * (no hammering a database that is down). Housekeeping runs on its own, slower schedule.
 */
export function startOutboxWorker(options: OutboxWorkerOptions): OutboxWorker {
  const { logger } = options;
  const controller = new AbortController();
  const { signal } = controller;

  const logReport = (report: RelayReport) => {
    if (report.published > 0)
      logger.debug({ published: report.published }, 'outbox messages published');
    for (const { id, error, retryAt } of report.retried) {
      logger.warn(
        { messageId: id, error, retryAt: new Date(retryAt).toISOString() },
        'outbox delivery failed; will retry',
      );
    }
    for (const { id, error } of report.deadLettered) {
      logger.error(
        { messageId: id, error },
        'outbox message dead-lettered; its aggregate is paused until requeued',
      );
    }
  };

  const loop = async () => {
    let lastPurge = Number.NEGATIVE_INFINITY;
    let consecutiveFailures = 0;
    while (!signal.aborted) {
      let idle = true;
      try {
        if (Date.now() - lastPurge >= options.purgeIntervalMs) {
          const purged = await options.purge();
          lastPurge = Date.now();
          if (purged.idempotencyKeys > 0 || purged.outboxMessages > 0)
            logger.info(purged, 'housekeeping purged expired rows');
        }
        const report = await options.relay();
        logReport(report);
        idle = report.claimed === 0;
        consecutiveFailures = 0;
      } catch (error) {
        consecutiveFailures += 1;
        logger.error({ err: error, consecutiveFailures }, 'relay round failed');
      }
      if (idle || consecutiveFailures > 0) {
        const wait = Math.min(
          options.maxIdleBackoffMs,
          options.pollIntervalMs * 2 ** Math.min(consecutiveFailures, 16),
        );
        await sleep(consecutiveFailures > 0 ? wait : options.pollIntervalMs, undefined, {
          signal,
        }).catch(() => undefined);
      }
    }
  };

  const done = loop();
  return {
    stop: async () => {
      controller.abort();
      await done;
    },
  };
}
