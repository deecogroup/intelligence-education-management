/** Bar size as a percentage of the largest value: 0 for 0, at least 2 for any other value, 100 for the maximum. */
export function barPercent(value: number, max: number): number {
  if (value <= 0 || max <= 0) return 0;
  if (value >= max) return 100;
  return Math.max(2, Math.round((value * 100) / max));
}
