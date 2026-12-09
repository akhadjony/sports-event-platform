import type { ApplicationError } from '../application/errors.js';
import { assertNever } from '../domain/shared/assert-never.js';
import { sportDefinition } from '../domain/sport/sport-registry.js';
import type { ValidationIssue } from '../domain/shared/validation.js';

/** Failures that only exist at the transport level. */
export type HttpError =
  | { readonly code: 'BAD_REQUEST'; readonly detail: string }
  | { readonly code: 'INVALID_CURSOR' }
  | { readonly code: 'MALFORMED_JSON' }
  | { readonly code: 'ROUTE_NOT_FOUND'; readonly method: string; readonly path: string }
  | { readonly code: 'PAYLOAD_TOO_LARGE' }
  | { readonly code: 'UNSUPPORTED_MEDIA_TYPE' }
  | { readonly code: 'PRECONDITION_REQUIRED' }
  | { readonly code: 'SERVICE_UNAVAILABLE' }
  | { readonly code: 'INTERNAL' };

export type ProblemSource = ApplicationError | HttpError;
export type ErrorCode = ProblemSource['code'];

/**
 * The single, exhaustive error-to-HTTP mapping. `satisfies Record<ErrorCode, …>` makes a new error
 * code without a status a compile error, and a stale entry for a removed code one too.
 */
export const ERROR_CATALOGUE = {
  VALIDATION_FAILED: { status: 400, title: 'The request is invalid' },
  BAD_REQUEST: { status: 400, title: 'Bad request' },
  INVALID_CURSOR: { status: 400, title: 'The pagination cursor is invalid' },
  MALFORMED_JSON: { status: 400, title: 'The request body is not valid JSON' },
  EVENT_NOT_FOUND: { status: 404, title: 'Event not found' },
  COMPETITOR_NOT_FOUND: { status: 404, title: 'Competitor not found' },
  ROUTE_NOT_FOUND: { status: 404, title: 'Route not found' },
  INVALID_TRANSITION: { status: 409, title: 'The event cannot make this transition' },
  DUPLICATE_EVENT: { status: 409, title: 'This fixture already exists' },
  DUPLICATE_COMPETITOR: { status: 409, title: 'This competitor already exists' },
  EXTERNAL_REF_TAKEN: { status: 409, title: 'The external reference is already in use' },
  VERSION_MISMATCH: { status: 412, title: 'The event was modified by someone else' },
  PAYLOAD_TOO_LARGE: { status: 413, title: 'The request body is too large' },
  UNSUPPORTED_MEDIA_TYPE: { status: 415, title: 'Unsupported media type' },
  SAME_COMPETITOR: { status: 422, title: 'A competitor cannot play against itself' },
  COMPETITOR_SPORT_MISMATCH: { status: 422, title: 'The competitor plays a different sport' },
  UNKNOWN_COMPETITOR: { status: 422, title: 'A referenced competitor does not exist' },
  DRAW_NOT_ALLOWED: { status: 422, title: 'This sport does not allow a draw' },
  IDEMPOTENCY_KEY_REUSED: {
    status: 422,
    title: 'The idempotency key was already used for a different request',
  },
  PRECONDITION_REQUIRED: { status: 428, title: 'An If-Match header is required' },
  INTERNAL: { status: 500, title: 'Internal server error' },
  SERVICE_UNAVAILABLE: { status: 503, title: 'The service is temporarily unavailable' },
} as const satisfies Record<ErrorCode, { readonly status: number; readonly title: string }>;

export const ERROR_CODES = Object.keys(ERROR_CATALOGUE) as [ErrorCode, ...ErrorCode[]];

/** RFC 9457 problem document, plus `code` and `requestId` extension members. */
export interface ProblemDocument {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly detail: string;
  readonly instance: string;
  readonly code: ErrorCode;
  readonly requestId: string;
  readonly errors?: readonly ValidationIssue[];
  readonly currentVersion?: number;
}

/** Thrown by route handlers to leave the happy path; the error handler renders it. */
export class ProblemError extends Error {
  override readonly name = 'ProblemError';
  readonly source: ProblemSource;

  constructor(source: ProblemSource) {
    super(source.code);
    this.source = source;
  }
}

export const problemType = (code: ErrorCode): string =>
  `urn:sports-event-platform:problem:${code.toLowerCase().replaceAll('_', '-')}`;

type Details = Pick<ProblemDocument, 'detail' | 'errors' | 'currentVersion'>;

function details(source: ProblemSource): Details {
  switch (source.code) {
    case 'VALIDATION_FAILED':
      return {
        detail: `${source.issues.length} field(s) failed validation; see "errors".`,
        errors: source.issues,
      };
    case 'EVENT_NOT_FOUND':
      return { detail: `No event matches "${source.reference}".` };
    case 'COMPETITOR_NOT_FOUND':
      return { detail: `No competitor has id ${source.competitorId}.` };
    case 'UNKNOWN_COMPETITOR':
      return {
        detail: `Competitor ${source.competitorId} does not exist.`,
        errors: [{ path: source.field, message: 'refers to a competitor that does not exist' }],
      };
    case 'COMPETITOR_SPORT_MISMATCH':
      return {
        detail: `Competitor ${source.competitorId} plays ${sportDefinition(source.actualSport).name}, not ${sportDefinition(source.expectedSport).name}.`,
      };
    case 'SAME_COMPETITOR':
      return { detail: 'homeCompetitorId and awayCompetitorId must differ.' };
    case 'DRAW_NOT_ALLOWED':
      return { detail: `${sportDefinition(source.sport).name} matches cannot end in a draw.` };
    case 'INVALID_TRANSITION':
      return { detail: `An event that is ${source.from} cannot ${source.command}.` };
    case 'VERSION_MISMATCH':
      return source.currentVersion === undefined
        ? { detail: `Expected version ${source.expectedVersion}, but the event has since changed.` }
        : {
            detail: `Expected version ${source.expectedVersion}, but the event is at version ${source.currentVersion}. Re-read it and retry.`,
            currentVersion: source.currentVersion,
          };
    case 'DUPLICATE_EVENT':
      return {
        detail: 'An active event with the same competitors and start time already exists.',
      };
    case 'DUPLICATE_COMPETITOR':
      return { detail: 'A competitor with this name already exists in this sport.' };
    case 'EXTERNAL_REF_TAKEN':
      return { detail: 'Another event already uses one of these provider ids.' };
    case 'IDEMPOTENCY_KEY_REUSED':
      return {
        detail: 'Send a new Idempotency-Key for a new request, or retry with the original body.',
      };
    case 'BAD_REQUEST':
      return { detail: source.detail };
    case 'INVALID_CURSOR':
      return {
        detail: 'Use the cursor exactly as returned, with the same filters and sort order.',
      };
    case 'MALFORMED_JSON':
      return { detail: 'The body could not be parsed as JSON.' };
    case 'ROUTE_NOT_FOUND':
      return { detail: `${source.method} ${source.path} does not exist.` };
    case 'PAYLOAD_TOO_LARGE':
      return { detail: 'Reduce the size of the request body.' };
    case 'UNSUPPORTED_MEDIA_TYPE':
      return { detail: 'Send the body as application/json.' };
    case 'PRECONDITION_REQUIRED':
      return {
        detail: 'Send If-Match with the ETag of the version you read, for example If-Match: "3".',
      };
    case 'SERVICE_UNAVAILABLE':
      return { detail: 'Retry after the delay given in Retry-After.' };
    case 'INTERNAL':
      // Never leak internals; the request id links the response to the server logs.
      return { detail: 'An unexpected error occurred. Quote the requestId when reporting it.' };
    default:
      return assertNever(source, 'Unmapped problem source');
  }
}

export function toProblem(
  source: ProblemSource,
  context: { readonly instance: string; readonly requestId: string },
): ProblemDocument {
  const { status, title } = ERROR_CATALOGUE[source.code];
  const { detail, errors, currentVersion } = details(source);
  return {
    type: problemType(source.code),
    title,
    status,
    detail,
    instance: context.instance,
    code: source.code,
    requestId: context.requestId,
    ...(errors === undefined ? {} : { errors }),
    ...(currentVersion === undefined ? {} : { currentVersion }),
  };
}
