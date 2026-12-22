import { describe, expect, it } from "vitest";
import { OWNER_ALERTS_DEMO_DIR, PAGES, ownerAlertsDemoPages } from "./demo-owner-alerts.mts";
import { DESIGN_ONLY_PAGES } from "./demo-routes.mts";

describe("owner alerts design pages (#161)", () => {
  const pages = ownerAlertsDemoPages("/repo");
  const ids = new Set(PAGES.map((p) => p.id));

  it("every internal link leads to a generated page", () => {
    for (const [file, html] of Object.entries(pages)) {
      for (const m of html.matchAll(/href="(\/repo[^"]*)"/g)) {
        const href = m[1];
        if (href === "/repo/") continue;
        if (href.endsWith(".css") || href.endsWith(".js")) continue;
        expect(ids.has(href.replace(`/repo/${OWNER_ALERTS_DEMO_DIR}/`, "")), `${file}: ${href}`).toBe(true);
      }
    }
  });

  it("the route list names exactly the generated pages", () => {
    expect(new Set(DESIGN_ONLY_PAGES.filter((p) => p.path.startsWith(`/${OWNER_ALERTS_DEMO_DIR}/`)).map((p) => p.path.replace(`/${OWNER_ALERTS_DEMO_DIR}/`, "")))).toEqual(ids);
  });

  it("uses only fake data: no phone numbers or e-mail addresses", () => {
    for (const html of Object.values(pages)) {
      expect(html).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
      expect(html).not.toMatch(/(?<![\d.])0\d{2,3}[ .]?\d{3}[ .]?\d{3,4}\b/);
    }
  });

  it("uses the leavers wording 'ngừng học', never 'nghỉ học'", () => {
    for (const html of Object.values(pages)) expect(html).not.toMatch(/nghỉ học/i);
    expect(pages[`${OWNER_ALERTS_DEMO_DIR}/settings.html`]).toContain("Cảnh báo học viên ngừng học tăng");
  });

  it("the branch manager's overview shows only branch 1 and never the center-wide approvals alert", () => {
    const html = pages[`${OWNER_ALERTS_DEMO_DIR}/overview-manager.html`];
    expect(html).toContain("Chi nhánh 1");
    expect(html).not.toContain("Chi nhánh 2</span>");
    expect(html).not.toContain("Có việc chờ duyệt từ");
  });

  it("the owner's overview shows the center-wide alert and the empty overview shows no panel", () => {
    expect(pages[`${OWNER_ALERTS_DEMO_DIR}/overview.html`]).toContain("Toàn trung tâm");
    expect(pages[`${OWNER_ALERTS_DEMO_DIR}/overview-none.html`]).not.toContain("oa-panel");
  });

  it("the settings error page names the range", () => {
    expect(pages[`${OWNER_ALERTS_DEMO_DIR}/settings-error.html`]).toContain("Giá trị phải từ 1.000.000 đến 10.000.000.000.");
  });
});
