// Sales dashboard trend (issue #324): pure derivations and link builders. The figures of one branch (or one
// person) per month come from one trend read (`getSalesTrend`); the charts, the cards' change and the folded
// table all use `monthlyFigures`, so they cannot differ. No money is formatted here.
import { addMonths } from "@/features/commission/form";
import { branchTotals, type SalesTargetFigures } from "@/features/sales-targets/form";
import { periodChange, type PeriodChange } from "@/components/charts/figures";
import type { LeadStage } from "@/db/schema";
import { countedEnrolments } from "./compute";
import { toggleTrendHidden, type TrendSeries, type TrendSeriesKey } from "./series";
import type { EnrolmentCounts, SalesTrend } from "./types";

export const TREND_MONTHS = 6;
const PAGE = "/staff/commission/dashboard";

/** The six months ending at `month`, oldest first. */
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
    };
  });
}

/** The value of one registry series in a month; null for a target that is not set. */
export function seriesValue(s: TrendSeries, f: MonthFigures): number | null {
  switch (s.key) {
    case "revenue":
      return f.revenueVnd;
    case "revenueTarget":
      return f.revenueTargetVnd;
    case "enrolments":
      return f.enrolments;
    case "enrolmentTarget":
      return f.enrolmentTarget;
  }
}

/** A chart has something to draw: a figure above 0 or a target in some month. */
export const chartHasData = (series: readonly TrendSeries[], figures: readonly MonthFigures[]): boolean => figures.some((f) => series.some((s) => (seriesValue(s, f) ?? 0) > 0));

export type SalesCards = {
  revenue: PeriodChange;
  enrolments: PeriodChange;
  newEnrolments: PeriodChange;
  renewalEnrolments: PeriodChange;
};

/** The cards' change: the last month against the one before it (both inside the six months). */
export function cardChanges(figures: readonly MonthFigures[], current: Pick<MonthFigures, "revenueVnd" | "enrolments" | "newEnrolments" | "renewalEnrolments">): SalesCards {
  const prev = figures[figures.length - 2];
  return {
    revenue: periodChange(current.revenueVnd, prev?.revenueVnd ?? 0),
    enrolments: periodChange(current.enrolments, prev?.enrolments ?? 0),
    newEnrolments: periodChange(current.newEnrolments, prev?.newEnrolments ?? 0),
    renewalEnrolments: periodChange(current.renewalEnrolments, prev?.renewalEnrolments ?? 0),
  };
}

/** What a link on this page keeps: the month, the branch and person filters and the hidden series. */
export type TrendView = {
  month: string;
  currentMonth: string;
  branchId: string | null;
  salesUserId: string | null;
  hide: readonly TrendSeriesKey[];
};

export function dashboardHref(p: { month: string; branchId?: string | null; salesUserId?: string | null; hide?: readonly TrendSeriesKey[] }): string {
  const s = new URLSearchParams();
  s.set("month", p.month);
  if (p.branchId) s.set("branch", p.branchId);
  if (p.salesUserId) s.set("salesUserId", p.salesUserId);
  if (p.hide?.length) s.set("hide", p.hide.join(","));
  return `${PAGE}?${s.toString().replace(/%2C/g, ",")}`;
}

/** A trend bar opens that month; null for a value of 0 or the month already shown. */
export function trendMonthHref(month: string, value: number, view: TrendView): string | null {
  if (value <= 0 || month === view.month) return null;
  return dashboardHref({
    month,
    branchId: view.branchId,
    salesUserId: view.salesUserId,
    hide: view.hide,
  });
}

/** A branch bar of the comparison opens the dashboard of that branch (same month); null for 0. */
export function branchBarHref(branchId: string, value: number, view: Pick<TrendView, "month" | "hide">): string | null {
  return value > 0 ? dashboardHref({ month: view.month, branchId, hide: view.hide }) : null;
}

/** A leaderboard row (managers) opens that person's dashboard; null for an amount of 0. */
export function personHref(branchId: string, salesUserId: string, amount: number, view: Pick<TrendView, "month" | "hide">): string | null {
  return amount > 0
    ? dashboardHref({
        month: view.month,
        branchId,
        salesUserId,
        hide: view.hide,
      })
    : null;
}

/** The legend item of `key`: this page with that series toggled in `hide=`; null for a series that cannot be hidden. */
export function trendLegendHref(view: TrendView, key: TrendSeriesKey): string | null {
  const next = toggleTrendHidden(view.hide, key);
  return next ? `${dashboardHref({ month: view.month, branchId: view.branchId, salesUserId: view.salesUserId, hide: next })}` : null;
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
  const s = new URLSearchParams({ view: "list" });
  s.set("branch", p.branchId);
  if (p.assigned) s.set("assigned", p.assigned);
  if (p.sourceId) s.set("source", p.sourceId);
  if (p.stage) s.set("stage", p.stage);
  return `/staff/leads?${s.toString()}`;
}
