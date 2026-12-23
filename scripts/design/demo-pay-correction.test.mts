import { describe, expect, it } from "vitest";
import { PAGES, PAY_CORRECTION_DEMO_DIR, payCorrectionDemoPages } from "./demo-pay-correction.mts";
import { DESIGN_ONLY_PAGES } from "./demo-routes.mts";

describe("pay correction design pages (#317)", () => {
  const pages = payCorrectionDemoPages("/repo");
  const ids = new Set(PAGES.map((p) => p.id));

  it("every internal link leads to a generated page", () => {
    for (const [file, html] of Object.entries(pages)) {
      for (const m of html.matchAll(/href="(\/repo[^"]*)"/g)) {
        const href = m[1];
        if (href === "/repo/" || href.endsWith(".css")) continue;
        expect(ids.has(href.replace(`/repo/${PAY_CORRECTION_DEMO_DIR}/`, "")), `${file}: ${href}`).toBe(true);
      }
    }
  });

  it("the route list names exactly the generated pages", () => {
    expect(new Set(DESIGN_ONLY_PAGES.filter((p) => p.path.startsWith(`/${PAY_CORRECTION_DEMO_DIR}/`)).map((p) => p.path.replace(`/${PAY_CORRECTION_DEMO_DIR}/`, "")))).toEqual(ids);
  });

  it("uses only fake data", () => {
    for (const html of Object.values(pages)) {
      expect(html).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
      expect(html).not.toMatch(/(?<![\d.])0\d{2,3}[ .]?\d{3}[ .]?\d{3,4}\b/);
    }
  });

  it("the after page links to Bảng lương and the before page to the teacher list", () => {
    expect(pages[`${PAY_CORRECTION_DEMO_DIR}/pay-after.html`]).toContain("Mở bảng lương");
    expect(pages[`${PAY_CORRECTION_DEMO_DIR}/pay-before.html`]).toContain("Mở danh sách giáo viên");
  });

  it("the error page shows the existing correction_invalid text", () => {
    expect(pages[`${PAY_CORRECTION_DEMO_DIR}/adjust-error.html`]).toContain("ở kỳ lương trước.");
  });

  it("the pay rates pair keeps the real heading and links to the pay rates list, not to payroll", () => {
    const before = pages[`${PAY_CORRECTION_DEMO_DIR}/pay-rates-before.html`];
    const after = pages[`${PAY_CORRECTION_DEMO_DIR}/pay-rates-after.html`];
    expect(before).toContain("Đơn giá dạy của tôi");
    expect(before).toContain("Mở danh sách giáo viên");
    expect(after).toContain("Đơn giá dạy của tôi");
    expect(after).toContain("Mở đơn giá dạy");
    expect(after).not.toContain("Mở bảng lương");
    expect(after).not.toContain("Mở danh sách giáo viên");
  });

  it("the error select is described by both the hint and the error", () => {
    expect(pages[`${PAY_CORRECTION_DEMO_DIR}/adjust-error.html`]).toContain('aria-describedby="corr-help corr-err"');
  });

  it("the chosen-line note matches the selected option and the amount", () => {
    const html = pages[`${PAY_CORRECTION_DEMO_DIR}/adjust-on.html`];
    expect(html).toContain("<option selected>12/11/2026 · Buổi dạy · TN1-A · 450.000 ₫</option>");
    expect(html).toContain("Sẽ sửa: Buổi dạy 12/11/2026, lớp TN1-A, 450.000 ₫ (kỳ lương 11/2026).");
    expect(html).toContain('value="450.000"');
  });
});
