import type { Brand } from './brand.js';
import { err, ok, type Result } from './result.js';

/**
 * A point on the UTC timeline with millisecond precision.
 *
 * Represented as a branded epoch-millisecond number rather than a `Date`:
 * - immutable (a `Date` can be mutated through `setHours` and friends),
 * - totally ordered with `<` / `===`,
 * - free of time-zone ambiguity: conversion to and from text or `Date` happens only at the edges.
 */
export type Instant = Brand<number, 'Instant'>;

export const MIN_EPOCH_MS = Date.UTC(1900, 0, 1);
export const MAX_EPOCH_MS = Date.UTC(9999, 11, 31, 23, 59, 59, 999);

/** RFC 3339 `date-time`: the offset (`Z` or `±HH:MM`) is mandatory. */
const RFC3339 =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(?:Z|([+-])(\d{2}):(\d{2}))$/;
const NAIVE_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;

const MS_PER_MINUTE = 60_000;

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function fromEpochMs(epochMs: number): Result<Instant, string> {
  if (!Number.isSafeInteger(epochMs)) {
    return err('must be an integer number of milliseconds');
  }
  if (epochMs < MIN_EPOCH_MS || epochMs > MAX_EPOCH_MS) {
    return err('is outside the supported range (1900-01-01 to 9999-12-31)');
  }
  return ok(epochMs as Instant);
}

function fromDate(date: Date): Result<Instant, string> {
  return fromEpochMs(date.getTime());
}

/**
 * Parses an RFC 3339 timestamp. The platform-native `Date.parse` is deliberately not trusted on its
 * own: it silently rolls 2025-02-30 over to 2025-03-02 and accepts 24:00. Every calendar field is
 * range-checked first.
 */
function fromIso(raw: string): Result<Instant, string> {
  const match = RFC3339.exec(raw);
  if (match === null) {
    return NAIVE_DATE_TIME.test(raw)
      ? err('must include a UTC offset, e.g. "Z" or "+02:00"; local times are ambiguous')
      : err('must be an RFC 3339 date-time, e.g. "2025-07-18T18:30:00+02:00"');
  }
  const [, y, mo, d, h, mi, s, fraction, sign, offH, offM] = match;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  const hour = Number(h);
  const minute = Number(mi);
  const second = Number(s);
  const millisecond = fraction === undefined ? 0 : Number(fraction.padEnd(3, '0').slice(0, 3));
  const offsetMinutes =
    sign === undefined ? 0 : (sign === '-' ? -1 : 1) * (Number(offH) * 60 + Number(offM));

  const calendarIsValid =
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth(year, month) &&
    hour <= 23 &&
    minute <= 59 &&
    second <= 59 &&
    Number(offH ?? 0) <= 23 &&
    Number(offM ?? 0) <= 59;
  if (!calendarIsValid) {
    return err('is not a valid calendar date-time');
  }

  const epochMs =
    Date.UTC(year, month - 1, day, hour, minute, second, millisecond) -
    offsetMinutes * MS_PER_MINUTE;
  return fromEpochMs(epochMs);
}

export const Instant = {
  fromEpochMs,
  fromDate,
  fromIso,
  toIso: (instant: Instant): string => new Date(instant).toISOString(),
  toDate: (instant: Instant): Date => new Date(instant),
  isBefore: (a: Instant, b: Instant): boolean => a < b,
  max: (a: Instant, b: Instant): Instant => (a >= b ? a : b),
} as const;
