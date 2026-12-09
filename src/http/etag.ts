/**
 * ETags are the aggregate version in quotes ("3"): strong, cheap (no body hashing) and exactly the
 * token optimistic concurrency needs. If-Match uses strong comparison, If-None-Match weak (RFC 9110).
 */
export const etagFor = (version: number): string => `"${version}"`;

export type IfMatch =
  | { readonly kind: 'missing' }
  | { readonly kind: 'version'; readonly version: number }
  | { readonly kind: 'invalid' };

const STRONG_VERSION_TAG = /^"([1-9]\d{0,9})"$/;

export function parseIfMatch(header: string | undefined): IfMatch {
  if (header === undefined || header.trim() === '') return { kind: 'missing' };
  const match = STRONG_VERSION_TAG.exec(header.trim());
  return match?.[1] === undefined
    ? { kind: 'invalid' }
    : { kind: 'version', version: Number(match[1]) };
}

/** True when the client's cached representation is still current (answer 304). */
export function matchesIfNoneMatch(header: string | undefined, etag: string): boolean {
  if (header === undefined) return false;
  if (header.trim() === '*') return true;
  const opaque = (tag: string) => tag.trim().replace(/^W\//, '');
  return header.split(',').some((tag) => opaque(tag) === opaque(etag));
}
