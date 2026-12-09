import type { JsonObject, JsonValue } from '../shared/json.js';
import { err, ok, type Result } from '../shared/result.js';
import type { ValidationIssue } from '../shared/validation.js';

/**
 * Open-ended, non-queryable extension data (broadcast info, round labels, feed hints).
 *
 * The rule that keeps this from turning into a junk drawer: anything the platform ever needs to
 * filter, sort or enforce invariants on gets promoted to a real, typed, constrained column.
 */
export type Metadata = JsonObject;

export const METADATA_MAX_BYTES = 8 * 1024;
export const METADATA_MAX_DEPTH = 5;

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const childPath = (parent: string, key: string): string =>
  parent === '' ? key : `${parent}.${key}`;

function inspect(value: unknown, path: string, depth: number, issues: ValidationIssue[]): void {
  switch (typeof value) {
    case 'boolean':
      return;
    case 'number':
      if (!Number.isFinite(value)) issues.push({ path, message: 'must be a finite number' });
      return;
    case 'string':
      if (value.includes('\u0000'))
        issues.push({ path, message: 'must not contain NUL characters' });
      return;
    case 'object': {
      if (value === null) return;
      if (depth > METADATA_MAX_DEPTH) {
        issues.push({ path, message: `must not nest deeper than ${METADATA_MAX_DEPTH} levels` });
        return;
      }
      if (Array.isArray(value)) {
        value.forEach((item, index) => {
          inspect(item, `${path}[${index}]`, depth + 1, issues);
        });
        return;
      }
      if (!isPlainObject(value)) {
        issues.push({ path, message: 'must be plain JSON' });
        return;
      }
      for (const [key, child] of Object.entries(value)) {
        if (key.includes('\u0000')) {
          issues.push({ path, message: 'keys must not contain NUL characters' });
          continue;
        }
        inspect(child, childPath(path, key), depth + 1, issues);
      }
      return;
    }
    case 'undefined':
    case 'bigint':
    case 'symbol':
    case 'function':
      issues.push({ path, message: 'must be plain JSON' });
      return;
  }
}

export function parseMetadata(raw: unknown): Result<Metadata, ValidationIssue[]> {
  if (!isPlainObject(raw)) return err([{ path: '', message: 'must be a JSON object' }]);
  const issues: ValidationIssue[] = [];
  inspect(raw, '', 1, issues);
  if (issues.length > 0) return err(issues);
  const bytes = new TextEncoder().encode(JSON.stringify(raw)).byteLength;
  if (bytes > METADATA_MAX_BYTES) {
    return err([{ path: '', message: `must be at most ${METADATA_MAX_BYTES} bytes as JSON` }]);
  }
  // Every value was checked above, so this object is JSON by construction.
  return ok(raw as Record<string, JsonValue>);
}
