// "Students" report (issue #169): the figures model. Pure: groups from the queries in, a
// zero-filled grid per branch and month out, plus the combined row per month and the total.
import { LEAVING_REASONS } from "@/db/schema";
import { LEAVING_REASON_KEYS, monthsBetween, type LeavingReasonKey } from "./params";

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
