import { describe, expect, it } from 'vitest';
import { parseUuid } from './uuid.js';

describe('parseUuid', () => {
  it('accepts a canonical UUID and normalises it to lower case', () => {
    expect(parseUuid('0198F7B2-6C1A-7D3E-9A4B-1C2D3E4F5A6B')).toEqual({
      ok: true,
      value: '0198f7b2-6c1a-7d3e-9a4b-1c2d3e4f5a6b',
    });
  });

  it.each([
    '',
    'not-a-uuid',
    '0198f7b2-6c1a-7d3e-9a4b-1c2d3e4f5a6',
    '0198f7b26c1a7d3e9a4b1c2d3e4f5a6b',
    '{0198f7b2-6c1a-7d3e-9a4b-1c2d3e4f5a6b}',
    '0198f7b2-6c1a-7d3e-9a4b-1c2d3e4f5a6g',
  ])('rejects "%s"', (raw) => {
    expect(parseUuid(raw).ok).toBe(false);
  });
});
