import { fc, test } from '@fast-check/vitest';
import { describe, expect, it } from 'vitest';
import { unwrap } from '../shared/result.js';
import { COMPETITOR_NAME_MAX_LENGTH, parseCompetitorName } from './competitor-name.js';

describe('CompetitorName', () => {
  it('trims and collapses inner whitespace', () => {
    expect(unwrap(parseCompetitorName('  Red   Bull\tSalzburg '))).toBe('Red Bull Salzburg');
  });

  it('normalises to Unicode NFC so visually equal names are equal', () => {
    const decomposed = 'Sturm Gräz';
    const composed = 'Sturm Gräz';
    expect(unwrap(parseCompetitorName(decomposed))).toBe(composed);
  });

  it.each(['', '   ', '\t\n'])('rejects blank input %j', (raw) => {
    expect(parseCompetitorName(raw).ok).toBe(false);
  });

  it('rejects control characters', () => {
    expect(parseCompetitorName('KAC\u0000').ok).toBe(false);
  });

  it('measures length in characters, not UTF-16 code units', () => {
    const emoji = '\u{1F3D2}'.repeat(COMPETITOR_NAME_MAX_LENGTH);
    expect(parseCompetitorName(emoji).ok).toBe(true);
    expect(parseCompetitorName(`${emoji}x`).ok).toBe(false);
  });

  test.prop([fc.string({ maxLength: 150 })])('is idempotent', (raw) => {
    const once = parseCompetitorName(raw);
    if (once.ok) {
      expect(parseCompetitorName(once.value)).toEqual(once);
    }
  });
});
