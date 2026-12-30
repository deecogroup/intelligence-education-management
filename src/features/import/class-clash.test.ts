import { describe, expect, it } from "vitest";
import type { Clash, ClashReport } from "@/features/clashes/types";
import type { CheckedRow, ClassPlan } from "./check";
import { applyClassFindings, findingFromReports, type ClassFinding } from "./class-clash";
import { finishRow } from "./class-check";

const base = { startsAt: "2026-12-07T11:00:00.000Z", endsAt: "2026-12-07T12:00:00.000Z" };
const report = (clashes: Clash[]): ClashReport => ({ clashes, blocked: false, needsOverride: false, canOverride: true, travelBufferMinutes: 30 });
const student = (date: string, studentId: string): Clash => ({
  ...base,
  key: "0",
  date,
  kind: "student",
  severity: "override",
  studentId,
  studentCode: "HV1",
  fullName: "Học Viên Một",
  with: { classSessionId: "x", classId: "y", className: "Lớp khác", classCode: "K", startsAt: base.startsAt, endsAt: base.endsAt },
});

describe("findingFromReports", () => {
  it("keeps the first date of each kind and merges the drafts of one class", () => {
    const f = findingFromReports("a", [], [
      report([student("2026-12-21", "s1"), { ...base, key: "1", date: "2026-12-14", kind: "closed_day", severity: "warning", holidayName: "Nghỉ", scope: "center" }]),
      report([student("2026-12-14", "s1"), student("2026-12-28", "s2")]),
    ]);
    expect(f).toMatchObject({ code: "a", room: null, teacher: null, closedDay: "2026-12-14", students: [{ studentId: "s1", date: "2026-12-14" }, { studentId: "s2", date: "2026-12-28" }] });
  });
});

const plan = (code: string, over: Partial<ClassPlan> = {}): ClassPlan => ({
  code,
  name: code,
  courseId: "c1",
  teacherId: "t1",
  roomId: "r1",
  startDate: "2026-12-07",
  slots: [{ weekday: 1, startTime: "18:00", endTime: "19:00" }],
  maxStudents: 10,
  minStudents: null,
  priorSessionCount: 0,
  scheduleLater: false,
  rowNumbers: [],
  ...over,
});
const classRow = (rowNumber: number, code: string, over: Partial<ClassPlan> = {}): CheckedRow => finishRow(rowNumber, { classPlan: plan(code, { rowNumbers: [rowNumber], ...over }) }, []);
const studentRow = (rowNumber: number, code: string, studentId: string): CheckedRow =>
  finishRow(rowNumber, { roster: { studentId, studentCode: studentId.toUpperCase(), studentFullName: "Học Viên", enrolmentId: `e-${studentId}`, classCode: code, classId: null } }, []);
const at = (h: number, len = 1) => ({ startsAt: new Date(Date.UTC(2026, 11, 7, h)), endsAt: new Date(Date.UTC(2026, 11, 7, h + len)) });
const finding = (over: Partial<ClassFinding>): ClassFinding => ({ code: "a", sessions: [], room: null, teacher: null, unavailable: null, closedDay: null, students: [], tooMany: false, empty: false, ...over });

describe("applyClassFindings", () => {
  it("turns findings into problems and works the actions out again", () => {
    const rows = [classRow(2, "A"), studentRow(3, "A", "s1")];
    const out = applyClassFindings(rows, [finding({ room: "2026-12-07", teacher: "2026-12-07", students: [{ studentId: "s1", date: "2026-12-14" }] })]);
    expect(out[0]).toMatchObject({ result: "error", action: null, actions: ["skip"] });
    expect(out[0].problems.map((p) => p.code).sort()).toEqual(["roomClash", "teacherClash"]);
    expect(out[1]).toMatchObject({ result: "warning", action: null, actions: ["create", "skip"] });
    expect(out[1].problems[0]).toMatchObject({ code: "studentClash", studentCode: "S1", value: "2026-12-14" });
  });

  it("flags the later class when two classes of the file overlap, and not one that does not", () => {
    const rows = [classRow(2, "A"), classRow(3, "B", { teacherId: "t2" }), classRow(4, "C", { roomId: "r2" }), classRow(5, "D", { teacherId: "t3", roomId: "r3" }), studentRow(6, "A", "s1"), studentRow(7, "D", "s1")];
    const out = applyClassFindings(rows, [
      finding({ code: "a", sessions: [at(10)] }),
      finding({ code: "b", sessions: [at(10)] }), // same room as A (r1), another teacher
      finding({ code: "c", sessions: [at(10, 2)] }), // same teacher as A (t1), another room
      finding({ code: "d", sessions: [at(10)] }), // nothing in common except the student s1
    ]);
    const codes = (i: number) => out[i].problems.map((p) => p.code);
    expect(codes(0)).toEqual([]);
    expect(out[1].problems).toContainEqual(expect.objectContaining({ code: "roomClash", otherRow: 2 }));
    expect(codes(1)).not.toContain("teacherClash");
    expect(out[2].problems).toContainEqual(expect.objectContaining({ code: "teacherClash", otherRow: 2 }));
    expect(codes(2)).not.toContain("roomClash");
    expect(codes(3)).toEqual([]);
    expect(out[5].problems).toContainEqual(expect.objectContaining({ code: "studentClash", otherRow: 2 }));
  });

  it("ignores classes scheduled later and classes with no lesson left", () => {
    const rows = [classRow(2, "A"), classRow(3, "B", { scheduleLater: true })];
    const out = applyClassFindings(rows, [finding({ code: "a", sessions: [at(10)] }), finding({ code: "b", sessions: [at(10)] })]);
    expect(out.flatMap((r) => r.problems)).toEqual([]);
    const empty = applyClassFindings([classRow(2, "A")], [finding({ code: "a", empty: true })]);
    expect(empty[0]).toMatchObject({ result: "error" });
    expect(empty[0].problems[0]).toMatchObject({ code: "classFinished" });
  });
});
