import { err, ok, type Result } from '../../domain/shared/result.js';
import type { FieldError, ValidationIssue } from '../../domain/shared/validation.js';

/** Parses a value only if present; absence is not an error. */
export function optional<I, T>(
  value: I | undefined,
  parse: (value: I) => Result<T, FieldError>,
): Result<T | undefined, FieldError> {
  return value === undefined ? ok(undefined) : parse(value);
}

/** Parses every element, reporting failures as `[index]` paths. */
export function parseEach<I, T>(
  values: readonly I[],
  parse: (value: I) => Result<T, string>,
): Result<readonly T[], ValidationIssue[]> {
  const parsed: T[] = [];
  const issues: ValidationIssue[] = [];
  values.forEach((value, index) => {
    const result = parse(value);
    if (result.ok) parsed.push(result.value);
    else issues.push({ path: `[${index}]`, message: result.error });
  });
  return issues.length > 0 ? err(issues) : ok(parsed);
}

export const MAX_PAGE_SIZE = 100;
export const DEFAULT_PAGE_SIZE = 20;

export function parseLimit(value: number): Result<number, string> {
  return Number.isInteger(value) && value >= 1 && value <= MAX_PAGE_SIZE
    ? ok(value)
    : err(`must be an integer between 1 and ${MAX_PAGE_SIZE}`);
}

export type WithoutUndefined<T> = { [K in keyof T]?: Exclude<T[K], undefined> };

/** Drops keys whose value is undefined, so results fit `exactOptionalPropertyTypes` targets. */
export function withoutUndefined<T extends object>(value: T): WithoutUndefined<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  ) as WithoutUndefined<T>;
}
