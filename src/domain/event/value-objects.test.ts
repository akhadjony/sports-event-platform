import { describe, expect, it } from 'vitest';
import { unwrap, unwrapErr } from '../shared/result.js';
import { parseEventId } from './event-id.js';
import { MAX_EXTERNAL_REFS, parseExternalRefs } from './external-ref.js';
import { METADATA_MAX_BYTES, METADATA_MAX_DEPTH, parseMetadata } from './metadata.js';
import { parseReason, REASON_MAX_LENGTH } from './reason.js';
import { parseScore } from './score.js';
import { INITIAL_VERSION, nextVersion, parseVersion } from './version.js';

describe('EventId', () => {
  it('is a UUID', () => {
    expect(parseEventId('0198F7B2-6C1A-7D3E-9A4B-1C2D3E4F5A6B')).toEqual({
      ok: true,
      value: '0198f7b2-6c1a-7d3e-9a4b-1c2d3e4f5a6b',
    });
    expect(parseEventId('42').ok).toBe(false);
  });
});

describe('Score', () => {
  it.each([0, 1, 999])('accepts %d', (value) => {
    expect(parseScore(value)).toEqual({ ok: true, value });
  });

  it.each([-1, 1000, 1.5, Number.NaN])('rejects %d', (value) => {
    expect(parseScore(value).ok).toBe(false);
  });
});

describe('Reason', () => {
  it('trims surrounding whitespace', () => {
    expect(unwrap(parseReason('  Heavy snow  '))).toBe('Heavy snow');
  });

  it.each(['', '   '])('rejects blank input %j', (raw) => {
    expect(parseReason(raw).ok).toBe(false);
  });

  it('rejects overly long text', () => {
    expect(parseReason('x'.repeat(REASON_MAX_LENGTH)).ok).toBe(true);
    expect(parseReason('x'.repeat(REASON_MAX_LENGTH + 1)).ok).toBe(false);
  });

  it('rejects NUL, which PostgreSQL text columns cannot store', () => {
    expect(parseReason('Rain\u0000').ok).toBe(false);
  });

  it('allows line breaks', () => {
    expect(parseReason('Line one\nLine two').ok).toBe(true);
  });
});

describe('Version', () => {
  it('starts at 1 and increments by one', () => {
    expect(INITIAL_VERSION).toBe(1);
    expect(nextVersion(INITIAL_VERSION)).toBe(2);
  });

  it.each([0, -1, 1.5])('rejects %d', (value) => {
    expect(parseVersion(value).ok).toBe(false);
  });
});

describe('ExternalRefs', () => {
  it('accepts valid references and orders them canonically by provider', () => {
    const refs = unwrap(
      parseExternalRefs([
        { provider: 'feed-b', externalId: 'B-1' },
        { provider: 'feed_a', externalId: 'A-1' },
      ]),
    );
    expect(refs.map((ref) => ref.provider)).toEqual(['feed-b', 'feed_a'].sort());
  });

  it('reports invalid entries with their index', () => {
    const issues = unwrapErr(
      parseExternalRefs([
        { provider: 'ok-feed', externalId: '1' },
        { provider: 'Bad Feed', externalId: '' },
      ]),
    );
    expect(issues).toEqual([
      { path: '[1].provider', message: expect.any(String) as string },
      { path: '[1].externalId', message: expect.any(String) as string },
    ]);
  });

  it('rejects two references from the same provider', () => {
    const issues = unwrapErr(
      parseExternalRefs([
        { provider: 'feed', externalId: '1' },
        { provider: 'feed', externalId: '2' },
      ]),
    );
    expect(issues).toEqual([
      { path: '[1].provider', message: expect.stringMatching(/duplicate/i) as string },
    ]);
  });

  it(`rejects more than ${MAX_EXTERNAL_REFS} references`, () => {
    const many = Array.from({ length: MAX_EXTERNAL_REFS + 1 }, (_, i) => ({
      provider: `feed-${i}`,
      externalId: String(i),
    }));
    expect(unwrapErr(parseExternalRefs(many))).toEqual([
      { path: '', message: expect.stringMatching(/at most/) as string },
    ]);
  });
});

describe('Metadata', () => {
  it('accepts a JSON object', () => {
    const metadata = { round: 1, broadcast: { channel: 'ORF 1', languages: ['de', 'en'] } };
    expect(parseMetadata(metadata)).toEqual({ ok: true, value: metadata });
  });

  it.each([null, [], 'text', 42])('rejects a non-object top level %j', (raw) => {
    expect(parseMetadata(raw).ok).toBe(false);
  });

  it(`rejects documents larger than ${METADATA_MAX_BYTES} bytes`, () => {
    expect(parseMetadata({ blob: 'x'.repeat(METADATA_MAX_BYTES) }).ok).toBe(false);
  });

  it(`rejects nesting deeper than ${METADATA_MAX_DEPTH} levels`, () => {
    let deep: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < METADATA_MAX_DEPTH; i++) deep = { nested: deep };
    expect(parseMetadata(deep).ok).toBe(false);
  });

  it('rejects values that are not JSON', () => {
    expect(parseMetadata({ when: new Date() }).ok).toBe(false);
    expect(parseMetadata({ ratio: Number.POSITIVE_INFINITY }).ok).toBe(false);
    expect(parseMetadata({ missing: undefined }).ok).toBe(false);
  });

  it('rejects NUL characters, which PostgreSQL jsonb cannot store', () => {
    expect(parseMetadata({ note: 'a\u0000b' }).ok).toBe(false);
    expect(parseMetadata({ ['k\u0000']: 1 }).ok).toBe(false);
  });
});
