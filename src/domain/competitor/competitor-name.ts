import type { Brand } from '../shared/brand.js';
import { err, ok, type Result } from '../shared/result.js';

export type CompetitorName = Brand<string, 'CompetitorName'>;

export const COMPETITOR_NAME_MAX_LENGTH = 100;

const CONTROL_CHARACTER = /\p{Cc}/u;

/**
 * Canonicalises a display name so that duplicates are detectable: Unicode NFC, trimmed, and inner
 * whitespace collapsed. Length is counted in code points to match PostgreSQL's `char_length`.
 */
export function parseCompetitorName(raw: string): Result<CompetitorName, string> {
  const name = raw.normalize('NFC').replace(/\s+/gu, ' ').trim();
  // Code points on purpose (not grapheme clusters): this must agree with PostgreSQL's char_length.
  // eslint-disable-next-line @typescript-eslint/no-misused-spread
  const length = [...name].length;
  if (length === 0) return err('must not be empty');
  if (length > COMPETITOR_NAME_MAX_LENGTH) {
    return err(`must be at most ${COMPETITOR_NAME_MAX_LENGTH} characters`);
  }
  if (CONTROL_CHARACTER.test(name)) return err('must not contain control characters');
  return ok(name as CompetitorName);
}
