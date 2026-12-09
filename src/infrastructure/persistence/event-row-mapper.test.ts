import { describe, expect, it } from 'vitest';
import { anEventIn } from '../../../test/support/domain-builders.js';
import { EVENT_STATUSES } from '../../domain/event/lifecycle.js';
import { SPORT_KEYS } from '../../domain/sport/sport-registry.js';
import { eventToRow, PersistenceIntegrityError, rowToEvent } from './event-row-mapper.js';

describe('event row mapper', () => {
  const cases = SPORT_KEYS.flatMap((sport) => EVENT_STATUSES.map((status) => ({ sport, status })));

  it.each(cases)('round-trips a $status $sport event', ({ sport, status }) => {
    const event = anEventIn(status, { sport });
    const row = eventToRow(event);
    const refs = event.externalRefs.map((ref) => ({
      provider: ref.provider,
      external_id: ref.externalId,
    }));
    expect(rowToEvent(row, refs)).toEqual(event);
  });

  it('writes NULL into every column that does not belong to the state', () => {
    const row = eventToRow(anEventIn('scheduled'));
    expect(row).toMatchObject({
      started_at: null,
      finished_at: null,
      postponed_at: null,
      cancelled_at: null,
      abandoned_at: null,
      home_score: null,
      away_score: null,
      status_reason: null,
    });
  });

  it.each([
    ['an unknown status', { status: 'paused' }, /status/],
    ['a finished row without a score', { status: 'finished', home_score: null }, /home_score/],
    ['an unknown sport', { sport_key: 'curling' }, /sport_key/],
    ['a malformed id', { id: 'not-a-uuid' }, /id/],
  ])('refuses to load %s', (_description, corruption, message) => {
    const finished = eventToRow(anEventIn('finished'));
    const corrupted = { ...finished, ...corruption };
    expect(() => rowToEvent(corrupted, [])).toThrow(PersistenceIntegrityError);
    expect(() => rowToEvent(corrupted, [])).toThrow(message);
  });
});
