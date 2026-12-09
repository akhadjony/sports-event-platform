/**
 * Expected failures (validation, business rules, conflicts) are values, not exceptions.
 * Exceptions are reserved for bugs and infrastructure faults. This keeps every failure a caller
 * must handle visible in function signatures, where the compiler can check it.
 */
export type Result<T, E> = Ok<T> | Err<E>;

export interface Ok<T> {
  readonly ok: true;
  readonly value: T;
}

export interface Err<E> {
  readonly ok: false;
  readonly error: E;
}

export const ok = <T>(value: T): Ok<T> => ({ ok: true, value });

export const err = <E>(error: E): Err<E> => ({ ok: false, error });

export const map = <T, U, E>(result: Result<T, E>, fn: (value: T) => U): Result<U, E> =>
  result.ok ? ok(fn(result.value)) : result;

export const mapErr = <T, E, F>(result: Result<T, E>, fn: (error: E) => F): Result<T, F> =>
  result.ok ? result : err(fn(result.error));

export const andThen = <T, U, E, F>(
  result: Result<T, E>,
  fn: (value: T) => Result<U, F>,
): Result<U, E | F> => (result.ok ? fn(result.value) : result);

type OkValue<R> = R extends Ok<infer T> ? T : never;
type ErrValue<R> = R extends Err<infer E> ? E : never;

export interface KeyedError<K, E> {
  readonly key: K;
  readonly error: E;
}

/**
 * Combines a record of independent results. Unlike `andThen`, it keeps going after a failure so
 * callers can report every invalid field at once.
 */
export function collect<const R extends Readonly<Record<string, Result<unknown, unknown>>>>(
  results: R,
): Result<
  { -readonly [K in keyof R]: OkValue<R[K]> },
  KeyedError<keyof R & string, ErrValue<R[keyof R]>>[]
> {
  const values: Record<string, unknown> = {};
  const errors: KeyedError<keyof R & string, ErrValue<R[keyof R]>>[] = [];
  for (const [key, result] of Object.entries(results)) {
    if (result.ok) {
      values[key] = result.value;
    } else {
      errors.push({ key, error: result.error as ErrValue<R[keyof R]> });
    }
  }
  return errors.length > 0
    ? err(errors)
    : ok(values as { -readonly [K in keyof R]: OkValue<R[K]> });
}

/** For tests and for values that are valid by construction (e.g. literals). Throws otherwise. */
export function unwrap<T, E>(result: Result<T, E>): T {
  if (result.ok) return result.value;
  throw new Error(`Expected ok result, got error: ${JSON.stringify(result.error)}`);
}

/** Test helper: the mirror image of `unwrap`. */
export function unwrapErr<T, E>(result: Result<T, E>): E {
  if (!result.ok) return result.error;
  throw new Error(`Expected error result, got ok: ${JSON.stringify(result.value)}`);
}
