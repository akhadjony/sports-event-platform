import type { Brand } from '../shared/brand.js';
import { map, type Result } from '../shared/result.js';
import { parseUuid } from '../shared/uuid.js';

export type EventId = Brand<string, 'EventId'>;

export const parseEventId = (raw: string): Result<EventId, string> =>
  map(parseUuid(raw), (uuid) => uuid as EventId);
