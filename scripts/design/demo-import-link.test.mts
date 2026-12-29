import { describe, expect, it } from "vitest";
import { IMPORT_LINK_DEMO_DIR, importLinkDemoPages, PAGES } from "./demo-import-link.mts";
import { DESIGN_ONLY_PAGES } from "./demo-routes.mts";

describe("import link design pages (#646)", () => {
  const pages = importLinkDemoPages("/repo");
  const ids = new Set(PAGES.map((p) => p.id));

  it("every internal link leads to a generated page", () => {
    for (const [file, html] of Object.entries(pages)) {
      for (const m of html.matchAll(/href="(\/repo[^"]*)"/g)) {
        const href = m[1];
        if (href === "/repo/" || href.endsWith(".css")) continue;
        expect(ids.has(href.replace(`/repo/${IMPORT_LINK_DEMO_DIR}/`, "")), `${file}: ${href}`).toBe(true);
      }
    }
  });

  it("the route list names exactly the generated pages", () => {
    expect(new Set(DESIGN_ONLY_PAGES.filter((p) => p.path.startsWith(`/${IMPORT_LINK_DEMO_DIR}/`)).map((p) => p.path.replace(`/${IMPORT_LINK_DEMO_DIR}/`, "")))).toEqual(ids);
  });

  it("uses only fake data", () => {
    for (const html of Object.values(pages)) {
      expect(html).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
      expect(html).not.toMatch(/(?<![\d.])0\d{2,3}[ .]?\d{3}[ .]?\d{3,4}\b/);
    }
  });

  it("each role sees the entry and only the kinds it may import", () => {
    for (const r of ["owner", "hr", "sales", "accountant"]) expect(pages[`${IMPORT_LINK_DEMO_DIR}/menu-${r}.html`]).toContain(">Nhập từ Excel</a>");
    const hr = pages[`${IMPORT_LINK_DEMO_DIR}/menu-hr.html`];
    expect(hr).toContain("<li>Giáo viên</li>");
    expect(hr).not.toContain("<li>Phòng học</li>");
    expect(hr).not.toContain(">Học viên</a>");
    // Sales: the `import`, tuition and classes rights, but not teachers, rooms or the syllabus.
    const sales = pages[`${IMPORT_LINK_DEMO_DIR}/menu-sales.html`];
    for (const k of ["Học viên và phụ huynh", "Ghi danh (", "Lịch sử thanh toán", "Lớp học và danh sách lớp"]) expect(sales).toContain(`<li>${k}`);
    for (const k of ["Giáo viên", "Phòng học", "Chương trình học"]) expect(sales).not.toContain(`<li>${k}`);
    expect(pages[`${IMPORT_LINK_DEMO_DIR}/menu-accountant.html`]).toContain("<li>Lịch sử thanh toán");
  });
});
