import { describe, expect, it } from "vitest";
import { IMPORT_SCHEDULE_DEMO_DIR, importScheduleDemoPages, PAGES } from "./demo-import-schedule.mts";
import { DESIGN_ONLY_PAGES } from "./demo-routes.mts";

describe("import of teachers, rooms and classes design pages (#177)", () => {
  const pages = importScheduleDemoPages("/repo");
  const ids = new Set(PAGES.map((p) => p.id));

  it("every internal link leads to a generated page", () => {
    for (const [file, html] of Object.entries(pages)) {
      for (const m of html.matchAll(/href="(\/repo[^"]*)"/g)) {
        const href = m[1];
        if (href === "/repo/" || href.endsWith(".css")) continue;
        expect(ids.has(href.replace(`/repo/${IMPORT_SCHEDULE_DEMO_DIR}/`, "")), `${file}: ${href}`).toBe(true);
      }
    }
  });

  it("the route list names exactly the generated pages", () => {
    expect(new Set(DESIGN_ONLY_PAGES.filter((p) => p.path.startsWith(`/${IMPORT_SCHEDULE_DEMO_DIR}/`)).map((p) => p.path.replace(`/${IMPORT_SCHEDULE_DEMO_DIR}/`, "")))).toEqual(ids);
  });

  it("uses only fake data", () => {
    for (const html of Object.values(pages)) {
      expect(html).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
      expect(html).not.toMatch(/(?<![\d.])0\d{2,3}[ .]?\d{3}[ .]?\d{3,4}\b/);
    }
  });

  it("a candidate never shows a phone number or email", () => {
    const html = pages[`${IMPORT_SCHEDULE_DEMO_DIR}/teachers-check.html`];
    expect(html).toContain("Trùng số điện thoại");
    expect(html).not.toMatch(/\d{6,}/);
  });

  it("HR sees the teacher kind only; the unreadable schedule shows the original text", () => {
    const hr = pages[`${IMPORT_SCHEDULE_DEMO_DIR}/upload-hr.html`];
    expect(hr).toContain("<option selected>Giáo viên</option>");
    expect(hr).not.toContain("Phòng học</option>");
    expect(pages[`${IMPORT_SCHEDULE_DEMO_DIR}/classes-schedule-fix.html`]).toContain("T2 đến T6 18:00-19:30");
  });

  it("the sales clash page says who can continue; the owner page asks for a reason", () => {
    expect(pages[`${IMPORT_SCHEDULE_DEMO_DIR}/classes-clash-sales.html`]).toContain("nhờ quản lý chi nhánh hoặc chủ trung tâm");
    expect(pages[`${IMPORT_SCHEDULE_DEMO_DIR}/classes-clash-owner.html`]).toContain("Giáo viên đồng ý");
  });
});
