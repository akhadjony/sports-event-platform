import type { Clock } from '../../src/application/ports/clock.js';
import { Instant } from '../../src/domain/shared/instant.js';
import { unwrap } from '../../src/domain/shared/result.js';

/** A clock tests can move forward explicitly. */
export class TestClock implements Clock {
  #now: Instant;

  constructor(iso = '2025-07-01T10:00:00Z') {
    this.#now = unwrap(Instant.fromIso(iso));
  }

  now(): Instant {
    return this.#now;
  }

  advance(ms: number): void {
    this.#now = unwrap(Instant.fromEpochMs(this.#now + ms));
  }

  set(iso: string): void {
    this.#now = unwrap(Instant.fromIso(iso));
  }
}
