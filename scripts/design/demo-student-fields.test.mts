import { describe, expect, it } from "vitest";
import { PAGES, STUDENT_FIELDS_DEMO_DIR, studentFieldsDemoPages } from "./demo-student-fields.mts";
import { DESIGN_ONLY_PAGES } from "./demo-routes.mts";

describe("custom student fields design pages (#172)", () => {
  const pages = studentFieldsDemoPages("/repo");
  const ids = new Set(PAGES.map((p) => p.id));
  const page = (id: string) => pages[`${STUDENT_FIELDS_DEMO_DIR}/${id}.html`];

  it("every internal link leads to a generated page", () => {
    for (const [file, html] of Object.entries(pages)) {
      for (const m of html.matchAll(/href="(\/repo[^"]*)"/g)) {
        const href = m[1];
        if (href === "/repo/" || href.endsWith(".css")) continue;
        expect(ids.has(href.replace(`/repo/${STUDENT_FIELDS_DEMO_DIR}/`, "")), `${file}: ${href}`).toBe(true);
      }
    }
  });

  it("the route list names exactly the generated pages", () => {
    expect(new Set(DESIGN_ONLY_PAGES.filter((p) => p.path.startsWith(`/${STUDENT_FIELDS_DEMO_DIR}/`)).map((p) => p.path.replace(`/${STUDENT_FIELDS_DEMO_DIR}/`, "")))).toEqual(ids);
  });

  it("uses only fake data", () => {
    for (const html of Object.values(pages)) {
      expect(html).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
      expect(html).not.toMatch(/(?<![\d.])0\d{2,3}[ .]?\d{3}[ .]?\d{3,4}\b/);
    }
  });

  it("uses the glossary words: Gỡ trường and Dùng lại trường, never xóa", () => {
    expect(page("settings-remove")).toContain("Gỡ trường");
    expect(page("settings-removed")).toContain("Dùng lại trường");
    for (const html of Object.values(pages)) expect(html).not.toMatch(/\b[Xx]óa\b/);
  });

  it("the teacher roster shows only the fields visible to teachers, the HR list only those visible to HR", () => {
    const t = page("teacher-roster");
    expect(t).toContain("Ca học ở trường");
    expect(t).toContain("Tên gọi ở nhà");
    expect(t).not.toContain("Số anh chị em");
    expect(t).not.toContain("Ngày nhập học ở trường");
    const hr = page("hr-attendance");
    expect(hr).toContain("Số anh chị em");
    expect(hr).not.toContain("Tên gọi ở nhà");
    expect(hr).not.toContain("Ngày nhập học ở trường");
  });
});
