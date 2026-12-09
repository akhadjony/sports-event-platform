declare const BRAND: unique symbol;

/**
 * Nominal typing on top of TypeScript's structural type system.
 *
 * `Brand<string, 'EventId'>` is still a string at runtime, but the compiler refuses to accept a
 * plain string or a `Brand<string, 'CompetitorId'>` where an `EventId` is expected. The only way to
 * obtain a branded value is through the smart constructor that owns the brand, so holding one is
 * proof that validation already happened ("parse, don't validate").
 */
export type Brand<T, Name extends string> = T & { readonly [BRAND]: Name };
