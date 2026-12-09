import { z } from 'zod';
import { ERROR_CODES } from '../problem-details.js';

/**
 * Transport schemas describe SHAPE (types, required fields, unknown keys) and document the API.
 * Business rules (valid sports, offsets, ranges) are enforced once, in the domain, so the two can
 * never disagree; both report problems in the same `{ path, message }` format.
 */
export function enumOf<const T extends string>(values: readonly T[]): z.ZodEnum<{ [K in T]: K }> {
  const [first, ...rest] = values;
  if (first === undefined) throw new Error('An enum needs at least one value');
  return z.enum([first, ...rest]);
}

export const Timestamp = z.iso.datetime().meta({
  description: 'UTC timestamp, RFC 3339',
  examples: ['2025-07-18T16:30:00.000Z'],
});

export const IdParams = z.object({
  id: z.string().meta({ description: 'Resource id (UUID)', format: 'uuid' }),
});

export const ValidationIssueSchema = z
  .object({
    path: z.string().meta({ examples: ['externalRefs[0].provider'] }),
    message: z.string(),
  })
  .meta({ id: 'ValidationIssue' });

export const ProblemSchema = z
  .object({
    type: z.string().meta({ examples: ['urn:sports-event-platform:problem:version-mismatch'] }),
    title: z.string(),
    status: z.int(),
    detail: z.string(),
    instance: z.string().meta({ description: 'The request path' }),
    code: z.enum(ERROR_CODES).meta({ description: 'Stable, machine-readable error code' }),
    requestId: z.string().meta({ description: 'Correlates the response with server logs' }),
    errors: z.array(ValidationIssueSchema).optional(),
    currentVersion: z
      .int()
      .optional()
      .meta({ description: 'For VERSION_MISMATCH: the version the resource is at now' }),
  })
  .meta({
    id: 'Problem',
    description: 'RFC 9457 problem details (media type application/problem+json)',
  });

export interface DocumentedResponse<MediaType extends string, S extends z.ZodType> {
  readonly description: string;
  readonly content: Readonly<Record<MediaType, { readonly schema: S }>>;
}

/** A documented JSON response. */
export const jsonResponse = <S extends z.ZodType>(
  description: string,
  schema: S,
): DocumentedResponse<'application/json', S> => ({
  description,
  content: { 'application/json': { schema } },
});

/** A documented error response, served as application/problem+json. */
export const problemResponse = (
  description: string,
): DocumentedResponse<'application/problem+json', typeof ProblemSchema> => ({
  description,
  content: { 'application/problem+json': { schema: ProblemSchema } },
});

/** Failures any operation can produce, documented once as the `default` response. */
export const OTHER_ERRORS =
  'Any other error: 413 or 415 for an unacceptable body, 500 for a bug (quote the requestId), 503 when overloaded or the database is unavailable (honour Retry-After)';

export const PageInfoSchema = z
  .object({
    limit: z.int(),
    nextCursor: z
      .string()
      .nullable()
      .meta({ description: 'Pass as `cursor` to get the next page; null on the last page' }),
  })
  .meta({ id: 'PageInfo' });

export const LimitQuery = z.coerce
  .number()
  .optional()
  .meta({ description: 'Page size, 1-100 (default 20)' });
export const CursorQuery = z
  .string()
  .max(1024)
  .optional()
  .meta({ description: 'Opaque cursor from page.nextCursor' });
