import { describe, expect, it } from 'vitest';
import { Instant } from '../shared/instant.js';
import { unwrap } from '../shared/result.js';
import { parseCompetitorId } from './competitor-id.js';
import { parseCompetitorName } from './competitor-name.js';
import { registerCompetitor } from './competitor.js';

describe('registerCompetitor', () => {
  it('creates a competitor bound to one sport', () => {
    const id = unwrap(parseCompetitorId('0198f7b2-6c1a-7d3e-9a4b-1c2d3e4f5a6b'));
    const now = unwrap(Instant.fromIso('2025-07-01T10:00:00Z'));
    const competitor = registerCompetitor({
      id,
      sport: 'football',
      name: unwrap(parseCompetitorName('Salzburg')),
      now,
    });
    expect(competitor).toEqual({ id, sport: 'football', name: 'Salzburg', createdAt: now });
  });
});
