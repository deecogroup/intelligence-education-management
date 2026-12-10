import { describe, expect, it } from "vitest";
import { groupEarnedOutstanding, type EarnedTuitionLine } from "@/modules/records";
import { earnedBranchGroups, earnedBranches, earnedBranchHref, earnedCards, earnedCourseRanking, earnedLegendHref, earnedMonthHref, earnedMonthlyGroups, earnedQuery, earnedTableHref, overdueBucketHref } from "./earned-chart";
import { EARNED_CHART_SERIES, EARNED_SERIES, earnedVisible, parseEarnedHidden, toggleEarnedHidden } from "./earned-series";

const line = (branchId: string, courseId: string, o: Partial<EarnedTuitionLine> = {}): EarnedTuitionLine =>
  ({ enrolmentId: `${branchId}${courseId}${Math.random()}`, studentId: "s", branchId, courseId, noPrice: false, earnedInPeriodVnd: 0, earnedToDateVnd: 0, paidVnd: 0, receivedNotEarnedVnd: 0, earnedNotPaidVnd: 0, ...o }) as unknown as EarnedTuitionLine;

const month1 = [line("b1", "c1", { earnedInPeriodVnd: 1_000_000, earnedToDateVnd: 3_000_000, paidVnd: 2_000_000, earnedNotPaidVnd: 1_000_000 }), line("b2", "c1", { earnedInPeriodVnd: 500_001, earnedToDateVnd: 500_001, paidVnd: 900_000, receivedNotEarnedVnd: 399_999 })];
const month2 = [line("b1", "c1", { earnedInPeriodVnd: 2_000_000, earnedToDateVnd: 5_000_000, paidVnd: 5_000_000 })];
const trend = [
  { month: "2026-01", total: groupEarnedOutstanding(month1).total },
  { month: "2026-02", total: groupEarnedOutstanding(month2).total },
];
const named = (lines: EarnedTuitionLine[], names: Record<string, string> = {}) =>
  groupEarnedOutstanding(lines).groups.map((g) => ({ ...g, branchName: names[g.branchId] ?? g.branchId, courseName: names[g.courseId] ?? g.courseId }));
const view = { branchId: null, month: "2026-02", currentMonth: "2026-03", hide: [] };

describe("registry", () => {
  it("charts three money series, with cards for five, never a cash series", () => {
    expect(EARNED_CHART_SERIES.map((s) => s.key)).toEqual(["earnedInPeriod", "receivedNotEarned", "outstanding"]);
    expect(EARNED_SERIES).toHaveLength(5);
    expect(EARNED_SERIES.some((s) => /cash|collected/i.test(s.key))).toBe(false);
  });
  it("has distinct colour and pattern per charted series", () => {
    expect(new Set(EARNED_CHART_SERIES.map((s) => `${s.color}/${s.pattern}`)).size).toBe(3);
  });
  it("hides by URL, never the last visible one", () => {
    expect(parseEarnedHidden("outstanding,paid,zzz")).toEqual(["outstanding"]);
    expect(parseEarnedHidden("earnedInPeriod,receivedNotEarned,outstanding")).toEqual([]);
    expect(toggleEarnedHidden(["outstanding"], "outstanding")).toEqual([]);
    expect(toggleEarnedHidden(["outstanding", "receivedNotEarned"], "earnedInPeriod")).toBeNull();
    expect(earnedVisible(EARNED_CHART_SERIES, ["outstanding"]).map((s) => s.key)).toEqual(["earnedInPeriod", "receivedNotEarned"]);
  });
});

describe("trend and cards equal the table's grouping", () => {
  it("one group per month end, oldest first, equal to the month's total", () => {
    const g = earnedMonthlyGroups(trend, EARNED_CHART_SERIES);
    expect(g.map((x) => x.key)).toEqual(["2026-01", "2026-02"]);
    const t1 = groupEarnedOutstanding(month1).total;
    expect(g[0].values).toEqual({ earnedInPeriod: t1.earnedInPeriodVnd, receivedNotEarned: t1.receivedNotEarnedVnd, outstanding: t1.outstandingVnd });
    expect(g[0].values.earnedInPeriod).toBe(1_500_001);
  });
  it("cards carry the change against the previous month end", () => {
    const cards = earnedCards(EARNED_SERIES, trend[1].total, trend[0].total);
    const earned = cards.find((c) => c.series.key === "earnedInPeriod")!;
    expect(earned.value).toBe(2_000_000);
    expect(earned.change).toMatchObject({ previous: 1_500_001, change: 499_999 });
    const outstanding = cards.find((c) => c.series.key === "outstanding")!;
    expect(outstanding.change).toMatchObject({ current: 0, previous: 1_000_000, change: -1_000_000 });
  });
});

describe("branches", () => {
  const rows = named(month1);
  it("sums per branch to the total, in row order", () => {
    const branches = earnedBranches(rows);
    expect(branches.map((b) => b.id)).toEqual(["b1", "b2"]);
    const groups = earnedBranchGroups(branches, rows, EARNED_CHART_SERIES);
    for (const s of EARNED_CHART_SERIES) expect(groups.reduce((n, g) => n + g.values[s.key], 0)).toBe(s.value(groupEarnedOutstanding(month1).total));
  });
  it("leaves out a branch whose enrolments all have no price (not charted as zero)", () => {
    const withNoPrice = named([...month1, line("b3", "c9", { noPrice: true })]);
    expect(earnedBranches(withNoPrice).map((b) => b.id)).toEqual(["b1", "b2"]);
  });
});

describe("course ranking", () => {
  const lines = [
    line("b1", "c1", { earnedInPeriodVnd: 100 }),
    line("b2", "c1", { earnedInPeriodVnd: 50, earnedNotPaidVnd: 7 }),
    line("b1", "c2", { earnedInPeriodVnd: 120 }),
    line("b1", "c3", { earnedInPeriodVnd: 10 }),
    line("b1", "c4", { earnedInPeriodVnd: 10, earnedNotPaidVnd: 5 }),
    line("b1", "c5", { noPrice: true }),
  ];
  const rows = named(lines);
  it("adds a course's branches, ranks by earned then outstanding then name, groups the rest", () => {
    const r = earnedCourseRanking(rows, 3);
    expect(r.top.map((c) => [c.courseId, c.earnedInPeriodVnd, c.outstandingVnd])).toEqual([["c1", 150, 7], ["c2", 120, 0], ["c4", 10, 5]]);
    expect(r.rest).toEqual({ count: 1, earnedInPeriodVnd: 10, outstandingVnd: 0 });
  });
  it("lists a no-price-only course nowhere and has no rest row when everything fits", () => {
    const r = earnedCourseRanking(rows, 10);
    expect(r.top.map((c) => c.courseId)).not.toContain("c5");
    expect(r.rest).toBeNull();
  });
  it("ranking adds up to the table total for priced courses", () => {
    const r = earnedCourseRanking(rows, 2);
    const sum = r.top.reduce((n, c) => n + c.earnedInPeriodVnd, 0) + (r.rest?.earnedInPeriodVnd ?? 0);
    expect(sum).toBe(groupEarnedOutstanding(lines).total.earnedInPeriodVnd);
  });
});

describe("hrefs", () => {
  it("builds the query with hide and table", () => {
    expect(earnedQuery({ branchId: null, month: "2026-02" })).toBe("?month=2026-02");
    expect(earnedQuery({ branchId: "b", month: "2026-02", hide: ["outstanding"], table: true })).toBe("?branch=b&month=2026-02&hide=outstanding&table=1");
  });
  it("a trend bar opens its month; never a zero or the month shown", () => {
    expect(earnedMonthHref("2026-01", 5, view)).toBe("/staff/reports/earned-outstanding?month=2026-01#earned-trend");
    expect(earnedMonthHref("2026-01", 0, view)).toBeNull();
    expect(earnedMonthHref("2026-02", 5, view)).toBeNull();
    // Months the picker does not list (older than 24 months back, or after the current month) get no link.
    expect(earnedMonthHref("2024-03", 5, view)).toBeNull();
    expect(earnedMonthHref("2024-04", 5, view)).not.toBeNull();
    expect(earnedMonthHref("2026-04", 5, view)).toBeNull();
    expect(earnedMonthHref("2026-01", 5, { ...view, branchId: "b", hide: ["paid" as never] })).toContain("branch=b&month=2026-01");
  });
  it("a branch bar opens that branch for the same month; never a zero", () => {
    expect(earnedBranchHref("b1", 5, view)).toBe("/staff/reports/earned-outstanding?branch=b1&month=2026-02");
    expect(earnedBranchHref("b1", 0, view)).toBeNull();
  });
  it("the table link opens the folded table at its anchor", () => {
    expect(earnedTableHref(view)).toBe("/staff/reports/earned-outstanding?month=2026-02&table=1#earned-data");
  });
  it("an overdue bucket opens the overdue list filtered to its age; a zero bucket does not link", () => {
    expect(overdueBucketHref({ bucket: "30+", amountVnd: 1 }, null)).toBe("/staff/tuition/overdue?age=30%2B");
    expect(overdueBucketHref({ bucket: "8-30", amountVnd: 1 }, "b1")).toBe("/staff/tuition/overdue?branch=b1&age=8-30");
    expect(overdueBucketHref({ bucket: "0-7", amountVnd: 0 }, null)).toBeNull();
  });
  it("legend links toggle hide; the last visible has no link", () => {
    expect(earnedLegendHref(view, "outstanding")).toBe("/staff/reports/earned-outstanding?month=2026-02&hide=outstanding");
    expect(earnedLegendHref({ ...view, hide: ["outstanding"] }, "outstanding")).toBe("/staff/reports/earned-outstanding?month=2026-02");
    expect(earnedLegendHref({ ...view, hide: ["outstanding", "receivedNotEarned"] }, "earnedInPeriod")).toBeNull();
  });
});
