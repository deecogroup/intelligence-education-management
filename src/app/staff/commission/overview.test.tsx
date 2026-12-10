import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import vi from "../../../../messages/vi.json";
import type { CommissionStatementSummary } from "@/features/commission-statements/service";
import type { CommissionSummary } from "@/features/commission/service";
import { branchFigures, monthlyFigures, ownMonthlyFigures, trendMonths, type CommissionTrend, type TrendView } from "@/features/commission/trend";
import { OwnCards, TeamCards } from "./overview-cards";
import { BranchCompare, OwnTrend, PersonRanking, TeamTrend } from "./overview-charts";
import { BranchTable, MonthlyTable, OwnMonthlyTable, PersonTable } from "./overview-tables";
import { StatementsHeader } from "./statements/statements-header";

// States the seed cannot be made to show without changing shared data (#325): draft and approved statements in the
// six months, the unfinished month, several branches, a negative amount, and what a salesperson's page may contain.
const B1 = "00000000-0000-4000-8000-0000000b0001";
const B2 = "00000000-0000-4000-8000-0000000b0002";
const S1 = "00000000-0000-4000-8000-0000000a0001";
const S2 = "00000000-0000-4000-8000-0000000a0002";
const view: TrendView = { month: "2026-12", currentMonth: "2026-12", branchId: null, hide: [] };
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

describe("TeamTrend", () => {
  const out = wrap(<TeamTrend figures={figures} view={view} />);
  it("draws approved apart from drafts and not-yet-filed, every bar with its series pattern and its word", () => {
    for (const s of ["approved", "draft", "unfiled"]) expect(out).toContain(`data-testid="cm-bar-${s}-2026-11"`);
    expect(out).toContain("Tháng 11/2026, Đã duyệt: 1.234.567 ₫");
    expect(out).toContain("Tháng 11/2026, Bản nháp (tạm tính): 876.543 ₫");
    expect(out).toContain("Tháng 12/2026, Tạm tính (chưa vào bảng): 1.900.000 ₫");
    expect(out).toMatch(/data-series="draft"[^>]*data-provisional="true"/);
    expect(out).not.toMatch(/data-series="approved"[^>]*data-provisional="true"/);
    // The provisional bars keep their series pattern (draft: stripes, unfiled: dots) next to the dashed outline.
    expect(out).toContain("repeating-linear-gradient(45deg");
    expect(out).toContain("radial-gradient");
    expect(out).toContain("outline-dashed");
  });
  it("names the unfinished month and its legend item, and keeps compact labels with full amounts in names", () => {
    expect(out).toContain("Tháng hiện tại chưa kết thúc");
    expect(out).toContain('data-testid="cm-legend-provisional-team"');
    expect(out).toContain("1,2 triệu");
    expect(out).toContain("Tháng 12/2026, Tạm tính (chưa vào bảng): 1.900.000 ₫. Tháng hiện tại chưa kết thúc");
  });
  it("links statements for approved and draft bars, the month for unfiled, and never a zero or the month shown", () => {
    expect(hrefOf(out, "cm-bar-approved-2026-11")).toBe("/staff/commission/statements?month=2026-11");
    expect(hrefOf(out, "cm-bar-draft-2026-11")).toBe("/staff/commission/statements?month=2026-11");
    expect(isLink(out, "cm-bar-approved-2026-12")).toBe(false); // zero
    expect(isLink(out, "cm-bar-unfiled-2026-12")).toBe(false); // the month already open
    expect(isLink(out, "cm-bar-draft-2026-10")).toBe(false); // zero
    const earlier = wrap(<TeamTrend figures={figures} view={{ ...view, month: "2026-11" }} />);
    expect(hrefOf(earlier, "cm-bar-unfiled-2026-12")).toBe("/staff/commission?month=2026-12");
  });
  it("hides a series through the legend and never lets the last one go", () => {
    expect(out).toContain("hide=draft");
    const hidden = wrap(<TeamTrend figures={figures} view={{ ...view, hide: ["draft", "unfiled"] }} />);
    expect(hidden).not.toContain("cm-bar-draft-");
    expect(hidden).not.toContain("cm-bar-unfiled-");
    expect(hidden).toContain('data-testid="cm-legend-approved-team"');
    expect(isLink(hidden, "cm-legend-approved-team")).toBe(false);
  });
  it("draws nothing when there is no figure, and no bar link for a negative amount", () => {
    expect(wrap(<TeamTrend figures={monthlyFigures({ months: trend.months, lines: [], statements: [] })} view={view} />)).toBe("");
    const neg = monthlyFigures({ months: trend.months, lines: [{ month: "2026-12", branchId: B1, salesUserId: S1, stage: "unfiled", baseVnd: 0, amountVnd: -500_000, lineCount: 1 }], statements: [] });
    const o = wrap(<TeamTrend figures={neg} view={{ ...view, month: "2026-12" }} />);
    expect(o).toContain("−500 nghìn");
    expect(isLink(o, "cm-bar-unfiled-2026-12")).toBe(false);
    expect(o).toContain('data-testid="cm-legend-provisional-team"'); // a negative-only provisional month still shows the legend item
  });
});

describe("PersonRanking", () => {
  it("marks a row with provisional parts by pattern and word, sorts by amount, and links only rows with an amount", () => {
    const out = wrap(<PersonRanking rows={rowsOf("2026-12")} trend={trend} view={view} showBranch />);
    expect(out.indexOf("Tư Vấn Một (Mẫu) · Chi nhánh 1 (mẫu)")).toBeLessThan(out.indexOf("Tư Vấn Hai (Mẫu) · Chi nhánh 2 (mẫu)"));
    expect(out).toContain("2 triệu · Tạm tính");
    expect(out).toContain("Gồm số tạm tính (bản nháp hoặc chưa vào bảng).");
    expect(out).toContain("repeating-linear-gradient(45deg");
    expect(out).toContain(`salesUserId=${S1}`);
    // The second row has a negative total: not a link, its name does not offer to open anything.
    expect(out).not.toContain(`salesUserId=${S2}`);
    const second = out.slice(out.indexOf('data-testid="cm-rank-row-1"'));
    expect(second).not.toContain("Mở các dòng hoa hồng");
    expect(out).toContain("−100 nghìn");
  });
  it("is solid and says nothing about provisional for approved-only amounts", () => {
    const out = wrap(<PersonRanking rows={rowsOf("2026-10").slice(0, 1)} trend={trend} view={{ ...view, month: "2026-10" }} showBranch={false} />);
    expect(out).not.toContain("Tạm tính");
    expect(out).not.toContain("repeating-linear-gradient");
  });
});

describe("BranchCompare and its table", () => {
  const branches = branchFigures(trend, "2026-12", [B1, B2]).map((b, i) => ({ ...b, name: `Chi nhánh ${i + 1} (mẫu)` }));
  it("has the three series per branch, links by series, and the table equals the bars to the dong", () => {
    const out = wrap(<BranchCompare branches={branches} view={view} />);
    expect(out).toContain("Chi nhánh 1 (mẫu), Tạm tính (chưa vào bảng): 2.000.000 ₫");
    expect(out).toContain(`branch=${B1}`);
    expect(isLink(out, "cm-bar-branch-approved-0")).toBe(false);
    expect(hrefOf(out, "cm-bar-branch-unfiled-0")).toBe(`/staff/commission?month=2026-12&branch=${B1}`);
    const table = wrap(<BranchTable branches={branches} />);
    expect(table).toContain("2.000.000");
    expect(table).toContain("-100.000 ₫");
    expect(table).toContain("Tạm tính (chưa vào bảng)");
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
  it("the person table splits each person by status", () => {
    const out = wrap(<PersonTable rows={rowsOf("2026-11")} trend={trend} month="2026-11" />);
    expect(out).toContain("1.234.567");
    expect(out).toContain("876.543");
  });
});

describe("TeamCards", () => {
  const summary: CommissionSummary = { month: "2026-12", rows: rowsOf("2026-12"), totals: { baseVnd: 21_000_000, amountVnd: 1_900_000 }, pendingCount: 2 };
  it("has the five figures, the change against last month, the parts apart and provisional words", () => {
    const out = wrap(<TeamCards summary={summary} figures={figures} branchId={null} monthText="tháng 12/2026" />);
    expect(out).toContain('data-testid="commission-total-amount"');
    expect(out).toContain("1.900.000");
    expect(out).toContain("Tạm tính (chưa vào bảng): 1.900.000 ₫");
    // 1.900.000 against 2.111.110 the month before: a drop, written with words and numbers (full amount for screen readers).
    expect(tagOf(out, "cm-card-total-change")).not.toBe("");
    expect(out).toContain("−211,1 nghìn (−10%) so với kỳ trước");
    expect(out).toContain("−211.110 ₫ (−10%) so với kỳ trước");
    expect(out).toContain("Thưởng bậc đã duyệt");
    expect(out).toContain("4 dòng");
    expect(out).toContain("2 khoản");
    expect(out).toContain("Bản nháp và khoản chưa vào bảng là số tạm tính");
    // The tier card of a month with nothing approved is plain text, not a dead link.
    expect(out).not.toContain('data-testid="cm-card-tier-link"');
  });
  it("links the tier bonus card to the statements of a month that has one", () => {
    const nov = { ...summary, month: "2026-11" };
    const out = wrap(<TeamCards summary={nov} figures={figures.slice(0, 5)} branchId={B1} monthText="tháng 11/2026" />);
    expect(out).toContain(`href="/staff/commission/statements?month=2026-11&amp;branch=${B1}"`);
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
  const summary: CommissionSummary = { month: "2026-12", rows: [], totals: { baseVnd: 8_000_000, amountVnd: 800_000 }, pendingCount: 0 };
  const html = wrap(
    <>
      <OwnCards summary={summary} figures={f} monthText="tháng 12/2026" currentMonth="2026-12" />
      <OwnTrend figures={f} view={view} />
      <OwnMonthlyTable figures={f} currentMonth="2026-12" />
    </>,
  );
  it("shows the running total marked Tạm tính with the change against last month, and last month's lines", () => {
    expect(html).toContain("800.000");
    expect(html).toContain("Tạm tính");
    expect(html).toContain("Tạm tính: tháng chưa kết thúc");
    expect(html).toContain("Tháng 11/2026 (các dòng hoa hồng): 400.000 ₫");
    expect(html).toContain("so với kỳ trước");
  });
  it("draws their approved statement and the provisional running bar, the table equals them to the dong", () => {
    expect(html).toContain("Tháng 11/2026, Đã duyệt (bảng hoa hồng): 412.345 ₫");
    expect(html).toContain("Tháng 12/2026, Tạm tính (các dòng hiện có): 800.000 ₫. Tháng hiện tại chưa kết thúc");
    expect(html).toContain("412.345");
    expect(html).toMatch(/data-series="ownRunning"[^>]*data-provisional="true"/);
  });
  it("has no draft, no team series, no ranking, no tier, no rate and no id of anyone", () => {
    for (const word of ["Bản nháp", "cm-bar-draft", "cm-bar-unfiled", "cm-rank", "Thưởng bậc", "Tỷ lệ", "Số tiền cố định", S1, S2, B1]) expect(html, word).not.toContain(word);
    expect(html).not.toContain("hide=");
  });
  it("draws nothing for a salesperson with no approved statement and no running figure", () => {
    expect(wrap(<OwnTrend figures={ownMonthlyFigures({ months: own.months, lines: [], statements: [] })} view={view} />)).toBe("");
  });
});

describe("StatementsHeader", () => {
  const st = (status: "draft" | "approved", total: number, n: string): CommissionStatementSummary =>
    ({ id: `i${n}`, version: 1, status, month: "2026-11", branchId: B1, branchName: "Chi nhánh 1 (mẫu)", salesUserId: S1, salesName: "Tư Vấn (Mẫu)", lineCount: 1, revenueVnd: 0, linesTotalVnd: total, tierBonusVnd: 0, totalVnd: total, builtAt: "", approvedAt: null, approvedByName: null }) as CommissionStatementSummary;
  const statements = [st("approved", 1_434_567, "1"), st("approved", 100_000, "2"), st("draft", 926_543, "3")];
  it("shows the totals by status with the draft marked provisional, and the approved trend with its table", () => {
    const out = wrap(<StatementsHeader month="2026-11" currentMonth="2026-12" statements={statements} trend={trend} branchId={null} showDraft />);
    expect(out).toContain("1.534.567");
    expect(out).toContain("926.543");
    expect(out).toContain("2 bảng");
    expect(out).toContain("Bản nháp (tạm tính)");
    expect(out).toContain("Tạm tính");
    expect(out).toContain('data-testid="st-bar-approved-2026-11"');
    expect(out).toContain("Tháng 11/2026, Đã duyệt: 1.434.567 ₫");
    // The month shown and a month with 0 are not links.
    expect(isLink(out, "st-bar-approved-2026-11")).toBe(false);
    expect(out).toContain("st-table-month-2026-10");
  });
  it("for a salesperson has no draft card and no draft word", () => {
    const out = wrap(<StatementsHeader month="2026-11" currentMonth="2026-12" statements={[statements[0]]} trend={trend} branchId={null} showDraft={false} />);
    expect(out).not.toContain("st-card-draft");
    expect(out).not.toContain("Bản nháp");
  });
});
