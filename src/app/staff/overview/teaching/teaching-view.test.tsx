import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import vi from "../../../../../messages/vi.json";
import { overviewMonths } from "@/features/owner-overview/params";
import { buildTeachingOverview, type OwnerTeachingOverview } from "@/features/owner-overview/teaching-model";
import { TeachingView } from "./teaching-view";

// Issue #158: the empty state shows no charts; with figures the tiles, the rate bars with their counts printed, the two trends, the
// branch comparison (more than one branch only), the parents section and the folded table are all there; every link goes to its list
// (portal sign-ins to none); the provisional month is marked by a word and a dashed outline; no money is rendered.
const A = "a0000000-0000-4000-8000-00000000000a";
const B = "b0000000-0000-4000-8000-00000000000b";
const MONTHS = overviewMonths("2026-12");

function build(branchIds: string[], withData: boolean): OwnerTeachingOverview {
  const branches = branchIds.map((id) => ({ id, name: id === A ? "Chi nhánh A" : "Chi nhánh B" }));
  const cells = withData ? MONTHS.flatMap((m, i) => branchIds.map((id) => ({ month: m, branchId: id, sessions: 20, placeSum: 150 + i, capacitySum: 200, cancelled: id === A ? 2 : 0, cancelledClosure: 1, substituted: 1, roomMinutesUsed: 6000, rooms: 2, openDays: 28 }))) : [];
  return buildTeachingOverview({
    month: "2026-12",
    currentMonth: "2026-12",
    months: MONTHS,
    branches,
    teaching: {
      roomOpenHoursPerWeek: 42,
      teaching: { cells },
      care: { cells: withData ? MONTHS.flatMap((m) => branchIds.map((id) => ({ month: m, branchId: id, marks: 100, attended: 90, reportDays: 10, reportSameDay: 7, makeupOutstanding: 3, makeupExpired: 1 }))) : [] },
    },
    parents: {
      portal: { cells: withData ? MONTHS.flatMap((m) => branchIds.map((id) => ({ month: m, branchId: id, accounts: 30, signIns: 80 }))) : [], combined: withData ? MONTHS.map((m) => ({ month: m, accounts: 55, signIns: 160 })) : [] },
      consent: { cells: withData ? MONTHS.flatMap((m) => branchIds.map((id) => ({ month: m, branchId: id, active: 50, consentRecorded: 40 }))) : [], combined: withData ? MONTHS.map((m) => ({ month: m, active: 90, consentRecorded: 70 })) : [] },
    },
  });
}

const render = (o: OwnerTeachingOverview, branchId: string | null = null) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="vi" messages={vi}>
      <TeachingView overview={o} view={{ branchId, month: "2026-12" }} />
    </NextIntlClientProvider>,
  );
const tag = (html: string, id: string) => html.match(new RegExp(`<a [^>]*data-testid="${id}"[^>]*>`))?.[0] ?? "";

describe("TeachingView", () => {
  it("shows the empty state and no dashboard parts when there is nothing", () => {
    const html = render(build([A, B], false));
    expect(html).toContain("Chưa có số liệu giảng dạy");
    for (const id of ["teaching-cards", "teaching-data", "parents-cards", "teaching-chart-branches"]) expect(html).not.toContain(id);
  });

  it("with figures: eight teaching tiles, two parents tiles, the rate bars, both trends, the comparison and the folded tables", () => {
    const html = render(build([A, B], true));
    for (const k of ["fillRate", "roomUsage", "attendanceRate", "cancelled", "substituted", "sameDayReports", "makeupOutstanding", "makeupExpired", "portalSignIns", "consentRate"]) expect(html).toContain(`data-testid="teaching-kpi-${k}"`);
    for (const id of ["teaching-chart-fillRate", "teaching-chart-roomUsage", "teaching-chart-attendanceRate", "teaching-chart-sameDayReports", "teaching-chart-consentRate", "teaching-chart-trend-sessions", "teaching-chart-trend-makeup", "teaching-chart-branches", "teaching-table-all", `teaching-table-${A}`, `teaching-table-${B}`]) expect(html).toContain(`data-testid="${id}"`);
    expect(html).toContain("Tỷ lệ lấp đầy");
    expect(html).toContain("Xem bảng số liệu");
  });

  it("prints each rate with its counts, as 'part/whole · percent %', one row per branch plus the combined row", () => {
    const html = render(build([A, B], true));
    // December: places 162 of 200 per branch session sum => 324/400 combined.
    expect(html).toMatch(/data-testid="teaching-bar-fillRate-all-value">324\/400 · 81,0 %</);
    expect(html).toMatch(/data-testid="teaching-bar-fillRate-a0000000-0000-4000-8000-00000000000a-value">162\/200 · 81,0 %</);
    expect(html).toMatch(/data-testid="teaching-bar-attendanceRate-all-value">180\/200 · 90,0 %</);
    expect(html).toMatch(/data-testid="teaching-bar-consentRate-all-value">70\/90 · 77,8 %</);
    expect(html).toContain('data-testid="teaching-bar-fillRate-all"');
    expect(html).toContain('role="progressbar"');
  });

  it("room usage prints hours and may exceed 100 % while the bar stays capped", () => {
    const o = build([A], true);
    o.months[12].byBranch[A].roomMinutesUsed = 15000;
    o.months[12].byBranch[A].roomMinutesOpen = 6000;
    const html = render(o, A);
    expect(html).toContain("250/100 giờ · 250,0 %");
    expect(html).toContain('aria-valuenow="100"');
  });

  it("a rate without a denominator prints a dash and draws no bar", () => {
    const o = build([A, B], true);
    for (const m of o.months) {
      m.total.reportDays = 0;
      m.total.reportSameDay = 0;
    }
    const html = render(o);
    expect(html).toMatch(/data-testid="teaching-bar-sameDayReports-all-value">–</);
    expect(html).not.toContain('data-testid="teaching-bar-sameDayReports-all"');
  });

  it("the current month is marked provisional by a word and a dashed outline", () => {
    const html = render(build([A, B], true));
    expect(html).toContain("Tạm tính");
    expect(html).toContain("Tháng hiện tại chưa kết thúc");
    expect(html).toContain("border-dashed");
    expect(html).toContain("Tháng 12/2026 (Tạm tính)");
  });

  it("tiles and bars link to the list with the same month; zero figures and portal sign-ins are plain text", () => {
    const html = render(build([A, B], true));
    expect(tag(html, "teaching-kpi-fillRate")).toContain('href="/staff/overview/teaching/list?kind=sessions&amp;month=2026-12"');
    expect(tag(html, "teaching-kpi-cancelled")).toContain("kind=cancelled&amp;month=2026-12");
    expect(tag(html, "teaching-kpi-consentRate")).toContain("/staff/reports/students/list?kind=active&amp;month=2026-12&amp;consent=missing");
    expect(tag(html, `teaching-row-fillRate-${A}`)).toContain(`kind=sessions&amp;month=2026-12&amp;branch=${A}`);
    expect(tag(html, "teaching-kpi-portalSignIns")).toBe("");
    expect(html).toContain('data-testid="teaching-kpi-portalSignIns"');
    const o = build([A, B], true);
    o.months[12].total.cancelled = 0;
    expect(tag(render(o), "teaching-kpi-cancelled")).toBe("");
  });

  it("one branch: no comparison panel and no per-branch tables", () => {
    const html = render(build([A], true), A);
    expect(html).not.toContain("teaching-chart-branches");
    expect(html).not.toContain(`teaching-table-${A}`);
    expect(html).toContain('data-testid="teaching-table-all"');
  });

  it("the folded table holds the exact figures, the counts behind each rate and the closure cancellations", () => {
    const html = render(build([A, B], true));
    expect(html).toContain('data-testid="teaching-cell-all-cancelledClosure-2026-12"');
    expect(html).toContain('data-testid="teaching-cell-all-portalSignIns-2026-12"');
    expect(html).toMatch(/data-testid="teaching-cell-all-portalAccounts-2026-12" data-value="55"/);
    expect(html).toMatch(/data-testid="teaching-cell-all-capacity-2026-12" data-value="400"/);
  });

  it("never renders money, pay or commission", () => {
    const html = render(build([A, B], true)).toLowerCase();
    for (const w of ["hoa hồng", "học phí", "lương", "₫", "doanh thu"]) expect(html).not.toContain(w);
  });
});

describe("strings of the section", () => {
  it("use the glossary terms", () => {
    const t = (vi as { ownerOverview: { teaching: { kpi: Record<string, string> } } }).ownerOverview.teaching.kpi;
    expect(t.fillRate).toBe("Tỷ lệ lấp đầy");
    expect(t.attendanceRate).toBe("Tỷ lệ chuyên cần");
    expect(t.makeupOutstanding).toContain("học bù");
    expect(JSON.stringify((vi as { ownerOverview: { teaching: unknown } }).ownerOverview.teaching).toLowerCase()).not.toContain("nghỉ học");
  });
});
