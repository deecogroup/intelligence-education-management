/** Bar size as a percentage of the largest value: 0 for 0, at least 2 for any other value, 100 for the maximum. */
export function barPercent(value: number, max: number): number {
  if (value <= 0 || max <= 0) return 0;
  if (value >= max) return 100;
  return Math.max(2, Math.round((value * 100) / max));
}

/** Rounds a maximum up to 1, 2, 2.5, 5 or 10 times a power of ten, so axis ticks are round numbers. 0 or less gives 1. */
export function niceMax(max: number): number {
  if (!(max > 0)) return 1;
  const pow = 10 ** Math.floor(Math.log10(max));
  const f = max / pow;
  const step = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return step * pow;
}

/** Position of a value on a 0..100 vertical scale measured from the top (0 = max, 100 = zero line); values outside are clamped. */
export function topPercent(value: number, max: number): number {
  if (max <= 0) return 100;
  return Math.round((1 - Math.min(Math.max(value, 0), max) / max) * 1000) / 10;
}

/** Centre of column `index` of `count` equal columns, in percent of the width. */
export function columnCentre(index: number, count: number): number {
  if (count <= 0) return 50;
  return Math.round(((index + 0.5) / count) * 1000) / 10;
}
