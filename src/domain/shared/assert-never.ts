/**
 * Exhaustiveness guard. Put it in the `default` branch of a switch over a union: if a new member is
 * added and not handled, the argument is no longer `never` and the code stops compiling.
 */
export function assertNever(value: never, context = 'Unhandled variant'): never {
  throw new Error(`${context}: ${JSON.stringify(value)}`);
}
