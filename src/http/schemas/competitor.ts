import { z } from 'zod';
import { SPORT_KEYS } from '../../domain/sport/sport-registry.js';
import { CursorQuery, enumOf, LimitQuery, PageInfoSchema, Timestamp } from './common.js';

export const CompetitorSchema = z
  .object({ id: z.uuid(), sport: enumOf(SPORT_KEYS), name: z.string(), createdAt: Timestamp })
  .meta({ id: 'Competitor' });

export type CompetitorResponse = z.output<typeof CompetitorSchema>;

export const CompetitorPageSchema = z
  .object({ data: z.array(CompetitorSchema), page: PageInfoSchema })
  .meta({ id: 'CompetitorPage' });

export const CreateCompetitorBodySchema = z
  .strictObject({
    sport: z.string().meta({ examples: ['football'] }),
    name: z.string().meta({
      description: '1-100 characters; whitespace is normalised; unique per sport, ignoring case',
      examples: ['Salzburg'],
    }),
  })
  .meta({ id: 'CreateCompetitorRequest' });

export const ListCompetitorsQuerySchema = z.object({
  sport: z.string().optional(),
  limit: LimitQuery,
  cursor: CursorQuery,
});

export const CompetitorCursorPosition = z.object({ s: z.string(), n: z.string() });
