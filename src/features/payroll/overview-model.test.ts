import { describe, expect, it } from "vitest";
import { branchGroups, sharePercent, topRows, trendGroups } from "./overview-chart";
import { branchComparisonRows, isProvisional, previousSummary, rankTeachers, summarizePeriods, summaryOfTeachers, type OverviewRow } from "./overview-model";
import { PAYROLL_SERIES } from "./overview-series";

const row = (o: Partial<OverviewRow> & Pick<OverviewRow, "periodId" | "teacherId" | "totalVnd">): OverviewRow => ({
  startsOn: "2026-11-01",
  endsOn: "2026-11-30",
  periodStatus: "in_review",
  branchId: "b1",
  branchName: "Chi nhánh 1",
  status: "draft",
  taughtLineCount: 2,
  unpricedLineCount: 0,
  ...o,
});

describe("summarizePeriods", () => {
  const rows: OverviewRow[] = [
    row({ periodId: "p2", startsOn: "2026-11-01", endsOn: "2026-11-30", teacherId: "t1", totalVnd: 400_000, status: "approved" }),
    row({ periodId: "p2", startsOn: "2026-11-01", endsOn: "2026-11-30", teacherId: "t1", branchId: "b2", branchName: "Chi nhánh 2", totalVnd: 100_000, status: "draft", unpricedLineCount: 1 }),
    row({ periodId: "p2", startsOn: "2026-11-01", endsOn: "2026-11-30", teacherId: "t2", totalVnd: 250_000, status: "draft", taughtLineCount: 3 }),
    row({ periodId: "p1", startsOn: "2026-10-01", endsOn: "2026-10-31", periodStatus: "approved", teacherId: "t1", totalVnd: 600_000, status: "approved" }),
  ];
  const [latest, older] = summarizePeriods(rows);

  it("orders newest first and keeps approved and draft apart; the total is their sum", () => {
    expect([latest.id, older.id]).toEqual(["p2", "p1"]);
    expect(latest).toMatchObject({ approvedVnd: 400_000, draftVnd: 350_000, totalVnd: 750_000, teacherCount: 2, sessionCount: 7, unpricedLineCount: 1, draftPartCount: 2 });
    expect(latest.approvedVnd + latest.draftVnd).toBe(latest.totalVnd);
  });
  it("counts a teacher once across branches and splits per branch", () => {
    expect(latest.branches).toEqual([
      { branchId: "b1", branchName: "Chi nhánh 1", approvedVnd: 400_000, draftVnd: 250_000 },
      { branchId: "b2", branchName: "Chi nhánh 2", approvedVnd: 0, draftVnd: 100_000 },
    ]);
  });
  it("marks a period provisional while a draft or an unpriced line is left", () => {
    expect(isProvisional(latest)).toBe(true);
    expect(isProvisional(older)).toBe(false);
    expect(isProvisional({ draftPartCount: 0, unpricedLineCount: 1 })).toBe(true);
  });
  it("finds the previous period by start date, skipping the current one", () => {
    expect(previousSummary([latest, older], latest)?.id).toBe("p1");
    expect(previousSummary([latest, older], older)).toBeNull();
  });
  it("a branch manager's rows sum only their branch (no other branch in any total)", () => {
    const only = summarizePeriods(rows.filter((r) => r.branchId === "b1"))[0];
    expect(only.totalVnd).toBe(650_000);
    expect(only.branches.map((b) => b.branchId)).toEqual(["b1"]);
  });
});

describe("rankTeachers and summaryOfTeachers", () => {
  const part = (status: "draft" | "approved", totalVnd: number, branchId = "b1") => ({ branchId, branchName: branchId, status, totalVnd, taughtLineCount: 1, unpricedLineCount: 0 });
  const teachers = [
    { teacherId: "a", teacherName: "An", parts: [part("approved", 100)], totalVnd: 100 },
    { teacherId: "b", teacherName: "Bình", parts: [part("draft", 300)], totalVnd: 300 },
    { teacherId: "c", teacherName: "Chi", parts: [part("approved", 150), part("draft", 150, "b2")], totalVnd: 300 },
  ];
  it("ranks by total, ties by name, and tells approved, draft and mixed", () => {
    expect(rankTeachers(teachers).map((r) => [r.teacherId, r.state])).toEqual([["b", "draft"], ["c", "mixed"], ["a", "approved"]]);
  });
  it("derives the period summary from the table's own rows", () => {
    const s = summaryOfTeachers({ id: "p", startsOn: "2026-11-01", endsOn: "2026-11-30", status: "in_review" }, teachers);
    expect(s).toMatchObject({ approvedVnd: 250, draftVnd: 450, totalVnd: 700, teacherCount: 3, sessionCount: 4 });
    expect(summaryOfTeachers({ id: "p", startsOn: "x", endsOn: "y", status: "open" }, []).totalVnd).toBe(0);
  });
});

describe("chart data and the series registry", () => {
  const rows = [
    row({ periodId: "p1", startsOn: "2026-10-01", teacherId: "t", totalVnd: 10, status: "approved" }),
    row({ periodId: "p2", startsOn: "2026-11-01", teacherId: "t", totalVnd: 20, status: "draft" }),
  ];
  const summaries = summarizePeriods(rows);
  it("lists the trend oldest first with one total per period", () => {
    expect(trendGroups(summaries, PAYROLL_SERIES).map((g) => g.group)).toEqual([
      { key: "p1", values: { total: 10 } },
      { key: "p2", values: { total: 20 } },
    ]);
    expect(trendGroups(summaries, PAYROLL_SERIES, 1).map((g) => g.period.id)).toEqual(["p2"]);
  });
  it("gives one group per branch of the period", () => {
    expect(branchGroups(summaries[0], PAYROLL_SERIES)).toEqual([{ key: "b1", values: { total: 20 } }]);
  });
  it("is one solid series (drafts are marked by the light pattern on the bar, not by a second series)", () => {
    expect(PAYROLL_SERIES.map((s) => [s.key, s.pattern])).toEqual([["total", "solid"]]);
  });
});

describe("shares and top rows", () => {
  it("rounds a share and shows none of nothing", () => {
    expect(sharePercent(1, 3)).toBe(33);
    expect(sharePercent(2, 3)).toBe(67);
    expect(sharePercent(0, 0)).toBeNull();
  });
  it("keeps the largest rows, sums the rest and the whole", () => {
    const rows = [{ totalVnd: 5 }, { totalVnd: 30 }, { totalVnd: 10 }, { totalVnd: 1 }];
    expect(topRows(rows, 2)).toEqual({ top: [{ totalVnd: 30 }, { totalVnd: 10 }], rest: { count: 2, totalVnd: 6 }, totalVnd: 46 });
    expect(topRows(rows, 6).rest).toBeNull();
  });
});

describe("branchComparisonRows", () => {
  const part = { branchId: "b1", branchName: "Chi nhánh 1", approvedVnd: 5, draftVnd: 0 };
  it("shows an active branch without statements as zero bars", () => {
    expect(branchComparisonRows([{ id: "b1", name: "Chi nhánh 1", status: "active" }, { id: "b2", name: "Chi nhánh 2", status: "active" }], [part])).toEqual([
      part,
      { branchId: "b2", branchName: "Chi nhánh 2", approvedVnd: 0, draftVnd: 0 },
    ]);
  });
  it("leaves a closed branch without statements out, but keeps one that has statements", () => {
    const allowed = [{ id: "b1", name: "Chi nhánh 1", status: "closed" }, { id: "b2", name: "Chi nhánh 2", status: "closed" }];
    expect(branchComparisonRows(allowed, [part]).map((b) => b.branchId)).toEqual(["b1"]);
  });
});
