// "Students" report (issue #169): the figures model. Pure: groups from the queries in, a
// zero-filled grid per branch and month out, plus the combined row per month and the total.
import { LEAVING_REASONS } from "@/db/schema";
import { addMonths, LEAVING_REASON_KEYS, monthsBetween, type LeavingReasonKey } from "./params";

export type StudentReportFigures = {
  newCount: number;
  renewalCount: number;
  returningCount: number;
  leftCount: number;
  leftByReason: Record<LeavingReasonKey, number>;
};
export type StudentReportRow = StudentReportFigures & { branchId: string; branchName: string; month: string };
export type StudentReportCombined = StudentReportFigures & { month: string };
export type StudentReport = {
  months: string[];
  rows: StudentReportRow[];
  combined: StudentReportCombined[];
  total: StudentReportFigures;
};

export type EnrolmentGroup = { branchId: string; month: string; kind: "new" | "renewal" | "returning"; count: number };
export type LeaverGroup = { branchId: string; month: string; reason: LeavingReasonKey; count: number };

export const emptyFigures = (): StudentReportFigures => ({
  newCount: 0,
  renewalCount: 0,
  returningCount: 0,
  leftCount: 0,
  leftByReason: Object.fromEntries(LEAVING_REASON_KEYS.map((k) => [k, 0])) as Record<LeavingReasonKey, number>,
});

export function addFigures(into: StudentReportFigures, f: StudentReportFigures): void {
  into.newCount += f.newCount;
  into.renewalCount += f.renewalCount;
  into.returningCount += f.returningCount;
  into.leftCount += f.leftCount;
  for (const k of LEAVING_REASON_KEYS) into.leftByReason[k] += f.leftByReason[k];
}

export function buildStudentReport(input: {
  from: string;
  to: string;
  branches: { id: string; name: string }[];
  enrolments: EnrolmentGroup[];
  leavers: LeaverGroup[];
}): StudentReport {
  const months = monthsBetween(input.from, input.to);
  const cell = new Map<string, StudentReportFigures>();
  const key = (b: string, m: string) => `${b}|${m}`;
  for (const b of input.branches) for (const m of months) cell.set(key(b.id, m), emptyFigures());
  for (const g of input.enrolments) {
    const f = cell.get(key(g.branchId, g.month));
    if (!f) continue;
    if (g.kind === "new") f.newCount += g.count;
    else if (g.kind === "renewal") f.renewalCount += g.count;
    else f.returningCount += g.count;
  }
  for (const g of input.leavers) {
    const f = cell.get(key(g.branchId, g.month));
    if (!f) continue;
    f.leftCount += g.count;
    f.leftByReason[g.reason] += g.count;
  }
  const rows: StudentReportRow[] = [];
  const combined: StudentReportCombined[] = [];
  const total = emptyFigures();
  for (const m of months) {
    const c = { ...emptyFigures(), month: m };
    for (const b of input.branches) {
      const f = cell.get(key(b.id, m))!;
      rows.push({ ...f, branchId: b.id, branchName: b.name, month: m });
      addFigures(c, f);
    }
    combined.push(c);
    addFigures(total, c);
  }
  return { months, rows, combined, total };
}

/** Leaving reasons in display order: the glossary list, then "none". */
export const REASON_ORDER: readonly LeavingReasonKey[] = [...LEAVING_REASONS, "none"];

export type FigureKind = "new" | "renewal" | "returning" | "left";
export type FigureChange = { current: number; previous: number; change: number; changePercent: number | null };

/** The same number of months just before `from` (the "previous period" of a range, ADR 0014). */
export function previousRange(from: string, to: string): { from: string; to: string } {
  const n = monthsBetween(from, to).length;
  return { from: addMonths(from, -n), to: addMonths(from, -1) };
}

/** Period total against the previous period's, per measure; the percentage is null when the previous figure is 0. */
export function figureChanges(current: StudentReportFigures, previous: StudentReportFigures): Record<FigureKind, FigureChange> {
  const one = (c: number, p: number): FigureChange => ({
    current: c,
    previous: p,
    change: c - p,
    changePercent: p === 0 ? null : Math.round(((c - p) * 100) / p),
  });
  return {
    new: one(current.newCount, previous.newCount),
    renewal: one(current.renewalCount, previous.renewalCount),
    returning: one(current.returningCount, previous.returningCount),
    left: one(current.leftCount, previous.leftCount),
  };
}

export type BranchTotal = StudentReportFigures & { branchId: string; branchName: string };

/** One total per branch over the whole range, in the report's branch order. */
export function branchTotals(report: StudentReport): BranchTotal[] {
  const out = new Map<string, BranchTotal>();
  for (const r of report.rows) {
    let t = out.get(r.branchId);
    if (!t) {
      t = { ...emptyFigures(), branchId: r.branchId, branchName: r.branchName };
      out.set(r.branchId, t);
    }
    addFigures(t, r);
  }
  return [...out.values()];
}

/** Students on the books at a month end (today for the current month), and how many of them were paused. A balance, not a flow. */
export type HeadcountPoint = { month: string; studying: number; paused: number };
export type CourseCount = { courseId: string; name: string; count: number };
