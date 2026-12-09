/**
 * Translating PostgreSQL errors happens here, at the edge of the persistence adapter, by
 * constraint name. Driver error objects never travel further up the stack.
 */
const UNIQUE_VIOLATION = '23505';

interface PgDatabaseError {
  readonly code: string;
  readonly constraint?: string;
}

const isPgDatabaseError = (error: unknown): error is PgDatabaseError =>
  typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string';

/** The name of the unique constraint `error` violated, or undefined for any other error. */
export function violatedUniqueConstraint(error: unknown): string | undefined {
  return isPgDatabaseError(error) && error.code === UNIQUE_VIOLATION ? error.constraint : undefined;
}
