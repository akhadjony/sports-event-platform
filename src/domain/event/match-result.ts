import { err, ok, type Result } from '../shared/result.js';
import { sportDefinition, type SportKey } from '../sport/sport-registry.js';
import type { DrawNotAllowed } from './errors.js';
import type { Score } from './score.js';

/**
 * Final score of a head-to-head match. Sport-specific detail (overtime, shootout, penalties, period
 * scores) is out of scope; the extension point is a `ResultDetails<S>` keyed by the sport registry.
 */
export interface MatchResult {
  readonly home: Score;
  readonly away: Score;
}

export const isDraw = (result: MatchResult): boolean => result.home === result.away;

export function checkResult(
  sport: SportKey,
  result: MatchResult,
): Result<MatchResult, DrawNotAllowed> {
  return isDraw(result) && !sportDefinition(sport).allowsDraw
    ? err({ code: 'DRAW_NOT_ALLOWED', sport })
    : ok(result);
}
