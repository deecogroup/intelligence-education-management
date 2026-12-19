import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import vi from "../../../../../messages/vi.json";
import { buildStudentReport } from "@/features/student-reports/model";
import { StudentDashboard } from "./student-dashboard";

// Issue #384: the dashboard body without a database. Tiles, the permission rule for the paused tile, empty state.
const report = buildStudentReport({
  from: "2026-05",
  to: "2026-06",
  branches: [
    { id: "b1", name: "Chi nhánh 1 (Mẫu)" },
    { id: "b2", name: "Chi nhánh 2 (Mẫu)" },
  ],
  enrolments: [
    { branchId: "b1", month: "2026-05", kind: "new", count: 6 },
    { branchId: "b2", month: "2026-06", kind: "new", count: 4 },
  ],
  leavers: [{ branchId: "b1", month: "2026-06", reason: "price", count: 3 }],
});
const empty = buildStudentReport({ from: "2026-05", to: "2026-06", branches: [{ id: "b1", name: "Chi nhánh 1 (Mẫu)" }], enrolments: [], leavers: [] });
const headcount = [
  { month: "2026-04", studying: 90, paused: 2 },
  { month: "2026-05", studying: 95, paused: 3 },
  { month: "2026-06", studying: 99, paused: 4 },
];

function render(o: { showPaused: boolean; empty?: boolean; showBranch?: boolean }) {
  const r = o.empty ? empty : report;
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="vi" messages={vi} timeZone="Asia/Ho_Chi_Minh">
      <StudentDashboard
        report={r}
        previousTotal={r.total}
        headcount={o.empty ? headcount.map((h) => ({ ...h, studying: 0, paused: 0 })) : headcount}
        showPaused={o.showPaused}
        newByCourse={[{ courseId: "c1", name: "Khóa mẫu", count: 10 }]}
        from="2026-05"
        to="2026-06"
        currentMonth="2026-06"
        selectedBranchId={null}
        showBranch={o.showBranch ?? true}
        tableOpen={false}
        tableHref="/staff/reports/students?from=2026-05&to=2026-06&table=1"
        tables={<p>bảng</p>}
      />
    </NextIntlClientProvider>,
  );
}

describe("StudentDashboard", () => {
  it("shows the four tiles with full counts for assistive technology, and the breakdown panels", () => {
    const html = render({ showPaused: true });
    for (const id of ["studying", "new", "left", "paused"]) expect(html).toContain(`data-testid="student-report-kpi-${id}"`);
    expect(html).toContain("Học viên đang học");
    expect(html).toContain("99 học viên");
    expect(html).toContain("Ngừng học theo lý do");
    expect(html).toContain('data-testid="student-report-chart-trend"');
    expect(html).toContain('data-testid="student-report-chart-courses"');
    expect(html).toContain('data-testid="student-report-chart-branches"');
    // The tiles for new enrolments and leavers link to their lists; the balances do not.
    expect(html).toMatch(/href="\/staff\/reports\/students\/list\?kind=new&amp;from=2026-05&amp;to=2026-06"/);
    expect(html).toMatch(/href="\/staff\/reports\/students\/list\?kind=left&amp;reason=price/);
  });
  it("leaves the paused tile and its figure out of the page when the user may not read pauses", () => {
    const html = render({ showPaused: false });
    expect(html).not.toContain("student-report-kpi-paused");
    expect(html).not.toContain(">Bảo lưu<");
    expect(html).toContain("student-report-kpi-studying");
  });
  it("one branch: no branch panel", () => {
    expect(render({ showPaused: true, showBranch: false })).not.toContain("student-report-chart-branches");
  });
  it("nothing in the range shows the empty state and no panels", () => {
    const html = render({ showPaused: true, empty: true });
    expect(html).toContain("Chưa có số liệu trong khoảng thời gian này");
    expect(html).not.toContain("student-report-chart-trend");
    expect(html).not.toContain("student-report-chart-reasons");
  });
});
