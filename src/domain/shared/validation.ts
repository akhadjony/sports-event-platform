import { collect, err, ok, type Result } from './result.js';

export interface ValidationIssue {
  /** Dotted path to the offending input field, e.g. `externalRefs[0].provider`. */
  readonly path: string;
  readonly message: string;
}

export interface ValidationFailed {
  readonly code: 'VALIDATION_FAILED';
  readonly issues: readonly ValidationIssue[];
}

/** A scalar parser fails with a message; a composite parser fails with issues relative to itself. */
export type FieldError = string | readonly ValidationIssue[];

export const validationFailed = (issues: readonly ValidationIssue[]): ValidationFailed => ({
  code: 'VALIDATION_FAILED',
  issues,
});

function joinPath(field: string, nested: string): string {
  if (nested === '') return field;
  return nested.startsWith('[') ? `${field}${nested}` : `${field}.${nested}`;
}

type Parsed<R> = { -readonly [K in keyof R]: R[K] extends Result<infer T, unknown> ? T : never };

/**
 * Runs independent field parsers and reports all failures at once, each tagged with its input path,
 * so an API client can fix every problem in one round trip.
 */
export function validate<const R extends Readonly<Record<string, Result<unknown, FieldError>>>>(
  fields: R,
): Result<Parsed<R>, ValidationFailed> {
  const combined = collect(fields);
  if (combined.ok) {
    return ok(combined.value as Parsed<R>);
  }
  const issues = combined.error.flatMap(({ key, error }): ValidationIssue[] =>
    typeof error === 'string'
      ? [{ path: key, message: error }]
      : error.map((issue) => ({ path: joinPath(key, issue.path), message: issue.message })),
  );
  return err(validationFailed(issues));
}
