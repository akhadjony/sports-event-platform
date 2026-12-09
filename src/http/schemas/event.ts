import { z } from 'zod';
import { EVENT_STATUSES } from '../../domain/event/lifecycle.js';
import { SPORT_KEYS } from '../../domain/sport/sport-registry.js';
import { CursorQuery, enumOf, LimitQuery, PageInfoSchema, Timestamp } from './common.js';

const SportKeySchema = enumOf(SPORT_KEYS);
const uuidString = (description: string) => z.string().meta({ description, format: 'uuid' });

// ---- Responses: a discriminated union on `status`, so typed clients get one shape per state ----

export const CompetitorSummarySchema = z
  .object({ id: z.uuid(), name: z.string() })
  .meta({ id: 'CompetitorSummary' });

export const ExternalRefSchema = z
  .object({
    provider: z.string().meta({ examples: ['demo-feed'] }),
    externalId: z.string().meta({ examples: ['m-1001'] }),
  })
  .meta({ id: 'ExternalRef', description: "An upstream provider's id for this event" });

export const MatchResultSchema = z
  .object({ home: z.int().min(0), away: z.int().min(0) })
  .meta({ id: 'MatchResult' });

const eventBase = {
  id: z.uuid(),
  sport: SportKeySchema,
  startsAt: Timestamp,
  home: CompetitorSummarySchema,
  away: CompetitorSummarySchema,
  externalRefs: z.array(ExternalRefSchema),
  metadata: z.record(z.string(), z.unknown()).meta({ description: 'Free-form JSON object' }),
  version: z
    .int()
    .min(1)
    .meta({ description: 'Increments with every change; the ETag carries the same value' }),
  createdAt: Timestamp,
  updatedAt: Timestamp,
};

const Reason = z.string().meta({ examples: ['Waterlogged pitch'] });

export const EventSchema = z
  .discriminatedUnion('status', [
    z.object({ ...eventBase, status: z.literal('scheduled') }).meta({ id: 'ScheduledEvent' }),
    z
      .object({
        ...eventBase,
        status: z.literal('postponed'),
        reason: Reason,
        postponedAt: Timestamp,
      })
      .meta({ id: 'PostponedEvent' }),
    z
      .object({ ...eventBase, status: z.literal('live'), startedAt: Timestamp })
      .meta({ id: 'LiveEvent' }),
    z
      .object({
        ...eventBase,
        status: z.literal('finished'),
        startedAt: Timestamp,
        finishedAt: Timestamp,
        result: MatchResultSchema,
      })
      .meta({ id: 'FinishedEvent' }),
    z
      .object({
        ...eventBase,
        status: z.literal('cancelled'),
        reason: Reason,
        cancelledAt: Timestamp,
      })
      .meta({ id: 'CancelledEvent' }),
    z
      .object({
        ...eventBase,
        status: z.literal('abandoned'),
        startedAt: Timestamp,
        reason: Reason,
        abandonedAt: Timestamp,
      })
      .meta({ id: 'AbandonedEvent' }),
  ])
  .meta({
    id: 'SportEvent',
    description: 'A sport event; the fields present depend on `status`',
    discriminator: {
      propertyName: 'status',
      mapping: {
        scheduled: '#/components/schemas/ScheduledEvent',
        postponed: '#/components/schemas/PostponedEvent',
        live: '#/components/schemas/LiveEvent',
        finished: '#/components/schemas/FinishedEvent',
        cancelled: '#/components/schemas/CancelledEvent',
        abandoned: '#/components/schemas/AbandonedEvent',
      },
    },
  });

export type EventResponse = z.output<typeof EventSchema>;

export const EventPageSchema = z
  .object({ data: z.array(EventSchema), page: PageInfoSchema })
  .meta({ id: 'SportEventPage' });

// ---- Requests ----

export const CreateEventBodySchema = z
  .strictObject({
    sport: z
      .string()
      .meta({ description: `One of: ${SPORT_KEYS.join(', ')}`, examples: ['football'] }),
    homeCompetitorId: uuidString('Home competitor; must play `sport`'),
    awayCompetitorId: uuidString('Away competitor; must play `sport` and differ from home'),
    startsAt: z.string().meta({
      description:
        'RFC 3339 date-time WITH an explicit offset (naive local times are rejected as ambiguous)',
      examples: ['2025-07-18T18:30:00+02:00'],
    }),
    externalRefs: z
      .array(z.strictObject({ provider: z.string(), externalId: z.string() }))
      .optional()
      .meta({ description: 'At most 10, one per provider; unique across events' }),
    metadata: z
      .record(z.string(), z.unknown())
      .optional()
      .meta({ description: 'Free-form JSON object, at most 8 KiB and 5 levels deep' }),
  })
  .meta({ id: 'CreateEventRequest' });

export const IdempotencyHeaders = z.looseObject({
  'idempotency-key': z.string().optional().meta({
    description:
      'Makes retries safe: repeating a request with the same key returns the original result',
  }),
});

export const IfMatchHeaders = z.looseObject({
  'if-match': z
    .string()
    .optional()
    .meta({ description: 'Required. The ETag of the version being changed, e.g. "3"' }),
});

export const IfNoneMatchHeaders = z.looseObject({
  'if-none-match': z.string().optional(),
});

export const TransitionBodySchema = z
  .discriminatedUnion('action', [
    z.strictObject({ action: z.literal('start') }).meta({ id: 'StartCommand' }),
    z
      .strictObject({ action: z.literal('postpone'), reason: z.string() })
      .meta({ id: 'PostponeCommand' }),
    z
      .strictObject({
        action: z.literal('reschedule'),
        startsAt: z.string().meta({ examples: ['2025-07-19T18:30:00+02:00'] }),
      })
      .meta({ id: 'RescheduleCommand' }),
    z
      .strictObject({ action: z.literal('cancel'), reason: z.string() })
      .meta({ id: 'CancelCommand' }),
    z
      .strictObject({
        action: z.literal('finish'),
        result: z.strictObject({ home: z.number(), away: z.number() }),
      })
      .meta({ id: 'FinishCommand' }),
    z
      .strictObject({ action: z.literal('abandon'), reason: z.string() })
      .meta({ id: 'AbandonCommand' }),
  ])
  .meta({
    id: 'TransitionCommand',
    description:
      'A lifecycle command. scheduled: start, postpone, reschedule, cancel. postponed: reschedule, cancel. live: finish, abandon. finished, cancelled and abandoned are final.',
    discriminator: {
      propertyName: 'action',
      mapping: {
        start: '#/components/schemas/StartCommand',
        postpone: '#/components/schemas/PostponeCommand',
        reschedule: '#/components/schemas/RescheduleCommand',
        cancel: '#/components/schemas/CancelCommand',
        finish: '#/components/schemas/FinishCommand',
        abandon: '#/components/schemas/AbandonCommand',
      },
    },
  });

export const ListEventsQuerySchema = z.object({
  sport: z.string().optional(),
  status: z
    .string()
    .optional()
    .meta({
      description: `Comma-separated: ${EVENT_STATUSES.join(', ')}`,
      examples: ['scheduled,live'],
    }),
  competitorId: z
    .string()
    .optional()
    .meta({ description: 'Events where this competitor plays home or away', format: 'uuid' }),
  from: z.string().optional().meta({ description: 'startsAt >= from (RFC 3339 with offset)' }),
  to: z.string().optional().meta({ description: 'startsAt < to (RFC 3339 with offset)' }),
  order: z.string().optional().meta({ description: 'asc (default) or desc, by startsAt' }),
  limit: LimitQuery,
  cursor: CursorQuery,
});

export const ExternalRefParams = z.object({ provider: z.string(), externalId: z.string() });

/** Position inside an event listing: (startsAt, id) of the last row of the previous page. */
export const EventCursorPosition = z.object({ s: z.iso.datetime(), i: z.uuid() });
