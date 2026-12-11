import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import vi from "../../../../../messages/vi.json";
import type {
  EarnedOutstandingReport,
  EarnedOutstandingRow,
} from "@/features/finance-reports/service";
import { EarnedReportBody } from "./earned-report-body";

// #323 AC7: no data in the month shows the empty state and no charts. The seed has no empty month, branch or
// tenant, so this is covered here with a hand-built report.
const EMPTY_TITLE = "Chưa có số liệu trong tháng này";
const OVERDUE_HREF = "/staff/tuition/overdue?branch=b1";
const CHART_IDS = [
  "earned-totals",
  "earned-chart",
  "earned-chart-overdue",
  "earned-data",
  "earned-overdue-total",
];

const zeros = {
  lineCount: 0,
  noPriceCount: 0,
  earnedInPeriodVnd: 0,
  earnedToDateVnd: 0,
  paidVnd: 0,
  receivedNotEarnedVnd: 0,
  outstandingVnd: 0,
};
const BRANCH = "00000000-0000-4000-8000-000000000001";
const COURSE = "00000000-0000-4000-8000-000000000002";

function report(
  rows: EarnedOutstandingRow[],
  overdue: { amountVnd: number; enrolmentCount: number; studentCount: number },
): EarnedOutstandingReport {
  const total = rows.reduce(
    (a, r) => ({
      ...a,
      earnedInPeriodVnd: a.earnedInPeriodVnd + r.earnedInPeriodVnd,
      earnedToDateVnd: a.earnedToDateVnd + r.earnedToDateVnd,
      paidVnd: a.paidVnd + r.paidVnd,
      lineCount: a.lineCount + r.lineCount,
    }),
    { ...zeros, branchId: "", courseId: "" },
  );
  return {
    month: "2026-12",
    monthEnd: "2026-12-31",
    branchIds: [BRANCH],
    rows,
    total,
    trend: [
      "2026-07",
      "2026-08",
      "2026-09",
      "2026-10",
      "2026-11",
      "2026-12",
    ].map((month, i) => ({
      month,
      monthEnd: `${month}-28`,
      total: i === 5 ? total : { ...zeros, branchId: "", courseId: "" },
    })),
    overdue: {
      buckets: (["0-7", "8-30", "30+"] as const).map((bucket, i) => ({
        bucket,
        amountVnd: i === 0 ? overdue.amountVnd : 0,
        enrolmentCount: i === 0 ? overdue.enrolmentCount : 0,
        studentCount: i === 0 ? overdue.studentCount : 0,
      })),
      total: overdue,
    },
  };
}

function render(r: EarnedOutstandingReport) {
  return renderToStaticMarkup(
    <NextIntlClientProvider
      locale="vi"
      messages={vi}
      timeZone="Asia/Ho_Chi_Minh"
    >
      <EarnedReportBody
        report={r}
        view={{
          branchId: null,
          month: "2026-12",
          currentMonth: "2026-12",
        }}
        currentMonth="2026-12"
        today="10/12/2026"
        showBranch={false}
        tableOpen={false}
        tables={<table data-testid="earned-data" />}
        overdueHref={OVERDUE_HREF}
      />
    </NextIntlClientProvider>,
  );
}

const has = (html: string, id: string) => html.includes(`data-testid="${id}"`);

describe("EarnedReportBody", () => {
  it("shows the empty state and no charts when there is no data and nothing overdue", () => {
    const html = render(
      report([], { amountVnd: 0, enrolmentCount: 0, studentCount: 0 }),
    );
    expect(html).toContain(EMPTY_TITLE);
    for (const id of CHART_IDS) expect(has(html, id), id).toBe(false);
  });

  it("shows the empty state and the overdue total with its link, but no charts, when only overdue exists", () => {
    const html = render(
      report([], { amountVnd: 1_500_000, enrolmentCount: 2, studentCount: 2 }),
    );
    expect(html).toContain(EMPTY_TITLE);
    expect(has(html, "earned-overdue-total")).toBe(true);
    expect(html).toContain(`href="${OVERDUE_HREF}"`);
    for (const id of [
      "earned-totals",
      "earned-chart",
      "earned-chart-overdue",
      "earned-data",
    ])
      expect(has(html, id), id).toBe(false);
  });

  it("shows the charts and no empty state when a row has data", () => {
    const row: EarnedOutstandingRow = {
      ...zeros,
      branchId: BRANCH,
      courseId: COURSE,
      branchName: "Chi nhánh A",
      courseName: "Khóa A",
      lineCount: 1,
      earnedInPeriodVnd: 1_000_000,
      earnedToDateVnd: 1_000_000,
      paidVnd: 2_000_000,
      receivedNotEarnedVnd: 1_000_000,
    };
    const html = render(
      report([row], { amountVnd: 0, enrolmentCount: 0, studentCount: 0 }),
    );
    expect(has(html, "earned-chart")).toBe(true);
    expect(has(html, "earned-totals")).toBe(true);
    expect(html).not.toContain(EMPTY_TITLE);
    // Four tiles; the current month is provisional (the word on the three month-end tiles, not on overdue).
    for (const k of ["earnedInPeriod", "receivedNotEarned", "outstanding", "overdue"]) expect(has(html, `earned-kpi-${k}`), k).toBe(true);
    expect(html.match(/Tạm tính/g)).toHaveLength(3);
    // The full amount is in the accessible text, the overdue tile has no change chip or sparkline.
    expect(html).toContain("1.000.000");
    expect(has(html, "earned-kpi-overdue-delta")).toBe(false);
    expect(has(html, "earned-kpi-overdue-spark")).toBe(false);
    // One branch: no branch panel; the trend has two lines, not three.
    expect(has(html, "earned-chart-branches")).toBe(false);
    expect(html).not.toContain('data-series="outstanding"');
    expect(html).toContain('data-series="receivedNotEarned"');
    // The long intro is in a folded help, not a paragraph of the page.
    expect(html).toContain("Giải thích");
  });
});
