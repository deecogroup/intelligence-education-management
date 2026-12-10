import { describe, expect, it } from "vitest";
import { parseHidden, toggleHidden } from "./series";
import {
  branchBarHref,
  branchFigures,
  cardChanges,
  hasFigures,
  hasProvisional,
  legendHref,
  monthlyFigures,
  ownMonthlyFigures,
  personFigures,
  personLinesHref,
  statementsHref,
  trendBarHref,
  trendMonths,
  type CommissionTrend,
  type TrendView,
} from "./trend";

const B1 = "11111111-1111-4111-8111-111111111111";
const B2 = "22222222-2222-4222-8222-222222222222";
const S1 = "33333333-3333-4333-8333-333333333333";
const S2 = "44444444-4444-4444-8444-444444444444";

const trend: CommissionTrend = {
  months: trendMonths("2026-12"),
  lines: [
    { month: "2026-11", branchId: B1, salesUserId: S1, stage: "approved", baseVnd: 10_000_000, amountVnd: 1_000_000, lineCount: 2 },
    { month: "2026-11", branchId: B2, salesUserId: S2, stage: "draft", baseVnd: 5_000_000, amountVnd: 500_000, lineCount: 1 },
    { month: "2026-12", branchId: B1, salesUserId: S1, stage: "unfiled", baseVnd: 20_000_000, amountVnd: 2_000_000, lineCount: 3 },
    { month: "2026-12", branchId: B1, salesUserId: S1, stage: "draft", baseVnd: 1_000_000, amountVnd: -100_000, lineCount: 1 },
    { month: "2026-12", branchId: B2, salesUserId: S2, stage: "unfiled", baseVnd: 3_000_000, amountVnd: 300_000, lineCount: 1 },
  ],
  statements: [
    { month: "2026-11", branchId: B1, status: "approved", statementCount: 1, tierBonusVnd: 200_000, totalVnd: 1_200_000 },
    { month: "2026-11", branchId: B2, status: "draft", statementCount: 1, tierBonusVnd: 0, totalVnd: 500_000 },
  ],
};

describe("trendMonths", () => {
  it("is the six months ending at the month, oldest first, across a year", () => {
    expect(trendMonths("2026-02")).toEqual(["2025-09", "2025-10", "2025-11", "2025-12", "2026-01", "2026-02"]);
  });
});

describe("monthlyFigures", () => {
  const f = monthlyFigures(trend);
  it("has one entry per month, zeros where nothing happened", () => {
    expect(f.map((x) => x.month)).toEqual(trend.months);
    expect(f[0]).toMatchObject({ totalVnd: 0, approvedVnd: 0, draftVnd: 0, unfiledVnd: 0, lineCount: 0 });
  });
  it("splits approved, draft and unfiled apart and totals them to the dong", () => {
    const dec = f[f.length - 1];
    expect(dec).toMatchObject({ approvedVnd: 0, draftVnd: -100_000, unfiledVnd: 2_300_000, totalVnd: 2_200_000, baseVnd: 24_000_000, lineCount: 5 });
    expect(dec.approvedVnd + dec.draftVnd + dec.unfiledVnd).toBe(dec.totalVnd);
    const nov = f[f.length - 2];
    expect(nov).toMatchObject({ approvedVnd: 1_000_000, draftVnd: 500_000, totalVnd: 1_500_000, tierApprovedVnd: 200_000, tierDraftVnd: 0, statementApprovedVnd: 1_200_000, statementDraftVnd: 500_000, statementApprovedCount: 1, statementDraftCount: 1 });
  });
  it("narrows to given branches", () => {
    const dec = monthlyFigures(trend, [B2])[trend.months.length - 1];
    expect(dec).toMatchObject({ unfiledVnd: 300_000, draftVnd: 0, totalVnd: 300_000 });
    expect(monthlyFigures(trend, [])[trend.months.length - 1].totalVnd).toBe(0);
  });
});

describe("cardChanges", () => {
  it("compares the last month with the one before", () => {
    const c = cardChanges(monthlyFigures(trend));
    expect(c.total).toMatchObject({ current: 2_200_000, previous: 1_500_000, change: 700_000, percent: 47 });
    expect(c.tier).toMatchObject({ current: 0, previous: 200_000, change: -200_000 });
  });
  it("has no percentage when the previous month is zero", () => {
    const only: CommissionTrend = { months: trend.months, lines: trend.lines.filter((l) => l.month === "2026-12"), statements: [] };
    expect(cardChanges(monthlyFigures(only)).total.percent).toBeNull();
  });
});

describe("branchFigures and personFigures", () => {
  it("gives one entry per branch of the month, in the given order", () => {
    const b = branchFigures(trend, "2026-12", [B2, B1]);
    expect(b.map((x) => x.branchId)).toEqual([B2, B1]);
    expect(b[0]).toMatchObject({ unfiledVnd: 300_000, totalVnd: 300_000 });
    expect(b[1]).toMatchObject({ draftVnd: -100_000, unfiledVnd: 2_000_000, totalVnd: 1_900_000 });
    expect(b[0].totalVnd + b[1].totalVnd).toBe(monthlyFigures(trend)[5].totalVnd);
  });
  it("splits one person's month and flags provisional parts", () => {
    const p = personFigures(trend, "2026-12", B1, S1);
    expect(p).toEqual({ approvedVnd: 0, draftVnd: -100_000, unfiledVnd: 2_000_000, totalVnd: 1_900_000 });
    expect(hasProvisional(p)).toBe(true);
    expect(hasProvisional(personFigures(trend, "2026-11", B1, S1))).toBe(false);
  });
});

describe("hasFigures", () => {
  it("is true for a negative amount too and false for all zeros", () => {
    expect(hasFigures(monthlyFigures(trend), ["draft"])).toBe(true);
    expect(hasFigures(monthlyFigures({ months: trend.months, lines: [], statements: [] }), ["approved", "draft", "unfiled"])).toBe(false);
  });
});

describe("ownMonthlyFigures (a salesperson)", () => {
  const own: CommissionTrend = {
    months: trendMonths("2026-12"),
    lines: [
      { month: "2026-11", branchId: B1, salesUserId: null, stage: "own", baseVnd: 4_000_000, amountVnd: 400_000, lineCount: 1 },
      { month: "2026-12", branchId: B1, salesUserId: null, stage: "own", baseVnd: 8_000_000, amountVnd: 800_000, lineCount: 2 },
    ],
    statements: [{ month: "2026-11", branchId: B1, status: "approved", statementCount: 1, tierBonusVnd: 0, totalVnd: 400_000 }],
  };
  it("has approved statement totals and the lines of each month apart", () => {
    const f = ownMonthlyFigures(own);
    expect(f[4]).toMatchObject({ month: "2026-11", approvedStatementVnd: 400_000, runningVnd: 400_000 });
    expect(f[5]).toMatchObject({ month: "2026-12", approvedStatementVnd: 0, runningVnd: 800_000, baseVnd: 8_000_000, lineCount: 2 });
  });
});

describe("series hide", () => {
  it("drops unknown keys and never hides everything", () => {
    expect(parseHidden("draft,zzz")).toEqual(["draft"]);
    expect(parseHidden("approved,draft,unfiled")).toEqual([]);
    expect(parseHidden(undefined)).toEqual([]);
    expect(toggleHidden(["draft"], "unfiled")).toEqual(["draft", "unfiled"]);
    expect(toggleHidden(["draft", "unfiled"], "approved")).toBeNull();
    expect(toggleHidden(["draft"], "draft")).toEqual([]);
    expect(toggleHidden([], "draft")).toEqual(["draft"]);
  });
});

describe("links", () => {
  const view: TrendView = { month: "2026-12", currentMonth: "2026-12", branchId: B1, hide: ["draft"] };
  it("opens the statements of a month for approved and draft amounts, the overview for unfiled", () => {
    expect(trendBarHref("approved", "2026-11", 1, view)).toBe(`/staff/commission/statements?month=2026-11&branch=${B1}`);
    expect(trendBarHref("draft", "2026-11", 1, view)).toBe(`/staff/commission/statements?month=2026-11&branch=${B1}`);
    expect(trendBarHref("unfiled", "2026-11", 1, view)).toBe(`/staff/commission?month=2026-11&branch=${B1}&hide=draft`);
  });
  it("never links zero, negative or the overview already open", () => {
    expect(trendBarHref("approved", "2026-11", 0, view)).toBeNull();
    expect(trendBarHref("draft", "2026-11", -5, view)).toBeNull();
    expect(trendBarHref("unfiled", "2026-12", 10, view)).toBeNull();
    expect(branchBarHref("approved", B2, 0, view)).toBeNull();
    expect(personLinesHref({ month: "2026-12", salesUserId: S1, amount: 0 })).toBeNull();
    expect(personLinesHref({ month: "2026-12", salesUserId: S1, amount: -1 })).toBeNull();
  });
  it("opens a branch's statements or overview and a person's lines", () => {
    expect(branchBarHref("approved", B2, 5, view)).toBe(`/staff/commission/statements?month=2026-12&branch=${B2}`);
    expect(branchBarHref("unfiled", B2, 5, view)).toBe(`/staff/commission?month=2026-12&branch=${B2}&hide=draft`);
    expect(personLinesHref({ month: "2026-12", branchId: B1, salesUserId: S1, amount: 9 })).toBe(`/staff/commission?month=2026-12&branch=${B1}&salesUserId=${S1}#commission-lines`);
    expect(statementsHref({ month: "2026-05" })).toBe("/staff/commission/statements?month=2026-05");
  });
  it("builds legend links that toggle one series, none for the last visible one", () => {
    expect(legendHref({ ...view, hide: ["draft", "unfiled"] }, "approved")).toBeNull();
    expect(legendHref(view, "draft")).toBe(`/staff/commission?month=2026-12&branch=${B1}`);
    expect(legendHref({ ...view, hide: [] }, "unfiled")).toBe(`/staff/commission?month=2026-12&branch=${B1}&hide=unfiled`);
  });
});
