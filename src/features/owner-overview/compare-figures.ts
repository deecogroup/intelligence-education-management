// Owner business performance, branch comparison (issue #160, architecture.md "Planned: owner branch comparison"): the figure
// registry. One entry per figure a branch can be ranked on. Pure. Every figure already exists per branch in the #156 and #157
// reads; nothing is recomputed here (rates use the helpers of `students-model.ts` and `teaching-model.ts`). Pay
// or margin (#159) join as new entries; an entry with a restricted figure names its own permission `resource`.
// No commission, teacher pay or margin figure: `MonthFigures.commissionVnd` is never mapped.
import type { MoneyFigures } from "./money-model";
import { moneyDrillHref } from "./money-chart";
import { avgStayMonths, conversionRate, renewalRate, revenuePerActive, salesProgress, type OverviewFigures } from "./students-model";
import { leadsHref, salesHref, studentsDrillHref } from "./students-chart";
import { attendanceRate, consentRate, fillRate, roomUsage, sameDayReportRate, zaloLinkRate, type TeachingFigures, type ZaloFigures } from "./teaching-model";
import { teachingDrillHref } from "./teaching-chart";
import type { ParentsDrill } from "./parents-series";
import type { TeachingDrill } from "./teaching-series";

export type CompareSection = "money" | "students" | "growth" | "teaching" | "parents";
export type CompareUnit = "vnd" | "count" | "percent" | "months";

/** What one branch holds for the chosen month: the three overview figure sets, and the overdue amount and Zalo links as of today. */
export type BranchFigures = { money: MoneyFigures; students: OverviewFigures; teaching: TeachingFigures; overdueVnd: number; /** Families linked to Zalo as of now; null while FEATURE_ZALO_LINKING is off. */ zalo: ZaloFigures | null };

export type CompareFigure = {
  /** Also the `figure=` and `sort=` value in the URL. */
  key: string;
  section: CompareSection;
  unit: CompareUnit;
  /** Which direction is "best" (defaults row 384). */
  better: "higher" | "lower";
  /** The permission resource that lets a user see this figure; widened when a restricted figure is added. */
  resource: "finance_reports";
  /** Label key under ownerOverview.compare.figures. */
  labelKey: string;
  /** null: the figure cannot be worked out (a rate with a zero denominator). */
  value(f: BranchFigures): number | null;
  /** Where the figure opens for one branch and month; null when there is nothing to open (0, or no list). `f` is the branch's figures (a rate opens the list of its counted part). */
  drill(month: string, branchId: string, value: number | null, f?: BranchFigures): string | null;
};

const money = (key: string, better: CompareFigure["better"], value: (f: MoneyFigures) => number, drill: Parameters<typeof moneyDrillHref>[0]): CompareFigure => ({
  key,
  section: "money",
  unit: "vnd",
  better,
  resource: "finance_reports",
  labelKey: key,
  value: (f) => value(f.money),
  drill: (month, branchId, v) => (v === null ? null : moneyDrillHref(drill, v, month, branchId)),
});

const students = (
  key: string,
  unit: CompareUnit,
  better: CompareFigure["better"],
  value: (f: OverviewFigures) => number | null,
  drill: Parameters<typeof studentsDrillHref>[0],
  section: CompareSection = "students",
): CompareFigure => ({
  key,
  section,
  unit,
  better,
  resource: "finance_reports",
  labelKey: key,
  value: (f) => value(f.students),
  drill: (month, branchId, v) => studentsDrillHref(drill, v, month, branchId),
});

// Teaching and parents figures (#158, defaults rows 391-399). `value` reads the branch's `teaching` figures through the model's rate helpers.
const teaching = (key: string, section: "teaching" | "parents", unit: "count" | "percent", better: CompareFigure["better"], value: (f: TeachingFigures) => number | null, drill: TeachingDrill | ParentsDrill | null): CompareFigure => ({
  key,
  section,
  unit,
  better,
  resource: "finance_reports",
  labelKey: key,
  value: (f) => value(f.teaching),
  drill: (month, branchId, v) => teachingDrillHref(drill, v, month, branchId),
});

/** What a table column, a bar list and the Excel file need of a figure; the branch and the course and level views both have it. */
export type CompareColumn = Pick<CompareFigure, "key" | "unit" | "better" | "labelKey">;

export const COMPARE_FIGURES: readonly CompareFigure[] = [
  money("earnedVnd", "higher", (f) => f.earnedVnd, "earned"),
  money("collectedVnd", "higher", (f) => f.collectedVnd, "collected"),
  money("receivedNotEarnedVnd", "higher", (f) => f.receivedNotEarnedVnd, "earned"),
  money("outstandingVnd", "lower", (f) => f.outstandingVnd, "earned"),
  money("refundVnd", "lower", (f) => f.refundVnd, "refunds"),
  money("discountVnd", "lower", (f) => f.discountVnd, null),
  {
    key: "overdueVnd",
    section: "money",
    unit: "vnd",
    better: "lower",
    resource: "finance_reports",
    labelKey: "overdueVnd",
    value: (f) => f.overdueVnd,
    drill: (month, branchId, v) => (v === null ? null : moneyDrillHref("overdue", v, month, branchId)),
  },
  students("active", "count", "higher", (f) => f.active, "active"),
  students("new", "count", "higher", (f) => f.newCount, "new"),
  students("renewal", "count", "higher", (f) => f.renewalCount, "renewal"),
  students("returning", "count", "higher", (f) => f.returningCount, "returning"),
  students("left", "count", "lower", (f) => f.leftCount, "left"),
  students("renewalRate", "percent", "higher", renewalRate, "renewalRate"),
  students("avgStay", "months", "higher", avgStayMonths, "left"),
  students("revenuePerActive", "vnd", "higher", revenuePerActive, "earned"),
  {
    key: "leads",
    section: "growth",
    unit: "count",
    better: "higher",
    resource: "finance_reports",
    labelKey: "leads",
    value: (f) => f.students.leads,
    drill: (month, branchId, v) => leadsHref({ count: v ?? 0, month, branchId }),
  },
  {
    key: "conversion",
    section: "growth",
    unit: "percent",
    better: "higher",
    resource: "finance_reports",
    labelKey: "conversion",
    value: (f) => conversionRate(f.students),
    drill: (month, branchId, _v, f) => leadsHref({ count: f?.students.enrolledLeads ?? 0, month, branchId, enrolledOnly: true }),
  },
  {
    key: "salesProgress",
    section: "growth",
    unit: "percent",
    better: "higher",
    resource: "finance_reports",
    labelKey: "salesProgress",
    value: (f) => salesProgress(f.students),
    drill: (month, branchId, _v, f) => salesHref(month, branchId, f?.students.salesRevenueVnd ?? 0),
  },
  teaching("fillRate", "teaching", "percent", "higher", fillRate, "sessions"),
  teaching("roomUsage", "teaching", "percent", "higher", roomUsage, "rooms"),
  teaching("attendanceRate", "teaching", "percent", "higher", attendanceRate, "sessions"),
  teaching("cancelled", "teaching", "count", "lower", (f) => f.cancelled, "cancelled"),
  teaching("substituted", "teaching", "count", "lower", (f) => f.substituted, "substituted"),
  teaching("sameDayReports", "teaching", "percent", "higher", sameDayReportRate, "late"),
  teaching("makeupOutstanding", "teaching", "count", "lower", (f) => f.makeupOutstanding, "makeupOutstanding"),
  teaching("makeupExpired", "teaching", "count", "lower", (f) => f.makeupExpired, "makeupExpired"),
  teaching("portalSignIns", "parents", "count", "higher", (f) => f.portalAccounts, "signIns"),
  teaching("consentRate", "parents", "percent", "higher", consentRate, "consent"),
  // As of today like overdue, and no list behind it (#514, defaults rows 502-503).
  { key: "zaloLinked", section: "parents", unit: "percent", better: "higher", resource: "finance_reports", labelKey: "zaloLinked", value: (f) => zaloLinkRate(f.zalo), drill: () => null },
];

export const DEFAULT_FIGURE = "earnedVnd";
export const figureByKey = (key: string | null | undefined): CompareFigure | undefined => COMPARE_FIGURES.find((f) => f.key === key);
export type FigureFlags = { /** FEATURE_ZALO_LINKING. */ zaloLinking: boolean };

/**
 * The figures that exist: the one place the registry is filtered by a feature flag, so the table, the chart options, sorting,
 * the URL and the Excel file agree. While Zalo linking is off "families linked to Zalo" does not exist (#514).
 */
export const figuresOn = (flags: FigureFlags): readonly CompareFigure[] => (flags.zaloLinking ? COMPARE_FIGURES : COMPARE_FIGURES.filter((f) => f.key !== "zaloLinked"));
/** The figures a user may see: each entry's own resource (only `finance_reports` today). */
export const visibleFigures = (can: (resource: CompareFigure["resource"]) => boolean, flags: FigureFlags): CompareFigure[] => figuresOn(flags).filter((f) => can(f.resource));
