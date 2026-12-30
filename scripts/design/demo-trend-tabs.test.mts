import { describe, expect, it } from "vitest";
import {
  PAGES,
  TABS_DEMO_DIR,
  TREND_DEMO_DIR,
  chart,
  scaleAfter,
  scaleBefore,
  trendTabsDemoPages,
} from "./demo-trend-tabs.mts";
import { DESIGN_ONLY_PAGES } from "./demo-routes.mts";

describe("trend scale proposal (#642)", () => {
  it("with no negative value the axis is exactly today's axis", () => {
    for (const v of [
      [0, 0],
      [3, 8, 12],
      [11, 14, 16, 48],
      [1_250, 0, 4_000],
    ])
      expect(scaleAfter(v)).toEqual(scaleBefore(v));
  });
  it("with a negative value it gets round ticks below zero and zero stays a tick", () => {
    const s = scaleAfter([11, 14, -8, 48]);
    expect(s.ticks).toEqual([-20, 0, 20, 40, 60]);
    expect(s.lo).toBeLessThan(-8);
    expect(s.hi).toBeGreaterThanOrEqual(48);
    expect(s.ticks).toContain(0);
    const steps = new Set(s.ticks.slice(1).map((t, i) => t - s.ticks[i]));
    expect(steps.size).toBe(1);
  });
  it("a value just below zero still gets a tick below it", () => {
    const s = scaleAfter([5, -0.5]);
    expect(s.lo).toBeLessThanOrEqual(-0.5);
    expect(s.ticks).toContain(0);
  });
});

describe("trend and tabs design pages (#642, #643)", () => {
  const pages = trendTabsDemoPages("/repo");
  it("route list names exactly the generated pages", () => {
    const listed = DESIGN_ONLY_PAGES.filter(
      (p) =>
        p.path.startsWith(`/${TREND_DEMO_DIR}/`) ||
        p.path.startsWith(`/${TABS_DEMO_DIR}/`),
    ).map((p) => p.path);
    expect(new Set(listed)).toEqual(
      new Set(PAGES.map((p) => `/${p.dir}/${p.id}`)),
    );
    expect(Object.keys(pages).length).toBe(PAGES.length);
  });
  it("every internal link leads to a generated page", () => {
    const ok = new Set(PAGES.map((p) => `/repo/${p.dir}/${p.id}`));
    for (const html of Object.values(pages)) {
      for (const m of html.matchAll(/href="(\/repo[^"]*)"/g)) {
        if (m[1] === "/repo/" || m[1].endsWith(".css")) continue;
        expect(ok.has(m[1]), m[1]).toBe(true);
      }
    }
  });
  it("the all-positive page draws the same chart before and after", () => {
    const html = pages[`${TREND_DEMO_DIR}/positive.html`];
    const ticks = [...html.matchAll(/data-ticks="([^"]*)"/g)].map((m) => m[1]);
    expect(ticks.length).toBe(2);
    expect(ticks[0]).toBe(ticks[1]);
    const strip = (c: string) => c.replace(/data-scale="\w+"/, "");
    const [a, b] = [
      ...html.matchAll(/<div class="tt-chart"[\s\S]*?<\/ol><\/div>/g),
    ].map((m) => strip(m[0]));
    expect(a).toBe(b);
  });
  it("the negative page only differs after: zero line, area to the zero line", () => {
    const html = pages[`${TREND_DEMO_DIR}/negative.html`];
    const [before, after] = [
      ...html.matchAll(/<div class="tt-chart"[\s\S]*?<\/ol><\/div>/g),
    ].map((m) => m[0]);
    expect(before).not.toContain('class="zero"');
    expect(after).toContain('class="zero"');
    expect(after).toContain("−20");
    expect(before).not.toMatch(/class="tt-y[^>]*>−/);
  });
  it("the last-tab page marks the last section as the active one, with the scroll script after only", () => {
    const html = pages[`${TABS_DEMO_DIR}/last.html`];
    expect(html.match(/data-scroll-active/g)?.length).toBe(1);
    expect(html.match(/aria-current="page"/g)?.length).toBeGreaterThanOrEqual(
      3,
    ); // two tab strips + the strip menu
    expect(chart([], true)).toContain("tt-chart");
  });
  it("no real names: only the fake center is used", () => {
    for (const html of Object.values(pages))
      expect(html).not.toMatch(/@|https?:\/\/(?!claude)/);
  });
});
