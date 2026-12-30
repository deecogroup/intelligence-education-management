import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import vi from "../../../../../messages/vi.json";
import { overviewMonths } from "@/features/owner-overview/params";
import { buildTeachingOverview, type OwnerTeachingOverview } from "@/features/owner-overview/teaching-model";
import { TeachingView } from "./teaching-view";

// Issue #158: the empty state shows no charts; with figures the tiles, the rate bars with their counts printed, the two trends, the
// branch comparison (more than one branch only), the parents section and the folded table are all there; every link goes to its list; the provisional month is marked by a word and a dashed outline; no money is rendered.
const A = "a0000000-0000-4000-8000-00000000000a";
const B = "b0000000-0000-4000-8000-00000000000b";
const MONTHS = overviewMonths("2026-12");

const zaloCoverage = (branchIds: string[], linked = 30) => ({ month: "2026-12", cells: branchIds.map((id) => ({ branchId: id, active: 50, zaloLinked: linked })), combined: { active: 90, zaloLinked: linked && 45 } });

function build(branchIds: string[], withData: boolean, zalo: ReturnType<typeof zaloCoverage> | null = null): OwnerTeachingOverview {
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
      zalo,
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
    expect(html).toContain("Tháng này chưa kết thúc");
    expect(html).toContain("border-dashed");
    expect(html).toContain("Tháng 12/2026 (Tạm tính)");
  });

  it("tiles and bars link to the list with the same month; zero figures are plain text", () => {
    const html = render(build([A, B], true));
    expect(tag(html, "teaching-kpi-fillRate")).toContain('href="/staff/overview/teaching/list?kind=sessions&amp;month=2026-12"');
    expect(tag(html, "teaching-kpi-cancelled")).toContain("kind=cancelled&amp;month=2026-12");
    expect(tag(html, "teaching-kpi-consentRate")).toContain("/staff/reports/students/list?kind=active&amp;month=2026-12&amp;consent=missing");
    expect(tag(html, `teaching-row-fillRate-${A}`)).toContain(`kind=sessions&amp;month=2026-12&amp;branch=${A}`);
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

// Issue #514: the Zalo tile and bar block exist only when the figure was read (FEATURE_ZALO_LINKING on), are as of today and link
// nowhere; portal sign-ins open the list of logins.
describe("TeachingView, families linked to Zalo and portal sign-ins (#514)", () => {
  it("shows nothing about Zalo while the figure does not exist (flag off)", () => {
    const html = render(build([A, B], true));
    expect(html).not.toContain("zaloLinked");
    expect(html).not.toContain("Zalo");
  });

  it("one tile as of today with its counts, without chip, sparkline or link, and one bar row per branch plus the combined row", () => {
    const html = render(build([A, B], true, zaloCoverage([A, B])));
    expect(html).toContain("Gia đình đã liên kết Zalo");
    expect(html).toContain("Tính đến hôm nay");
    expect(html).toContain("45/90 học viên đang học");
    expect(html).toContain('data-testid="teaching-kpi-zaloLinked"');
    expect(tag(html, "teaching-kpi-zaloLinked")).toBe("");
    for (const part of ["delta", "spark", "yoy"]) expect(html).not.toContain(`teaching-kpi-zaloLinked-${part}`);
    expect(html).toMatch(/data-testid="teaching-bar-zaloLinked-all-value">45\/90 · 50,0 %</);
    expect(html).toMatch(new RegExp(`data-testid="teaching-bar-zaloLinked-${A}-value">30/50 · 60,0 %<`));
    expect(tag(html, "teaching-row-zaloLinked-all")).toBe("");
    // No monthly column and no branch comparison series.
    expect(html).not.toContain("teaching-cell-all-zalo");
    expect(html).not.toContain("teaching-bar-branch-zalo");
  });

  it("with one branch chosen shows that branch's own count; nobody linked is 0 %, no active student is a dash", () => {
    const one = render(build([A], true, zaloCoverage([A])), A);
    expect(one).toContain("30/50 học viên đang học");
    const none = render(build([A, B], true, zaloCoverage([A, B], 0)));
    expect(none).toMatch(/data-testid="teaching-bar-zaloLinked-all-value">0\/90 · 0,0 %</);
    const empty = render(build([A, B], true, { month: "2026-12", cells: [], combined: { active: 0, zaloLinked: 0 } }));
    expect(empty).toMatch(/data-testid="teaching-bar-zaloLinked-all-value">–</);
    expect(empty).not.toContain('data-testid="teaching-bar-zaloLinked-all"');
  });

  it("the portal sign-ins tile opens the list with the same month and branch, and is plain at 0", () => {
    expect(tag(render(build([A, B], true)), "teaching-kpi-portalSignIns")).toContain('href="/staff/overview/teaching/list?kind=signins&amp;month=2026-12"');
    expect(tag(render(build([A], true), A), "teaching-kpi-portalSignIns")).toContain(`kind=signins&amp;month=2026-12&amp;branch=${A}`);
    const zero = build([A, B], true);
    zero.months[12].total.portalAccounts = 0;
    expect(tag(render(zero), "teaching-kpi-portalSignIns")).toBe("");
  });
});
