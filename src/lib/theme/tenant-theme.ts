import { ensureContrast, isHexColor, lighten, normalizeHex, readableOn } from "./contrast";

/**
 * Branding a tenant can set. Schema v1 (#3) stores `logo_url` and
 * `primary_color` on the `tenant` row; a secondary color needs a column
 * (ask the architect) and is optional here. Until the tenant is resolved from
 * the subdomain (#4), every page uses the default.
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

function buildColors(primaryInput: string, secondaryInput: string | null): ThemeColors {
  const primary = normalizeHex(primaryInput);
  const secondary = secondaryInput ? normalizeHex(secondaryInput) : "#f1f5f9";
  const accent = lighten(primary, 0.9);
  return {
    ...BASE,
    primary,
    "primary-foreground": readableOn(primary, WHITE, INK),
    // Primary used as text (links, active nav) on the white background.
    "primary-text": ensureContrast(primary, WHITE),
    secondary,
    "secondary-foreground": readableOn(secondary, WHITE, INK),
    accent,
    "accent-foreground": ensureContrast(primary, accent),
    ring: primary,
  };
}

export const DEFAULT_COLORS: ThemeColors = buildColors(DEFAULT_PRIMARY, null);

function safeLogoUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
  try {
    return new URL(trimmed).protocol === "https:" ? trimmed : null;
  } catch {
    return null;
  }
}

/** Turn a tenant's branding settings into theme colors, falling back safely. */
export function resolveTheme(branding: TenantBranding | null | undefined): ResolvedTheme {
  const primary = isHexColor(branding?.primaryColor) ? branding.primaryColor : null;
  const secondary = isHexColor(branding?.secondaryColor) ? branding.secondaryColor : null;
  return {
    name: branding?.name?.trim() || null,
    logoUrl: safeLogoUrl(branding?.logoUrl),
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
