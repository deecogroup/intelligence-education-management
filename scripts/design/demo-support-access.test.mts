import { describe, expect, it } from "vitest";
import { PAGES, SUPPORT_ACCESS_DEMO_DIR, supportAccessDemoPages } from "./demo-support-access.mts";
import { DESIGN_ONLY_PAGES } from "./demo-routes.mts";

describe("support access design pages (#185)", () => {
  const pages = supportAccessDemoPages("/repo");
  const ids = new Set(PAGES.map((p) => p.id));
  const page = (id: string) => pages[`${SUPPORT_ACCESS_DEMO_DIR}/${id}.html`];

  it("every internal link leads to a generated page", () => {
    for (const [file, html] of Object.entries(pages)) {
      for (const m of html.matchAll(/href="([^"]*)"/g)) {
        const href = m[1];
        if (href === "/repo/" || href.endsWith(".css")) continue;
        expect(ids.has(href.replace(`/repo/${SUPPORT_ACCESS_DEMO_DIR}/`, "")), `${file}: ${href}`).toBe(true);
      }
    }
  });

  it("the route list names exactly the generated pages", () => {
    expect(new Set(DESIGN_ONLY_PAGES.filter((p) => p.path.startsWith(`/${SUPPORT_ACCESS_DEMO_DIR}/`)).map((p) => p.path.replace(`/${SUPPORT_ACCESS_DEMO_DIR}/`, "")))).toEqual(ids);
  });

  it("cannot be used for anything: no form, no script, no editable field", () => {
    for (const [file, html] of Object.entries(pages)) {
      expect(html, file).not.toMatch(/<form|<script|<button/);
      for (const m of html.matchAll(/<(input|textarea)\b[^>]*>/g)) {
        if (/type="radio"/.test(m[0])) expect(m[0], file).toContain("disabled");
        else expect(m[0], file).toContain("readonly");
      }
    }
  });

  it("shows no personal data or amounts inside a visit", () => {
    for (const id of ["overview", "delivery", "imports"]) {
      expect(page(id)).not.toMatch(/₫|@|(?<!\d)0\d{9}(?!\d)/);
    }
  });

  it("gives the same error for every failed sign-in", () => {
    expect(page("sign-in-error")).toContain("Email, mật khẩu hoặc mã xác nhận không đúng");
  });
});
