import { describe, expect, it } from "vitest";
import { renderOwnerWeeklySummary } from "../../src/features/weekly-summary/service";
import type { OwnerWeeklySummary } from "../../src/features/weekly-summary/types";
import { DESIGN_ONLY_PAGES } from "./demo-routes.mts";
import { PAGES, WEEKLY_SUMMARY_DEMO_DIR, weeklySummaryDemoPages, weeklySummaryEmail } from "./demo-weekly-summary.mts";

const FULL: OwnerWeeklySummary = {
  centerName: "Trung tâm Mẫu A",
  weekStart: "2026-12-14",
  weekEnd: "2026-12-20",
  figures: {
    collectedVnd: { value: 42_500_000, before: 38_200_000 },
    newEnrolments: { value: 12, before: 9 },
    leavers: { value: 3, before: 5 },
    attendancePercent: { value: 92, before: 90 },
  },
  now: { overdueVnd: 3_000_000, overdueCount: 2, renewalsOpen: 7 },
  openAlerts: [
    { kind: "overdue_high", count: 1 },
    { kind: "class_under_minimum", count: 2 },
  ],
  approvals: { total: 4, byType: { discount: 2, refund: 1, commission_statement: 0, pay_statement: 1, promotion_draft: 0 } },
  overviewUrl: "https://mau-a.example.com/staff/overview",
};

describe("weekly summary design pages (#162)", () => {
  const pages = weeklySummaryDemoPages("/repo");
  const ids = new Set(PAGES.map((p) => p.id));

  it("the demo email is exactly what the real renderer writes", () => {
    expect(weeklySummaryEmail(true)).toEqual(renderOwnerWeeklySummary(FULL, "vi"));
    expect(weeklySummaryEmail(false)).toEqual(renderOwnerWeeklySummary({ ...FULL, openAlerts: null, approvals: null }, "vi"));
  });

  it("every internal link leads to a generated page", () => {
    for (const [file, html] of Object.entries(pages)) {
      for (const m of html.matchAll(/href="(\/repo[^"]*)"/g)) {
        const href = m[1];
        if (href === "/repo/" || href.endsWith(".css")) continue;
        expect(ids.has(href.replace(`/repo/${WEEKLY_SUMMARY_DEMO_DIR}/`, "")), `${file}: ${href}`).toBe(true);
      }
    }
  });

  it("the route list names exactly the generated pages", () => {
    const listed = DESIGN_ONLY_PAGES.filter((p) => p.path.startsWith(`/${WEEKLY_SUMMARY_DEMO_DIR}/`)).map((p) => p.path.replace(`/${WEEKLY_SUMMARY_DEMO_DIR}/`, ""));
    expect(new Set(listed)).toEqual(ids);
  });

  it("uses only fake data: reserved example domains, no phone numbers, no personal names", () => {
    for (const html of Object.values(pages)) {
      for (const m of html.matchAll(/@([a-z0-9.-]+\.[a-z]{2,})/gi)) expect(m[1]).toBe("example.com");
      expect(html).not.toMatch(/(?<![\d.])0\d{2,3}[ .]?\d{3}[ .]?\d{3,4}\b/);
      expect(html).not.toMatch(/Nguyễn|Trần Thị|Lê Hoàng|Phạm Minh/);
    }
  });
});
