import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod';
import { validationFailed, type ValidationIssue } from '../../domain/shared/validation.js';
import { etagFor } from '../etag.js';
import { ProblemError, toProblem, type ProblemSource } from '../problem-details.js';

export interface ErrorHandlingOptions {
  /** Recognises infrastructure failures worth a retry (pool exhausted, DB down, statement timeout). */
  readonly isUnavailable: (error: unknown) => boolean;
  readonly retryAfterSeconds: number;
}

interface SchemaValidationEntry {
  readonly instancePath: string;
  readonly keyword: string;
  readonly message?: string | undefined;
  readonly params: Record<string, unknown>;
}

/** "/externalRefs/0/provider" -> "externalRefs[0].provider", matching the domain's issue paths. */
function pathFromPointer(pointer: string): string {
  return pointer
    .split('/')
    .filter((segment) => segment !== '')
    .reduce(
      (path, segment) =>
        /^\d+$/.test(segment)
          ? `${path}[${segment}]`
          : path === ''
            ? segment
            : `${path}.${segment}`,
      '',
    );
}

function toIssues(entry: SchemaValidationEntry): ValidationIssue[] {
  const path = pathFromPointer(entry.instancePath);
  const keys = entry.params['keys'];
  if (entry.keyword === 'unrecognized_keys' && Array.isArray(keys)) {
    return keys.map((key) => ({
      path: path === '' ? String(key) : `${path}.${String(key)}`,
      message: 'is not a recognised field',
    }));
  }
  return [{ path: path === '' ? '(root)' : path, message: entry.message ?? 'is invalid' }];
}

function frameworkErrorCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
}

function classify(error: unknown, options: ErrorHandlingOptions): ProblemSource {
  if (error instanceof ProblemError) return error.source;
  if (hasZodFastifySchemaValidationErrors(error)) {
    return validationFailed(error.validation.flatMap(toIssues));
  }
  switch (frameworkErrorCode(error)) {
    case 'FST_ERR_CTP_INVALID_JSON_BODY':
    case 'FST_ERR_CTP_EMPTY_JSON_BODY':
      return { code: 'MALFORMED_JSON' };
    case 'FST_ERR_CTP_BODY_TOO_LARGE':
      return { code: 'PAYLOAD_TOO_LARGE' };
    case 'FST_ERR_CTP_INVALID_MEDIA_TYPE':
      return { code: 'UNSUPPORTED_MEDIA_TYPE' };
    case 'FST_UNDER_PRESSURE':
      return { code: 'SERVICE_UNAVAILABLE' };
    default:
      break;
  }
  if (options.isUnavailable(error)) return { code: 'SERVICE_UNAVAILABLE' };
  const statusCode =
    typeof error === 'object' && error !== null && 'statusCode' in error
      ? error.statusCode
      : undefined;
  if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500) {
    return { code: 'BAD_REQUEST', detail: error instanceof Error ? error.message : 'Bad request' };
  }
  return { code: 'INTERNAL' };
}

function sendProblem(
  request: FastifyRequest,
  reply: FastifyReply,
  source: ProblemSource,
  options: ErrorHandlingOptions,
): FastifyReply {
  const problem = toProblem(source, {
    instance: request.url.split('?', 1)[0] ?? request.url,
    requestId: request.id,
  });
  if (source.code === 'VERSION_MISMATCH' && source.currentVersion !== undefined) {
    reply.header('etag', etagFor(source.currentVersion));
  }
  if (source.code === 'SERVICE_UNAVAILABLE' && !reply.hasHeader('retry-after')) {
    reply.header('retry-after', String(options.retryAfterSeconds));
  }
  return reply.code(problem.status).type('application/problem+json').send(problem);
}

/** Every failure, expected or not, leaves the API as an RFC 9457 problem document. */
export function installErrorHandling(app: FastifyInstance, options: ErrorHandlingOptions): void {
  app.setNotFoundHandler((request, reply) =>
    sendProblem(
      request,
      reply,
      { code: 'ROUTE_NOT_FOUND', method: request.method, path: request.url.split('?', 1)[0] ?? '' },
      options,
    ),
  );

  app.setErrorHandler((error, request, reply) => {
    const source = classify(error, options);
    if (source.code === 'INTERNAL') {
      request.log.error({ err: error }, 'unhandled error');
    } else if (source.code === 'SERVICE_UNAVAILABLE') {
      request.log.warn({ err: error }, 'dependency unavailable');
    }
    return sendProblem(request, reply, source, options);
  });
}
