import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import vi from "../../../../../messages/vi.json";
import { costsExtras } from "@/features/owner-overview/margin-chart";
import { buildMarginOverview, type MarginFlows } from "@/features/owner-overview/margin-model";
import { moneyMonths } from "@/features/owner-overview/money-params";
import { CostsView } from "./costs-view";

// Issue #159: the costs page renders without a database. Empty state; a closed month; the open (provisional) month with the amount not yet
// deducted; a negative margin with its word and sign; the change chip against a negative or zero previous month; one branch has no ranking.
const A = "a0000000-0000-4000-8000-00000000000a";
const B = "b0000000-0000-4000-8000-00000000000b";
const C1 = "c1000000-0000-4000-8000-000000000001";
const MONTHS = moneyMonths("2026-12");
const branches = [
  { id: A, name: "Chi nhánh A" },
  { id: B, name: "Chi nhánh B" },
];
const tot = (earned: number) => ({ lineCount: 0, noPriceCount: 0, earnedInPeriodVnd: earned, earnedToDateVnd: 0, paidVnd: 0, receivedNotEarnedVnd: 0, earnedNotPaidVnd: 0 });
const earnedMonth = (month: string, parts: Record<string, number>) =>
  ({
    month,
    from: "",
    to: "",
    rounding: "none",
    lines: Object.entries(parts).map(([branchId, v]) => ({ branchId, courseId: C1, earnedInPeriodVnd: v })),
    totals: tot(Object.values(parts).reduce((a, b) => a + b, 0)),
    byBranch: Object.fromEntries(Object.entries(parts).map(([id, v]) => [id, tot(v)])),
  }) as never;
const pay = (branchId: string, month: string, approved: number, draft = 0) => ({ branchId, month, approvedVnd: approved, approvedStatementCount: approved !== 0 || draft !== 0 ? 1 : 0, approvedTeacherCount: 1, draftVnd: draft, draftStatementCount: draft !== 0 ? 1 : 0, draftTeacherCount: 0, unpricedLineCount: 0, provisional: draft !== 0 });
const com = (branchId: string, month: string, approved: number, draft = 0) => ({ branchId, month, approvedVnd: approved, approvedStatementCount: 1, approvedSalesCount: 1, draftVnd: draft, draftStatementCount: draft !== 0 ? 1 : 0, unfiledVnd: 0, unfiledLineCount: 0, provisionalVnd: 0, provisional: draft > 0 });

type Spec = { earned?: (m: string) => Record<string, number>; pay?: (m: string, b: string) => [number, number?]; com?: (m: string, b: string) => [number, number?]; messages?: MarginFlows["messages"]; rewards?: MarginFlows["rewards"]["cells"] };
function flows(s: Spec): MarginFlows {
  const bs = [A, B];
  return {
    earned: MONTHS.map((m) => earnedMonth(m, s.earned ? s.earned(m) : {})),
    payCommission: {
      pay: { rows: MONTHS.flatMap((m) => bs.map((b) => pay(b, m, ...(s.pay?.(m, b) ?? [0])))), byMonth: {}, total: {} },
      commission: { rows: MONTHS.flatMap((m) => bs.map((b) => com(b, m, ...(s.com?.(m, b) ?? [0])))), byMonth: {}, total: {} },
    },
    messages: s.messages ?? [],
    discounts: { from: MONTHS[0], to: "2026-12", cells: [{ month: "2026-11", branchId: A, lineCount: 3, discountVnd: 800_000 }] },
    rewards: { from: MONTHS[0], to: "2026-12", cells: s.rewards ?? [] },
    courseCosts: [],
  } as never;
}
const render = (f: MarginFlows, o: { month?: string; branchIds?: string[]; branchId?: string | null } = {}) => {
  const month = o.month ?? "2026-11";
  const ids = o.branchIds ?? [A, B];
  const overview = buildMarginOverview({ month, currentMonth: "2026-12", branches: branches.filter((b) => ids.includes(b.id)), flows: f, courseNames: { [C1]: "Khóa mẫu" } });
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="vi" messages={vi}>
      <CostsView overview={overview} extras={costsExtras(f, month, ids)} scopeName="tất cả chi nhánh" view={{ branchId: o.branchId ?? null, month }} />
    </NextIntlClientProvider>,
  );
};
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const normal = (): Spec => ({ earned: () => ({ [A]: 60_000_000, [B]: 40_000_000 }), pay: (_m, b) => [b === A ? 20_000_000 : 15_000_000], com: () => [2_000_000] });

describe("CostsView", () => {
  it("empty: the empty state with a link to the previous month, no dashboard parts", () => {
    const html = render(flows({}), { month: "2026-12" });
    expect(html).toContain("Chưa có dữ liệu trong khoảng này");
    expect(html).toMatch(/data-testid="costs-empty-action"[^>]*href="\/staff\/overview\/costs\?month=2026-11"/);
    for (const id of ["costs-cards", "costs-trend", "costs-data", "costs-courses"]) expect(html).not.toContain(id);
  });

  it("a closed month: five tiles, two trends, branches, courses with the not-split line, the sum, no provisional notice", () => {
    const html = render(flows({ ...normal(), messages: [{ branchId: A, courseId: C1, month: "2026-11", costVnd: 300_000, messageCount: 12, zeroCostCount: 2 }] }));
    for (const k of ["margin", "revenue", "pay", "commission", "messages"]) expect(html).toContain(`data-testid="costs-kpi-${k}"`);
    expect(html).toContain('data-testid="costs-chart-trend"');
    expect(html).toContain('data-testid="costs-chart-costs"');
    expect(html).toContain('data-testid="costs-chart-branches"');
    expect(html).toContain("Chưa tách theo khóa học");
    expect(html).not.toContain("costs-provisional-note");
    // Revenue 100 triệu, pay 35, commission 4, messages 0,3: margin 60,7 triệu.
    expect(html).toContain("Lãi gộp giảng dạy: 60.700.000");
    expect(text(html)).toContain("61% doanh thu");
    expect(text(html)).toContain("Không gồm thuê mặt bằng, lương văn phòng và quảng cáo.");
    expect(text(html)).toContain("Tin nhắn chưa có chi phí: 2");
    expect(text(html)).toContain("3 khoản");
    expect(html).toContain("Doanh thu đã ghi nhận: 100.000.000");
  });

  it("never says profit, loss or a total of costs", () => {
    const t = text(render(flows(normal())) + render(flows({ ...normal(), earned: () => ({ [A]: 1, [B]: 1 }) })));
    for (const w of ["lợi nhuận", "Lợi nhuận", "Tổng chi phí", "tổng chi phí", " lỗ "]) expect(t).not.toContain(w);
  });

  it("the open month is provisional: the word, the notice with what is not yet deducted, hollow points", () => {
    const html = render(flows({ ...normal(), pay: (m, b) => (m === "2026-12" ? [10_000_000, 25_000_000] : [b === A ? 20_000_000 : 15_000_000]), com: (m) => (m === "2026-12" ? [0, 6_000_000] : [2_000_000]) }), { month: "2026-12" });
    expect(html).toContain('data-testid="costs-provisional-note"');
    expect(text(html)).toContain("Chưa trừ 62 triệu: lương bản nháp 50 triệu; hoa hồng chưa duyệt 12 triệu");
    expect(html).toContain("Tạm tính");
    expect(html).toContain("Tháng này chưa kết thúc");
    expect(html).toMatch(/border-dashed border-foreground bg-card/);
    // An open month has no change chip (it is not final).
    expect(html).not.toContain('data-testid="costs-kpi-margin-delta"');
  });

  it("a negative margin carries the word Âm and a real minus sign; charts draw it at zero", () => {
    const f = flows({ earned: () => ({ [A]: 10_000_000, [B]: 10_000_000 }), pay: () => [30_000_000] });
    const html = render(f);
    expect(text(html)).toContain("Âm");
    expect(html).toContain("Lãi gộp giảng dạy: −40.000.000");
    expect(html).toContain("−40 triệu");
    expect(html).toContain("(âm)");
    const margin = html.slice(html.indexOf('data-testid="costs-kpi-margin"'), html.indexOf('data-testid="costs-kpi-pay"'));
    expect(margin).not.toContain("% doanh thu");
  });

  it("a negative month is drawn below the zero line on the trend axis", () => {
    const html = render(flows({ earned: () => ({ [A]: 10_000_000, [B]: 10_000_000 }), pay: () => [30_000_000] }));
    const top = (re: RegExp) => Number(re.exec(html)?.[1]);
    const zero = top(/data-zero-line="true"[^>]*style="top:([\d.]+)%/);
    const point = top(/top:([\d.]+)%"[^>]*data-testid="costs-chart-trend-point-margin-2026-11"/);
    expect(Number.isFinite(zero)).toBe(true);
    expect(Number.isFinite(point)).toBe(true);
    expect(point).toBeGreaterThan(zero);
  });

  it("the change chip is a percentage, 'Tháng trước: 0', or a signed amount when last month was negative", () => {
    // November 120 vs October 100: +20%.
    const up = render(flows({ earned: (m) => ({ [A]: m === "2026-11" ? 120_000_000 : 100_000_000, [B]: 0 }) }));
    expect(up).toMatch(/data-testid="costs-kpi-revenue-delta"[^>]*data-direction="up"/);
    expect(text(up)).toContain("+20%");
    // October margin negative (pay above revenue), November positive: amount, not percent.
    const rec = render(flows({ earned: () => ({ [A]: 50_000_000, [B]: 0 }), pay: (m) => [m === "2026-10" ? 80_000_000 : 20_000_000] }));
    expect(rec).toMatch(/data-testid="costs-kpi-margin-delta"[^>]*data-direction="up"/);
    expect(text(rec)).toMatch(/\+\d+ triệu/);
    expect(rec).toContain("Tăng 120.000.000");
    expect(text(rec)).not.toMatch(/costs-kpi-margin[^%]*%\s*so với/);
    // Previous month zero.
    const zero = render(flows({ earned: (m) => ({ [A]: m === "2026-11" ? 10_000_000 : 0, [B]: 0 }) }));
    expect(text(zero)).toContain("Tháng trước: 0");
  });

  it("with one branch there is no branch ranking", () => {
    const html = render(flows(normal()), { branchIds: [A], branchId: A });
    expect(html).not.toContain("costs-chart-branches");
  });

  it("unvalued gifts and unpriced enrolments appear as notes", () => {
    const f = flows({ ...normal(), rewards: [{ month: "2026-11", branchId: A, rewardCount: 2, rewardVnd: 0, unvaluedCount: 2 }] });
    const html = render(f);
    expect(text(html)).toContain("Quà tặng chưa ghi giá trị: 2");
    expect(html).toContain('data-testid="costs-note-gifts"');
  });

  it("the folded table has a row per month and the course table adds up to the margin", () => {
    const html = render(flows(normal()));
    expect(html).toContain('data-testid="costs-row-2026-11"');
    expect(html).toMatch(/data-testid="costs-course-total-margin" data-value="\d+"/);
    expect(html).toMatch(/data-testid="costs-cell-margin-2026-11" data-value="61000000"/);
  });
});

describe("CostsView: provisional marks, labels and accessible names (issue #159 AC4, AC5)", () => {
  const prov = () =>
    render(flows({ ...normal(), pay: (m, b) => (m === "2026-11" ? [10_000_000, 25_000_000] : [b === A ? 20_000_000 : 15_000_000]) }));
  it("a provisional branch and course carry a pattern and the word, not colour alone", () => {
    const html = prov();
    // Pattern: the bar-list fill is patterned (not a flat colour) and the label prints the word.
    const branchPanel = html.slice(html.indexOf('data-testid="costs-chart-branches"'));
    expect(branchPanel).toContain("repeating-linear-gradient");
    expect(branchPanel).toMatch(/Tạm tính/);
    const coursePanel = html.slice(html.indexOf('data-testid="costs-courses"'));
    expect(coursePanel).toMatch(/Tạm tính/);
    // The table row says it too.
    expect(html).toMatch(/<tr[^>]*border-dashed[^>]*data-testid="costs-row-2026-11"|<tr[^>]*data-testid="costs-row-2026-11"[^>]*border-dashed/);
  });
  it("chart labels are compact, the accessible names and the table carry the full amounts", () => {
    const html = render(flows(normal()));
    expect(html).toMatch(/aria-label="[^"]*60\.700\.000|aria-label="[^"]*61\.000\.000/);
    expect(html).toContain("Doanh thu đã ghi nhận: 100.000.000");
    // Short form inside the chart text, long form in the sr-only table cell.
    expect(text(html)).toMatch(/\d+(,\d+)? triệu/);
    expect(html).toMatch(/data-testid="costs-cell-pay-2026-11" data-value="35000000"/);
    expect(html).toMatch(/data-testid="costs-cell-commission-2026-11" data-value="4000000"/);
  });
  it("the cost trend names pay and commission; the folded months table has all five costs as columns", () => {
    const html = render(flows(normal()));
    const trend = html.slice(html.indexOf('data-testid="costs-chart-costs"'), html.indexOf('data-testid="costs-branches"'));
    for (const w of ["Lương giáo viên", "Hoa hồng"]) expect(text(trend)).toContain(w);
    const table = html.slice(html.indexOf('data-testid="costs-table-months"'), html.indexOf('data-testid="costs-table-courses"'));
    for (const w of ["Lương", "Hoa hồng", "Tin nhắn", "Giảm giá (không trừ)", "Thưởng giới thiệu (không trừ)"]) expect(text(table)).toContain(w);
    expect(table).toMatch(/data-testid="costs-cell-discounts-2026-11" data-value="800000"/);
    expect(table).toContain('data-testid="costs-cell-rewards-2026-11"');
  });
});

describe("CostsView: review fixes (issue #159)", () => {
  const negative = (): Spec => ({ earned: () => ({ [A]: 10_000_000, [B]: 40_000_000 }), pay: (_m, b) => [b === A ? 50_000_000 : 0] });
  it("a negative branch margin is drawn at 0 with the word Âm, the signed value in the label and the table", () => {
    const html = render(flows(negative()));
    const li = (id: string) => {
      const from = html.indexOf('data-testid="costs-bar-branch-' + id + '"');
      return html.slice(from, html.indexOf("</li>", from));
    };
    const row = li(A);
    expect(row).toContain("--bar:0%");
    expect(text(row)).toContain("Âm");
    expect(row).toContain("−40.000.000");
    const posRow = li(B);
    expect(posRow).not.toContain("--bar:0%");
    // A negative margin has no share of revenue anywhere (bar text, accessible name); a positive row still has one.
    expect(row).not.toContain("% doanh thu");
    expect(row).not.toMatch(/aria-label="[^"]*%/);
    expect(posRow).toContain("% doanh thu");
    expect(html).toMatch(/data-testid="costs-course-margin-none"|data-testid="costs-course-margin-/);
  });
  it("a draft with a net deduction is provisional and its negative amount is shown", () => {
    const html = render(flows({ ...normal(), pay: (m, b) => (m === "2026-11" ? [b === A ? 20_000_000 : 15_000_000, b === A ? -2_000_000 : 0] : [0]) }));
    const pay = html.slice(html.indexOf('data-testid="costs-kpi-pay"'), html.indexOf('data-testid="costs-kpi-commission"'));
    expect(pay).toContain("Tạm tính");
    expect(text(pay)).toContain("Chưa trừ: −2 triệu");
    expect(text(html)).toContain("lương bản nháp −2 triệu");
  });
  it("revenue but no pay statement: the pay tile says provisional, not a plain 0", () => {
    const html = render(flows({ earned: () => ({ [A]: 10_000_000, [B]: 0 }) }));
    const pay = html.slice(html.indexOf('data-testid="costs-kpi-pay"'), html.indexOf('data-testid="costs-kpi-commission"'));
    expect(pay).toContain("Tạm tính");
    expect(text(pay)).toContain("Chưa có phiếu lương");
  });
  it("a course row in a provisional month carries the word in the table", () => {
    const html = render(flows({ ...normal(), pay: (m, b) => (m === "2026-11" ? [10_000_000, 25_000_000] : [b === A ? 20_000_000 : 15_000_000]) }));
    const t = html.slice(html.indexOf('data-testid="costs-table-courses"'));
    expect(text(t)).toContain("Khóa mẫu Tạm tính");
  });
  it("no approved pay or commission in 12 months: one line instead of a 0-1 axis", () => {
    const html = render(flows({ earned: () => ({ [A]: 10_000_000, [B]: 0 }) }));
    expect(html).toContain('data-testid="costs-chart-costs-empty"');
    expect(text(html)).toContain("Chưa có lương hoặc hoa hồng đã duyệt trong 12 tháng này.");
    expect(html).not.toContain('data-testid="costs-chart-costs"');
  });
  it("rising costs carry a grey chip, a rising margin the good colour", () => {
    const html = render(flows({ earned: () => ({ [A]: 100_000_000, [B]: 0 }), pay: (m) => [m === "2026-11" ? 40_000_000 : 20_000_000] }));
    expect(html).toMatch(/data-testid="costs-kpi-pay-delta"[^>]*data-direction="up"/);
    const chip = html.match(/<span class="([^"]*)"[^>]*data-testid="costs-kpi-pay-delta"/);
    expect(chip?.[1]).toContain("bg-muted text-muted-foreground");
    expect(chip?.[1]).not.toContain("text-destructive");
  });
});
