import { parseCompetitorId } from '../../domain/competitor/competitor-id.js';
import { parseCompetitorName } from '../../domain/competitor/competitor-name.js';
import { registerCompetitor, type Competitor } from '../../domain/competitor/competitor.js';
import { err, ok, type Result } from '../../domain/shared/result.js';
import { validate, type ValidationFailed } from '../../domain/shared/validation.js';
import { parseSportKey, type SportKey } from '../../domain/sport/sport-registry.js';
import type { CompetitorNotFound, DuplicateCompetitor } from '../errors.js';
import type { Clock } from '../ports/clock.js';
import type { CompetitorCursor, CompetitorRepository } from '../ports/competitor-repository.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type { Page } from '../ports/page.js';
import { DEFAULT_PAGE_SIZE, optional, parseLimit } from '../shared/parsing.js';

export interface CompetitorDependencies {
  readonly competitors: CompetitorRepository;
  readonly clock: Clock;
  readonly ids: IdGenerator;
}

export interface CreateCompetitorInput {
  readonly sport: string;
  readonly name: string;
}

/** A single INSERT is atomic on its own; no unit of work is needed. */
export async function createCompetitor(
  deps: CompetitorDependencies,
  input: CreateCompetitorInput,
): Promise<Result<Competitor, ValidationFailed | DuplicateCompetitor>> {
  const parsed = validate({
    sport: parseSportKey(input.sport),
    name: parseCompetitorName(input.name),
  });
  if (!parsed.ok) return parsed;
  const competitor = registerCompetitor({
    id: deps.ids.competitorId(),
    ...parsed.value,
    now: deps.clock.now(),
  });
  const inserted = await deps.competitors.insert(competitor);
  return inserted.ok ? ok(competitor) : inserted;
}

export async function getCompetitor(
  deps: CompetitorDependencies,
  id: string,
): Promise<Result<Competitor, ValidationFailed | CompetitorNotFound>> {
  const parsed = validate({ id: parseCompetitorId(id) });
  if (!parsed.ok) return parsed;
  const competitor = await deps.competitors.findById(parsed.value.id);
  return competitor === undefined
    ? err({ code: 'COMPETITOR_NOT_FOUND', competitorId: parsed.value.id })
    : ok(competitor);
}

export interface ListCompetitorsInput {
  readonly sport?: string | undefined;
  readonly limit?: number | undefined;
  readonly after?: { readonly sport: string; readonly nameKey: string } | undefined;
}

const parseCursor = (raw: { sport: string; nameKey: string }): Result<CompetitorCursor, string> => {
  const sport = parseSportKey(raw.sport);
  return sport.ok && raw.nameKey.length > 0
    ? ok({ sport: sport.value, nameKey: raw.nameKey })
    : err('is invalid');
};

export async function listCompetitors(
  deps: CompetitorDependencies,
  input: ListCompetitorsInput,
): Promise<Result<Page<Competitor, CompetitorCursor>, ValidationFailed>> {
  const parsed = validate({
    sport: optional(input.sport, parseSportKey),
    limit: optional(input.limit, parseLimit),
    cursor: optional(input.after, parseCursor),
  });
  if (!parsed.ok) return parsed;
  const { sport, limit, cursor } = parsed.value;
  return ok(
    await deps.competitors.list({
      limit: limit ?? DEFAULT_PAGE_SIZE,
      ...(sport === undefined ? {} : { sport: sport satisfies SportKey }),
      ...(cursor === undefined ? {} : { after: cursor }),
    }),
  );
}
