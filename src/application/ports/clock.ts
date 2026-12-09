import type { Instant } from '../../domain/shared/instant.js';

/** Time is an input. Injecting it makes time-dependent behaviour deterministic in tests. */
export interface Clock {
  now(): Instant;
}
