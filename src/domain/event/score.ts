import type { Brand } from '../shared/brand.js';
import { err, ok, type Result } from '../shared/result.js';

/** Goals scored by one side. Bounded so that garbage input cannot reach storage. */
export type Score = Brand<number, 'Score'>;

export const SCORE_MAX = 999;

export function parseScore(value: number): Result<Score, string> {
  return Number.isInteger(value) && value >= 0 && value <= SCORE_MAX
    ? ok(value as Score)
    : err(`must be an integer between 0 and ${SCORE_MAX}`);
}
