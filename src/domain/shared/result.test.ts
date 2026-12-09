import { describe, expect, it } from 'vitest';
import { andThen, collect, err, map, mapErr, ok, type Result } from './result.js';

const parsePositive = (n: number): Result<number, string> =>
  n > 0 ? ok(n) : err(`${n} is not positive`);

describe('Result', () => {
  it('represents success and failure as values', () => {
    expect(ok(1)).toEqual({ ok: true, value: 1 });
    expect(err('boom')).toEqual({ ok: false, error: 'boom' });
  });

  it('map transforms only the success value', () => {
    expect(map(ok(2), (n) => n * 10)).toEqual(ok(20));
    expect(map(err<string>('boom'), (n: number) => n * 10)).toEqual(err('boom'));
  });

  it('mapErr transforms only the error value', () => {
    expect(mapErr(err('boom'), (e) => e.toUpperCase())).toEqual(err('BOOM'));
    expect(mapErr(ok(1), (e: string) => e.toUpperCase())).toEqual(ok(1));
  });

  it('andThen short-circuits on the first failure', () => {
    expect(andThen(ok(3), parsePositive)).toEqual(ok(3));
    expect(andThen(ok(-1), parsePositive)).toEqual(err('-1 is not positive'));
    expect(andThen(err<string>('earlier'), parsePositive)).toEqual(err('earlier'));
  });

  describe('collect', () => {
    it('combines a record of successes into a record of values', () => {
      const result = collect({ a: parsePositive(1), b: ok('text') });
      expect(result).toEqual(ok({ a: 1, b: 'text' }));
    });

    it('reports every failure with its key, not just the first', () => {
      const result = collect({ a: parsePositive(-1), b: ok('fine'), c: parsePositive(0) });
      expect(result).toEqual(
        err([
          { key: 'a', error: '-1 is not positive' },
          { key: 'c', error: '0 is not positive' },
        ]),
      );
    });
  });
});
