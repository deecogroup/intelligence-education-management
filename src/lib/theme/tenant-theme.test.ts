import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contrastRatio, hueOf, meetsAA } from "./contrast";
import {
  CHART_HUES,
  DEFAULT_COLORS,
  MIN_HUE_DISTANCE,
  resolveTheme,
  THEME_TOKENS,
  themeCssText,
  themeCssVars,
  type ThemeColors,
} from "./tenant-theme";

// Every text/background pair the components use.
const TEXT_PAIRS: [keyof ThemeColors, keyof ThemeColors][] = [
  ["foreground", "background"],
  ["card-foreground", "card"],
  ["popover-foreground", "popover"],
  ["primary-foreground", "primary"],
  ["primary-text", "background"],
  ["secondary-foreground", "secondary"],
  ["muted-foreground", "muted"],
  ["muted-foreground", "background"],
  ["accent-foreground", "accent"],
  ["destructive-foreground", "destructive"],
  ["destructive", "background"],
  ["success-foreground", "success"],
  ["warning-foreground", "warning"],
];

function expectAccessible(colors: ThemeColors) {
  for (const [fg, bg] of TEXT_PAIRS) {
    expect(meetsAA(colors[fg], colors[bg]), `${fg} on ${bg}: ${colors[fg]} / ${colors[bg]}`).toBe(true);
  }
}

describe("resolveTheme", () => {
  it("uses the neutral default without branding", () => {
    const theme = resolveTheme(null);
    expect(theme.branded).toBe(false);
    expect(theme.colors).toEqual(DEFAULT_COLORS);
    expect(theme.logoUrl).toBeNull();
    expect(theme.name).toBeNull();
  });

  it("applies a tenant's logo, name and colors", () => {
    const theme = resolveTheme({
      name: " Trung tâm Mẫu ",
      logoUrl: "https://cdn.example.com/logo.png",
      primaryColor: "#0F766E",
      secondaryColor: "#fde68a",
    });
    expect(theme.branded).toBe(true);
    expect(theme.name).toBe("Trung tâm Mẫu");
    expect(theme.logoUrl).toBe("https://cdn.example.com/logo.png");
    expect(theme.colors.primary).toBe("#0f766e");
    expect(theme.colors.secondary).toBe("#fde68a");
    expect(theme.colors["secondary-foreground"]).toBe("#0f172a");
  });

  it("falls back to the default on invalid colors and drops unsafe logo URLs", () => {
    const theme = resolveTheme({
      primaryColor: "red;} body{display:none",
      logoUrl: "javascript:alert(1)",
    });
    expect(theme.branded).toBe(false);
    expect(theme.colors).toEqual(DEFAULT_COLORS);
    expect(theme.logoUrl).toBeNull();
    expect(resolveTheme({ logoUrl: "http://insecure.example.com/x.png" }).logoUrl).toBeNull();
    expect(resolveTheme({ logoUrl: "//evil.example.com/x.png" }).logoUrl).toBeNull();
    expect(resolveTheme({ logoUrl: "/sample/logo.svg" }).logoUrl).toBe("/sample/logo.svg");
  });

  it("meets WCAG AA for the default theme", () => {
    expectAccessible(DEFAULT_COLORS);
  });

  it("meets WCAG AA for any tenant primary and secondary color", () => {
    const samples = [
      "#ffffff", "#000000", "#ffff00", "#fbbf24", "#22c55e", "#06b6d4", "#e11d48",
      "#7c3aed", "#0f766e", "#808080", "#ff00ff", "#f97316", "#a3e635", "#1e3a8a",
    ];
    for (const primaryColor of samples) {
      for (const secondaryColor of samples) {
        expectAccessible(resolveTheme({ primaryColor, secondaryColor }).colors);
      }
    }
  });

  it("produces CSS variables for every token", () => {
    const vars = themeCssVars(DEFAULT_COLORS);
    expect(Object.keys(vars)).toHaveLength(THEME_TOKENS.length);
    expect(vars["--primary"]).toBe(DEFAULT_COLORS.primary);
    expect(themeCssText(DEFAULT_COLORS)).toContain(`--primary:${DEFAULT_COLORS.primary};`);
  });

  it("keeps globals.css defaults in sync with DEFAULT_COLORS", () => {
    const css = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");
    for (const token of THEME_TOKENS) {
      expect(css, token).toContain(`--${token}: ${DEFAULT_COLORS[token]};`);
    }
  });

  const CHART_TOKENS = ["chart-1", "chart-2", "chart-3", "chart-4", "chart-5", "chart-neutral"] as const;

  it("gives every chart color 3:1 on the background and keeps them distinct", () => {
    const primaries = [null, "#0f766e", "#f97316", "#808080", "#ffff99", "#000000", "#e11d48", "#7c3aed", "#a16207"];
    for (const primaryColor of primaries) {
      const colors = resolveTheme({ primaryColor }).colors;
      for (const token of CHART_TOKENS) {
        expect(contrastRatio(colors[token], colors.background), `${token} for ${primaryColor}`).toBeGreaterThanOrEqual(3);
      }
      expect(new Set(CHART_TOKENS.map((t) => colors[t])).size, `distinct for ${primaryColor}`).toBe(CHART_TOKENS.length);
    }
  });

  it("keeps the fixed chart hues apart and readable as text on white", () => {
    for (const [i, a] of CHART_HUES.entries()) {
      expect(contrastRatio(a, "#ffffff"), a).toBeGreaterThanOrEqual(4.5);
      for (const b of CHART_HUES.slice(i + 1)) {
        const d = Math.abs(hueOf(a) - hueOf(b));
        expect(Math.min(d, 360 - d), `${a} vs ${b}`).toBeGreaterThanOrEqual(MIN_HUE_DISTANCE);
      }
    }
  });

  it("uses the primary text color as chart-1 and skips hues close to it", () => {
    const teal = resolveTheme({ primaryColor: "#0f766e" }).colors;
    expect(teal["chart-1"]).toBe(teal["primary-text"]);
    for (const token of ["chart-2", "chart-3", "chart-4", "chart-5"] as const) {
      const d = Math.abs(hueOf(teal[token]) - hueOf(teal["primary-text"]));
      expect(Math.min(d, 360 - d), token).toBeGreaterThanOrEqual(MIN_HUE_DISTANCE);
    }
    expect(DEFAULT_COLORS["chart-2"]).toBe("#0f766e");
  });
});
