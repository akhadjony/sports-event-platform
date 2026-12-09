import { describe, expect, it, vi } from 'vitest';
import type { RelayReport } from '../application/outbox/relay-outbox.js';
import { startOutboxWorker, type WorkerLogger } from './outbox-worker.js';

const report = (claimed: number, extra: Partial<RelayReport> = {}): RelayReport => ({
  claimed,
  published: claimed,
  retried: [],
  deadLettered: [],
  ...extra,
});

const silentLogger = () => ({
  info: vi.fn<WorkerLogger['info']>(),
  warn: vi.fn<WorkerLogger['warn']>(),
  error: vi.fn<WorkerLogger['error']>(),
  debug: vi.fn<WorkerLogger['debug']>(),
});

const settings = { pollIntervalMs: 20, purgeIntervalMs: 60_000, maxIdleBackoffMs: 100 };

describe('startOutboxWorker', () => {
  it('keeps relaying without pausing while there is work, then idles', async () => {
    const rounds = [report(50), report(50), report(3)];
    const callTimes: number[] = [];
    const relay = () => {
      callTimes.push(performance.now());
      return Promise.resolve(rounds.shift() ?? report(0));
    };
    const worker = startOutboxWorker({
      relay,
      purge: () => Promise.resolve({ idempotencyKeys: 0, outboxMessages: 0 }),
      logger: silentLogger(),
      ...settings,
      pollIntervalMs: 200,
    });
    await vi.waitFor(
      () => {
        expect(callTimes.length).toBeGreaterThanOrEqual(5);
      },
      { timeout: 3_000 },
    );
    await worker.stop();

    const gaps = callTimes.slice(1).map((time, index) => time - (callTimes[index] ?? time));
    // Rounds 1-4 run back to back while each one found work...
    expect(gaps.slice(0, 3).every((gap) => gap < 100)).toBe(true);
    // ...and only the round that found nothing is followed by the poll-interval wait.
    expect(gaps[3]).toBeGreaterThanOrEqual(150);
  });

  it('survives a failing round and reports dead letters loudly', async () => {
    const logger = silentLogger();
    const relay = vi
      .fn<() => Promise<RelayReport>>()
      .mockRejectedValueOnce(new Error('database down'))
      .mockResolvedValueOnce(
        report(1, { published: 0, deadLettered: [{ id: 'm1', error: 'nope' }] }),
      )
      .mockResolvedValue(report(0));
    const worker = startOutboxWorker({
      relay,
      purge: () => Promise.resolve({ idempotencyKeys: 0, outboxMessages: 0 }),
      logger,
      ...settings,
    });
    await vi.waitFor(() => {
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ messageId: 'm1' }),
        expect.stringMatching(/dead-lettered/),
      );
    });
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) as Error }),
      expect.stringMatching(/relay round failed/),
    );
    await worker.stop();
  });

  it('runs housekeeping on its own schedule', async () => {
    const purge = vi.fn(() => Promise.resolve({ idempotencyKeys: 2, outboxMessages: 5 }));
    const worker = startOutboxWorker({
      relay: () => Promise.resolve(report(0)),
      purge,
      logger: silentLogger(),
      ...settings,
      purgeIntervalMs: 30,
    });
    await vi.waitFor(() => {
      expect(purge.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
    await worker.stop();
  });

  it('stops promptly, even in the middle of an idle wait', async () => {
    const worker = startOutboxWorker({
      relay: () => Promise.resolve(report(0)),
      purge: () => Promise.resolve({ idempotencyKeys: 0, outboxMessages: 0 }),
      logger: silentLogger(),
      ...settings,
      pollIntervalMs: 60_000,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const started = Date.now();
    await worker.stop();
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
