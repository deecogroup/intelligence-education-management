import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PAGES, ROSTER_CLASH_DEMO_DIR, rosterClashDemoPages } from "./demo-roster-clash.mts";
import { DESIGN_ONLY_PAGES } from "./demo-routes.mts";

describe("roster clash design pages (#604)", () => {
  const pages = rosterClashDemoPages("/repo");
  const ids = new Set(PAGES.map((p) => p.id));

  it("every internal link leads to a generated page", () => {
    for (const [file, html] of Object.entries(pages)) {
      for (const m of html.matchAll(/href="(\/repo[^"]*)"/g)) {
        const href = m[1];
        if (href === "/repo/" || href.endsWith(".css")) continue;
        expect(ids.has(href.replace(`/repo/${ROSTER_CLASH_DEMO_DIR}/`, "")), `${file}: ${href}`).toBe(true);
      }
    }
  });

  it("the route list names exactly the generated pages", () => {
    expect(new Set(DESIGN_ONLY_PAGES.filter((p) => p.path.startsWith(`/${ROSTER_CLASH_DEMO_DIR}/`)).map((p) => p.path.replace(`/${ROSTER_CLASH_DEMO_DIR}/`, "")))).toEqual(ids);
  });

  it("uses only fake data: no phone numbers or e-mail addresses", () => {
    for (const html of Object.values(pages)) {
      expect(html).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
      expect(html).not.toMatch(/(?<![\d.])0\d{2,3}[ .]?\d{3}[ .]?\d{3,4}\b/);
    }
  });

  it("states that options A and B are still open and the demo shows only C", () => {
    for (const html of Object.values(pages)) {
      expect(html).toContain("A. Giữ nguyên");
      expect(html).toContain("B. Hiện trùng lịch và cho tiếp tục");
    }
  });

  it("before has no clash panel; the front desk is told to ask a manager; the manager picks a reason", () => {
    const f = (id: string) => pages[`${ROSTER_CLASH_DEMO_DIR}/${id}.html`];
    expect(f("before")).not.toContain("Trùng lịch");
    expect(f("after")).toContain("Vui lòng nhờ quản lý chi nhánh hoặc chủ trung tâm xếp lớp này.");
    expect(f("after")).toContain("Tư vấn viên (Mẫu)");
    for (const html of Object.values(pages)) expect(html).not.toContain("Lễ tân");
    expect(f("after")).toContain("disabled");
    expect(f("after-manager")).toContain("Lý do vẫn xếp lớp");
    expect(f("after-result")).toContain("Đã thêm 1 học viên vào lớp.");
  });

  it("reuses wording that exists in messages/vi.json", () => {
    const vi = readFileSync(new URL("../../messages/vi.json", import.meta.url), "utf8");
    for (const s of ["Cần quản lý xác nhận", "Phụ huynh đồng ý", "Sắp xếp tạm thời", "Quyết định của quản lý", "Chọn lý do", "Ngày vào lớp"]) expect(vi).toContain(`"${s}"`);
    expect(vi).toContain("Vui lòng nhờ quản lý chi nhánh hoặc chủ trung tâm lưu lớp này.");
  });

  it("the strip and the A/B/C notice come before the dialog and sit outside the stage that holds it", () => {
    for (const html of Object.values(pages)) {
      const stage = html.indexOf('class="rc-stage"');
      expect(html.indexOf('class="rc-top"')).toBeGreaterThan(-1);
      expect(html.indexOf("A. Giữ nguyên")).toBeLessThan(stage);
      if (html.includes('class="scrim"')) expect(html.indexOf('class="scrim"')).toBeGreaterThan(stage);
    }
  });

  it("the landing page links all four pages", () => {
    const landing = readFileSync(new URL("./demo/index.html", import.meta.url), "utf8");
    for (const id of ids) expect(landing, id).toContain(`{{BASE}}/${ROSTER_CLASH_DEMO_DIR}/${id}"`);
  });
});
