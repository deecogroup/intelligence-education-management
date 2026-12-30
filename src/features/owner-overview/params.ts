// Owner business performance (issues #156, #157): the URL state every section shares. Pure. A plain GET form:
// `branch` (UUID), `month` (`YYYY-MM`, one of the 12 months ending with the current local month) and
// `hide` (legend toggles, see each section's series registry). Anything else falls back silently, as parseFinanceParams does.
import { z } from "zod";
import { addMonths } from "@/features/finance-reports/cash-params";
import { reportMonths } from "@/features/finance-reports/params";

type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export const STUDENTS_PAGE = "/staff/overview/students";
export const TEACHING_PAGE = "/staff/overview/teaching";
export const TEACHING_LIST_PAGE = "/staff/overview/teaching/list";

/** Months of the trend and of the month picker. */
export const OVERVIEW_TREND_MONTHS = 12;

export type OverviewParams = {
  branchId: string | null;
  /** `?branch=` is present but not a UUID: ignored with a notice. */
  branchProblem: boolean;
  /** `YYYY-MM`, one of `overviewPickerMonths(currentMonth)`. */
  month: string;
};

/** The months the picker offers, newest first: the current month and the 11 before it. */
export const overviewPickerMonths = (currentMonth: string): string[] => reportMonths(currentMonth).slice(0, OVERVIEW_TREND_MONTHS);

/** The 13 months of a page, oldest first: `month - 12 .. month` (the trend is the last 12; the first is "same month last year"). */
export const overviewMonths = (month: string): string[] => Array.from({ length: OVERVIEW_TREND_MONTHS + 1 }, (_, i) => addMonths(month, i - OVERVIEW_TREND_MONTHS));

export const lastMonthOf = (month: string): string => addMonths(month, -1);
export const sameMonthLastYearOf = (month: string): string => addMonths(month, -OVERVIEW_TREND_MONTHS);

export function parseOverviewParams(raw: Raw, currentMonth: string): OverviewParams {
  const typed = (first(raw.branch) ?? "").trim();
  const parsed = z.uuid().safeParse(typed);
  const branchId = parsed.success ? parsed.data.toLowerCase() : null;
  const month = (first(raw.month) ?? "").trim();
  return { branchId, branchProblem: typed !== "" && branchId === null, month: overviewPickerMonths(currentMonth).includes(month) ? month : currentMonth };
}

/** `?branch=&month=` plus `hide=` when set; empty values left out. */
export function overviewQuery(p: { branchId?: string | null; month?: string | null; hide?: readonly string[] }): string {
  const s = new URLSearchParams();
  if (p.branchId) s.set("branch", p.branchId);
  if (p.month) s.set("month", p.month);
  if (p.hide?.length) s.set("hide", p.hide.join(","));
  const out = s.toString();
  return out ? `?${out}` : "";
}

// The drill-down list behind a teaching or parents figure (issue #158): `/staff/overview/teaching/list`.
export const TEACHING_LIST_KINDS = ["sessions", "cancelled", "substituted", "rooms", "makeup", "signins"] as const;
export type TeachingListKind = (typeof TEACHING_LIST_KINDS)[number];
export type TeachingListParams = {
  kind: TeachingListKind | null;
  month: string;
  branchId: string | null;
  branchProblem: boolean;
  /** `report=late` (sessions only). */
  report: "late" | null;
  /** `status=outstanding|expired` (make-up credits only; required for them). */
  status: "outstanding" | "expired" | null;
  /** `page=` (portal sign-ins only), from 1. */
  page: number;
  /** A value was given but does not fit the kind (or the kind is missing): the page says so instead of guessing. */
  problem: boolean;
};

/** Lenient on `branch` (ignored with a notice), strict on `kind`, `month`, `report`, `status` and `page` (a problem notice, no list). */
export function parseTeachingListParams(raw: Raw, currentMonth: string): TeachingListParams {
  const base = parseOverviewParams(raw, currentMonth);
  const kindRaw = (first(raw.kind) ?? "").trim();
  const kind = (TEACHING_LIST_KINDS as readonly string[]).includes(kindRaw) ? (kindRaw as TeachingListKind) : null;
  const monthRaw = (first(raw.month) ?? "").trim();
  const reportRaw = (first(raw.report) ?? "").trim();
  const statusRaw = (first(raw.status) ?? "").trim();
  const report = reportRaw === "late" && kind === "sessions" ? "late" : null;
  const status = (statusRaw === "outstanding" || statusRaw === "expired") && kind === "makeup" ? statusRaw : null;
  const pageRaw = (first(raw.page) ?? "").trim();
  const page = kind === "signins" && /^[1-9]\d{0,6}$/.test(pageRaw) ? Number(pageRaw) : null;
  const problem =
    kind === null ||
    (pageRaw !== "" && page === null) ||
    (monthRaw !== "" && !overviewPickerMonths(currentMonth).includes(monthRaw)) ||
    (reportRaw !== "" && report === null) ||
    (statusRaw !== "" && status === null) ||
    (kind === "makeup" && status === null);
  return { kind, month: base.month, branchId: base.branchId, branchProblem: base.branchProblem, report, status, page: page ?? 1, problem };
}
