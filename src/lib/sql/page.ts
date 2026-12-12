/** Splits rows fetched with `limit max + 1` into the page and a flag saying more existed. */
export function sliceWithTruncation<T>(rows: readonly T[], max: number): { page: T[]; truncated: boolean } {
  const truncated = rows.length > max;
  return { page: truncated ? rows.slice(0, max) : [...rows], truncated };
}
