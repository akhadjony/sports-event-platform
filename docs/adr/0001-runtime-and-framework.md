# 0001. Node.js 24, strict TypeScript, Fastify 5 and Zod

## Context

The brief requires TypeScript on Node.js and asks that the tooling be justified. The service is a
JSON API with strict input rules, and its consumers need a machine-readable contract.

## Decision

- **Node.js 24 LTS**, ESM, TypeScript **6.0** with everything strict plus
  `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `noPropertyAccessFromIndexSignature`,
  `verbatimModuleSyntax` and `erasableSyntaxOnly` (no enums or namespaces). TypeScript 7 (the
  native compiler) was not yet supported by typescript-eslint, so 6.0 is the newest version the
  linting setup accepts.
- **Fastify 5**: schema-based validation and serialisation, built-in structured logging (pino),
  `inject()` for in-process HTTP tests, and plugin encapsulation.
- **Zod 4** with `fastify-type-provider-zod`. One schema gives the runtime validation, the
  handler's static types and the OpenAPI document, so the three cannot drift. Responses are
  validated too.
- **Zod stops at the HTTP and config edges.** The domain validates with its own smart constructors
  and stays dependency-free.
- **ESLint `strictTypeChecked`** plus per-layer `no-restricted-imports`, so the architecture is
  checked by tooling. Prettier, husky, lint-staged and commitlint keep every commit clean.

## Alternatives

- **Express**: no schema layer, a dated middleware model, slower.
- **NestJS**: decorators and its DI container pull framework concerns into the domain; heavy for
  this scope.
- **Hono**: a fine framework, but with a thinner Node ecosystem for OpenAPI generation and
  in-process testing.
- **TypeBox** instead of Zod: also good. Zod's error messages and its type-provider integration
  decided it.

## Consequences

- The strict flags cost some ceremony (explicit `| undefined`, bracket access on index signatures)
  and catch real mistakes in exchange.
- The OpenAPI document is generated, so it is only as good as the schemas' metadata. A small
  post-processor (`src/http/openapi.ts`) prunes unused components, removes `…Input` duplicates and
  adds discriminator mappings.
