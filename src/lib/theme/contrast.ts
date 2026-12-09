// WCAG 2.x contrast helpers. Colors are 6-digit hex strings (#rrggbb).

export const AA_NORMAL_TEXT = 4.5;
export const AA_LARGE_TEXT = 3;

// Same rule as the database check on tenant colors: "#" plus six hex digits.
const HEX = /^#([0-9a-f]{6})$/i;

export function isHexColor(value: unknown): value is string {
  return typeof value === "string" && HEX.test(value.trim());
}

/** Normalise "#AABBCC" to "#aabbcc". Throws on anything else. */
export function normalizeHex(value: string): string {
  const match = HEX.exec(value.trim());
  if (!match) throw new Error(`Not a hex color: ${value}`);
  return `#${match[1].toLowerCase()}`;
}

function toRgb(hex: string): [number, number, number] {
  const h = normalizeHex(hex).slice(1);
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
}

function toHex([r, g, b]: [number, number, number]): string {
  return `#${[r, g, b].map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}`;
}

function channel(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = toRgb(hex).map(channel);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

export function meetsAA(foreground: string, background: string, largeText = false): boolean {
  return contrastRatio(foreground, background) >= (largeText ? AA_LARGE_TEXT : AA_NORMAL_TEXT);
}

/** Mix a color toward black (amount 0..1). */
export function darken(hex: string, amount: number): string {
  const [r, g, b] = toRgb(hex);
  const k = 1 - amount;
  return toHex([r * k, g * k, b * k]);
}

/** Mix a color toward white (amount 0..1). */
export function lighten(hex: string, amount: number): string {
  const [r, g, b] = toRgb(hex);
  return toHex([r + (255 - r) * amount, g + (255 - g) * amount, b + (255 - b) * amount]);
}

/** Pick whichever of the light or dark text color reads better on the background. */
export function readableOn(background: string, light = "#ffffff", dark = "#0f172a"): string {
  return contrastRatio(light, background) >= contrastRatio(dark, background) ? light : dark;
}

/**
 * Return a version of `color` that reaches AA against `background`, darkening
 * (or lightening, on a dark background) in small steps. Returns the color
 * unchanged when it already passes.
 */
export function ensureContrast(color: string, background: string, ratio = AA_NORMAL_TEXT): string {
  let current = normalizeHex(color);
  const towardDark = relativeLuminance(background) > 0.5;
  for (let step = 0; step < 40 && contrastRatio(current, background) < ratio; step++) {
    current = towardDark ? darken(current, 0.05) : lighten(current, 0.05);
  }
  return current;
}

/** Hue in degrees (0 to 360, HSL). 0 for greys. */
export function hueOf(hex: string): number {
  const [r, g, b] = toRgb(hex).map((c) => c / 255);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d === 0) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

/** HSL saturation, 0 (grey) to 1. */
export function saturationOf(hex: string): number {
  const [r, g, b] = toRgb(hex).map((c) => c / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d === 0) return 0;
  return d / (1 - Math.abs(max + min - 1));
}
