import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import vi from "../../../../messages/vi.json";
import type { CommissionSummary } from "@/features/commission/service";
import { branchFigures, monthlyFigures, ownMonthlyFigures, trendMonths, type CommissionTrend, type TrendView } from "@/features/commission/trend";
import { OwnBody } from "./overview-own";
import { TeamBody } from "./overview-team";
import { BranchTable, MonthlyTable, OwnMonthlyTable, PersonTable } from "./overview-tables";
import { StatementsHeader } from "./statements/statements-header";

// States the seed cannot be made to show without changing shared data (#325, #389): draft and approved statements in the
// six months, the unfinished month, several branches, a negative amount, and what a salesperson's page may contain.
const B1 = "00000000-0000-4000-8000-0000000b0001";
const B2 = "00000000-0000-4000-8000-0000000b0002";
const S1 = "00000000-0000-4000-8000-0000000a0001";
const S2 = "00000000-0000-4000-8000-0000000a0002";
const view: TrendView = { month: "2026-12", count: 6, currentMonth: "2026-12", branchId: null };
const wrap = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="vi" messages={vi} timeZone="Asia/Ho_Chi_Minh">
      {node}
    </NextIntlClientProvider>,
  ).replace(/\u00a0/g, " ");
/** The opening tag of the element with this test id. */
const tagOf = (out: string, id: string) => out.match(new RegExp(`<(?:a|span|div) [^>]*data-testid="${id}"[^>]*>`))?.[0] ?? "";
const isLink = (out: string, id: string) => tagOf(out, id).startsWith("<a ");
const hrefOf = (out: string, id: string) => tagOf(out, id).match(/href="([^"]*)"/)?.[1]?.replace(/&amp;/g, "&");

const trend: CommissionTrend = {
  months: trendMonths("2026-12"),
  lines: [
    { month: "2026-10", branchId: B1, salesUserId: S1, stage: "approved", baseVnd: 9_000_000, amountVnd: 900_000, lineCount: 2 },
    { month: "2026-11", branchId: B1, salesUserId: S1, stage: "approved", baseVnd: 10_000_000, amountVnd: 1_234_567, lineCount: 2 },
    { month: "2026-11", branchId: B2, salesUserId: S2, stage: "draft", baseVnd: 5_000_000, amountVnd: 876_543, lineCount: 1 },
    { month: "2026-12", branchId: B1, salesUserId: S1, stage: "unfiled", baseVnd: 20_000_000, amountVnd: 2_000_000, lineCount: 3 },
    { month: "2026-12", branchId: B2, salesUserId: S2, stage: "unfiled", baseVnd: 1_000_000, amountVnd: -100_000, lineCount: 1 },
  ],
  statements: [
    { month: "2026-11", branchId: B1, status: "approved", statementCount: 1, tierBonusVnd: 200_000, totalVnd: 1_434_567 },
    { month: "2026-11", branchId: B2, status: "draft", statementCount: 1, tierBonusVnd: 50_000, totalVnd: 926_543 },
  ],
};
const figures = monthlyFigures(trend);
const rowsOf = (month: string): CommissionSummary["rows"] =>
  [
    { branchId: B1, branchName: "Chi nhánh 1 (mẫu)", salesUserId: S1, salesName: "Tư Vấn Một (Mẫu)" },
    { branchId: B2, branchName: "Chi nhánh 2 (mẫu)", salesUserId: S2, salesName: "Tư Vấn Hai (Mẫu)" },
  ].map((r) => {
    const l = trend.lines.filter((x) => x.month === month && x.branchId === r.branchId);
    return { ...r, baseVnd: l.reduce((n, x) => n + x.baseVnd, 0), amountVnd: l.reduce((n, x) => n + x.amountVnd, 0), lineCount: l.reduce((n, x) => n + x.lineCount, 0) };
  });

const tables = <p data-testid="tables-slot" />;
const twoBranches = [
  { id: B1, name: "Chi nhánh 1 (mẫu)" },
  { id: B2, name: "Chi nhánh 2 (mẫu)" },
];

describe("TeamBody", () => {
  const out = wrap(<TeamBody rows={rowsOf("2026-12")} trend={trend} view={view} compare={twoBranches} showBranchOnRank tables={tables} />);
  it("has the four tiles of the period with the parts apart, never added into each other", () => {
    for (const k of ["approved", "draft", "unfiled", "statements"]) expect(out).toContain(`data-testid="cm-kpi-${k}"`);
    // Six months: approved 900.000 + 1.234.567, draft 876.543, unfiled 2.000.000 - 100.000; full amounts are in the tile text.
    expect(out).toContain("2.134.567 ₫");
    expect(out).toContain("876.543 ₫");
    expect(out).toContain("1.900.000 ₫");
    expect(out).toContain("2 bảng");
  });
  it("marks the draft and not-yet-filed tiles Tạm tính, and not the approved one", () => {
    const tile = (k: string) => out.slice(out.indexOf(`data-testid="cm-kpi-${k}"`), out.indexOf(`data-testid="cm-kpi-${k}-value"`));
    expect(tile("draft")).toContain("Tạm tính");
    expect(tile("unfiled")).toContain("Tạm tính");
    expect(tile("approved")).not.toContain("Tạm tính");
  });
  it("links the approved, draft and statements tiles to the statements, and the unfiled tile to nothing", () => {
    expect(hrefOf(out, "cm-kpi-approved")).toBe("/staff/commission/statements?month=2026-12&months=6");
    expect(hrefOf(out, "cm-kpi-draft")).toBe("/staff/commission/statements?month=2026-12&months=6");
    expect(isLink(out, "cm-kpi-unfiled")).toBe(false);
  });
  it("draws approved, draft and not-yet-filed as lines, the provisional ones dashed or dotted with hollow markers, with full amounts in each month's name", () => {
    expect(out).toMatch(/stroke-dasharray="6 4"[^>]*data-series="draft"/);
    expect(out).toMatch(/stroke-dasharray="1 4"[^>]*data-series="unfiled"/);
    expect(out).toContain("Tháng 11/2026: Đã duyệt: 1.234.567 ₫; Bản nháp (tạm tính): 876.543 ₫; Tạm tính (chưa vào bảng): 0 ₫");
    expect(out).toContain("Tháng 12/2026: Đã duyệt: 0 ₫; Bản nháp (tạm tính): 0 ₫; Tạm tính (chưa vào bảng): 1.900.000 ₫. Tháng hiện tại chưa kết thúc");
    expect(out).toContain("border-dashed border-foreground");
    expect(out).toContain('data-current="true"');
    expect(hrefOf(out, "cm-month-2026-11")).toBe("/staff/commission/statements?month=2026-11&months=6");
    expect(isLink(out, "cm-month-2026-12")).toBe(false); // only unfiled commission: no statement to open
    expect(isLink(out, "cm-month-2026-09")).toBe(false); // nothing at all
  });
  it("has the panels per salesperson and per branch, provisional rows by pattern and word, and the tables slot", () => {
    expect(out).toContain("Theo tư vấn viên");
    expect(out).toContain("Theo chi nhánh");
    expect(out.indexOf("Tư Vấn Một (Mẫu) · Chi nhánh 1 (mẫu)")).toBeLessThan(out.indexOf("Tư Vấn Hai (Mẫu) · Chi nhánh 2 (mẫu)"));
    expect(out).toContain("Tạm tính");
    expect(out).toContain("repeating-linear-gradient(45deg");
    expect(out).toContain("Gồm số tạm tính (bản nháp hoặc chưa vào bảng).");
    expect(out).toContain('data-testid="tables-slot"');
  });
  it("opens a person's lines of the period and a branch's overview, and links nothing with an amount of 0 or less", () => {
    expect(hrefOf(out, "cm-rank-row-0")).toBe(`/staff/commission?month=2026-12&months=6&salesUserId=${S1}#commission-lines`);
    expect(isLink(out, "cm-rank-row-1")).toBe(false); // a negative total
    expect(hrefOf(out, "cm-branch-row-0")).toBe(`/staff/commission?month=2026-12&months=6&branch=${B1}`);
  });
  it("leaves out the branch panel for one branch and the person panel without rows", () => {
    const one = wrap(<TeamBody rows={rowsOf("2026-12")} trend={trend} view={view} compare={[]} showBranchOnRank={false} tables={tables} />);
    expect(one).not.toContain('data-testid="cm-compare"');
    const none = wrap(<TeamBody rows={[]} trend={trend} view={view} compare={[]} showBranchOnRank={false} tables={tables} />);
    expect(none).not.toContain('data-testid="cm-rank"');
  });
  it("the period of one month compares with the month before and still draws six months", () => {
    const one = wrap(<TeamBody rows={rowsOf("2026-12")} trend={trend} view={{ ...view, count: 1 }} compare={[]} showBranchOnRank={false} tables={tables} />);
    expect(one).toContain("1.900.000 ₫");
    expect(one).not.toContain("2.134.567 ₫");
    expect(one).toContain("cm-month-2026-07");
  });
});

describe("tables", () => {
  it("the monthly table has every month with the parts apart, the unfinished month named, tier bonuses and base in full", () => {
    const out = wrap(<MonthlyTable figures={figures} currentMonth="2026-12" />);
    for (const m of trend.months) expect(out).toContain(`cm-table-month-${m}`);
    for (const n of ["1.234.567", "876.543", "1.900.000", "200.000", "50.000", "21.000.000"]) expect(out).toContain(n);
    expect(out).toContain("Tháng hiện tại chưa kết thúc");
    expect(out).toContain("Bản nháp (tạm tính)");
    expect(out).toContain("Thưởng bậc (bản nháp, tạm tính)");
  });
  it("the person table splits each person by status over the months given", () => {
    const out = wrap(<PersonTable rows={rowsOf("2026-11")} trend={trend} months={["2026-11"]} />);
    expect(out).toContain("1.234.567");
    expect(out).toContain("876.543");
  });
  it("the branch table equals the branch figures to the dong", () => {
    const branches = branchFigures(trend, ["2026-12"], [B1, B2]).map((b, i) => ({ ...b, name: `Chi nhánh ${i + 1} (mẫu)` }));
    const table = wrap(<BranchTable branches={branches} />);
    expect(table).toContain("2.000.000");
    expect(table).toContain("-100.000 ₫");
    expect(table).toContain("Tạm tính (chưa vào bảng)");
  });
});

describe("a salesperson's page", () => {
  const own: CommissionTrend = {
    months: trendMonths("2026-12"),
    lines: [
      { month: "2026-11", branchId: B2, salesUserId: null, stage: "own", baseVnd: 4_000_000, amountVnd: 400_000, lineCount: 1 },
      { month: "2026-12", branchId: B2, salesUserId: null, stage: "own", baseVnd: 8_000_000, amountVnd: 800_000, lineCount: 2 },
    ],
    statements: [{ month: "2026-11", branchId: B2, status: "approved", statementCount: 1, tierBonusVnd: 0, totalVnd: 412_345 }],
  };
  const f = ownMonthlyFigures(own);
  const html = wrap(
    <>
      <OwnBody trend={own} view={view} tables={<OwnMonthlyTable figures={f} currentMonth="2026-12" />} />
    </>,
  );
  it("shows the approved statements and the lines' total marked Tạm tính while the month is open, with the change chip", () => {
    expect(html).toContain("412.345 ₫");
    expect(html).toContain("1.200.000 ₫");
    const earned = html.slice(html.indexOf('data-testid="cm-kpi-earned"'), html.indexOf('data-testid="cm-kpi-earned-value"'));
    expect(earned).toContain("Tạm tính");
    expect(html).toContain('data-testid="cm-kpi-earned-delta"');
    expect(html).toContain("1 bảng");
  });
  it("draws their approved statement and the provisional running point for the open month, the table equals them", () => {
    expect(html).toContain("Tháng 11/2026: Đã duyệt (bảng hoa hồng): 412.345 ₫");
    expect(html).toContain("Tháng 12/2026: Đã duyệt (bảng hoa hồng): 0 ₫; Tạm tính (các dòng hiện có): 800.000 ₫. Tháng hiện tại chưa kết thúc");
    expect(html).toContain("412.345");
    expect(html).toContain("border-dashed border-foreground");
  });
  it("has no draft, no team series, no ranking, no tier, no rate and no id of anyone", () => {
    for (const word of ["Bản nháp", "cm-kpi-draft", "cm-kpi-unfiled", "cm-rank", "cm-compare", "Thưởng bậc", "Tỷ lệ", "Số tiền cố định", S1, S2, B1]) expect(html, word).not.toContain(word);
  });
  it("is not marked provisional when the period does not reach the open month", () => {
    const past = wrap(<OwnBody trend={{ ...own, months: trendMonths("2026-11") }} view={{ ...view, month: "2026-11" }} tables={null} />);
    expect(past).not.toContain("Tạm tính");
  });
  it("draws no trend for a salesperson with no approved statement and no running figure", () => {
    const empty = wrap(<OwnBody trend={{ months: own.months, lines: [], statements: [] }} view={view} tables={null} />);
    expect(empty).not.toContain('data-testid="cm-trend"');
  });
});

describe("StatementsHeader", () => {
  it("shows the period's approved, draft and not-yet-filed totals with the draft marked provisional, and the statement trend with its table", () => {
    const out = wrap(<StatementsHeader trend={trend} view={{ ...view, month: "2026-11" }} showDraft listHref="#statement-list" />);
    expect(out).toContain("1.434.567 ₫");
    expect(out).toContain("926.543 ₫");
    expect(out).toContain("1.900.000 ₫");
    expect(out).toContain("2 bảng");
    expect(out).toContain("Bản nháp");
    expect(out).toContain("Tạm tính");
    expect(hrefOf(out, "cm-kpi-approved")).toBeUndefined();
    expect(hrefOf(out, "st-kpi-approved")).toBe("#statement-list");
    expect(hrefOf(out, "st-kpi-unfiled")).toBe("/staff/commission?month=2026-11&months=6");
    expect(out).toContain("Tháng 11/2026: Đã duyệt: 1.434.567 ₫; Bản nháp (tạm tính): 926.543 ₫");
    expect(isLink(out, "st-month-2026-11")).toBe(false); // the month listed below
    expect(out).toContain("st-table-month-2026-10");
  });
  it("for a salesperson has no draft and no not-yet-filed tile and no draft word", () => {
    const out = wrap(<StatementsHeader trend={{ ...trend, lines: [], statements: trend.statements.filter((s) => s.status === "approved") }} view={{ ...view, month: "2026-11" }} showDraft={false} listHref="#statement-list" />);
    expect(out).not.toContain("st-kpi-draft");
    expect(out).not.toContain("st-kpi-unfiled");
    expect(out).not.toContain("Bản nháp");
    expect(out).toContain("1.434.567 ₫");
  });
});
