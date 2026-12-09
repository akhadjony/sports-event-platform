import { jsonSchemaTransformObject } from 'fastify-type-provider-zod';

/**
 * Post-processing of the generated OpenAPI document. The Zod type provider emits every registered
 * schema twice (an input and an output variant, `XInput` and `X`). We keep only the components the
 * paths actually reference, and drop the `Input` suffix wherever that leaves no ambiguity, so
 * client generators see `CreateEventRequest`, not `CreateEventRequestInput`.
 */
type TransformObjectInput = Parameters<typeof jsonSchemaTransformObject>[0];
type OpenApiDocument = ReturnType<typeof jsonSchemaTransformObject>;
type Schemas = Record<string, unknown>;

const REF_PREFIX = '#/components/schemas/';

function collectRefs(node: unknown, into: string[]): string[] {
  if (Array.isArray(node)) {
    for (const item of node) collectRefs(item, into);
  } else if (typeof node === 'object' && node !== null) {
    for (const [key, value] of Object.entries(node)) {
      if (key === '$ref' && typeof value === 'string' && value.startsWith(REF_PREFIX)) {
        into.push(value.slice(REF_PREFIX.length));
      } else {
        collectRefs(value, into);
      }
    }
  }
  return into;
}

export function tidyComponents(document: OpenApiDocument): OpenApiDocument {
  if (!('components' in document)) return document;
  const schemas: Schemas = { ...(document.components.schemas ?? {}) };
  const { components, ...withoutComponents } = document;

  const reachable = new Set<string>();
  const pending = collectRefs(withoutComponents, []);
  for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
    if (reachable.has(name)) continue;
    reachable.add(name);
    collectRefs(schemas[name], pending);
  }

  const renames = new Map<string, string>();
  for (const name of reachable) {
    const base = name.endsWith('Input') ? name.slice(0, -'Input'.length) : undefined;
    if (base !== undefined && !reachable.has(base)) renames.set(name, base);
  }
  const rename = (name: string) => renames.get(name) ?? name;

  const kept = Object.fromEntries(
    [...reachable]
      .sort((a, b) => rename(a).localeCompare(rename(b)))
      .map((name) => [rename(name), schemas[name]]),
  );
  const rewritten = JSON.parse(
    JSON.stringify({ ...withoutComponents, components: { ...components, schemas: kept } }),
    (key, value: unknown) =>
      key === '$ref' && typeof value === 'string' && value.startsWith(REF_PREFIX)
        ? REF_PREFIX + rename(value.slice(REF_PREFIX.length))
        : value,
  ) as OpenApiDocument;
  return rewritten;
}

export const transformOpenApiObject = (input: TransformObjectInput): OpenApiDocument =>
  tidyComponents(jsonSchemaTransformObject(input));
