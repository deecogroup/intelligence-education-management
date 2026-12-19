import { describe, expect, it } from "vitest";
import { CONSENT_DEMO_DIR, PAGES, consentDemoPages } from "./demo-consent.mts";
import { DESIGN_ONLY_PAGES } from "./demo-routes.mts";

describe("consent withdrawal design pages (#175)", () => {
  const pages = consentDemoPages("/repo");
  const ids = new Set(PAGES.map((p) => p.id));

  it("every internal link leads to a generated page", () => {
    for (const [file, html] of Object.entries(pages)) {
      for (const m of html.matchAll(/href="(\/repo[^"]*)"/g)) {
        const href = m[1];
        if (href === "/repo/") continue;
        if (href.endsWith(".css") || href.endsWith(".js")) continue;
        expect(ids.has(href.replace(`/repo/${CONSENT_DEMO_DIR}/`, "")), `${file}: ${href}`).toBe(true);
      }
    }
  });

  it("the route list names exactly the generated pages", () => {
    expect(new Set(DESIGN_ONLY_PAGES.filter((p) => p.path.startsWith(`/${CONSENT_DEMO_DIR}/`)).map((p) => p.path.replace(`/${CONSENT_DEMO_DIR}/`, "")))).toEqual(ids);
  });

  it("uses only fake data: no phone numbers or e-mail addresses", () => {
    for (const html of Object.values(pages)) {
      expect(html).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
      expect(html).not.toMatch(/\b0\d{2,3}[ .]?\d{3}[ .]?\d{3,4}\b/);
    }
  });

  it("the staff form requires the note when withdrawing and shows its error", () => {
    expect(pages[`${CONSENT_DEMO_DIR}/staff-consent-form-error.html`]).toContain("Vui lòng nhập ghi chú khi ghi nhận rút lại đồng ý.");
  });
});
