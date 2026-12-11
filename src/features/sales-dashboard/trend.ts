// Sales dashboard trend (issues #324, #388): pure derivations and link builders. The figures of one branch (or one
// person) per month come from one trend read (`getSalesTrend`) covering the chosen period and the one before it; the
// tiles, their sparklines and change chips, the chart and the folded table all use `monthlyFigures`, so they cannot
// differ. No money is formatted here.
import { leadListQuery } from "@/features/leads/form";
import { addMonths } from "@/features/commission/form";
import { branchTotals, type SalesTargetFigures } from "@/features/sales-targets/form";
import type { LeadStage } from "@/db/schema";
import { countedEnrolments } from "./compute";
import type { EnrolmentCounts, SalesTrend } from "./types";

export const TREND_MONTHS = 6;
const PAGE = "/staff/commission/dashboard";

/** The `count` months ending at `month`, oldest first. */
export const trendMonths = (month: string, count = TREND_MONTHS): string[] => Array.from({ length: count }, (_, i) => addMonths(month, i - (count - 1)));

export type MonthFigures = {
  month: string;
  revenueVnd: number;
  /** null: no target that month (the chart draws no target bar). */
  revenueTargetVnd: number | null;
  /** Counted per the setting `sales.enrolment_target_counts`. */
  enrolments: number;
  enrolmentTarget: number | null;
  newEnrolments: number;
  renewalEnrolments: number;
  /** Sum of the month's commission lines (provisional, before any tier bonus). */
  commissionVnd: number;
};

/**
 * One entry per month for a branch: the person's figures when `salesUserId` is given (a salesperson, or a manager
 * who picked one), else the branch total, whose target is the branch's own figure when set, otherwise the sum of
 * the people's (defaults row 67, as the targets screen).
 */
export function monthlyFigures(trend: SalesTrend, scope: { branchId: string; salesUserId: string | null }, mode: EnrolmentCounts): MonthFigures[] {
  return trend.months.map((month) => {
    const rows = trend.rows.filter((r) => r.month === month && r.branchId === scope.branchId && (scope.salesUserId === null || r.salesUserId === scope.salesUserId));
    const targets = trend.targets.filter((t) => t.month === month && t.branchId === scope.branchId);
    const sum = (f: (r: (typeof rows)[number]) => number) => rows.reduce((a, r) => a + f(r), 0);
    const byKind = {
      new: { enrolments: sum((r) => r.newEnrolments) },
      renewal: { enrolments: sum((r) => r.renewalEnrolments) },
    };
    let target: SalesTargetFigures;
    if (scope.salesUserId !== null) {
      const t = targets.find((x) => x.salesUserId === scope.salesUserId);
      target = {
        revenueTargetVnd: t?.revenueTargetVnd ?? null,
        enrolmentTarget: t?.enrolmentTarget ?? null,
      };
    } else {
      const branchRow = targets.find((x) => x.salesUserId === null);
      const people = targets
        .filter((x) => x.salesUserId !== null)
        .map((x) => ({
          revenueTargetVnd: x.revenueTargetVnd,
          enrolmentTarget: x.enrolmentTarget,
        }));
      target = branchTotals(
        {
          revenueTargetVnd: branchRow?.revenueTargetVnd ?? null,
          enrolmentTarget: branchRow?.enrolmentTarget ?? null,
        },
        people,
      ).effective;
    }
    return {
      month,
      revenueVnd: sum((r) => r.newRevenueVnd + r.renewalRevenueVnd),
      revenueTargetVnd: target.revenueTargetVnd,
      enrolments: countedEnrolments(byKind, mode),
      enrolmentTarget: target.enrolmentTarget,
      newEnrolments: byKind.new.enrolments,
      renewalEnrolments: byKind.renewal.enrolments,
      commissionVnd: sum((r) => r.commissionVnd),
    };
  });
}

const addTarget = (a: number | null, b: number | null): number | null => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));

/** Several scopes (the branches in view) added month by month; a target is null only when no scope has one. */
export function combineMonthly(parts: readonly (readonly MonthFigures[])[]): MonthFigures[] {
  const [head, ...rest] = parts;
  if (!head) return [];
  return head.map((f, i) =>
    rest.reduce<MonthFigures>(
      (a, part) => {
        const g = part[i];
        return {
          month: a.month,
          revenueVnd: a.revenueVnd + g.revenueVnd,
          revenueTargetVnd: addTarget(a.revenueTargetVnd, g.revenueTargetVnd),
          enrolments: a.enrolments + g.enrolments,
          enrolmentTarget: addTarget(a.enrolmentTarget, g.enrolmentTarget),
          newEnrolments: a.newEnrolments + g.newEnrolments,
          renewalEnrolments: a.renewalEnrolments + g.renewalEnrolments,
          commissionVnd: a.commissionVnd + g.commissionVnd,
        };
      },
      { ...f },
    ),
  );
}

/** The last `count` months (the period) and the `count` before them (the previous period, for the change chips). */
export function splitPeriod<T>(months: readonly T[], count: number): { previous: T[]; current: T[] } {
  const current = months.slice(Math.max(0, months.length - count));
  const previous = months.slice(Math.max(0, months.length - 2 * count), months.length - current.length);
  return { previous, current };
}

export type PeriodTotals = {
  revenueVnd: number;
  enrolments: number;
  commissionVnd: number;
  /** Sum of the targets of the months that have one (null: no month has a target). */
  revenueTargetVnd: number | null;
  enrolmentTarget: number | null;
  /** The revenue and the enrolments of those same months, so progress compares like with like. */
  revenueInTargetMonthsVnd: number;
  enrolmentsInTargetMonths: number;
};

/** A flow is the total of the period's months (reports.md section 1). Progress counts only months that have a target. */
export function periodTotals(figures: readonly MonthFigures[]): PeriodTotals {
  const sum = (f: (m: MonthFigures) => number) => figures.reduce((a, m) => a + f(m), 0);
  const withRevenueTarget = figures.filter((m) => m.revenueTargetVnd !== null);
  const withEnrolmentTarget = figures.filter((m) => m.enrolmentTarget !== null);
  return {
    revenueVnd: sum((m) => m.revenueVnd),
    enrolments: sum((m) => m.enrolments),
    commissionVnd: sum((m) => m.commissionVnd),
    revenueTargetVnd: withRevenueTarget.length ? withRevenueTarget.reduce((a, m) => a + (m.revenueTargetVnd ?? 0), 0) : null,
    enrolmentTarget: withEnrolmentTarget.length ? withEnrolmentTarget.reduce((a, m) => a + (m.enrolmentTarget ?? 0), 0) : null,
    revenueInTargetMonthsVnd: withRevenueTarget.reduce((a, m) => a + m.revenueVnd, 0),
    enrolmentsInTargetMonths: withEnrolmentTarget.reduce((a, m) => a + m.enrolments, 0),
  };
}

/** The chart has something to draw: a figure above 0 or a target in some month (else the panel is omitted). */
export const chartHasData = (figures: readonly MonthFigures[]): boolean => figures.some((f) => f.revenueVnd > 0 || (f.revenueTargetVnd ?? 0) > 0);

/** The months the chart shows: the period, but never fewer than six (one month is no trend; reports.md section 1a). */
export const CHART_MIN_MONTHS = 6;
export const chartMonthCount = (count: number): number => Math.max(count, CHART_MIN_MONTHS);

/** What a link on this page keeps: the period (last month and length), the branch and person filters. */
export type TrendView = {
  /** Last month of the period. */
  month: string;
  /** Months in the period (1, 3, 6 or 12). */
  count: number;
  currentMonth: string;
  branchId: string | null;
  salesUserId: string | null;
};

export function dashboardHref(p: { month: string; months?: number | null; branchId?: string | null; salesUserId?: string | null }): string {
  const s = new URLSearchParams();
  s.set("month", p.month);
  if (p.months) s.set("months", String(p.months));
  if (p.branchId) s.set("branch", p.branchId);
  if (p.salesUserId) s.set("salesUserId", p.salesUserId);
  return `${PAGE}?${s.toString()}`;
}

/** A trend bar opens that month on its own; null for a value of 0 or the single month already shown. */
export function trendMonthHref(month: string, value: number, view: TrendView): string | null {
  if (value <= 0 || (view.count === 1 && month === view.month)) return null;
  return dashboardHref({ month, months: 1, branchId: view.branchId, salesUserId: view.salesUserId });
}

/** A branch row of the comparison opens the dashboard of that branch (same period); null for 0. */
export function branchBarHref(branchId: string, value: number, view: Pick<TrendView, "month" | "count">): string | null {
  return value > 0 ? dashboardHref({ month: view.month, months: view.count, branchId }) : null;
}

/** A leaderboard row (managers) opens that person's dashboard; null for an amount of 0. */
export function personHref(branchId: string, salesUserId: string, amount: number, view: Pick<TrendView, "month" | "count">): string | null {
  return amount > 0 ? dashboardHref({ month: view.month, months: view.count, branchId, salesUserId }) : null;
}

/** The lead list behind a pipeline stage: list view, that stage, the branch and the person ("me" for sales); null for 0. */
export function stageLeadsHref(stage: LeadStage, count: number, scope: { branchId: string; assigned: string | null }): string | null {
  return count > 0 ? leadsHref({ stage, branchId: scope.branchId, assigned: scope.assigned }) : null;
}

/** The lead list behind a lead source; null for 0 and for leads with no source (the list has no such filter). */
export function sourceLeadsHref(sourceId: string | null, leads: number, scope: { branchId: string; assigned: string | null }): string | null {
  return sourceId && leads > 0
    ? leadsHref({
        sourceId,
        branchId: scope.branchId,
        assigned: scope.assigned,
      })
    : null;
}

function leadsHref(p: { stage?: LeadStage; sourceId?: string; branchId: string; assigned: string | null }): string {
  return `/staff/leads${leadListQuery({ view: "list", branchId: p.branchId, assigned: p.assigned, sourceId: p.sourceId ?? null, stage: p.stage ?? null })}`;
}
