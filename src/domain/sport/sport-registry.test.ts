import { describe, expect, it } from 'vitest';
import { parseSportKey, SPORT_KEYS, SPORTS, sportDefinition } from './sport-registry.js';

describe('sport registry', () => {
  it('lists exactly the registered sports', () => {
    expect([...SPORT_KEYS].sort()).toEqual(Object.keys(SPORTS).sort());
  });

  it.each(SPORT_KEYS)('parses the registered key "%s"', (key) => {
    expect(parseSportKey(key)).toEqual({ ok: true, value: key });
  });

  it.each(['basketball', 'Football', 'ICE_HOCKEY', '', ' football', 'toString', '__proto__'])(
    'rejects "%s"',
    (raw) => {
      expect(parseSportKey(raw).ok).toBe(false);
    },
  );

  it('exposes sport-specific rules', () => {
    expect(sportDefinition('football').allowsDraw).toBe(true);
    expect(sportDefinition('ice_hockey').allowsDraw).toBe(false);
  });
});
