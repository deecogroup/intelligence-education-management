import { describe, expect, it } from "vitest";
import {
  branchRowHref,
  branchFigures,
  hasFigures,
  hasProvisional,
  monthHref,
  monthlyFigures,
  ownMonthlyFigures,
  personFigures,
  personLinesHref,
  statementsHref,
  splitPeriod,
  sumFigures,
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

describe("splitPeriod and sumFigures", () => {
  it("splits the period from the one before it and sums each part", () => {
    const f = monthlyFigures(trend);
    const { current, previous } = splitPeriod(f, 2);
    expect(current.map((x) => x.month)).toEqual(["2026-11", "2026-12"]);
    expect(previous.map((x) => x.month)).toEqual(["2026-09", "2026-10"]);
    expect(sumFigures(current)).toMatchObject({ approvedVnd: 1_000_000, draftVnd: 400_000, unfiledVnd: 2_300_000, totalVnd: 3_700_000, statementApprovedCount: 1, statementDraftCount: 1 });
    expect(sumFigures(previous).totalVnd).toBe(0);
  });
  it("has a shorter previous part when the read is short", () => {
    expect(splitPeriod([1, 2, 3], 2)).toEqual({ current: [2, 3], previous: [1] });
    expect(splitPeriod([1], 3)).toEqual({ current: [1], previous: [] });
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
  it("sums a period of months for a branch and a person", () => {
    expect(branchFigures(trend, ["2026-11", "2026-12"], [B1])[0]).toMatchObject({ approvedVnd: 1_000_000, draftVnd: -100_000, unfiledVnd: 2_000_000, totalVnd: 2_900_000 });
    expect(personFigures(trend, ["2026-11", "2026-12"], B1, S1).totalVnd).toBe(2_900_000);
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

describe("links", () => {
  const view: TrendView = { month: "2026-12", count: 6, currentMonth: "2026-12", branchId: B1 };
  it("opens the statements of a month with approved or draft commission, keeping the period and branch", () => {
    expect(monthHref("2026-11", { approvedVnd: 1, draftVnd: 0 }, view)).toBe(`/staff/commission/statements?month=2026-11&months=6&branch=${B1}`);
    expect(monthHref("2026-11", { approvedVnd: 0, draftVnd: 5 }, view)).toBe(`/staff/commission/statements?month=2026-11&months=6&branch=${B1}`);
  });
  it("never links zero, negative or draft-only-negative months", () => {
    expect(monthHref("2026-11", { approvedVnd: 0, draftVnd: 0 }, view)).toBeNull();
    expect(monthHref("2026-11", { approvedVnd: -1, draftVnd: -5 }, view)).toBeNull();
    expect(branchRowHref(B2, 0, view)).toBeNull();
    expect(personLinesHref({ month: "2026-12", salesUserId: S1, amount: -1 })).toBeNull();
  });
  it("opens a branch's overview of the same period and a person's lines of the period", () => {
    expect(branchRowHref(B2, 5, view)).toBe(`/staff/commission?month=2026-12&months=6&branch=${B2}`);
    expect(branchRowHref(B1, 5, view)).toBeNull();
    expect(personLinesHref({ month: "2026-12", months: 3, branchId: B1, salesUserId: S1, amount: 5 })).toBe(`/staff/commission?month=2026-12&months=3&branch=${B1}&salesUserId=${S1}#commission-lines`);
    expect(statementsHref({ month: "2026-12" })).toBe("/staff/commission/statements?month=2026-12");
  });
});
