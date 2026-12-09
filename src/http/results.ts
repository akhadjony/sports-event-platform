import type { Result } from '../domain/shared/result.js';
import { ProblemError, type ProblemSource } from './problem-details.js';

/** Leaves the happy path of a route handler: the error handler renders the problem document. */
export function orProblem<T>(result: Result<T, ProblemSource>): T {
  if (!result.ok) throw new ProblemError(result.error);
  return result.value;
}

/** Splits a comma-separated query value; empty items are ignored. */
export const splitList = (raw: string | undefined): readonly string[] | undefined => {
  if (raw === undefined) return undefined;
  const items = raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return items.length > 0 ? items : undefined;
};

/** The request path plus its query, with `cursor` replaced: the target of a `Link: rel="next"`. */
export function nextPageLink(requestUrl: string, cursor: string): string {
  const url = new URL(requestUrl, 'http://placeholder.invalid');
  url.searchParams.set('cursor', cursor);
  return `<${url.pathname}${url.search}>; rel="next"`;
}
