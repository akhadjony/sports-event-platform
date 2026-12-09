import { fc, test } from '@fast-check/vitest';
import { describe, expect, it } from 'vitest';
import { Instant } from '../../domain/shared/instant.js';
import { unwrap } from '../../domain/shared/result.js';
import type {
  DeliveryOutcome,
  MessagePublisher,
  OutboundMessage,
  OutboxRelayStore,
} from '../ports/outbox-relay.js';
import { relayOutbox, retryDelayMs, type RelayPolicy } from './relay-outbox.js';

const NOW = unwrap(Instant.fromIso('2025-07-01T10:00:00Z'));
const POLICY: RelayPolicy = {
  batchSize: 10,
  maxAttempts: 3,
  baseBackoffMs: 1_000,
  maxBackoffMs: 60_000,
};

const message = (id: string, attempts = 0): OutboundMessage => ({
  id,
  aggregateType: 'sport_event',
  aggregateId: `aggregate-${id}`,
  aggregateVersion: 1,
  type: 'sport_event.started',
  payload: { schemaVersion: 1 },
  occurredAt: NOW,
  attempts,
});

/** Records what the relay decided for each claimed message. */
function storeWith(messages: readonly OutboundMessage[]) {
  const outcomes = new Map<string, DeliveryOutcome>();
  const store: OutboxRelayStore = {
    async claimAndDeliver(limit, _now, deliver) {
      const claimed = messages.slice(0, limit);
      for (const [id, outcome] of await deliver(claimed)) outcomes.set(id, outcome);
      return claimed.length;
    },
    deletePublishedBefore: () => Promise.resolve(0),
  };
  return { store, outcomes };
}

const publisherFailingFor = (failing: ReadonlySet<string>): MessagePublisher => ({
  publish: (m) =>
    failing.has(m.id) ? Promise.reject(new Error(`broker rejected ${m.id}`)) : Promise.resolve(),
});

describe('relayOutbox', () => {
  it('marks delivered messages as published', async () => {
    const { store, outcomes } = storeWith([message('a'), message('b')]);
    const report = await relayOutbox(
      { store, publisher: publisherFailingFor(new Set()), clock: { now: () => NOW } },
      POLICY,
    );
    expect(report).toEqual({ claimed: 2, published: 2, retried: [], deadLettered: [] });
    expect([...outcomes.values()]).toEqual([{ kind: 'published' }, { kind: 'published' }]);
  });

  it('schedules a failed message for a later retry, independently of the others', async () => {
    const { store, outcomes } = storeWith([message('ok'), message('flaky', 1)]);
    const report = await relayOutbox(
      {
        store,
        publisher: publisherFailingFor(new Set(['flaky'])),
        clock: { now: () => NOW },
        random: () => 0.5,
      },
      POLICY,
    );
    // Second failure: 2 s exponential delay, half fixed + half jittered (0.5) = 1.5 s.
    const retryAt = unwrap(Instant.fromEpochMs(NOW + 1_500));
    expect(outcomes.get('flaky')).toEqual({
      kind: 'retry',
      error: 'broker rejected flaky',
      retryAt,
    });
    expect(outcomes.get('ok')).toEqual({ kind: 'published' });
    expect(report.retried).toEqual([{ id: 'flaky', error: 'broker rejected flaky', retryAt }]);
  });

  it('dead-letters a message on its last allowed attempt', async () => {
    const { store, outcomes } = storeWith([message('poison', POLICY.maxAttempts - 1)]);
    const report = await relayOutbox(
      { store, publisher: publisherFailingFor(new Set(['poison'])), clock: { now: () => NOW } },
      POLICY,
    );
    expect(outcomes.get('poison')).toEqual({
      kind: 'dead-letter',
      error: 'broker rejected poison',
    });
    expect(report.deadLettered).toEqual([{ id: 'poison', error: 'broker rejected poison' }]);
  });

  it('records non-Error rejections readably', async () => {
    const { store, outcomes } = storeWith([message('odd')]);
    await relayOutbox(
      {
        store,
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the point of the test
        publisher: { publish: () => Promise.reject('plain string') },
        clock: { now: () => NOW },
      },
      POLICY,
    );
    expect(outcomes.get('odd')).toMatchObject({ kind: 'retry', error: 'plain string' });
  });
});

describe('retryDelayMs', () => {
  test.prop([
    fc.integer({ min: 1, max: 100 }),
    fc.double({ min: 0, max: 1, maxExcluded: true, noNaN: true }),
  ])('stays within [half the exponential delay, the cap]', (failedAttempts, random) => {
    const delay = retryDelayMs(failedAttempts, POLICY, () => random);
    const exponential = Math.min(
      POLICY.maxBackoffMs,
      POLICY.baseBackoffMs * 2 ** (failedAttempts - 1),
    );
    expect(delay).toBeGreaterThanOrEqual(Math.floor(exponential / 2));
    expect(delay).toBeLessThanOrEqual(POLICY.maxBackoffMs);
  });

  it('grows exponentially until the cap', () => {
    const fixed = () => 1 - Number.EPSILON;
    expect([1, 2, 3, 4, 7, 8, 30].map((n) => retryDelayMs(n, POLICY, fixed))).toEqual([
      1_000, 2_000, 4_000, 8_000, 60_000, 60_000, 60_000,
    ]);
  });
});
