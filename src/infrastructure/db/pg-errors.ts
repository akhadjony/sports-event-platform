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

/**
 * SQLSTATE classes/codes that mean "the database cannot serve this right now", as opposed to a bug
 * or a bad request: connection failures, shutdown, resource exhaustion, statement timeouts and
 * serialisation conflicts. The HTTP layer answers these with 503 + Retry-After.
 */
const TRANSIENT_SQLSTATES = new Set([
  '40001', // serialization_failure
  '40P01', // deadlock_detected
  '53300', // too_many_connections
  '55P03', // lock_not_available
  '57014', // query_canceled (statement_timeout)
  '57P01', // admin_shutdown
  '57P02', // crash_shutdown
  '57P03', // cannot_connect_now
]);
const TRANSIENT_NODE_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'ENOTFOUND',
]);
const TRANSIENT_MESSAGES = [
  'timeout exceeded when trying to connect',
  'Connection terminated',
  'Client has encountered a connection error',
];

export function isTransientDatabaseError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  if (typeof code === 'string') {
    if (code.startsWith('08') || TRANSIENT_SQLSTATES.has(code) || TRANSIENT_NODE_CODES.has(code)) {
      return true;
    }
  }
  if (typeof message === 'string' && TRANSIENT_MESSAGES.some((text) => message.includes(text))) {
    return true;
  }
  // AggregateError from multi-address connects, or errors wrapped with a cause.
  if (error instanceof AggregateError) return error.errors.some(isTransientDatabaseError);
  return (
    error instanceof Error && error.cause !== undefined && isTransientDatabaseError(error.cause)
  );
}
