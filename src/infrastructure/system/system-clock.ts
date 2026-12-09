import type { Clock } from '../../application/ports/clock.js';
import { Instant } from '../../domain/shared/instant.js';
import { unwrap } from '../../domain/shared/result.js';

export const systemClock: Clock = {
  now: () => unwrap(Instant.fromEpochMs(Date.now())),
};
