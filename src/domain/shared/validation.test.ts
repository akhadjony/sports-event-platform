import { describe, expect, it } from 'vitest';
import { err, ok } from './result.js';
import { validate } from './validation.js';

describe('validate', () => {
  it('returns the parsed values when every field is valid', () => {
    expect(validate({ name: ok('Salzburg'), score: ok(2) })).toEqual(
      ok({ name: 'Salzburg', score: 2 }),
    );
  });

  it('reports every invalid field with its path', () => {
    const result = validate({
      name: err('must not be empty'),
      score: ok(1),
      startsAt: err('must include a UTC offset'),
    });
    expect(result).toEqual(
      err({
        code: 'VALIDATION_FAILED',
        issues: [
          { path: 'name', message: 'must not be empty' },
          { path: 'startsAt', message: 'must include a UTC offset' },
        ],
      }),
    );
  });

  it('prefixes nested issue paths with the field name', () => {
    const result = validate({
      externalRefs: err([
        { path: '[1].provider', message: 'is invalid' },
        { path: '', message: 'has duplicates' },
      ]),
      metadata: err([{ path: 'round', message: 'is not JSON' }]),
    });
    expect(result).toEqual(
      err({
        code: 'VALIDATION_FAILED',
        issues: [
          { path: 'externalRefs[1].provider', message: 'is invalid' },
          { path: 'externalRefs', message: 'has duplicates' },
          { path: 'metadata.round', message: 'is not JSON' },
        ],
      }),
    );
  });
});
