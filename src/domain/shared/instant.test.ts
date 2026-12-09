import { fc, test } from '@fast-check/vitest';
import { describe, expect, it } from 'vitest';
import { Instant, MAX_EPOCH_MS, MIN_EPOCH_MS } from './instant.js';
import { unwrap, unwrapErr } from './result.js';

describe('Instant', () => {
  describe('fromIso', () => {
    it('parses an RFC 3339 timestamp with an offset and normalises it to UTC', () => {
      const instant = unwrap(Instant.fromIso('2025-07-18T18:30:00+02:00'));
      expect(Instant.toIso(instant)).toBe('2025-07-18T16:30:00.000Z');
    });

    it('accepts Z and fractional seconds, truncating to millisecond precision', () => {
      const instant = unwrap(Instant.fromIso('2025-10-23T09:45:00.123456Z'));
      expect(Instant.toIso(instant)).toBe('2025-10-23T09:45:00.123Z');
    });

    it('rejects a naive local time because it is ambiguous', () => {
      expect(unwrapErr(Instant.fromIso('2025-07-18T18:30:00'))).toMatch(/offset/i);
    });

    it.each([
      ['2025-02-30T00:00:00Z', 'day 30 does not exist in February'],
      ['2025-02-29T00:00:00Z', '2025 is not a leap year'],
      ['2025-13-01T00:00:00Z', 'month 13'],
      ['2025-07-18T24:00:00Z', 'hour 24'],
      ['2025-07-18T18:60:00Z', 'minute 60'],
      ['2025-07-18T18:30:60Z', 'second 60'],
      ['2025-07-18T18:30:00+24:00', 'offset hour 24'],
      ['2025-07-18 18:30:00Z', 'space instead of T'],
      ['not a date', 'garbage'],
      ['', 'empty string'],
    ])('rejects %s (%s)', (raw) => {
      expect(Instant.fromIso(raw).ok).toBe(false);
    });

    it('accepts 29 February in a leap year', () => {
      expect(Instant.fromIso('2024-02-29T23:00:00-01:00').ok).toBe(true);
    });
  });

  describe('fromEpochMs', () => {
    it.each([Number.NaN, Number.POSITIVE_INFINITY, 1.5, MIN_EPOCH_MS - 1, MAX_EPOCH_MS + 1])(
      'rejects %s',
      (value) => {
        expect(Instant.fromEpochMs(value).ok).toBe(false);
      },
    );
  });

  describe('fromDate', () => {
    it('rejects an invalid Date', () => {
      expect(Instant.fromDate(new Date(Number.NaN)).ok).toBe(false);
    });

    it('round-trips through Date', () => {
      const date = new Date('2025-07-18T16:30:00.000Z');
      expect(Instant.toDate(unwrap(Instant.fromDate(date)))).toEqual(date);
    });
  });

  it('orders instants chronologically', () => {
    const earlier = unwrap(Instant.fromIso('2025-07-18T16:30:00Z'));
    const later = unwrap(Instant.fromIso('2025-07-18T18:30:00Z'));
    expect(Instant.isBefore(earlier, later)).toBe(true);
    expect(Instant.isBefore(later, earlier)).toBe(false);
    expect(Instant.max(earlier, later)).toBe(later);
  });

  test.prop([fc.integer({ min: MIN_EPOCH_MS, max: MAX_EPOCH_MS })])(
    'toIso and fromIso are inverse for every representable instant',
    (epochMs) => {
      const instant = unwrap(Instant.fromEpochMs(epochMs));
      expect(unwrap(Instant.fromIso(Instant.toIso(instant)))).toBe(instant);
    },
  );
});
