import { describe, expect, it } from "vitest";
import type { MonthFigures } from "@/features/sales-dashboard/trend";
import { LEAVING_REASON_KEYS } from "@/features/student-reports/params";
import type { StudentReport } from "@/features/student-reports/model";
import { overviewMonths } from "./params";
import { avgStayMonths, buildStudentsOverview, conversionRate, isEmptyOverview, renewalRate, revenuePerActive, salesProgress, zeroFigures, type GrowthFlows, type StudentFlows } from "./students-model";

const A = "a0000000-0000-4000-8000-00000000000a";
const B = "b0000000-0000-4000-8000-00000000000b";
const MONTHS = overviewMonths("2026-12");
const NOW = "2026-12";
const reasons = (over: Record<string, number> = {}) => ({ ...Object.fromEntries(LEAVING_REASON_KEYS.map((k) => [k, 0])), ...over }) as never;
const reportRow = (branchId: string, month: string, f: { n?: number; r?: number; ret?: number; l?: number; by?: Record<string, number> }) => ({
  branchId, branchName: branchId, month, newCount: f.n ?? 0, renewalCount: f.r ?? 0, returningCount: f.ret ?? 0, leftCount: f.l ?? 0, leftByReason: reasons(f.by),
});
const emptyStudents = (): StudentFlows => ({ report: { months: MONTHS, rows: [], combined: [], total: {} as never } as StudentReport, activity: { cells: [], combined: [] }, renewals: [] });
const emptyGrowth = (): GrowthFlows => ({ leads: [], sales: [] });
const earned = (perMonth: Record<string, { total: number; a?: number; b?: number }>) =>
  MONTHS.map((m) => ({ month: m, totals: { earnedInPeriodVnd: perMonth[m]?.total ?? 0 }, byBranch: { [A]: { earnedInPeriodVnd: perMonth[m]?.a ?? 0 }, [B]: { earnedInPeriodVnd: perMonth[m]?.b ?? 0 } } }) as never);
const sales = (branchId: string, f: Partial<MonthFigures> & { month: string }): { branchId: string; months: MonthFigures[] } => ({
  branchId,
  months: MONTHS.map((m) => ({ month: m, revenueVnd: 0, revenueTargetVnd: null, enrolments: 0, enrolmentTarget: null, newEnrolments: 0, renewalEnrolments: 0, commissionVnd: 0, ...(m === f.month ? f : {}) })),
});
const build = (o: { branches?: string[]; students?: StudentFlows; growth?: GrowthFlows; earned?: ReturnType<typeof earned> } = {}) =>
  buildStudentsOverview({ month: NOW, currentMonth: NOW, months: MONTHS, branches: (o.branches ?? [A, B]).map((id) => ({ id, name: id === A ? "Chi nhánh A" : "Chi nhánh B" })), students: o.students ?? emptyStudents(), growth: o.growth ?? emptyGrowth(), earned: o.earned ?? earned({}) });

describe("derived figures (always from counts, none on a zero denominator)", () => {
  it("renewal rate is renewed over ended with one decimal", () => {
    expect(renewalRate({ ...zeroFigures(), ended: 7, renewed: 3 })).toBe(42.9);
    expect(renewalRate({ ...zeroFigures(), ended: 0, renewed: 0 })).toBeNull();
  });
  it("average stay is days over leavers over 30.4, one decimal, none without a leaver of known stay", () => {
    expect(avgStayMonths({ ...zeroFigures(), stayLeavers: 2, staySumDays: 600 })).toBe(9.9);
    expect(avgStayMonths({ ...zeroFigures(), stayLeavers: 0, staySumDays: 0 })).toBeNull();
  });
  it("revenue per active student is rounded to the whole dong", () => {
    expect(revenuePerActive({ ...zeroFigures(), active: 3, earnedVnd: 10_000_000 })).toBe(3_333_333);
    expect(revenuePerActive({ ...zeroFigures(), active: 3, earnedVnd: 10_000_001 })).toBe(3_333_334);
    expect(revenuePerActive({ ...zeroFigures(), active: 0, earnedVnd: 5 })).toBeNull();
  });
  it("conversion and sales progress", () => {
    expect(conversionRate({ ...zeroFigures(), leads: 40, enrolledLeads: 12 })).toBe(30);
    expect(conversionRate(zeroFigures())).toBeNull();
    expect(salesProgress({ ...zeroFigures(), salesTargetVnd: 200, salesRevenueInTargetVnd: 150 })).toBe(75);
    expect(salesProgress({ ...zeroFigures(), salesTargetVnd: null })).toBeNull();
  });
});

describe("buildStudentsOverview", () => {
  it("has 13 months, oldest first, and marks only the current month provisional", () => {
    const o = build();
    expect(o.months).toHaveLength(13);
    expect(o.months[0].month).toBe("2025-12");
    expect(o.months.filter((m) => m.provisional).map((m) => m.month)).toEqual([NOW]);
    expect(isEmptyOverview(o)).toBe(true);
  });

  it("sums counts across branches but takes the active total from the distinct count (a student at two branches once)", () => {
    const o = build({
      students: {
        ...emptyStudents(),
        report: { months: MONTHS, rows: [reportRow(A, NOW, { n: 3, l: 1, by: { price: 1 } }), reportRow(B, NOW, { n: 2, l: 2, by: { price: 1, none: 1 } })], combined: [], total: {} as never },
        activity: { cells: [{ month: NOW, branchId: A, active: 10, stayLeavers: 0, staySumDays: 0 }, { month: NOW, branchId: B, active: 6, stayLeavers: 0, staySumDays: 0 }], combined: [{ month: NOW, active: 15 }] },
      },
    });
    const m = o.months[12];
    expect(m.byBranch[A].active + m.byBranch[B].active).toBe(16);
    expect(m.total.active).toBe(15);
    expect(m.total.newCount).toBe(5);
    expect(m.total.leftCount).toBe(3);
    expect(m.total.leftByReason.price).toBe(2);
    expect(m.total.leftByReason.none).toBe(1);
    expect(isEmptyOverview(o)).toBe(false);
  });

  it("with one branch, the total is that branch", () => {
    const o = build({
      branches: [A],
      students: { ...emptyStudents(), activity: { cells: [{ month: NOW, branchId: A, active: 9, stayLeavers: 0, staySumDays: 0 }], combined: [{ month: NOW, active: 9 }] } },
    });
    expect(o.months[12].total.active).toBe(9);
  });

  it("computes the combined renewal rate and stay from summed counts, not from the branch rates", () => {
    const o = build({
      students: {
        ...emptyStudents(),
        renewals: [
          { month: NOW, branchId: A, ended: 10, renewed: 9, lost: 1, open: 0 },
          { month: NOW, branchId: B, ended: 2, renewed: 0, lost: 0, open: 2 },
        ],
        activity: { cells: [{ month: NOW, branchId: A, active: 1, stayLeavers: 1, staySumDays: 304 }, { month: NOW, branchId: B, active: 1, stayLeavers: 3, staySumDays: 304 * 3 * 2 }], combined: [{ month: NOW, active: 2 }] },
      },
    });
    const m = o.months[12];
    expect(renewalRate(m.byBranch[A])).toBe(90);
    expect(renewalRate(m.byBranch[B])).toBe(0);
    expect(renewalRate(m.total)).toBe(75);
    expect(m.total.open).toBe(2);
    expect(avgStayMonths(m.byBranch[A])).toBe(10);
    expect(avgStayMonths(m.byBranch[B])).toBe(20);
    expect(avgStayMonths(m.total)).toBe(17.5);
  });

  it("revenue per active student: earned total over distinct active students", () => {
    const o = build({
      students: { ...emptyStudents(), activity: { cells: [], combined: [{ month: NOW, active: 4 }] } },
      earned: earned({ [NOW]: { total: 10_000_000, a: 6_000_000, b: 4_000_000 } }),
    });
    expect(o.months[12].total.earnedVnd).toBe(10_000_000);
    expect(revenuePerActive(o.months[12].total)).toBe(2_500_000);
  });

  it("sales: progress counts only branches with a target; the commission amount never reaches the model", () => {
    const o = build({
      growth: { leads: [], sales: [sales(A, { month: NOW, revenueVnd: 450_000_000, revenueTargetVnd: 500_000_000, enrolments: 9, enrolmentTarget: 10, commissionVnd: 12_345_678 }), sales(B, { month: NOW, revenueVnd: 100_000_000, commissionVnd: 999_999 })] },
    });
    const m = o.months[12];
    expect(m.total.salesRevenueVnd).toBe(550_000_000);
    expect(m.total.salesRevenueInTargetVnd).toBe(450_000_000);
    expect(m.total.salesTargetVnd).toBe(500_000_000);
    expect(salesProgress(m.total)).toBe(90);
    expect(o.salesByBranch).toEqual([
      { branchId: A, revenueVnd: 450_000_000, revenueTargetVnd: 500_000_000, enrolments: 9, enrolmentTarget: 10 },
      { branchId: B, revenueVnd: 100_000_000, revenueTargetVnd: null, enrolments: 0, enrolmentTarget: null },
    ]);
    expect(JSON.stringify(o)).not.toContain("12345678");
    expect(JSON.stringify(o)).not.toContain("999999");
    expect(JSON.stringify(o).toLowerCase()).not.toContain("commission");
  });

  it("leads by source of the chosen month: most first, no source last, one row per source across branches", () => {
    const cell = (branchId: string, id: string | null, name: string | null, leads: number, enrolled: number, month = NOW) => ({ month, branchId, leadSourceId: id, systemKey: null, name, leads, enrolled, lost: 0 });
    const o = build({
      growth: {
        leads: [cell(A, "s1", "Facebook", 10, 2), cell(B, "s1", "Facebook", 5, 1), cell(A, "s2", "Zalo", 20, 5), cell(A, null, null, 30, 0), cell(A, "s2", "Zalo", 99, 9, "2026-11")],
        sales: [],
      },
    });
    expect(o.leadsBySource.map((r) => [r.key, r.total.leads, r.total.enrolled])).toEqual([["source:s2", 20, 5], ["source:s1", 15, 3], ["none", 30, 0]]);
    expect(o.leadsBySource[1].byBranch[B]).toEqual({ leads: 5, enrolled: 1, lost: 0 });
    expect(o.months[12].total.leads).toBe(65);
    expect(o.months[11].total.leads).toBe(99);
  });

  it("ignores rows of branches outside the request", () => {
    const o = build({ branches: [A], students: { ...emptyStudents(), renewals: [{ month: NOW, branchId: B, ended: 5, renewed: 5, lost: 0, open: 0 }] } });
    expect(o.months[12].total.ended).toBe(0);
  });
});
