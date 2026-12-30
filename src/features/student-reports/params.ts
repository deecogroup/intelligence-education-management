// "Students" report (issue #169): the URL state. Pure. The month range and the branch are the cash
// report's (a plain GET form); the drill-down adds the kind, an optional month and a reason.
import { LEAVING_REASONS, STUDENT_REPORT_KINDS, type LeavingReason, type StudentReportKind } from "@/db/schema";
import { PRESET_MONTHS, type PresetMonths } from "@/components/charts/filter-bar";
import { addMonths, monthsBetween, parseCashParams, type CashReportParams } from "@/features/finance-reports/cash-params";

export { addMonths, monthsBetween };
export { monthBounds } from "@/features/finance-reports/cash-params";
export { monthOf, reportMonths } from "@/features/finance-reports/params";

type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export type LeavingReasonKey = LeavingReason | "none";
export const LEAVING_REASON_KEYS: readonly LeavingReasonKey[] = [...LEAVING_REASONS, "none"];

/** The cash report's range and branch, plus the period preset (`months`, reports.md section 1a). */
export type StudentReportParams = CashReportParams & {
  /** The preset (1, 3, 6 or 12 months ending with the current month) whose range equals `from`..`to`; null for a custom range. */
  months: PresetMonths | null;
};

/** `months=` (1, 3, 6 or 12): a valid value is a preset; anything else is ignored. */
export function parsePresetMonths(v: string | string[] | undefined): PresetMonths | null {
  const n = Number((first(v) ?? "").trim());
  return (PRESET_MONTHS as readonly number[]).includes(n) ? (n as PresetMonths) : null;
}

/** The preset whose range (that many months ending with `currentMonth`) is exactly `from`..`to`, or null. */
export function presetOfRange(from: string, to: string, currentMonth: string): PresetMonths | null {
  if (to !== currentMonth) return null;
  return PRESET_MONTHS.find((n) => addMonths(currentMonth, 1 - n) === from) ?? null;
}

/**
 * Lenient like the cash report's. A valid `months` wins over `from`/`to` and is resolved here, once, into `from`/`to`
 * (reports.md section 1a): the service, the drill-down links and the export link read only the resolved range.
 */
export function parseStudentReportParams(raw: Raw, currentMonth: string): StudentReportParams {
  const base = parseCashParams(raw, currentMonth);
  const preset = parsePresetMonths(raw.months);
  if (preset !== null) return { ...base, from: addMonths(currentMonth, 1 - preset), to: currentMonth, months: preset };
  return { ...base, months: presetOfRange(base.from, base.to, currentMonth) };
}

export type StudentReportListParams = CashReportParams & {
  kind: StudentReportKind | null;
  /** One month of the range; null = the whole range. */
  month: string | null;
  leavingReason: LeavingReasonKey | null;
  /** Active students with no consent recorded before the month end (`consent=missing`, #158); only for `kind=active` with a month. */
  consent: "missing" | null;
  /** The course comparison's drill-down (#505): only the students of one course (`course=<uuid>`) or of the courses of one level (`level=<key>`); only for the kinds active, new and left. */
  courseId: string | null;
  level: string | null;
  /** `kind`, `month`, `reason`, `consent`, `course` or `level` was given but is not valid for this list. */
  problem: boolean;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseStudentReportListParams(raw: Raw, currentMonth: string): StudentReportListParams {
  const base = parseCashParams(raw, currentMonth);
  const kindRaw = (first(raw.kind) ?? "").trim();
  const kind = (STUDENT_REPORT_KINDS as readonly string[]).includes(kindRaw) ? (kindRaw as StudentReportKind) : null;
  const monthRaw = (first(raw.month) ?? "").trim();
  const months = monthsBetween(base.from, base.to);
  const month = months.includes(monthRaw) ? monthRaw : null;
  const reasonRaw = (first(raw.reason) ?? "").trim();
  const reason = (LEAVING_REASON_KEYS as readonly string[]).includes(reasonRaw) ? (reasonRaw as LeavingReasonKey) : null;
  const consentRaw = (first(raw.consent) ?? "").trim();
  const consent = consentRaw === "missing" && kind === "active" && month !== null ? "missing" : null;
  const narrowable = kind === "active" || kind === "new" || kind === "left";
  const courseRaw = (first(raw.course) ?? "").trim();
  const levelRaw = (first(raw.level) ?? "").trim();
  const courseId = narrowable && UUID.test(courseRaw) ? courseRaw.toLowerCase() : null;
  const level = narrowable && courseId === null && levelRaw !== "" && levelRaw.length <= 80 ? levelRaw : null;
  const problem =
    kind === null ||
    (monthRaw !== "" && month === null) ||
    (reasonRaw !== "" && (reason === null || kind !== "left")) ||
    (consentRaw !== "" && consent === null) ||
    (courseRaw !== "" && courseId === null) ||
    (levelRaw !== "" && level === null);
  return { ...base, kind, month, leavingReason: kind === "left" ? reason : null, consent, courseId, level, problem };
}

export function studentReportQuery(p: { branchId?: string | null; from?: string | null; to?: string | null }): string {
  const s = new URLSearchParams();
  if (p.branchId) s.set("branch", p.branchId);
  if (p.from) s.set("from", p.from);
  if (p.to) s.set("to", p.to);
  const out = s.toString();
  return out ? `?${out}` : "";
}

export function studentReportListQuery(p: { kind: StudentReportKind; month?: string | null; leavingReason?: LeavingReasonKey | null; consent?: "missing" | null; courseId?: string | null; level?: string | null; branchId?: string | null; from: string; to: string }): string {
  const s = new URLSearchParams();
  s.set("kind", p.kind);
  if (p.month) s.set("month", p.month);
  if (p.kind === "left" && p.leavingReason) s.set("reason", p.leavingReason);
  if (p.kind === "active" && p.consent) s.set("consent", p.consent);
  if (p.kind === "active" || p.kind === "new" || p.kind === "left") {
    if (p.courseId) s.set("course", p.courseId);
    else if (p.level) s.set("level", p.level);
  }
  if (p.branchId) s.set("branch", p.branchId);
  s.set("from", p.from);
  s.set("to", p.to);
  return `?${s.toString()}`;
}
