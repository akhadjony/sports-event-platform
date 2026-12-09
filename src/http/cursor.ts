import { createHash } from 'node:crypto';
import type { z } from 'zod';
import { err, ok, type Result } from '../domain/shared/result.js';

/**
 * Opaque pagination cursors: base64url JSON holding the keyset position and a hash of the filters
 * the position belongs to. Reusing a cursor with other filters or another sort order would silently
 * skip or repeat rows, so it is rejected instead. Cursors are not signed: tampering only moves the
 * caller within results it may read anyway, and the position is re-validated on decode.
 */
const CURSOR_VERSION = 1;

const filterHash = (filters: Readonly<Record<string, string | undefined>>): string => {
  const canonical = Object.keys(filters)
    .sort()
    .map((key) => [key, filters[key] ?? null]);
  return createHash('sha256').update(JSON.stringify(canonical)).digest('base64url').slice(0, 16);
};

export function encodeCursor(
  position: Readonly<Record<string, string>>,
  filters: Readonly<Record<string, string | undefined>>,
): string {
  const payload = { v: CURSOR_VERSION, p: position, f: filterHash(filters) };
  return Buffer.from(JSON.stringify(payload)).toString('base64url');
}

export function decodeCursor<P>(
  raw: string,
  filters: Readonly<Record<string, string | undefined>>,
  positionSchema: z.ZodType<P>,
): Result<P, 'INVALID_CURSOR'> {
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    return err('INVALID_CURSOR');
  }
  if (typeof payload !== 'object' || payload === null) return err('INVALID_CURSOR');
  const { v, p, f } = payload as Record<string, unknown>;
  if (v !== CURSOR_VERSION || f !== filterHash(filters)) return err('INVALID_CURSOR');
  const position = positionSchema.safeParse(p);
  return position.success ? ok(position.data) : err('INVALID_CURSOR');
}
