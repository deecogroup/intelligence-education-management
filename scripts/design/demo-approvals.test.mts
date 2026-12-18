import { describe, expect, it } from "vitest";
import { APPROVALS_DEMO_DIR, PAGES, approvalsDemoPages } from "./demo-approvals.mts";
import { DESIGN_ONLY_PAGES } from "./demo-routes.mts";

describe("owner approval inbox design pages (#163)", () => {
  const pages = approvalsDemoPages("/repo");
  const ids = new Set(PAGES.map((p) => p.id));

  it("every internal link leads to a generated page", () => {
    for (const [file, html] of Object.entries(pages)) {
      for (const m of html.matchAll(/href="(\/repo[^"]*)"/g)) {
        const href = m[1];
        if (href === "/repo/") continue;
        if (href.endsWith(".css") || href.endsWith(".js")) continue;
        expect(ids.has(href.replace(`/repo/${APPROVALS_DEMO_DIR}/`, "")), `${file}: ${href}`).toBe(true);
      }
    }
  });

  it("the route list names exactly the generated pages", () => {
    expect(new Set(DESIGN_ONLY_PAGES.filter((p) => p.path.startsWith(`/${APPROVALS_DEMO_DIR}/`)).map((p) => p.path.replace(`/${APPROVALS_DEMO_DIR}/`, "")))).toEqual(ids);
  });

  it("uses only fake data: no phone numbers or e-mail addresses", () => {
    for (const html of Object.values(pages)) {
      expect(html).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
      expect(html).not.toMatch(/\b0\d{2,3}[ .]?\d{3}[ .]?\d{3,4}\b/);
    }
  });

  it("declining needs a note and the change form refuses a larger amount", () => {
    expect(pages[`${APPROVALS_DEMO_DIR}/discount-decline-error.html`]).toContain("Vui lòng nhập ghi chú khi từ chối.");
    expect(pages[`${APPROVALS_DEMO_DIR}/discount-change-error.html`]).toContain("không lớn hơn 1.200.000 ₫");
  });

  it("commission and pay statements and promotions offer no decline button", () => {
    for (const id of ["detail-commission", "detail-pay", "detail-promotion"]) {
      expect(pages[`${APPROVALS_DEMO_DIR}/${id}.html`]).not.toContain(">Từ chối<");
    }
  });
});
