import { describe, expect, it } from "vitest";
import type { CashFigures, CashRow } from "@/features/finance-reports/cash-model";
import { COMPARE_FIGURES, figureByKey } from "./compare-figures";
import { buildComparison, sortRows, type CompareRow } from "./compare-model";
import { buildMoneyOverview, type MoneyFlows } from "./money-model";
import { buildStudentsOverview } from "./students-model";
import { buildTeachingOverview } from "./teaching-model";
import { LEAVING_REASON_KEYS } from "@/features/student-reports/params";

const A = "a0000000-0000-4000-8000-00000000000a";
const B = "b0000000-0000-4000-8000-00000000000b";
const C = "c0000000-0000-4000-8000-00000000000c";
const MONTH = "2026-11";
const names: Record<string, string> = { [A]: "Chi nhánh A", [B]: "Chi nhánh B", [C]: "Chi nhánh C" };
const reasons = () => Object.fromEntries(LEAVING_REASON_KEYS.map((k) => [k, 0])) as never;

type TeachingCell = { sessions?: number; placeSum?: number; capacitySum?: number; cancelled?: number; marks?: number; attended?: number; makeupExpired?: number; accounts?: number; consentRecorded?: number; active?: number };

function build(opts: { branches: string[]; earned: Record<string, number>; active?: Record<string, number>; left?: Record<string, number>; overdue?: Record<string, number>; teaching?: Record<string, TeachingCell> }) {
  const branches = opts.branches.map((id) => ({ id, name: names[id] }));
  const earnedReport = [
    {
      month: MONTH,
      totals: { earnedInPeriodVnd: Object.values(opts.earned).reduce((a, b) => a + b, 0), receivedNotEarnedVnd: 0, earnedNotPaidVnd: 0, noPriceCount: 0 },
      byBranch: Object.fromEntries(opts.branches.map((id) => [id, { earnedInPeriodVnd: opts.earned[id] ?? 0, receivedNotEarnedVnd: 0, earnedNotPaidVnd: 0 }])),
    },
  ] as never;
  const flows: MoneyFlows = {
    cash: { rows: [] as CashRow[], total: {} as CashFigures },
    discounts: { from: MONTH, to: MONTH, cells: [] },
    overdue: opts.branches.flatMap((id) => (opts.overdue?.[id] ? [{ branchId: id, overdueVnd: opts.overdue[id], daysOverdue: 3, enrolmentId: id, studentId: id }] : [])) as never,
  };
  const money = buildMoneyOverview({ month: MONTH, currentMonth: "2026-12", branches, earned: earnedReport, flows });
  const students = buildStudentsOverview({
    month: MONTH,
    currentMonth: "2026-12",
    months: [MONTH],
    branches,
    students: {
      report: { months: [MONTH], rows: opts.branches.map((id) => ({ branchId: id, branchName: names[id], month: MONTH, newCount: 0, renewalCount: 0, returningCount: 0, leftCount: opts.left?.[id] ?? 0, leftByReason: reasons() })), combined: [], total: {} as never } as never,
      activity: { cells: opts.branches.map((id) => ({ month: MONTH, branchId: id, active: opts.active?.[id] ?? 0, stayLeavers: 0, staySumDays: 0 })), combined: [] },
      renewals: [],
    },
    growth: { leads: [], sales: [] },
    earned: earnedReport,
  });
  const t = opts.teaching ?? {};
  const teaching = buildTeachingOverview({
    month: MONTH,
    currentMonth: "2026-12",
    months: [MONTH],
    branches,
    teaching: {
      roomOpenHoursPerWeek: 42,
      teaching: { cells: opts.branches.map((id) => ({ month: MONTH, branchId: id, sessions: t[id]?.sessions ?? 0, placeSum: t[id]?.placeSum ?? 0, capacitySum: t[id]?.capacitySum ?? 0, cancelled: t[id]?.cancelled ?? 0, cancelledClosure: 0, substituted: 0, roomMinutesUsed: 0, rooms: 0, openDays: 0 })) },
      care: { cells: opts.branches.map((id) => ({ month: MONTH, branchId: id, marks: t[id]?.marks ?? 0, attended: t[id]?.attended ?? 0, reportDays: 0, reportSameDay: 0, makeupOutstanding: 0, makeupExpired: t[id]?.makeupExpired ?? 0 })) },
    },
    parents: {
      portal: { cells: opts.branches.map((id) => ({ month: MONTH, branchId: id, accounts: t[id]?.accounts ?? 0, signIns: 0 })), combined: [] },
      consent: { cells: opts.branches.map((id) => ({ month: MONTH, branchId: id, active: t[id]?.active ?? 0, consentRecorded: t[id]?.consentRecorded ?? 0 })), combined: [] },
      zalo: null,
    },
  });
  return { branches, money, students, teaching };
}

describe("buildComparison (one month)", () => {
  it("works with a single month in both overviews and reads each branch", () => {
    const { branches, money, students, teaching } = build({ branches: [A, B], earned: { [A]: 100, [B]: 300 }, active: { [A]: 10, [B]: 4 } });
    expect(money.months).toHaveLength(1);
    const { rows } = buildComparison({ branches, money, students, teaching, figures: COMPARE_FIGURES });
    expect(rows.map((r) => r.id)).toEqual([A, B]);
    expect(rows[0].values.earnedVnd).toBe(100);
    expect(rows[1].values.earnedVnd).toBe(300);
    expect(rows[0].values.active).toBe(10);
    expect(rows[0].values.revenuePerActive).toBe(10);
    expect(rows[0].values.renewalRate).toBeNull();
  });

  it("marks best and worst by direction: higher for earned, lower for leavers", () => {
    const { branches, money, students, teaching } = build({ branches: [A, B, C], earned: { [A]: 100, [B]: 300, [C]: 200 }, left: { [A]: 5, [B]: 1, [C]: 3 } });
    const { extremes } = buildComparison({ branches, money, students, teaching, figures: COMPARE_FIGURES });
    expect(extremes.earnedVnd).toEqual({ best: [B], worst: [A] });
    expect(extremes.left).toEqual({ best: [B], worst: [A] });
  });

  it("marks every tied branch, and nothing when all are equal or fewer than two have a value", () => {
    const tie = build({ branches: [A, B, C], earned: { [A]: 300, [B]: 300, [C]: 100 } });
    expect(buildComparison({ ...tie, figures: COMPARE_FIGURES }).extremes.earnedVnd).toEqual({ best: [A, B], worst: [C] });
    const same = build({ branches: [A, B], earned: { [A]: 7, [B]: 7 } });
    expect(buildComparison({ ...same, figures: COMPARE_FIGURES }).extremes.earnedVnd).toEqual({ best: [], worst: [] });
    const one = build({ branches: [A], earned: { [A]: 7 } });
    expect(buildComparison({ ...one, figures: COMPARE_FIGURES }).extremes.earnedVnd).toEqual({ best: [], worst: [] });
  });

  it("ignores null values when marking", () => {
    const { branches, money, students, teaching } = build({ branches: [A, B, C], earned: { [A]: 100, [B]: 0, [C]: 0 }, active: { [A]: 2 } });
    const { rows, extremes } = buildComparison({ branches, money, students, teaching, figures: [figureByKey("revenuePerActive")!] });
    expect(rows.map((r) => r.values.revenuePerActive)).toEqual([50, null, null]);
    expect(extremes.revenuePerActive).toEqual({ best: [], worst: [] });
  });

  it("overdue comes from today's figures per branch", () => {
    const { branches, money, students, teaching } = build({ branches: [A, B], earned: {}, overdue: { [A]: 900, [B]: 100 } });
    const { rows, extremes } = buildComparison({ branches, money, students, teaching, figures: [figureByKey("overdueVnd")!] });
    expect(rows.map((r) => r.values.overdueVnd)).toEqual([900, 100]);
    expect(extremes.overdueVnd).toEqual({ best: [B], worst: [A] });
  });

  it("gives each branch's drill-down per figure: null at zero, a list link otherwise", () => {
    const { branches, money, students, teaching } = build({ branches: [A, B], earned: { [A]: 100, [B]: 0 } });
    const { drills } = buildComparison({ branches, money, students, teaching, figures: COMPARE_FIGURES });
    expect(drills[A].earnedVnd).toContain(`branch=${A}`);
    expect(drills[A].earnedVnd).toContain("month=2026-11");
    expect(drills[B].earnedVnd).toBeNull();
    expect(drills[A].discountVnd).toBeNull();
  });

  it("never carries a commission amount", () => {
    const { branches, money, students, teaching } = build({ branches: [A, B], earned: { [A]: 1, [B]: 2 } });
    expect(JSON.stringify(buildComparison({ branches, money, students, teaching, figures: COMPARE_FIGURES })).toLowerCase()).not.toContain("commission");
  });
});

describe("teaching and parents figures (#158)", () => {
  it("reads each branch's teaching figures; a rate without a denominator is null, a rate is worked out from the counts", () => {
    const { branches, money, students, teaching } = build({
      branches: [A, B],
      earned: {},
      teaching: { [A]: { sessions: 4, placeSum: 30, capacitySum: 40, cancelled: 2, marks: 20, attended: 15, accounts: 7, active: 8, consentRecorded: 6 }, [B]: { cancelled: 5 } },
    });
    const { rows, extremes, drills } = buildComparison({ branches, money, students, teaching, figures: COMPARE_FIGURES });
    expect(rows[0].values).toMatchObject({ fillRate: 75, attendanceRate: 75, cancelled: 2, portalSignIns: 7, consentRate: 75 });
    expect(rows[1].values).toMatchObject({ fillRate: null, attendanceRate: null, consentRate: null, cancelled: 5, portalSignIns: 0 });
    expect(extremes.cancelled).toEqual({ best: [A], worst: [B] });
    expect(extremes.fillRate).toEqual({ best: [], worst: [] });
    expect(drills[A].fillRate).toContain("/staff/overview/teaching/list?kind=sessions&month=2026-11");
    expect(drills[A].cancelled).toContain("kind=cancelled");
    expect(drills[A].portalSignIns).toBe(`/staff/overview/teaching/list?kind=signins&month=${MONTH}&branch=${A}`);
    expect(drills[B].portalSignIns).toBeNull();
    expect(drills[B].fillRate).toBeNull();
  });
});

describe("sortRows", () => {
  const row = (id: string, name: string, v: number | null): CompareRow => ({ id, name, values: { x: v } });
  const rows = [row("3", "Đông", 5), row("1", "Bắc", null), row("2", "Tây", 9), row("4", "Ân", 5)];
  it("sorts descending with nulls last, then by name in Vietnamese order", () => {
    expect(sortRows(rows, "x", "desc").map((r) => r.name)).toEqual(["Tây", "Ân", "Đông", "Bắc"]);
  });
  it("sorts ascending with nulls still last", () => {
    expect(sortRows(rows, "x", "asc").map((r) => r.name)).toEqual(["Ân", "Đông", "Tây", "Bắc"]);
  });
  it("falls back to the id for equal names and does not change the input", () => {
    const same = [row("b", "X", 1), row("a", "X", 1)];
    expect(sortRows(same, "x", "asc").map((r) => r.id)).toEqual(["a", "b"]);
    expect(same[0].id).toBe("b");
  });
});
