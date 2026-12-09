import type { Instant } from '../shared/instant.js';
import type { MatchResult } from './match-result.js';
import type { Reason } from './reason.js';

/**
 * Lifecycle changes are explicit intents, not field edits. A generic "set status" would allow
 * illegal jumps and would lose the information each change needs (a reason, a result).
 */
export type EventCommand =
  | { readonly type: 'start' }
  | { readonly type: 'postpone'; readonly reason: Reason }
  | { readonly type: 'reschedule'; readonly startsAt: Instant }
  | { readonly type: 'cancel'; readonly reason: Reason }
  | { readonly type: 'finish'; readonly result: MatchResult }
  | { readonly type: 'abandon'; readonly reason: Reason };

export type CommandType = EventCommand['type'];
