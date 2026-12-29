import { describe, expect, it } from "vitest";
import { MERGE_HINT_DEMO_DIR, mergeHintDemoPages, PAGES } from "./demo-merge-hint.mts";
import { DESIGN_ONLY_PAGES } from "./demo-routes.mts";

describe("merge preview hint design pages (#651)", () => {
  const pages = mergeHintDemoPages("/repo");
  const ids = new Set(PAGES.map((p) => p.id));
  const page = (id: string) => pages[`${MERGE_HINT_DEMO_DIR}/${id}.html`];

  it("every internal link leads to a generated page", () => {
    for (const [file, html] of Object.entries(pages)) {
      for (const m of html.matchAll(/href="(\/repo[^"]*)"/g)) {
        const href = m[1];
        if (href === "/repo/" || href.endsWith(".css")) continue;
        expect(ids.has(href.replace(`/repo/${MERGE_HINT_DEMO_DIR}/`, "")), `${file}: ${href}`).toBe(true);
      }
    }
  });

  it("the route list names exactly the generated pages", () => {
    expect(new Set(DESIGN_ONLY_PAGES.filter((p) => p.path.startsWith(`/${MERGE_HINT_DEMO_DIR}/`)).map((p) => p.path.replace(`/${MERGE_HINT_DEMO_DIR}/`, "")))).toEqual(ids);
  });

  it("shows the hint when the extra fields differ and not when they are identical", () => {
    expect(page("differ")).toContain('data-testid="merge-custom-hint"');
    expect(page("same")).not.toContain("merge-custom-hint");
    expect(page("same")).not.toContain("chỉ một hồ sơ có");
  });

  it("never names a removed field and uses only fake data", () => {
    for (const html of Object.values(pages)) {
      expect(html).not.toMatch(/đã gỡ/i);
      expect(html).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
      expect(html).not.toMatch(/(?<![\d.])0\d{2,3}[ .]?\d{3}[ .]?\d{3,4}\b/);
    }
  });
});
