import { err, ok, type Result } from './result.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Accepts a canonical (hyphenated, 36-char) UUID of any version and returns it in lower case. */
export function parseUuid(raw: string): Result<string, string> {
  return UUID.test(raw) ? ok(raw.toLowerCase()) : err('must be a UUID');
}
