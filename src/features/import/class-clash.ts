// Clash checks of a class file (issue #177, ADR 0022 section 6), the part that needs no database: turning the
// reports of the #100 engine into row problems, and comparing the classes of the file with each other (the
// engine only sees what is saved, and nothing of the file is). The service (class-import.ts) runs the engine.
//
// - Room clash: an error (a room is never double booked). Teacher or student clash: a question for staff (the
//   row has no action until they choose); the save then needs a reason from a role that may override, once for
//   the file. A teacher's day off, an hour outside availability and a closed day: warnings.
// - A class "scheduled later" has no sessions, so none of this applies to it.
import type { Clash, ClashReport } from "@/features/clashes/types";
import type { CheckedRow, Problem, ProblemCode, ProblemLevel } from "./check";
import { finishRow } from "./class-check";

export type SessionTimes = { startsAt: Date; endsAt: Date };

/** What the engine found for one class of the file (or one existing class that gets students). */
export type ClassFinding = {
  /** Lower-case class code. */
  code: string;
  /** The sessions the save would create (a new class only), to compare the classes of the file with each other. */
  sessions: SessionTimes[];
  /** The first local date (YYYY-MM-DD) of each finding of the database, or null when there is none. */
  room: string | null;
  teacher: string | null;
  unavailable: string | null;
  closedDay: string | null;
  students: { studentId: string; date: string }[];
  /** More sessions than the engine takes in one check: the pattern is refused. */
  tooMany: boolean;
  /** The plan has no session at all (the class has no lesson left). */
  empty: boolean;
};

/** One class's finding from the reports of its drafts (the roster may need several drafts of 50 students). */
export function findingFromReports(code: string, sessions: SessionTimes[], reports: readonly ClashReport[]): ClassFinding {
  const first = (pick: (c: Clash) => boolean): string | null => {
    const dates = reports.flatMap((r) => r.clashes.filter(pick).map((c) => c.date)).sort();
    return dates[0] ?? null;
  };
  const students = new Map<string, string>();
  for (const r of reports) {
    for (const c of r.clashes) {
      if (c.kind !== "student") continue;
      const known = students.get(c.studentId);
      if (known === undefined || c.date < known) students.set(c.studentId, c.date);
    }
  }
  return {
    code,
    sessions,
    room: first((c) => c.kind === "room"),
    teacher: first((c) => c.kind === "teacher"),
    unavailable: first((c) => c.kind === "teacher_unavailable"),
    closedDay: first((c) => c.kind === "closed_day"),
    students: [...students].map(([studentId, date]) => ({ studentId, date })).sort((a, b) => (a.studentId < b.studentId ? -1 : 1)),
    tooMany: false,
    empty: false,
  };
}

const overlap = (a: SessionTimes, b: SessionTimes) => a.startsAt < b.endsAt && b.startsAt < a.endsAt;

/** Pairs (earlier class, later class) with at least one overlapping session, for items grouped by a resource. */
function overlapping(items: readonly { order: number; time: SessionTimes }[]): Map<number, Set<number>> {
  const byLater = new Map<number, Set<number>>();
  const sorted = [...items].sort((a, b) => a.time.startsAt.getTime() - b.time.startsAt.getTime());
  let active: typeof sorted = [];
  for (const it of sorted) {
    active = active.filter((x) => x.time.endsAt > it.time.startsAt);
    for (const x of active) {
      if (x.order === it.order || !overlap(x.time, it.time)) continue;
      const [early, late] = x.order < it.order ? [x.order, it.order] : [it.order, x.order];
      byLater.set(late, (byLater.get(late) ?? new Set()).add(early));
    }
    active.push(it);
  }
  return byLater;
}

/**
 * Adds the findings to the checked rows: problems on the class's first row (room, teacher, closed day) and on
 * the student's row (student clash), then the result and action of every row it touched are worked out again.
 * Also compares the new classes of the file with each other (same teacher, room or student at the same time);
 * `skipped` rows (not saved) are left out.
 */
export function applyClassFindings(rows: readonly CheckedRow[], findings: readonly ClassFinding[], skipped: ReadonlySet<number> = new Set()): CheckedRow[] {
  const extra = new Map<number, Problem[]>();
  const add = (rowNumber: number, code: ProblemCode, level: ProblemLevel, more: Partial<Problem> = {}) => {
    const list = extra.get(rowNumber) ?? [];
    list.push({ code, level, ...more });
    extra.set(rowNumber, list);
  };
  const byNumber = new Map(rows.map((r) => [r.rowNumber, r]));
  const has = (rowNumber: number, code: ProblemCode) => byNumber.get(rowNumber)!.problems.some((p) => p.code === code) || (extra.get(rowNumber) ?? []).some((p) => p.code === code);

  // The class's row (first row of a new class) and its students' rows, by lower-case code.
  const classRow = new Map<string, CheckedRow>();
  const rosterRows = new Map<string, CheckedRow[]>();
  for (const r of rows) {
    if (r.data.classPlan) classRow.set(r.data.classPlan.code.toLowerCase(), r);
    if (r.data.roster) {
      const key = r.data.roster.classCode.toLowerCase();
      rosterRows.set(key, [...(rosterRows.get(key) ?? []), r]);
    }
  }
  const studentRow = (code: string, studentId: string) => (rosterRows.get(code) ?? []).find((r) => r.data.roster?.studentId === studentId);

  for (const f of findings) {
    const cls = classRow.get(f.code);
    if (cls) {
      if (f.empty) add(cls.rowNumber, "classFinished", "error", { field: "sessionsHeld" });
      if (f.tooMany) add(cls.rowNumber, "invalidSchedule", "error", { field: "scheduleText" });
      if (f.room) add(cls.rowNumber, "roomClash", "error", { field: "roomName", value: f.room });
      if (f.teacher) add(cls.rowNumber, "teacherClash", "warning", { field: "teacherFullName", value: f.teacher });
      if (f.unavailable) add(cls.rowNumber, "teacherUnavailable", "warning", { field: "teacherFullName", value: f.unavailable });
      if (f.closedDay) add(cls.rowNumber, "closedDay", "warning", { field: "startDate", value: f.closedDay });
    }
    for (const s of f.students) {
      const row = studentRow(f.code, s.studentId);
      if (row && !has(row.rowNumber, "studentClash")) add(row.rowNumber, "studentClash", "warning", { field: "studentCode", studentCode: row.data.roster!.studentCode, value: s.date });
    }
  }

  // The new classes against each other: a class that is not scheduled later, in file order.
  const planned = [...classRow.values()].filter((r) => !skipped.has(r.rowNumber) && !r.data.classPlan!.scheduleLater && r.result !== "error");
  const sessionsOf = new Map(findings.map((f) => [f.code, f.sessions]));
  const order = new Map(planned.map((r, i) => [r.data.classPlan!.code.toLowerCase(), i]));
  const codeAt = [...order.keys()];
  const items = (key: (r: CheckedRow) => string | null) => {
    const groups = new Map<string, { order: number; time: SessionTimes }[]>();
    for (const r of planned) {
      const k = key(r);
      const code = r.data.classPlan!.code.toLowerCase();
      if (!k) continue;
      for (const time of sessionsOf.get(code) ?? []) groups.set(k, [...(groups.get(k) ?? []), { order: order.get(code)!, time }]);
    }
    return groups;
  };
  const flag = (pairs: Map<number, Set<number>>, code: ProblemCode, level: ProblemLevel, field: Problem["field"]) => {
    for (const [late, earlies] of pairs) {
      const row = classRow.get(codeAt[late])!;
      if (has(row.rowNumber, code)) continue;
      const other = classRow.get(codeAt[Math.min(...earlies)])!;
      add(row.rowNumber, code, level, { field, otherRow: other.rowNumber });
    }
  };
  for (const list of items((r) => r.data.classPlan!.teacherId).values()) flag(overlapping(list), "teacherClash", "warning", "teacherFullName");
  for (const list of items((r) => r.data.classPlan!.roomId).values()) flag(overlapping(list), "roomClash", "error", "roomName");
  // A student in two classes of the file that run at the same time.
  const studentItems = new Map<string, { order: number; time: SessionTimes }[]>();
  for (const [code, ords] of order) {
    for (const r of rosterRows.get(code) ?? []) {
      if (skipped.has(r.rowNumber)) continue;
      for (const time of sessionsOf.get(code) ?? []) {
        const k = r.data.roster!.studentId;
        studentItems.set(k, [...(studentItems.get(k) ?? []), { order: ords, time }]);
      }
    }
  }
  for (const [studentId, list] of studentItems) {
    for (const [late, earlies] of overlapping(list)) {
      const row = studentRow(codeAt[late], studentId);
      if (!row || has(row.rowNumber, "studentClash")) continue;
      add(row.rowNumber, "studentClash", "warning", {
        field: "studentCode",
        studentCode: row.data.roster!.studentCode,
        otherRow: classRow.get(codeAt[Math.min(...earlies)])!.rowNumber,
      });
    }
  }

  // The lessons the save plans, for the confirm step (a class scheduled later has none).
  const lessons = new Map(findings.map((f) => [f.code, f.sessions.length]));
  const counted = rows.map((r) => {
    const plan = r.data.classPlan;
    const n = plan && !plan.scheduleLater ? lessons.get(plan.code.toLowerCase()) : undefined;
    return n === undefined ? r : { ...r, data: { ...r.data, classPlan: { ...plan!, lessonCount: n } } };
  });
  return counted.map((r) => (extra.has(r.rowNumber) ? finishRow(r.rowNumber, r.data, [...r.problems, ...extra.get(r.rowNumber)!]) : r));
}
