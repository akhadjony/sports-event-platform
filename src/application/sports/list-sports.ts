import { SPORT_KEYS, sportDefinition, type SportKey } from '../../domain/sport/sport-registry.js';

export interface SportView {
  readonly key: SportKey;
  readonly name: string;
  readonly allowsDraw: boolean;
}

/** Served from the code registry: reference data that changes only with a deploy. */
export function listSports(): readonly SportView[] {
  return SPORT_KEYS.map((key) => ({ key, ...sportDefinition(key) }));
}
