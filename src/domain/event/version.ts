import type { Brand } from '../shared/brand.js';
import { err, ok, type Result } from '../shared/result.js';

/**
 * Optimistic-concurrency token. Every successful state change increments it by exactly one, so a
 * writer holding version N can detect that someone else changed the event in the meantime.
 */
export type Version = Brand<number, 'Version'>;

const MAX_VERSION = 2_147_483_647; // PostgreSQL integer

export const INITIAL_VERSION = 1 as Version;

export const nextVersion = (version: Version): Version => (version + 1) as Version;

export function parseVersion(value: number): Result<Version, string> {
  return Number.isInteger(value) && value >= 1 && value <= MAX_VERSION
    ? ok(value as Version)
    : err('must be a positive integer');
}
