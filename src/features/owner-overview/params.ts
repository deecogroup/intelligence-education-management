// Owner business performance (issues #156, #157): the URL state every section shares. Pure. A plain GET form:
// `branch` (UUID), `month` (`YYYY-MM`, one of the 12 months ending with the current local month) and
// `hide` (legend toggles, see each section's series registry). Anything else falls back silently, as parseFinanceParams does.
import { z } from "zod";
import { addMonths } from "@/features/finance-reports/cash-params";
import { reportMonths } from "@/features/finance-reports/params";

type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export const STUDENTS_PAGE = "/staff/overview/students";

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
