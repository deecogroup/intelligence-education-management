// Owner business performance, students and growth section (issue #157, defaults rows 379-382): the overview model.
// Pure: turns the figures the owning slices already compute (students report, active students and stay, renewal outcomes,
// leads by source, sales trend with targets, earned revenue) into one set of counts per month, branch and combined. It never
// recomputes a rule. Rates and averages are always derived from the summed counts (never averaged across branches) and are
// null when the denominator is 0. `MonthFigures.commissionVnd` of the sales trend is dropped here and never rendered.
import type { LeadSourceKey } from "@/db/schema";
import type { LeadSourceCell } from "@/features/leads/source-months";
import type { StudentActivityMonths } from "@/features/student-reports/service";
import type { StudentReport } from "@/features/student-reports/model";
import { LEAVING_REASON_KEYS, type LeavingReasonKey } from "@/features/student-reports/params";
import type { MonthFigures } from "@/features/sales-dashboard/trend";
import type { RenewalOutcomeCell } from "@/features/renewals/outcomes";
import type { EarnedTuitionReport } from "@/modules/records";

/** Days in an average month: the stay is shown in months with one decimal (defaults row 381). */
export const DAYS_PER_MONTH = 30.4;

export type OverviewFigures = {
  active: number;
  newCount: number;
  renewalCount: number;
  returningCount: number;
  leftCount: number;
  leftByReason: Record<LeavingReasonKey, number>;
  /** Students whose course ended in the month, and what became of them (row 380). */
  ended: number;
  renewed: number;
  lost: number;
  open: number;
  /** Leavers with a known stay, and their days (row 381). */
  stayLeavers: number;
  staySumDays: number;
  earnedVnd: number;
  leads: number;
  enrolledLeads: number;
  lostLeads: number;
  /** Sales credited in the month (row 382); `salesTargetVnd` null when no branch of the scope has a target. */
  salesRevenueVnd: number;
  salesTargetVnd: number | null;
  /** Revenue of the branches that have a target, so progress compares like with like. */
  salesRevenueInTargetVnd: number;
  salesEnrolments: number;
  enrolmentTarget: number | null;
};

export const zeroFigures = (): OverviewFigures => ({
  active: 0, newCount: 0, renewalCount: 0, returningCount: 0, leftCount: 0,
  leftByReason: Object.fromEntries(LEAVING_REASON_KEYS.map((k) => [k, 0])) as Record<LeavingReasonKey, number>,
  ended: 0, renewed: 0, lost: 0, open: 0, stayLeavers: 0, staySumDays: 0, earnedVnd: 0,
  leads: 0, enrolledLeads: 0, lostLeads: 0,
  salesRevenueVnd: 0, salesTargetVnd: null, salesRevenueInTargetVnd: 0, salesEnrolments: 0, enrolmentTarget: null,
});

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Renewed ÷ ended, percent with one decimal; null when no course ended. */
export const renewalRate = (f: OverviewFigures): number | null => (f.ended > 0 ? round1((f.renewed * 100) / f.ended) : null);
/** Average months of stay of the month's leavers, one decimal; null with no leaver of known stay. */
export const avgStayMonths = (f: OverviewFigures): number | null => (f.stayLeavers > 0 ? round1(f.staySumDays / f.stayLeavers / DAYS_PER_MONTH) : null);
/** Earned revenue ÷ active students, whole đồng; null with no active student. */
export const revenuePerActive = (f: OverviewFigures): number | null => (f.active > 0 ? Math.round(f.earnedVnd / f.active) : null);
/** Enrolled leads ÷ leads, percent with one decimal; null with no lead. */
export const conversionRate = (f: OverviewFigures): number | null => (f.leads > 0 ? round1((f.enrolledLeads * 100) / f.leads) : null);
/** Sales ÷ target of the branches that have a target, whole percent; null with no target. */
export const salesProgress = (f: OverviewFigures): number | null => (f.salesTargetVnd !== null && f.salesTargetVnd > 0 ? Math.round((f.salesRevenueInTargetVnd * 100) / f.salesTargetVnd) : null);

export type OverviewMonth = {
  month: string;
  /** The current local month: not finished, so every figure of it can still change. */
  provisional: boolean;
  total: OverviewFigures;
  byBranch: Record<string, OverviewFigures>;
};

export type LeadSourceRow = {
  /** `source:<id>` or `none`. */
  key: string;
  leadSourceId: string | null;
  systemKey: LeadSourceKey | null;
  name: string | null;
  total: { leads: number; enrolled: number; lost: number };
  byBranch: Record<string, { leads: number; enrolled: number; lost: number }>;
};

export type OwnerStudentsOverview = {
  /** The chosen month (the last of `months`). */
  month: string;
  currentMonth: string;
  branches: { id: string; name: string }[];
  /** 13 months, oldest first: the 12-month trend plus the same month last year. */
  months: OverviewMonth[];
  /** Leads created in the chosen month by source, most leads first, "no source" last. */
  leadsBySource: LeadSourceRow[];
  /** Sales against target per branch in the chosen month (in the order of `branches`). */
  salesByBranch: { branchId: string; revenueVnd: number; revenueTargetVnd: number | null; enrolments: number; enrolmentTarget: number | null }[];
};

export type StudentFlows = {
  report: StudentReport;
  activity: StudentActivityMonths;
  renewals: RenewalOutcomeCell[];
};
export type GrowthFlows = {
  leads: LeadSourceCell[];
  /** Sales against target per branch and month (the 13 months), commission included by the source and dropped by the model. */
  sales: { branchId: string; months: MonthFigures[] }[];
};

export function buildStudentsOverview(input: {
  month: string;
  currentMonth: string;
  /** The 13 months, oldest first. */
  months: readonly string[];
  branches: { id: string; name: string }[];
  students: StudentFlows;
  growth: GrowthFlows;
  earned: readonly EarnedTuitionReport[];
}): OwnerStudentsOverview {
  const { branches, students, growth } = input;
  const ids = new Set(branches.map((b) => b.id));
  const only = branches.length === 1 ? branches[0].id : null;

  const figures = new Map<string, OverviewFigures>();
  const at = (month: string, branchId: string) => {
    const k = `${month}|${branchId}`;
    let f = figures.get(k);
    if (!f) figures.set(k, (f = zeroFigures()));
    return f;
  };
  for (const r of students.report.rows) {
    if (!ids.has(r.branchId)) continue;
    const f = at(r.month, r.branchId);
    f.newCount = r.newCount;
    f.renewalCount = r.renewalCount;
    f.returningCount = r.returningCount;
    f.leftCount = r.leftCount;
    f.leftByReason = { ...r.leftByReason };
  }
  for (const c of students.activity.cells) {
    if (!ids.has(c.branchId)) continue;
    const f = at(c.month, c.branchId);
    f.active = c.active;
    f.stayLeavers = c.stayLeavers;
    f.staySumDays = c.staySumDays;
  }
  for (const c of students.renewals) {
    if (!ids.has(c.branchId)) continue;
    const f = at(c.month, c.branchId);
    f.ended = c.ended;
    f.renewed = c.renewed;
    f.lost = c.lost;
    f.open = c.open;
  }
  for (const c of growth.leads) {
    if (!ids.has(c.branchId)) continue;
    const f = at(c.month, c.branchId);
    f.leads += c.leads;
    f.enrolledLeads += c.enrolled;
    f.lostLeads += c.lost;
  }
  for (const s of growth.sales) {
    if (!ids.has(s.branchId)) continue;
    for (const m of s.months) {
      const f = at(m.month, s.branchId);
      f.salesRevenueVnd = m.revenueVnd;
      f.salesTargetVnd = m.revenueTargetVnd;
      f.salesRevenueInTargetVnd = m.revenueTargetVnd === null ? 0 : m.revenueVnd;
      f.salesEnrolments = m.enrolments;
      f.enrolmentTarget = m.enrolmentTarget;
      // `m.commissionVnd` is deliberately not read: no commission figure leaves this model.
    }
  }
  const earnedAt = new Map(input.earned.map((e) => [e.month, e]));
  const combinedActive = new Map(students.activity.combined.map((c) => [c.month, c.active]));
  const addTarget = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));

  const months: OverviewMonth[] = input.months.map((month) => {
    const e = earnedAt.get(month);
    const byBranch: Record<string, OverviewFigures> = {};
    const total = zeroFigures();
    for (const b of branches) {
      const f = at(month, b.id);
      f.earnedVnd = e?.byBranch[b.id]?.earnedInPeriodVnd ?? 0;
      byBranch[b.id] = f;
      total.newCount += f.newCount;
      total.renewalCount += f.renewalCount;
      total.returningCount += f.returningCount;
      total.leftCount += f.leftCount;
      for (const k of LEAVING_REASON_KEYS) total.leftByReason[k] += f.leftByReason[k];
      total.ended += f.ended;
      total.renewed += f.renewed;
      total.lost += f.lost;
      total.open += f.open;
      total.stayLeavers += f.stayLeavers;
      total.staySumDays += f.staySumDays;
      total.leads += f.leads;
      total.enrolledLeads += f.enrolledLeads;
      total.lostLeads += f.lostLeads;
      total.salesRevenueVnd += f.salesRevenueVnd;
      total.salesTargetVnd = addTarget(total.salesTargetVnd, f.salesTargetVnd);
      total.salesRevenueInTargetVnd += f.salesRevenueInTargetVnd;
      total.salesEnrolments += f.salesEnrolments;
      total.enrolmentTarget = addTarget(total.enrolmentTarget, f.enrolmentTarget);
    }
    // Distinct students across the branches (a student at two branches once): the function's own combined count.
    total.active = only ? byBranch[only].active : (combinedActive.get(month) ?? 0);
    total.earnedVnd = branches.length ? (e?.totals.earnedInPeriodVnd ?? 0) : 0;
    return { month, provisional: month === input.currentMonth, total, byBranch };
  });

  const sources = new Map<string, LeadSourceRow>();
  for (const c of growth.leads) {
    if (c.month !== input.month || !ids.has(c.branchId)) continue;
    const key = c.leadSourceId ? `source:${c.leadSourceId}` : "none";
    let row = sources.get(key);
    if (!row) sources.set(key, (row = { key, leadSourceId: c.leadSourceId, systemKey: c.systemKey, name: c.name, total: { leads: 0, enrolled: 0, lost: 0 }, byBranch: {} }));
    const b = (row.byBranch[c.branchId] ??= { leads: 0, enrolled: 0, lost: 0 });
    for (const t of [row.total, b]) {
      t.leads += c.leads;
      t.enrolled += c.enrolled;
      t.lost += c.lost;
    }
  }
  const leadsBySource = [...sources.values()].sort((a, b) => Number(a.key === "none") - Number(b.key === "none") || b.total.leads - a.total.leads || (a.name ?? a.systemKey ?? "").localeCompare(b.name ?? b.systemKey ?? "", "vi"));

  const chosen = months.find((m) => m.month === input.month);
  const salesByBranch = branches.map((b) => {
    const f = chosen?.byBranch[b.id] ?? zeroFigures();
    return { branchId: b.id, revenueVnd: f.salesRevenueVnd, revenueTargetVnd: f.salesTargetVnd, enrolments: f.salesEnrolments, enrolmentTarget: f.enrolmentTarget };
  });
  return { month: input.month, currentMonth: input.currentMonth, branches, months, leadsBySource, salesByBranch };
}

/** True when nothing at all happened in the 13 months (the empty state). */
export function isEmptyOverview(o: OwnerStudentsOverview): boolean {
  return o.months.every((m) => m.total.active === 0 && m.total.newCount === 0 && m.total.renewalCount === 0 && m.total.returningCount === 0 && m.total.leftCount === 0 && m.total.leads === 0 && m.total.ended === 0 && m.total.salesRevenueVnd === 0);
}
