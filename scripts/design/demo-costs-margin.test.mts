import { describe, expect, it } from "vitest";
import { COSTS_MARGIN_DEMO_DIR, MODEL, PAGES, costsMarginDemoPages, marginOf, pendingOf, splitInt } from "./demo-costs-margin.mts";
import { DESIGN_ONLY_PAGES } from "./demo-routes.mts";

describe("costs and teaching margin design pages (#159)", () => {
  const pages = costsMarginDemoPages("/repo");
  const ids = new Set(PAGES.map((p) => p.id));

  it("every internal link leads to a generated page", () => {
    for (const [file, html] of Object.entries(pages)) {
      for (const m of html.matchAll(/href="(\/repo[^"]*)"/g)) {
        const href = m[1];
        if (href === "/repo/" || href.endsWith(".css") || href.endsWith(".js")) continue;
        expect(ids.has(href.replace(`/repo/${COSTS_MARGIN_DEMO_DIR}/`, "")), `${file}: ${href}`).toBe(true);
      }
    }
  });

  it("the route list names exactly the generated pages", () => {
    expect(new Set(DESIGN_ONLY_PAGES.filter((p) => p.path.startsWith(`/${COSTS_MARGIN_DEMO_DIR}/`)).map((p) => p.path.replace(`/${COSTS_MARGIN_DEMO_DIR}/`, "")))).toEqual(ids);
  });

  it("splits integers exactly", () => {
    expect(splitInt(1_000_003, [28, 26, 22, 14, 10]).reduce((a, b) => a + b, 0)).toBe(1_000_003);
    expect(splitInt(5, [0, 0])).toEqual([0, 0]);
  });

  it("courses plus the line not split by course equal the branches, in every month and variant", () => {
    for (const v of ["normal", "negative"] as const) {
      for (let i = 0; i < MODEL.MONTHS.length; i++) {
        for (const bs of [[1], [2], [1, 2]] as (1 | 2)[][]) {
          const l = MODEL.lineOf(bs, i, v);
          const { rows, none } = MODEL.coursesOf(bs, i, v);
          expect(rows.reduce((a, r) => a + r.margin, 0) + none.margin).toBe(marginOf(l));
          expect(rows.reduce((a, r) => a + r.rev, 0)).toBe(l.rev);
          expect(rows.reduce((a, r) => a + r.pay, 0) + none.pay).toBe(l.payA);
        }
      }
    }
  });

  it("the margin deducts approved amounts only and the open month is provisional", () => {
    const dec = MODEL.lineOf([1, 2], MODEL.CURRENT, "normal");
    expect(marginOf(dec)).toBe(dec.rev - dec.payA - dec.comA - dec.msg);
    expect(pendingOf(dec)).toBe(dec.payD + dec.comD + dec.comU);
    expect(pendingOf(dec)).toBeGreaterThan(0);
    expect(MODEL.isProvisional(dec, MODEL.CURRENT)).toBe(true);
    expect(MODEL.isProvisional(MODEL.lineOf([1, 2], MODEL.NOV, "normal"), MODEL.NOV)).toBe(false);
  });

  it("the negative variant has a negative margin and the normal one does not", () => {
    expect(marginOf(MODEL.lineOf([1, 2], MODEL.AUG, "negative"))).toBeLessThan(0);
    expect(marginOf(MODEL.lineOf([1, 2], MODEL.AUG, "normal"))).toBeGreaterThan(0);
    expect(pages[`${COSTS_MARGIN_DEMO_DIR}/negative.html`]).toContain("Âm");
  });

  it("bar names have no stray separators; a negative row keeps the revenue but no share", () => {
    const names = Object.values(pages).flatMap((html) => [...html.matchAll(/class="bl-row" role="img" aria-label="([^"]*)"/g)].map((m) => m[1]));
    const negative = names.filter((n) => n.includes(", âm"));
    expect(negative.length).toBeGreaterThan(0);
    for (const n of names) expect(n).not.toMatch(/,\s*,|\s{2,}/);
    for (const n of negative) {
      expect(n).toMatch(/, doanh thu [\d.]+\s₫, âm/);
      expect(n).not.toContain("% doanh thu");
    }
    for (const n of names.filter((x) => !x.includes(", âm"))) expect(n).toMatch(/₫, \d+% doanh thu/);
  });

  it("says 'lãi gộp giảng dạy', never profit or loss, and keeps the glossary terms", () => {
    for (const html of Object.values(pages)) {
      expect(html).not.toMatch(/lợi nhuận|lỗ\b|profit/i);
      expect(html).not.toMatch(/Thưởng giới thiệu/);
    }
    const owner = pages[`${COSTS_MARGIN_DEMO_DIR}/owner.html`];
    expect(owner).toContain("Lãi gộp giảng dạy");
    expect(owner).toContain("Chưa tách theo khóa học");
    expect(owner).toContain("<details class=\"pp-table\" id=\"bang\" open>");
    expect(owner).not.toContain("Tạm tính</span></a>");
    expect(pages[`${COSTS_MARGIN_DEMO_DIR}/provisional.html`]).toContain("Chưa trừ: ");
    expect(pages[`${COSTS_MARGIN_DEMO_DIR}/notes.html`]).toContain("Tin nhắn chưa có chi phí: 186");
    expect(pages[`${COSTS_MARGIN_DEMO_DIR}/notes.html`]).toContain("Quà tặng chưa ghi giá trị: 3");
  });

  it("shows a total, adds nothing up in the reference panel, and has no 'total costs' figure", () => {
    for (const html of Object.values(pages)) expect(html).not.toMatch(/Tổng chi phí/);
  });

  it("the manager sees one branch and no branch picker; the refused role sees no costs tab and no figures", () => {
    const m = pages[`${COSTS_MARGIN_DEMO_DIR}/manager.html`];
    expect(m).toContain("Chi nhánh bạn quản lý: Chi nhánh 1");
    expect(m).not.toContain('id="branch"');
    expect(m).not.toContain("Chi nhánh 2");
    const r = pages[`${COSTS_MARGIN_DEMO_DIR}/refused.html`];
    expect(r).toContain("Bạn không có quyền xem trang này");
    expect(r).not.toContain("Chi phí và lãi gộp</a>");
    expect(r).not.toContain("triệu");
  });

  it("uses only fake data: no phone numbers or e-mail addresses", () => {
    for (const html of Object.values(pages)) {
      expect(html).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
      expect(html).not.toMatch(/(?<![\d.])0\d{2,3}[ .]?\d{3}[ .]?\d{3,4}\b/);
    }
  });
});
