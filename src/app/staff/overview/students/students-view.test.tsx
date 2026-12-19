import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import vi from "../../../../../messages/vi.json";
import { overviewMonths } from "@/features/owner-overview/params";
import { buildStudentsOverview, type OwnerStudentsOverview } from "@/features/owner-overview/students-model";
import { LEAVING_REASON_KEYS } from "@/features/student-reports/params";
import { StudentsView } from "./students-view";

// Issue #157: the empty state shows no charts; with figures the tiles, the trend, the breakdowns, the progress bars, the
// provisional marking, the branch comparison (more than one branch only) and the folded table are all there, every link
// goes to its list, and nothing about commission is rendered.
const A = "a0000000-0000-4000-8000-00000000000a";
const B = "b0000000-0000-4000-8000-00000000000b";
const MONTHS = overviewMonths("2026-12");
const reasons = (over: Record<string, number>) => ({ ...Object.fromEntries(LEAVING_REASON_KEYS.map((k) => [k, 0])), ...over }) as never;
const SRC = "5c5c5c5c-5c5c-4c5c-8c5c-5c5c5c5c5c5c";

function build(branchIds: string[], withData: boolean): OwnerStudentsOverview {
  const branches = branchIds.map((id) => ({ id, name: id === A ? "Chi nhánh A" : "Chi nhánh B" }));
  return buildStudentsOverview({
    month: "2026-12",
    currentMonth: "2026-12",
    months: MONTHS,
    branches,
    students: withData
      ? {
          report: {
            months: MONTHS,
            rows: MONTHS.flatMap((m, i) => branchIds.map((id) => ({ branchId: id, branchName: "", month: m, newCount: 5 + i, renewalCount: 3, returningCount: 1, leftCount: 2, leftByReason: reasons({ price: 1, none: 1 }) }))),
            combined: [],
            total: {} as never,
          },
          activity: { cells: MONTHS.flatMap((m) => branchIds.map((id) => ({ month: m, branchId: id, active: 40, stayLeavers: 2, staySumDays: 600 }))), combined: MONTHS.map((m) => ({ month: m, active: 70 })) },
          renewals: MONTHS.flatMap((m) => branchIds.map((id) => ({ month: m, branchId: id, ended: 10, renewed: 6, lost: 3, open: 1 }))),
        }
      : { report: { months: MONTHS, rows: [], combined: [], total: {} as never }, activity: { cells: [], combined: [] }, renewals: [] },
    growth: withData
      ? {
          leads: [{ month: "2026-12", branchId: branchIds[0], leadSourceId: SRC, systemKey: null, name: "Nguồn mẫu", leads: 20, enrolled: 5, lost: 3 }, { month: "2026-12", branchId: branchIds[0], leadSourceId: null, systemKey: null, name: null, leads: 4, enrolled: 0, lost: 1 }],
          sales: branchIds.map((id, i) => ({ branchId: id, months: MONTHS.map((m) => ({ month: m, revenueVnd: 450_000_000, revenueTargetVnd: i === 0 ? 500_000_000 : null, enrolments: 3, enrolmentTarget: null, newEnrolments: 3, renewalEnrolments: 0, commissionVnd: 9_876_543 })) })),
        }
      : { leads: [], sales: [] },
    earned: MONTHS.map((m) => ({ month: m, totals: { earnedInPeriodVnd: 140_000_000 }, byBranch: Object.fromEntries(branchIds.map((id) => [id, { earnedInPeriodVnd: 70_000_000 }])) }) as never),
  });
}

const render = (o: OwnerStudentsOverview, branchId: string | null = null) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="vi" messages={vi}>
      <StudentsView overview={o} view={{ branchId, month: "2026-12", hide: [] }} reasonName={(k) => (k === "price" ? "Học phí" : k === "none" ? "Chưa ghi lý do" : k)} sourceName={(s) => s.name ?? ""} />
    </NextIntlClientProvider>,
  );

describe("StudentsView", () => {
  it("shows the empty state and no dashboard parts when there is nothing", () => {
    const html = render(build([A, B], false));
    expect(html).toContain("Chưa có số liệu học viên");
    for (const id of ["students-cards", "students-trend", "growth-cards", "students-data", "growth-chart-sales"]) expect(html).not.toContain(id);
  });

  it("with figures: ten tiles, the trend, reasons, branch comparison, sources, conversion, progress and the folded table", () => {
    const html = render(build([A, B], true));
    for (const k of ["active", "new", "renewal", "left", "renewalRate", "avgStay", "revenuePerActive", "leads", "conversion", "salesProgress"]) expect(html).toContain(`data-testid="students-kpi-${k}"`);
    for (const id of ["students-chart-trend", "students-chart-reasons", "students-chart-branches", "growth-chart-sources", "growth-chart-conversion", "growth-chart-sales", "students-table-all", `students-table-${A}`, `students-table-${B}`]) expect(html).toContain(`data-testid="${id}"`);
    expect(html).toContain("Học viên đang học");
    expect(html).toContain("Ngừng học");
    expect(html).not.toContain("Học viên hoạt động");
  });

  it("the current month is marked provisional by a word and a dashed outline, in tiles, panels and the table row", () => {
    const html = render(build([A, B], true));
    expect(html).toContain("Tạm tính");
    expect(html).toContain("Tháng hiện tại chưa kết thúc");
    expect(html).toContain("border-dashed");
    expect(html).toContain("12/2026 (Tạm tính)".replace("12/2026", "Tháng 12/2026"));
  });

  it("tiles are links to their lists with the same month; zero figures are plain text", () => {
    const html = render(build([A, B], true));
    const tag = (html: string, id: string) => html.match(new RegExp(`<a [^>]*data-testid="${id}"[^>]*>`))?.[0] ?? "";
    expect(tag(html, "students-kpi-active")).toContain('href="/staff/reports/students/list?kind=active&amp;month=2026-12');
    expect(tag(html, "students-kpi-renewalRate")).toContain('href="/staff/renewals?status=all&amp;ended=2026-12"');
    expect(html).toContain(`/staff/leads?view=list&amp;source=${SRC}&amp;created=2026-12`);
    expect(html).toContain("/staff/commission/dashboard?month=2026-12&amp;months=1");
    const o = build([A, B], true);
    o.months[12].total.leftCount = 0;
    const zero = render(o);
    expect(zero).toContain('data-testid="students-kpi-left"');
    expect(tag(zero, "students-kpi-left")).toBe("");
  });

  it("the rates are printed with one decimal and a branch with no target says so instead of drawing a bar", () => {
    const html = render(build([A, B], true));
    expect(html).toContain("60,0%");
    expect(html).toContain('data-testid="growth-sales-bar-' + A + '"');
    expect(html).not.toContain('data-testid="growth-sales-bar-' + B + '"');
    expect(html).toContain("Chưa đặt chỉ tiêu");
    expect(html).toContain("90%");
  });

  it("leads with no source are a row without a link", () => {
    const html = render(build([A, B], true));
    expect(html).toContain("Chưa có nguồn");
    expect(html).not.toMatch(/<a [^>]*data-testid="students-source-none"/);
    expect(html).toContain("students-source-source:");
  });

  it("one branch: no comparison panel and no per-branch tables", () => {
    const html = render(build([A], true), A);
    expect(html).not.toContain("students-chart-branches");
    expect(html).not.toContain(`students-table-${A}`);
    expect(html).toContain('data-testid="students-table-all"');
  });

  it("never renders a commission amount, and the money figures it does show are the sales and revenue ones", () => {
    const html = render(build([A, B], true));
    expect(html).not.toContain("9.876.543");
    expect(html).not.toContain("9876543");
    expect(html.toLowerCase()).not.toContain("hoa hồng</");
    expect(html).toContain("Doanh số");
  });

  it("every chart has a text alternative: the folded table holds the exact figures of each month", () => {
    const html = render(build([A, B], true));
    expect(html).toContain('data-testid="students-cell-all-active-2026-12"');
    expect(html).toContain('data-value="70"');
    expect(html).toContain("Xem bảng số liệu");
  });
});

describe("new strings use the owner's wording", () => {
  it("say đang học and ngừng học, never hoạt động or nghỉ học", () => {
    const text = JSON.stringify([(vi as { ownerOverview: { students: unknown; growth: unknown } }).ownerOverview.students, (vi as { ownerOverview: { students: unknown; growth: unknown } }).ownerOverview.growth]).toLowerCase();
    expect(text).not.toContain("hoạt động");
    expect(text).not.toContain("nghỉ học");
    expect(text).toContain("đang học");
    expect(text).toContain("ngừng học");
  });
});
