import type { Brand } from '../shared/brand.js';
import { err, ok, type Result } from '../shared/result.js';

/** Free-text explanation for postponing, cancelling or abandoning an event. */
export type Reason = Brand<string, 'Reason'>;

export const REASON_MAX_LENGTH = 500;

/** Control characters other than line breaks and tabs. NUL in particular cannot be stored in PostgreSQL text. */
const FORBIDDEN_CHARACTER = /[\p{Cc}--[\n\r\t]]/v;

export function parseReason(raw: string): Result<Reason, string> {
  const reason = raw.trim();
  if (reason.length === 0) return err('must not be empty');
  // Code points on purpose: this must agree with PostgreSQL's char_length.
  // eslint-disable-next-line @typescript-eslint/no-misused-spread
  if ([...reason].length > REASON_MAX_LENGTH) {
    return err(`must be at most ${REASON_MAX_LENGTH} characters`);
  }
  if (FORBIDDEN_CHARACTER.test(reason)) return err('must not contain control characters');
  return ok(reason as Reason);
}
