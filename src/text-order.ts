// Ordering text the same way on every machine: no locale is read.

/** Compares by UTF-16 code unit, for `sort`. */
export function byCodeUnit(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
