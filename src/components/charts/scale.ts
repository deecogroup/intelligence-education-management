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

/**
 * Position of a value on a 0..100 vertical scale measured from the top (0 = max, 100 = the bottom of the axis); values outside
 * are clamped. `min` is the bottom of the axis: 0 (the default, zero line at the bottom) or a round negative number.
 */
export function topPercent(value: number, max: number, min = 0): number {
  if (min === 0) {
    if (max <= 0) return 100;
    return Math.round((1 - Math.min(Math.max(value, 0), max) / max) * 1000) / 10;
  }
  if (max <= min) return 100;
  return Math.round((1 - (Math.min(Math.max(value, min), max) - min) / (max - min)) * 1000) / 10;
}

export type AxisScale = { lo: number; hi: number; ticks: number[] };

/**
 * Axis for a line chart. With no value below zero it is the classic axis (0 to niceMax in five steps; ticks run from the bottom up). With a negative value the step is round (1, 2, 2.5, 5 or 10 times a power
 * of ten, about four intervals), the axis runs below zero by whole steps and 0 is always a tick.
 */
export function signedAxis(values: readonly number[]): AxisScale {
  const min = Math.min(0, ...values);
  const maxV = Math.max(0, ...values);
  if (min >= 0) {
    const hi = niceMax(maxV);
    return { lo: 0, hi, ticks: Array.from({ length: 6 }, (_, i) => (hi * i) / 5) };
  }
  const raw = (maxV - min) / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((x) => x >= raw) ?? 10 * pow;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(maxV / step) * step;
  const ticks: number[] = [];
  for (let t = lo; t <= hi + step / 2; t += step) ticks.push(Math.round(t * 1e6) / 1e6);
  return { lo, hi: ticks[ticks.length - 1], ticks };
}

/** Centre of column `index` of `count` equal columns, in percent of the width. */
export function columnCentre(index: number, count: number): number {
  if (count <= 0) return 50;
  return Math.round(((index + 0.5) / count) * 1000) / 10;
}
