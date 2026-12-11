// "Students" report (issue #169): the URL state. Pure. The month range and the branch are the cash
// report's (a plain GET form); the drill-down adds the kind, an optional month and a reason.
import { LEAVING_REASONS, STUDENT_REPORT_KINDS, type LeavingReason, type StudentReportKind } from "@/db/schema";
import { addMonths, monthsBetween, parseCashParams, type CashReportParams } from "@/features/finance-reports/cash-params";

import type { FigureKind } from "./model";
import { parseHiddenSeries } from "./series";

export { addMonths, monthsBetween };
export { monthBounds } from "@/features/finance-reports/cash-params";
export { monthOf, reportMonths } from "@/features/finance-reports/params";

type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export type LeavingReasonKey = LeavingReason | "none";
export const LEAVING_REASON_KEYS: readonly LeavingReasonKey[] = [...LEAVING_REASONS, "none"];

/** The cash report's range and branch, plus the series hidden from the charts (`hide=`, issue #300; the export ignores it; the list only passes it back to the report). */
export type StudentReportParams = CashReportParams & { hidden: FigureKind[] };
export function parseStudentReportParams(raw: Raw, currentMonth: string): StudentReportParams {
  return { ...parseCashParams(raw, currentMonth), hidden: parseHiddenSeries(raw.hide) };
}

export type StudentReportListParams = CashReportParams & {
  kind: StudentReportKind | null;
  /** One month of the range; null = the whole range. */
  month: string | null;
  leavingReason: LeavingReasonKey | null;
  /** Series hidden on the report, carried through so the back link keeps them (validated like the report's `hide`). */
  hidden: FigureKind[];
  /** `kind`, `month` or `reason` was given but is not valid for this list. */
  problem: boolean;
};

export function parseStudentReportListParams(raw: Raw, currentMonth: string): StudentReportListParams {
  const base = parseCashParams(raw, currentMonth);
  const kindRaw = (first(raw.kind) ?? "").trim();
  const kind = (STUDENT_REPORT_KINDS as readonly string[]).includes(kindRaw) ? (kindRaw as StudentReportKind) : null;
  const monthRaw = (first(raw.month) ?? "").trim();
  const months = monthsBetween(base.from, base.to);
  const month = months.includes(monthRaw) ? monthRaw : null;
  const reasonRaw = (first(raw.reason) ?? "").trim();
  const reason = (LEAVING_REASON_KEYS as readonly string[]).includes(reasonRaw) ? (reasonRaw as LeavingReasonKey) : null;
  const problem = kind === null || (monthRaw !== "" && month === null) || (reasonRaw !== "" && (reason === null || kind !== "left"));
  return { ...base, kind, month, leavingReason: kind === "left" ? reason : null, hidden: parseHiddenSeries(raw.hide), problem };
}

export function studentReportQuery(p: { branchId?: string | null; from?: string | null; to?: string | null; hide?: readonly FigureKind[] }): string {
  const s = new URLSearchParams();
  if (p.branchId) s.set("branch", p.branchId);
  if (p.from) s.set("from", p.from);
  if (p.to) s.set("to", p.to);
  if (p.hide && p.hide.length > 0) s.set("hide", p.hide.join(","));
  const out = s.toString();
  return out ? `?${out}` : "";
}

export function studentReportListQuery(p: { kind: StudentReportKind; month?: string | null; leavingReason?: LeavingReasonKey | null; branchId?: string | null; from: string; to: string; hide?: readonly FigureKind[] }): string {
  const s = new URLSearchParams();
  s.set("kind", p.kind);
  if (p.month) s.set("month", p.month);
  if (p.kind === "left" && p.leavingReason) s.set("reason", p.leavingReason);
  if (p.branchId) s.set("branch", p.branchId);
  s.set("from", p.from);
  s.set("to", p.to);
  if (p.hide && p.hide.length > 0) s.set("hide", p.hide.join(","));
  return `?${s.toString()}`;
}
