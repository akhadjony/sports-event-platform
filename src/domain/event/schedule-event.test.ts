import { describe, expect, it } from 'vitest';
import { aCompetitor, anEventId, at, KICK_OFF, T0 } from '../../../test/support/domain-builders.js';
import { unwrap, unwrapErr } from '../shared/result.js';
import { parseExternalRefs } from './external-ref.js';
import { scheduleEvent, type ScheduleEventInput } from './schedule-event.js';

const input = (overrides: Partial<ScheduleEventInput> = {}): ScheduleEventInput => ({
  id: anEventId(),
  sport: 'football',
  home: aCompetitor('football', 'Salzburg'),
  away: aCompetitor('football', 'Sturm'),
  startsAt: KICK_OFF,
  externalRefs: [],
  metadata: {},
  now: T0,
  ...overrides,
});

describe('scheduleEvent', () => {
  it('creates a scheduled event at version 1 and announces it', () => {
    const request = input({
      externalRefs: unwrap(parseExternalRefs([{ provider: 'demo-feed', externalId: 'm-1' }])),
      metadata: { round: 1 },
    });
    const { event, domainEvent } = unwrap(scheduleEvent(request));

    expect(event).toEqual({
      id: request.id,
      sport: 'football',
      status: 'scheduled',
      homeCompetitorId: request.home.id,
      awayCompetitorId: request.away.id,
      startsAt: KICK_OFF,
      externalRefs: [{ provider: 'demo-feed', externalId: 'm-1' }],
      metadata: { round: 1 },
      version: 1,
      createdAt: T0,
      updatedAt: T0,
    });
    expect(domainEvent).toEqual({
      type: 'sport_event.created',
      eventId: request.id,
      aggregateVersion: 1,
      occurredAt: T0,
      payload: {
        sport: 'football',
        homeCompetitorId: request.home.id,
        awayCompetitorId: request.away.id,
        startsAt: KICK_OFF,
      },
    });
  });

  it('rejects a competitor playing against itself', () => {
    const salzburg = aCompetitor('football', 'Salzburg');
    expect(unwrapErr(scheduleEvent(input({ home: salzburg, away: salzburg })))).toEqual({
      code: 'SAME_COMPETITOR',
    });
  });

  it('rejects a competitor from a different sport', () => {
    const kac = aCompetitor('ice_hockey', 'KAC');
    expect(unwrapErr(scheduleEvent(input({ away: kac })))).toEqual({
      code: 'COMPETITOR_SPORT_MISMATCH',
      competitorId: kac.id,
      expectedSport: 'football',
      actualSport: 'ice_hockey',
    });
  });

  it('allows events in the past, e.g. for historical backfills', () => {
    expect(scheduleEvent(input({ startsAt: at('2001-05-01T12:00:00Z') })).ok).toBe(true);
  });

  it.each(['1999-12-31T23:59:59Z', '2100-01-01T00:00:00Z'])(
    'rejects an implausible start time %s',
    (iso) => {
      expect(unwrapErr(scheduleEvent(input({ startsAt: at(iso) })))).toEqual({
        code: 'VALIDATION_FAILED',
        issues: [{ path: 'startsAt', message: expect.any(String) as string }],
      });
    },
  );
});
