import type { Result } from '../../domain/shared/result.js';
import type { FieldError } from '../../domain/shared/validation.js';

/**
 * A stored row violates a domain invariant. With the schema's constraints this should be impossible;
 * it signals a bug or a manual data change, so it is thrown (-> 500 + alert), never silently skipped.
 */
export class PersistenceIntegrityError extends Error {
  override readonly name = 'PersistenceIntegrityError';
}

export interface RowReader {
  /** Returns the parsed value or throws with the table, row id and column in the message. */
  parse<T>(column: string, result: Result<T, FieldError>): T;
  required<T>(column: string, value: T | null): T;
}

export function rowReader(table: string, rowId: string): RowReader {
  const fail = (column: string, problem: string): never => {
    throw new PersistenceIntegrityError(`${table} row ${rowId}: column ${column} ${problem}`);
  };
  return {
    parse<T>(column: string, result: Result<T, FieldError>): T {
      return result.ok
        ? result.value
        : fail(column, `is invalid (${JSON.stringify(result.error)})`);
    },
    required<T>(column: string, value: T | null): T {
      return value === null ? fail(column, 'is unexpectedly NULL') : value;
    },
  };
}
