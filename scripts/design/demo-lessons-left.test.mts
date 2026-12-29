import { describe, expect, it } from "vitest";
import { LESSONS_LEFT_DEMO_DIR, PAGES, lessonsLeftDemoPages } from "./demo-lessons-left.mts";
import { DESIGN_ONLY_PAGES } from "./demo-routes.mts";

describe("lessons-left design pages (#638)", () => {
  const pages = lessonsLeftDemoPages("/repo");
  const ids = new Set(PAGES.map((p) => p.id));

  it("every internal link leads to a generated page", () => {
    for (const [file, html] of Object.entries(pages)) {
      for (const m of html.matchAll(/href="(\/repo[^"]*)"/g)) {
        if (m[1] === "/repo/" || m[1].endsWith(".css")) continue;
        expect(ids.has(m[1].replace(`/repo/${LESSONS_LEFT_DEMO_DIR}/`, "")), `${file}: ${m[1]}`).toBe(true);
      }
    }
  });

  it("the route list names exactly the generated pages", () => {
    expect(new Set(DESIGN_ONLY_PAGES.filter((p) => p.path.startsWith(`/${LESSONS_LEFT_DEMO_DIR}/`)).map((p) => p.path.replace(`/${LESSONS_LEFT_DEMO_DIR}/`, "")))).toEqual(ids);
  });

  it("the new field is only in the after pages, and read-only for a branch manager", () => {
    expect(pages[`${LESSONS_LEFT_DEMO_DIR}/before.html`]).not.toContain("khi còn từ số buổi này trở xuống");
    expect(pages[`${LESSONS_LEFT_DEMO_DIR}/after.html`]).toContain("khi còn từ số buổi này trở xuống");
    const manager = pages[`${LESSONS_LEFT_DEMO_DIR}/after-manager.html`];
    expect(manager).toMatch(/id="r3"[^>]*disabled/);
    expect(manager).not.toContain("oa-save");
  });

  it("uses only fake data: no phone numbers or e-mail addresses", () => {
    for (const html of Object.values(pages)) {
      expect(html).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
      expect(html).not.toMatch(/(?<![\d.])0\d{2,3}[ .]?\d{3}[ .]?\d{3,4}\b/);
    }
  });
});
