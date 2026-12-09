import { Instant } from '../shared/instant.js';
import { err, ok, type Result } from '../shared/result.js';

const EARLIEST = Date.UTC(2000, 0, 1);
const LATEST_EXCLUSIVE = Date.UTC(2100, 0, 1);

/**
 * Plausibility bounds for a scheduled start. Past dates are allowed (historical backfills happen);
 * the bounds only catch garbage such as epoch zero or a mistyped year.
 */
export function checkStartsAt(startsAt: Instant): Result<Instant, string> {
  return startsAt >= EARLIEST && startsAt < LATEST_EXCLUSIVE
    ? ok(startsAt)
    : err(`must be between 2000-01-01 and 2099-12-31 (got ${Instant.toIso(startsAt)})`);
}
