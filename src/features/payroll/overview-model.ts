// Chart data of the payroll screens (issue #326, docs/specs/reports.md): pure functions that turn the rows a user may
// read into period summaries, branch totals and a teacher ranking. Approved and draft amounts stay apart and are
// never added into each other without saying so; the total is their sum and is labelled provisional while any part is a
// draft or any line has no rate. No money is formatted here. Every figure is a sum of the statements' lines, so a
// chart equals the table to the đồng.
import type { PayrollPeriodStatus, PayStatementStatus } from "@/db";

/** One statement (a teacher at a branch in a period) with its aggregates. */
export type OverviewRow = {
  periodId: string;
  startsOn: string;
  endsOn: string;
  periodStatus: PayrollPeriodStatus;
  branchId: string;
  branchName: string;
  teacherId: string;
  status: PayStatementStatus;
  taughtLineCount: number;
  unpricedLineCount: number;
  totalVnd: number;
};

export type BranchPay = { branchId: string; branchName: string; approvedVnd: number; draftVnd: number };

export type PeriodSummary = {
  id: string;
  startsOn: string;
  endsOn: string;
  status: PayrollPeriodStatus;
  approvedVnd: number;
  draftVnd: number;
  /** Approved plus draft: provisional while `isProvisional`. */
  totalVnd: number;
  teacherCount: number;
  sessionCount: number;
  unpricedLineCount: number;
  /** Statements still drafts. */
  draftPartCount: number;
  branches: BranchPay[];
};

/** A total is provisional while any amount is a draft or any session line has no rate yet. */
/**
 * The rows of the branch comparison: every branch the caller may read, with zero bars for one without statements in this
 * period; a closed (archived) branch with no statements is left out, one that has statements stays.
 */
export function branchComparisonRows(allowed: readonly { id: string; name: string; status?: string }[], parts: readonly BranchPay[]): BranchPay[] {
  const byBranch = new Map(parts.map((b) => [b.branchId, b]));
  return allowed.flatMap((b) => {
    const part = byBranch.get(b.id);
    if (part) return [part];
    return b.status === "closed" ? [] : [{ branchId: b.id, branchName: b.name, approvedVnd: 0, draftVnd: 0 }];
  });
}

export const isProvisional = (p: Pick<PeriodSummary, "draftPartCount" | "unpricedLineCount">): boolean => p.draftPartCount > 0 || p.unpricedLineCount > 0;

/** Groups statement rows into one summary per period, newest first (start date, then id). */
export function summarizePeriods(rows: readonly OverviewRow[]): PeriodSummary[] {
  const byPeriod = new Map<string, { s: PeriodSummary; teachers: Set<string> }>();
  for (const r of rows) {
    let e = byPeriod.get(r.periodId);
    if (!e) {
      e = { s: { id: r.periodId, startsOn: r.startsOn, endsOn: r.endsOn, status: r.periodStatus, approvedVnd: 0, draftVnd: 0, totalVnd: 0, teacherCount: 0, sessionCount: 0, unpricedLineCount: 0, draftPartCount: 0, branches: [] }, teachers: new Set() };
      byPeriod.set(r.periodId, e);
    }
    const { s } = e;
    if (r.status === "approved") s.approvedVnd += r.totalVnd;
    else {
      s.draftVnd += r.totalVnd;
      s.draftPartCount += 1;
    }
    s.totalVnd += r.totalVnd;
    s.sessionCount += r.taughtLineCount;
    s.unpricedLineCount += r.unpricedLineCount;
    e.teachers.add(r.teacherId);
    let b = s.branches.find((x) => x.branchId === r.branchId);
    if (!b) {
      b = { branchId: r.branchId, branchName: r.branchName, approvedVnd: 0, draftVnd: 0 };
      s.branches.push(b);
    }
    if (r.status === "approved") b.approvedVnd += r.totalVnd;
    else b.draftVnd += r.totalVnd;
  }
  return [...byPeriod.values()]
    .map(({ s, teachers }) => ({ ...s, teacherCount: teachers.size, branches: [...s.branches].sort((a, b) => a.branchName.localeCompare(b.branchName, "vi") || a.branchId.localeCompare(b.branchId)) }))
    .sort((a, b) => (a.startsOn < b.startsOn ? 1 : a.startsOn > b.startsOn ? -1 : a.id < b.id ? 1 : -1));
}

/** A part of a teacher's statement, as the period screen has it. */
export type PartInput = { branchId: string; branchName: string; status: PayStatementStatus; totalVnd: number; taughtLineCount: number; unpricedLineCount: number };
export type TeacherInput = { teacherId: string; teacherName: string; parts: PartInput[]; totalVnd: number };

/** The period's summary from the statements the period screen already lists (so the cards equal its table). */
export function summaryOfTeachers(period: { id: string; startsOn: string; endsOn: string; status: PayrollPeriodStatus }, teachers: readonly TeacherInput[]): PeriodSummary {
  const rows: OverviewRow[] = teachers.flatMap((t) =>
    t.parts.map((p) => ({
      periodId: period.id,
      startsOn: period.startsOn,
      endsOn: period.endsOn,
      periodStatus: period.status,
      branchId: p.branchId,
      branchName: p.branchName,
      teacherId: t.teacherId,
      status: p.status,
      taughtLineCount: p.taughtLineCount,
      unpricedLineCount: p.unpricedLineCount,
      totalVnd: p.totalVnd,
    })),
  );
  return summarizePeriods(rows)[0] ?? { id: period.id, startsOn: period.startsOn, endsOn: period.endsOn, status: period.status, approvedVnd: 0, draftVnd: 0, totalVnd: 0, teacherCount: 0, sessionCount: 0, unpricedLineCount: 0, draftPartCount: 0, branches: [] };
}

export type RankState = "approved" | "draft" | "mixed";
export type TeacherRank = { teacherId: string; teacherName: string; totalVnd: number; state: RankState; unpricedLineCount: number };

/** Teachers by total pay in the period, highest first (ties by name); `state` tells approved, draft or both. */
export function rankTeachers(teachers: readonly (TeacherInput & { unpricedLineCount?: number })[]): TeacherRank[] {
  return teachers
    .map((t) => {
      const drafts = t.parts.filter((p) => p.status === "draft").length;
      const state: RankState = drafts === 0 ? "approved" : drafts === t.parts.length ? "draft" : "mixed";
      return { teacherId: t.teacherId, teacherName: t.teacherName, totalVnd: t.totalVnd, state, unpricedLineCount: t.parts.reduce((n, p) => n + p.unpricedLineCount, 0) };
    })
    .sort((a, b) => b.totalVnd - a.totalVnd || a.teacherName.localeCompare(b.teacherName, "vi") || a.teacherId.localeCompare(b.teacherId));
}

/** The period just before `current` in `newestFirst` (the "previous period"), or null. */
export function previousSummary(newestFirst: readonly PeriodSummary[], current: { id: string; startsOn: string }): PeriodSummary | null {
  return newestFirst.find((p) => p.id !== current.id && p.startsOn < current.startsOn) ?? null;
}
