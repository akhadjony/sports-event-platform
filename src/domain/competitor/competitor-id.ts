import type { Brand } from '../shared/brand.js';
import { map, type Result } from '../shared/result.js';
import { parseUuid } from '../shared/uuid.js';

export type CompetitorId = Brand<string, 'CompetitorId'>;

export const parseCompetitorId = (raw: string): Result<CompetitorId, string> =>
  map(parseUuid(raw), (uuid) => uuid as CompetitorId);
