/**
 * Validates real responses against the COMMITTED openapi/openapi.json with Ajv, a validator that
 * shares nothing with the server's Zod schemas. If the document and the behaviour ever disagree
 * (a renamed field, an undocumented status, a wrong media type), the contract tests fail.
 */
import { readFileSync } from 'node:fs';
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';
import addFormatsPlugin from 'ajv-formats';

interface OpenApiResponse {
  readonly content?: Record<string, { readonly schema: unknown }>;
}
interface OpenApiDocument {
  readonly paths: Record<
    string,
    Record<string, { readonly responses: Record<string, OpenApiResponse> }>
  >;
}

// ajv-formats is CommonJS: under NodeNext its default import is the module object.
const addFormats = ((addFormatsPlugin as unknown as { default?: typeof addFormatsPlugin })
  .default ?? addFormatsPlugin) as unknown as (ajv: Ajv2020) => void;

const SPEC_ID = 'openapi.json';
const pointer = (...segments: string[]) =>
  segments.map((segment) => segment.replaceAll('~', '~0').replaceAll('/', '~1')).join('/');

export interface ObservedResponse {
  readonly method: string;
  readonly path: string;
  readonly status: number;
  readonly contentType: string | undefined;
  readonly body: string;
}

export class ContractValidator {
  readonly #document: OpenApiDocument;
  readonly #ajv: Ajv2020;
  readonly #validators = new Map<string, ValidateFunction>();
  readonly #routes: readonly {
    readonly template: string;
    readonly pattern: RegExp;
    readonly params: number;
  }[];
  /** "GET /v1/events/{id} 304" for every validated response. */
  readonly covered = new Set<string>();

  constructor(specPath = new URL('../../openapi/openapi.json', import.meta.url)) {
    this.#document = JSON.parse(readFileSync(specPath, 'utf8')) as OpenApiDocument;
    this.#ajv = new Ajv2020({ strict: false, allErrors: true });
    addFormats(this.#ajv);
    this.#ajv.addSchema(this.#document, SPEC_ID);
    this.#routes = Object.keys(this.#document.paths)
      .map((template) => ({
        template,
        pattern: new RegExp(`^${template.replace(/\{[^}]+\}/g, '[^/]+')}$`),
        params: (template.match(/\{/g) ?? []).length,
      }))
      .sort((a, b) => a.params - b.params);
  }

  /** Every documented "METHOD path status" (the catch-all `default` excluded). */
  documentedResponses(): string[] {
    return Object.entries(this.#document.paths).flatMap(([template, operations]) =>
      Object.entries(operations).flatMap(([method, operation]) =>
        Object.keys(operation.responses)
          .filter((status) => status !== 'default')
          .map((status) => `${method.toUpperCase()} ${template} ${status}`),
      ),
    );
  }

  /** Returns the list of contract violations (empty when the response conforms). */
  validate(response: ObservedResponse): string[] {
    const path = response.path.split('?', 1)[0] ?? response.path;
    const route = this.#routes.find((candidate) => candidate.pattern.test(path));
    const method = response.method.toLowerCase();
    const operation =
      route === undefined ? undefined : this.#document.paths[route.template]?.[method];
    if (route === undefined || operation === undefined) {
      return [`${response.method} ${path} is not documented`];
    }
    const label = `${response.method.toUpperCase()} ${route.template}`;
    const statusKey =
      String(response.status) in operation.responses ? String(response.status) : 'default';
    const documented = operation.responses[statusKey];
    if (documented === undefined)
      return [`${label} returned undocumented status ${response.status}`];
    this.covered.add(`${label} ${statusKey}`);

    const mediaType = response.contentType?.split(';', 1)[0]?.trim();
    if (documented.content === undefined || Object.keys(documented.content).length === 0) {
      return response.body === '' ? [] : [`${label} ${response.status} should have no body`];
    }
    if (mediaType === undefined || !(mediaType in documented.content)) {
      return [
        `${label} ${response.status} has media type ${String(mediaType)}, documented: ${Object.keys(documented.content).join(', ')}`,
      ];
    }
    const key = `${route.template} ${method} ${statusKey} ${mediaType}`;
    let validate = this.#validators.get(key);
    if (validate === undefined) {
      validate = this.#ajv.compile({
        $ref: `${SPEC_ID}#/${pointer('paths', route.template, method, 'responses', statusKey, 'content', mediaType, 'schema')}`,
      });
      this.#validators.set(key, validate);
    }
    return validate(JSON.parse(response.body))
      ? []
      : (validate.errors ?? []).map(
          (error) =>
            `${label} ${response.status}: ${error.instancePath || '(root)'} ${error.message ?? ''}`,
        );
  }
}
