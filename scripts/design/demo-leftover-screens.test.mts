import { describe, expect, it } from "vitest";
import { PAGES, LEFTOVER_SCREENS_DEMO_DIR, leftoverScreensDemoPages } from "./demo-leftover-screens.mts";
import { DESIGN_ONLY_PAGES } from "./demo-routes.mts";

describe("leftover screens design pages (#553)", () => {
  const pages = leftoverScreensDemoPages("/repo");
  const ids = new Set(PAGES.map((p) => p.id));
  const html = (id: string) => pages[`${LEFTOVER_SCREENS_DEMO_DIR}/${id}.html`];

  it("every internal link leads to a generated page", () => {
    for (const [file, h] of Object.entries(pages)) {
      for (const m of h.matchAll(/href="(\/repo[^"]*)"/g)) {
        const href = m[1];
        if (href === "/repo/" || href.endsWith(".css")) continue;
        expect(ids.has(href.replace(`/repo/${LEFTOVER_SCREENS_DEMO_DIR}/`, "")), `${file}: ${href}`).toBe(true);
      }
    }
  });

  it("the route list names exactly the generated pages", () => {
    const listed = DESIGN_ONLY_PAGES.filter((p) => p.path.startsWith(`/${LEFTOVER_SCREENS_DEMO_DIR}/`)).map((p) => p.path.replace(`/${LEFTOVER_SCREENS_DEMO_DIR}/`, ""));
    expect(new Set(listed)).toEqual(ids);
  });

  it("uses only fake data: no phone numbers or e-mail addresses", () => {
    for (const h of Object.values(pages)) {
      expect(h).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
      expect(h).not.toMatch(/(?<![\d.])0\d{2,3}[ .]?\d{3}[ .]?\d{3,4}\b/);
    }
  });

  it("all-day leave reads Cả ngày after, 00:00–24:00 before", () => {
    expect(html("allday-before")).toContain("00:00–24:00");
    expect(html("allday-after")).not.toContain("00:00–24:00");
    expect(html("allday-after")).toContain("Cả ngày");
  });

  it("sales and accountants see Bận with no Nghỉ block after", () => {
    for (const id of ["busy-after", "busy-accountant-after"]) {
      expect(html(id)).toContain("lf-busy");
      expect(html(id)).not.toContain("lf-leave");
    }
    expect(html("busy-before")).not.toContain("lf-busy");
  });

  it("the shared make-up list shows course and level only after", () => {
    expect(html("makeup-after")).toContain("Khóa học: Giao tiếp B1 (Mẫu)");
    expect(html("makeup-after")).toContain("Trình độ: A2");
    expect(html("makeup-before")).not.toContain("Khóa học:");
  });

  it("the class form has two capacity warnings before and one after", () => {
    expect(html("class-form-before").match(/notice notice-warn/g)).toHaveLength(2);
    expect(html("class-form-after").match(/notice notice-warn/g)).toHaveLength(1);
  });

  it("the class form adds no reason field (the app only warns and saves)", () => {
    for (const id of ["class-form-before", "class-form-after"]) expect(html(id)).not.toContain("Lý do");
  });
});
