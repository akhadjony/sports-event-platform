import type { Brand } from '../shared/brand.js';
import { err, ok, type Result } from '../shared/result.js';
import type { ValidationIssue } from '../shared/validation.js';

/**
 * Identifies the same event in an upstream or downstream system (a data feed, an odds engine).
 * This is the seam for integrations: ingestion can look an event up by the provider's id instead
 * of keeping its own mapping table.
 */
export type ProviderKey = Brand<string, 'ProviderKey'>;
export type ExternalId = Brand<string, 'ExternalId'>;

export interface ExternalRef {
  readonly provider: ProviderKey;
  readonly externalId: ExternalId;
}

export interface ExternalRefInput {
  readonly provider: string;
  readonly externalId: string;
}

export const MAX_EXTERNAL_REFS = 10;
export const EXTERNAL_ID_MAX_LENGTH = 128;

const PROVIDER_KEY = /^[a-z][a-z0-9_-]{1,31}$/;
const CONTROL_CHARACTER = /\p{Cc}/u;

export function parseProviderKey(raw: string): Result<ProviderKey, string> {
  return PROVIDER_KEY.test(raw)
    ? ok(raw as ProviderKey)
    : err('must be 2-32 lower-case letters, digits, "-" or "_", starting with a letter');
}

export function parseExternalId(raw: string): Result<ExternalId, string> {
  if (raw.length === 0 || raw.length > EXTERNAL_ID_MAX_LENGTH) {
    return err(`must be 1-${EXTERNAL_ID_MAX_LENGTH} characters`);
  }
  if (CONTROL_CHARACTER.test(raw)) return err('must not contain control characters');
  return ok(raw as ExternalId);
}

/** Canonical order (by provider, code-unit order) so equal sets of references compare equal. */
export const sortExternalRefs = (refs: readonly ExternalRef[]): readonly ExternalRef[] =>
  [...refs].sort((a, b) => (a.provider < b.provider ? -1 : a.provider > b.provider ? 1 : 0));

export function parseExternalRefs(
  inputs: readonly ExternalRefInput[],
): Result<readonly ExternalRef[], ValidationIssue[]> {
  if (inputs.length > MAX_EXTERNAL_REFS) {
    return err([{ path: '', message: `must contain at most ${MAX_EXTERNAL_REFS} references` }]);
  }
  const issues: ValidationIssue[] = [];
  const refs: ExternalRef[] = [];
  const seenProviders = new Set<string>();

  inputs.forEach((input, index) => {
    const provider = parseProviderKey(input.provider);
    const externalId = parseExternalId(input.externalId);
    if (!provider.ok) issues.push({ path: `[${index}].provider`, message: provider.error });
    if (!externalId.ok) issues.push({ path: `[${index}].externalId`, message: externalId.error });
    if (provider.ok && seenProviders.has(provider.value)) {
      issues.push({
        path: `[${index}].provider`,
        message: 'duplicate provider; one id per provider',
      });
    }
    if (provider.ok) seenProviders.add(provider.value);
    if (provider.ok && externalId.ok) {
      refs.push({ provider: provider.value, externalId: externalId.value });
    }
  });

  return issues.length > 0 ? err(issues) : ok(sortExternalRefs(refs));
}
