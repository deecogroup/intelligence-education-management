import { describe, expect, it } from "vitest";
import { OVERVIEW_DEMO_DIR, PAGES, overviewDemoPages } from "./demo-owner-overview-students.mts";
import { DESIGN_ONLY_PAGES } from "./demo-routes.mts";

describe("owner students and growth overview design pages (#157)", () => {
  const pages = overviewDemoPages("/repo");
  const ids = new Set(PAGES.map((p) => p.id));
  const page = (id: string) => pages[`${OVERVIEW_DEMO_DIR}/${id}.html`];

  it("every internal link leads to a generated page or the money overview", () => {
    for (const [file, html] of Object.entries(pages)) {
      for (const m of html.matchAll(/href="(\/repo[^"]*)"/g)) {
        const href = m[1];
        if (href === "/repo/" || href === "/repo/staff/overview/money" || href.endsWith(".css")) continue;
        expect(ids.has(href.replace(`/repo/${OVERVIEW_DEMO_DIR}/`, "")), `${file}: ${href}`).toBe(true);
      }
    }
  });

  it("the route list names exactly the generated pages", () => {
    expect(new Set(DESIGN_ONLY_PAGES.filter((p) => p.path.startsWith(`/${OVERVIEW_DEMO_DIR}/`)).map((p) => p.path.replace(`/${OVERVIEW_DEMO_DIR}/`, "")))).toEqual(ids);
  });

  it("uses only fake data: no phone numbers or e-mail addresses", () => {
    for (const html of Object.values(pages)) {
      expect(html).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
      expect(html).not.toMatch(/\b0\d{2,3}[ .]?\d{3}[ .]?\d{3,4}\b/);
    }
  });

  it("the branch manager sees one branch and no branch comparison", () => {
    expect(page("owner")).toContain("So sánh chi nhánh");
    expect(page("manager")).not.toContain("So sánh chi nhánh");
    expect(page("manager")).not.toContain("Chi nhánh 2");
  });

  it("the current month is marked Tạm tính and the finished month is not", () => {
    expect(page("current-month")).toContain("Tháng hiện tại chưa kết thúc");
    expect(page("current-month")).toContain("Tạm tính");
    expect(page("owner")).not.toContain("Tạm tính</span>");
  });

  it("the help page has every Giải thích open; no commission amount is shown", () => {
    expect(page("help").match(/<details class="ov-help" open>/g)?.length).toBeGreaterThanOrEqual(6);
    expect(page("owner")).not.toMatch(/hoa hồng \d/i);
  });
});
