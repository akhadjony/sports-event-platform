/** A keyset-paginated slice. `nextCursor` is absent on the last page. */
export interface Page<T, Cursor> {
  readonly items: readonly T[];
  readonly nextCursor?: Cursor;
}
