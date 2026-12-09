import { err, ok, type Result } from '../shared/result.js';

export interface SportDefinition {
  /** Human-readable name for consumers. */
  readonly name: string;
  /** Whether a finished match may end level. */
  readonly allowsDraw: boolean;
}

/**
 * The single source of truth for which sports exist and what rules they follow.
 *
 * Why code rather than a database table: every sport-specific rule needs code anyway, and keeping
 * the registry here lets the compiler find every place that must decide something when a sport is
 * added (every `Record<SportKey, ...>` stops compiling until it is filled in). The `sports` table
 * exists for referential integrity. It is seeded by a migration and checked against this registry
 * at startup.
 */
export const SPORTS = {
  football: { name: 'Football', allowsDraw: true },
  ice_hockey: { name: 'Ice Hockey', allowsDraw: false },
} as const satisfies Readonly<Record<string, SportDefinition>>;

export type SportKey = keyof typeof SPORTS;

// Object.keys is typed as string[]; the cast is sound because SPORTS is a closed literal object.
export const SPORT_KEYS: readonly SportKey[] = Object.freeze(Object.keys(SPORTS) as SportKey[]);

const isSportKey = (raw: string): raw is SportKey => Object.hasOwn(SPORTS, raw);

export function parseSportKey(raw: string): Result<SportKey, string> {
  return isSportKey(raw) ? ok(raw) : err(`must be one of: ${SPORT_KEYS.join(', ')}`);
}

export function sportDefinition(key: SportKey): SportDefinition {
  return SPORTS[key];
}
