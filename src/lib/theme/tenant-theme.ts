import { safeLogoUrl } from "@/lib/tenancy/brand";
import { ensureContrast, hueOf, isHexColor, lighten, normalizeHex, readableOn, saturationOf } from "./contrast";

/**
 * Branding a tenant can set. Schema v1 (#3) stores `logo_url` and
 * `primary_color` on the `tenant` row; a secondary color needs a column
 * (ask the architect) and is optional here. getTenantTheme() reads it for the
 * center resolved from the subdomain (#4); the root domain uses the default.
 */
export type TenantBranding = {
  /** Center name shown next to the logo. Falls back to the app name. */
  name?: string | null;
  /** https URL or a same-origin path starting with "/". */
  logoUrl?: string | null;
  primaryColor?: string | null;
  secondaryColor?: string | null;
};

export const THEME_TOKENS = [
  "background",
  "foreground",
  "card",
  "card-foreground",
  "popover",
  "popover-foreground",
  "primary",
  "primary-foreground",
  "primary-text",
  "secondary",
  "secondary-foreground",
  "muted",
  "muted-foreground",
  "accent",
  "accent-foreground",
  "destructive",
  "destructive-foreground",
  "success",
  "success-foreground",
  "warning",
  "warning-foreground",
  "border",
  "input",
  "ring",
  "chart-1",
  "chart-2",
  "chart-3",
  "chart-4",
  "chart-5",
  "chart-neutral",
] as const;

export type ThemeToken = (typeof THEME_TOKENS)[number];
export type ThemeColors = Record<ThemeToken, string>;

export type ResolvedTheme = {
  name: string | null;
  logoUrl: string | null;
  colors: ThemeColors;
  /** True when the tenant's own colors were used (not the neutral default). */
  branded: boolean;
};

const WHITE = "#ffffff";
const INK = "#0f172a";

/** Neutral default used when a tenant has no colors, or invalid ones. */
export const DEFAULT_PRIMARY = "#1d4ed8";

const BASE: Omit<
  ThemeColors,
  | "primary"
  | "primary-foreground"
  | "primary-text"
  | "secondary"
  | "secondary-foreground"
  | "accent"
  | "accent-foreground"
  | "ring"
  | "chart-1"
  | "chart-2"
  | "chart-3"
  | "chart-4"
  | "chart-5"
  | "chart-neutral"
> = {
  background: WHITE,
  foreground: INK,
  card: WHITE,
  "card-foreground": INK,
  popover: WHITE,
  "popover-foreground": INK,
  muted: "#f1f5f9",
  "muted-foreground": "#475569",
  destructive: "#b91c1c",
  "destructive-foreground": WHITE,
  success: "#15803d",
  "success-foreground": WHITE,
  warning: "#b45309",
  "warning-foreground": WHITE,
  border: "#e2e8f0",
  input: "#94a3b8",
};

// Chart series colours (issue #300, ADR 0014 amendment 1). chart-1 is the tenant's primary text colour,
// chart-neutral a slate; chart-2..5 are the first four hues below that are at least 35 degrees from the
// primary's hue (none skipped for a grey primary), each at least 3:1 on the background (WCAG 1.4.11); the fixed hues are at least 35 degrees apart and 4.5:1 on white.
export const CHART_HUES = ["#0f766e", "#c2410c", "#7c3aed", "#be185d", "#4d7c0f"] as const;
const CHART_NEUTRAL = "#475569";
export const MIN_HUE_DISTANCE = 35;

function hueDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

function chartColors(primaryText: string, background: string): Pick<ThemeColors, "chart-1" | "chart-2" | "chart-3" | "chart-4" | "chart-5" | "chart-neutral"> {
  const grey = saturationOf(primaryText) < 0.15;
  const hue = hueOf(primaryText);
  const usable = CHART_HUES.filter((c) => grey || hueDistance(hueOf(c), hue) >= MIN_HUE_DISTANCE);
  // Rarely fewer than four remain (e.g. an orange primary skips two): top up with the skipped hues, farthest first.
  const skipped = CHART_HUES.filter((c) => !usable.includes(c)).sort((a, b) => hueDistance(hueOf(b), hue) - hueDistance(hueOf(a), hue));
  const [c2, c3, c4, c5] = [...usable, ...skipped].slice(0, 4).map((c) => ensureContrast(c, background, 3));
  return { "chart-1": primaryText, "chart-2": c2, "chart-3": c3, "chart-4": c4, "chart-5": c5, "chart-neutral": CHART_NEUTRAL };
}

function buildColors(primaryInput: string, secondaryInput: string | null): ThemeColors {
  const primary = normalizeHex(primaryInput);
  const secondary = secondaryInput ? normalizeHex(secondaryInput) : "#f1f5f9";
  const accent = lighten(primary, 0.9);
  const primaryText = ensureContrast(primary, WHITE);
  return {
    ...BASE,
    primary,
    "primary-foreground": readableOn(primary, WHITE, INK),
    // Primary used as text (links, active nav) on the white background.
    "primary-text": primaryText,
    ...chartColors(primaryText, WHITE),
    secondary,
    "secondary-foreground": readableOn(secondary, WHITE, INK),
    accent,
    "accent-foreground": ensureContrast(primary, accent),
    ring: primary,
  };
}

export const DEFAULT_COLORS: ThemeColors = buildColors(DEFAULT_PRIMARY, null);

/** Turn a tenant's branding settings into theme colors, falling back safely. */
export function resolveTheme(branding: TenantBranding | null | undefined): ResolvedTheme {
  const primary = isHexColor(branding?.primaryColor) ? branding.primaryColor : null;
  const secondary = isHexColor(branding?.secondaryColor) ? branding.secondaryColor : null;
  return {
    name: branding?.name?.trim() || null,
    // The shared rule for tenant logos (https or a same-origin path), also used by the
    // suspended-center page.
    logoUrl: safeLogoUrl(branding?.logoUrl) ?? null,
    colors: primary ? buildColors(primary, secondary) : DEFAULT_COLORS,
    branded: primary !== null,
  };
}

/** CSS custom properties (`--primary` etc.) to put on a wrapper's style. */
export function themeCssVars(colors: ThemeColors): Record<`--${ThemeToken}`, string> {
  return Object.fromEntries(THEME_TOKENS.map((t) => [`--${t}`, colors[t]])) as Record<
    `--${ThemeToken}`,
    string
  >;
}

/** The same variables as a CSS declaration list, for a `:root` rule. */
export function themeCssText(colors: ThemeColors): string {
  return THEME_TOKENS.map((t) => `--${t}:${normalizeHex(colors[t])};`).join("");
}
