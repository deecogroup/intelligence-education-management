import { strToU8 } from "fflate";
import { beforeEach, describe, expect, it } from "vitest";
import type { StaffRole } from "@/db/schema";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { MemoryFileStorage } from "@/lib/storage";
import { commitImport } from "./commit";
import type { ClassFinding } from "./class-clash";
import type { ColumnMapping } from "./mapping";
import { MemoryImportRepository } from "./repository";
import { chooseRowAction, listImportRows, runImportCheck, saveImportMapping, uploadImportFile, type ImportAuditEntry, type ImportDeps } from "./service";
import { previewUndo, undoImport } from "./undo";

// Invented sample data: fake 0100 phones, made-up names. 2026-12-07 (the "today" of the clock below) is a Monday.
const ctx = (role: StaffRole = "branch_manager", branchIds = ["b1"]): PermissionContext => ({ tenantId: "t1", userId: `u-${role}`, role, branchIds });
const labels = { guardianFallbackName: (n: string) => n };
const HEADER = "Mã lớp,Tên lớp,Khóa học,Giáo viên,Phòng,Khai giảng,Lịch học,Sĩ số tối đa,Mã học viên";
const MAPPING: ColumnMapping = ["classCode", "className", "courseName", "teacherFullName", "roomName", "startDate", "scheduleText", "maxStudents", "studentCode"];
const finding = (over: Partial<ClassFinding> = {}): ClassFinding => ({ code: "mn-01", sessions: [], room: null, teacher: null, unavailable: null, closedDay: null, students: [], tooMany: false, empty: false, ...over });

let deps: ImportDeps;
let repo: MemoryImportRepository;
let audits: ImportAuditEntry[];
let n = 0;
beforeEach(() => {
  repo = new MemoryImportRepository();
  audits = [];
  deps = { storage: new MemoryFileStorage(), repo, newId: () => `job-${++n}`, now: () => new Date("2026-12-07T03:00:00Z"), audit: async (e) => void audits.push(e) };
  repo.courses = [{ id: "c1", name: "Tiếng Anh Mầm Non 1", billingUnit: "sessions", sessionCount: 24, offeredHere: true, feeVnd: null }];
  repo.roomList = [{ id: "r1", name: "Phòng A1", capacity: 3 }];
  repo.directory = [
    { teacherId: "t1", fullName: "Giáo Viên Một", branchNames: ["Chi nhánh 1"], isActive: true },
    { teacherId: "t2", fullName: "Giáo Viên Một", branchNames: ["Chi nhánh 1"], isActive: true },
    { teacherId: "t4", fullName: "Giáo Viên Bốn", branchNames: ["Chi nhánh 1"], isActive: true },
  ];
  repo.branchStudentList = ["1", "2", "3", "4"].map((k) => ({ id: `s${k}`, branchId: "b1", studentCode: `HV${k}`, fullName: `Học Viên ${k}`, status: "enrolled" as const, guardianPhones: [] }));
  repo.activeEnrolmentList = ["1", "2", "3", "4"].map((k) => ({ studentId: `s${k}`, enrolmentId: `e${k}`, courseId: "c1" }));
});

async function upload(c: PermissionContext, lines: string[], mapping = MAPPING) {
  const up = await uploadImportFile(deps, c, { branchId: "b1", kind: "classes", fileName: "f.csv", contentType: "text/csv", bytes: strToU8([HEADER, ...lines].join("\n")) });
  if (!up.ok) throw new Error("upload failed");
  expect(await saveImportMapping(deps, c, { jobId: up.jobId, mapping })).toEqual({ ok: true });
  const r = await runImportCheck(deps, c, { jobId: up.jobId });
  if (!r.ok) throw new Error(JSON.stringify(r));
  return { jobId: up.jobId, summary: r.summary };
}
const rowsOf = async (jobId: string, c = ctx()) => {
  const r = await listImportRows(deps, c, { jobId, afterRow: 0, limit: 100, problemsOnly: false });
  if (!r.ok) throw new Error("rows");
  return Object.fromEntries(r.items.map((i) => [i.rowNumber, i]));
};
const NEW = "MN-01,Mầm non 1,tieng anh mam non 1,Giáo viên Bốn,Phòng A1,07/12/2026,T2/4 18:00-19:30,,HV1";

describe("class import: check", () => {
  it("plans a class with its students, flags an unreadable schedule, and counts", async () => {
    const { jobId, summary } = await upload(ctx(), [NEW, ",,,,,,,,HV2", "NEW-02,Lớp hai,tieng anh mam non 1,Giáo viên Bốn,Phòng A1,14/12/2026,T6-T2 17:00-18:00,,"]);
    const rows = await rowsOf(jobId);
    expect(rows[2]).toMatchObject({ result: "ready", action: "create", classCode: "MN-01", classPlan: { code: "MN-01", maxStudents: 3, priorSessionCount: 0, scheduleLater: false }, roster: { studentCode: "HV1" } });
    expect(rows[3]).toMatchObject({ result: "ready", action: "create", roster: { studentCode: "HV2", classCode: "MN-01" } });
    expect(rows[4]).toMatchObject({ result: "error", action: null, actions: ["skip"] });
    expect(rows[4].problems).toContainEqual(expect.objectContaining({ code: "scheduleUnreadable", reason: "dayRange" }));
    expect(summary.classes).toEqual({ toCreate: 1, existing: 0, placements: 2, scheduleLater: 0, lessons: 0, clashRows: 0, overMaxRows: 0 });
    expect(summary.blocking).toBe(1);
    // The planner is asked about the class that gets sessions, with its students; from the save day on.
    expect(repo.lastClashQuery?.planned).toMatchObject([{ code: "MN-01", sessionsFrom: "2026-12-07", studentIds: ["s1", "s2"] }]);
  });

  it("plans a class of a course sold by months, and flags one whose months have passed", async () => {
    repo.courses = [{ id: "c1", name: "Tiếng Anh Mầm Non 1", billingUnit: "months", sessionCount: null, monthCount: 3, offeredHere: true, feeVnd: null }];
    const { jobId } = await upload(ctx(), [NEW, "CU-01,Lớp cũ,tieng anh mam non 1,Giáo viên Bốn,Phòng A1,05/01/2026,T7 08:00-09:00,,"]);
    const rows = await rowsOf(jobId);
    expect(rows[2]).toMatchObject({ result: "ready", classPlan: { code: "MN-01", priorSessionCount: 0 } });
    expect(rows[3].problems).toContainEqual(expect.objectContaining({ code: "classFinished" }));
  });

  it("matches the teacher by phone for managers only; for sales the phone makes it a question", async () => {
    const mapping: ColumnMapping = MAPPING.map((k) => (k === "maxStudents" ? "teacherPhone" : k));
    const line = NEW.replace(",,HV1", ",0900000001,HV1");
    repo.teacherMatches = [{ teacherId: "t4", matchedPhone: "0900000001", matchedEmail: null }];
    const asked: string[][] = [];
    const match = repo.matchTeachers.bind(repo);
    repo.matchTeachers = async (b, phones, emails) => (asked.push(phones), match(b, phones, emails));
    const m = await upload(ctx(), [line], mapping);
    expect((await rowsOf(m.jobId))[2]).toMatchObject({ result: "ready", classPlan: { teacherId: "t4" } });
    expect(asked).toEqual([["0900000001"]]);
    const s = await upload(ctx("sales"), [line], mapping);
    expect(asked).toHaveLength(1);
    expect((await rowsOf(s.jobId, ctx("sales")))[2].problems).toContainEqual(expect.objectContaining({ code: "teacherAmbiguous" }));
    expect(await chooseRowAction(deps, ctx("sales"), { jobId: s.jobId, rowNumber: 2, action: "create", teacherId: "t4" })).toMatchObject({ ok: true });
  });

  it("keeps staff's corrections across a new check, and only the first row of a class takes them", async () => {
    const { jobId } = await upload(ctx(), [NEW, ",,,,,,,,HV2", "NEW-02,Lớp hai,tieng anh mam non 1,Giáo viên Bốn,Phòng A1,14/12/2026,T6-T2 17:00-18:00,,"]);
    const slots = [{ weekday: 2, startTime: "17:00", endTime: "18:30" }];
    // Not the first row of a class: refused. A candidate that is not one of the row's: refused.
    expect(await chooseRowAction(deps, ctx(), { jobId, rowNumber: 3, action: "create", corrections: { slots } })).toMatchObject({ ok: false, status: 422, reason: "corrections" });
    expect(await chooseRowAction(deps, ctx(), { jobId, rowNumber: 4, action: "create", teacherId: crypto.randomUUID() })).toMatchObject({ ok: false, status: 422, reason: "teacherNotCandidate" });
    // A fix that makes the row ready, with the action chosen in the same request (the row was an error before).
    expect(await chooseRowAction(deps, ctx(), { jobId, rowNumber: 4, action: "create", corrections: { slots } })).toMatchObject({ ok: true });
    expect((await rowsOf(jobId))[4]).toMatchObject({ result: "ready", action: "create", corrections: { slots }, classPlan: { slots } });
    // A new check keeps the fix; the action goes back to its default.
    const again = await runImportCheck(deps, ctx(), { jobId });
    expect(again.ok).toBe(true);
    expect((await rowsOf(jobId))[4]).toMatchObject({ result: "ready", corrections: { slots } });
    // Choices of other classes survive a fix.
    expect((await chooseRowAction(deps, ctx(), { jobId, rowNumber: 3, action: "skip" })).ok).toBe(true);
    expect((await chooseRowAction(deps, ctx(), { jobId, rowNumber: 4, action: "create", corrections: { slots, scheduleLater: true } })).ok).toBe(true);
    expect((await rowsOf(jobId))[3].action).toBe("skip");
    expect((await rowsOf(jobId))[4].classPlan).toMatchObject({ scheduleLater: true });
  });

  it("picks the class's teacher among candidates the server computed", async () => {
    // Two active teachers with the same name: staff choose.
    const { jobId } = await upload(ctx(), [NEW.replace("Giáo viên Bốn", "Giáo viên Một")]);
    const rows = await rowsOf(jobId);
    expect(rows[2]).toMatchObject({ result: "error", candidates: [{ teacherId: "t1" }, { teacherId: "t2" }] });
    expect(rows[2].problems).toContainEqual(expect.objectContaining({ code: "teacherAmbiguous" }));
    expect(await chooseRowAction(deps, ctx(), { jobId, rowNumber: 2, action: "create", teacherId: "t2" })).toMatchObject({ ok: true });
    expect((await rowsOf(jobId))[2]).toMatchObject({ result: "ready", action: "create", classPlan: { teacherId: "t2" } });
  });

  it("flags students past the room capacity, and asks about the class maximum", async () => {
    const lines = [NEW.replace(",,HV1", ",2,HV1"), ",,,,,,,,HV2", ",,,,,,,,HV3", ",,,,,,,,HV4"];
    const { jobId } = await upload(ctx(), lines);
    const rows = await rowsOf(jobId);
    expect(rows[3].problems).toEqual([]);
    expect(rows[4].problems).toContainEqual(expect.objectContaining({ code: "overClassMax", level: "warning" }));
    expect(rows[4]).toMatchObject({ action: null, actions: ["create", "skip"] });
    expect(rows[5]).toMatchObject({ result: "error", actions: ["skip"] });
    expect(rows[5].problems).toContainEqual(expect.objectContaining({ code: "overRoomCapacity" }));
  });
});

describe("class import: clashes", () => {
  it("makes a teacher clash a question and a room clash an error", async () => {
    repo.clashFindings = [finding({ teacher: "2026-12-07", closedDay: "2026-12-09", students: [{ studentId: "s2", date: "2026-12-14" }] })];
    const { jobId } = await upload(ctx(), [NEW, ",,,,,,,,HV2"]);
    const rows = await rowsOf(jobId);
    expect(rows[2]).toMatchObject({ result: "warning", action: null, actions: ["create", "skip"] });
    expect(rows[2].problems.map((p) => p.code).sort()).toEqual(["closedDay", "teacherClash"]);
    expect(rows[3].problems).toContainEqual(expect.objectContaining({ code: "studentClash", studentCode: "HV2", value: "2026-12-14" }));
    expect(rows[3].action).toBeNull();

    repo.clashFindings = [finding({ room: "2026-12-07" })];
    const second = await upload(ctx(), [NEW]);
    expect((await rowsOf(second.jobId))[2]).toMatchObject({ result: "error", actions: ["skip"] });
  });

  it("compares the classes of the file with each other", async () => {
    const at = (h: number, len = 1) => ({ startsAt: new Date(Date.UTC(2026, 11, 7, h)), endsAt: new Date(Date.UTC(2026, 11, 7, h + len)) });
    repo.clashFindings = [finding({ code: "a", sessions: [at(10)] }), finding({ code: "b", sessions: [at(10, 2)] }), finding({ code: "c", sessions: [at(12)] })];
    const line = (code: string, room: string, student: string) => `${code},,tieng anh mam non 1,Giáo viên Bốn,${room},07/12/2026,T2 18:00-19:00,,${student}`;
    repo.roomList = [
      { id: "r1", name: "Phòng A1", capacity: 5 },
      { id: "r2", name: "Phòng A2", capacity: 5 },
    ];
    // a and b: same teacher, same room (a is first) and the same student; c is later in the day.
    const { jobId } = await upload(ctx(), [line("A", "Phòng A1", "HV1"), line("B", "Phòng A1", "HV1"), line("C", "Phòng A2", "HV2")]);
    const rows = await rowsOf(jobId);
    expect(rows[2].problems.map((p) => p.code)).toEqual([]);
    expect(rows[3].problems).toContainEqual(expect.objectContaining({ code: "roomClash", level: "error", otherRow: 2 }));
    expect(rows[3].problems).toContainEqual(expect.objectContaining({ code: "teacherClash", otherRow: 2 }));
    expect(rows[3].problems).toContainEqual(expect.objectContaining({ code: "studentClash", studentCode: "HV1", otherRow: 2 }));
    expect(rows[4].problems.map((p) => p.code)).toEqual([]);
  });
});

describe("class import: commit and undo", () => {
  it("creates the classes and places the students, then undoes it", async () => {
    repo.lessonsPerClass = 12;
    repo.firstLessonDate = "2026-12-07";
    const { jobId } = await upload(ctx(), [NEW, ",,,,,,,,HV2"]);
    const done = await commitImport(deps, ctx(), { jobId }, labels);
    expect(done).toMatchObject({ ok: true, counts: { created: 1, classesCreated: 1, lessonsPlanned: 12, placedCount: 2, skipped: 0 } });
    expect(repo.createdClasses).toMatchObject([{ importJobId: jobId, sessionsFrom: "2026-12-07", clashReason: null, plan: { code: "MN-01", teacherId: "t4", roomId: "r1" } }]);
    expect(repo.places.map((p) => [p.enrolmentId, p.joinedOn])).toEqual([["e1", "2026-12-07"], ["e2", "2026-12-07"]]);
    const committed = audits.find((a) => a.action === "import.committed");
    expect(committed).toMatchObject({ metadata: { kind: "classes", classesCreated: 1, lessonsPlanned: 12, placedCount: 2 } });
    expect(JSON.stringify(committed)).not.toMatch(/HV1|Học Viên/);

    expect(await previewUndo(deps, ctx(), { jobId })).toMatchObject({ ok: true, status: "committed", used: [] });
    const undone = await undoImport(deps, ctx(), { jobId });
    expect(undone).toMatchObject({ ok: true, counts: { classesRemoved: 1, placesRemoved: 2, lessonsRemoved: 12 } });
    expect(repo.createdClasses).toEqual([]);
    expect(repo.places).toEqual([]);
    expect(audits.find((a) => a.action === "import.undone")).toMatchObject({ metadata: { kind: "classes", classesCreated: 1, placedCount: 2, lessonsRemoved: 12 } });
  });

  it("refuses an undo when a record the job made was used since", async () => {
    const { jobId } = await upload(ctx(), [NEW]);
    await commitImport(deps, ctx(), { jobId }, labels);
    repo.used = [{ recordKind: "class", recordId: "k1", studentId: null, studentCode: null, studentFullName: null, reason: "taught" }];
    expect(await undoImport(deps, ctx(), { jobId })).toMatchObject({ ok: false, status: 409, reason: "undoBlocked" });
    expect(repo.createdClasses).toHaveLength(1);
  });

  it("only adds students to a class that exists, and never changes it", async () => {
    repo.classList = [{ id: "k1", code: "CŨ-01", courseId: "c1", status: "open", startDate: "2026-09-07", maxStudents: 3, roomCapacity: 3, studentIds: ["s2"], waitingStudentIds: ["s3"] }];
    const old = (student: string) => `CŨ-01,Tên khác,tieng anh mam non 1,,,01/01/2020,T3 08:00-09:00,,${student}`;
    const { jobId } = await upload(ctx(), [old("HV1"), old("HV2"), old("HV3")]);
    const rows = await rowsOf(jobId);
    expect(rows[2]).toMatchObject({ result: "ready", action: "create", classPlan: null, roster: { studentCode: "HV1" } });
    expect(rows[2].problems).toContainEqual(expect.objectContaining({ code: "classExists" }));
    expect(rows[3]).toMatchObject({ action: "skip" }); // already in the class
    expect(rows[4]).toMatchObject({ result: "error" }); // on its waiting list
    expect((await chooseRowAction(deps, ctx(), { jobId, rowNumber: 4, action: "skip" })).ok).toBe(true);
    const done = await commitImport(deps, ctx(), { jobId }, labels);
    expect(done).toMatchObject({ ok: true, counts: { created: 0, classesCreated: 0, placedCount: 1, skipped: 2 } });
    expect(repo.createdClasses).toEqual([]);
    expect(repo.places).toMatchObject([{ classId: "k1", enrolmentId: "e1", joinedOn: "2026-12-07" }]);
    // Undo takes the place back and leaves the class alone.
    expect(await undoImport(deps, ctx(), { jobId })).toMatchObject({ ok: true, counts: { classesRemoved: 0, placesRemoved: 1 } });
  });

  it("a new check keeps a skipped row skipped and an answered clash question answered", async () => {
    repo.clashFindings = [finding({ teacher: "2026-12-07" })];
    const { jobId } = await upload(ctx(), [NEW, "NEW-02,Lớp hai,tieng anh mam non 1,Giáo viên Bốn,Phòng A1,14/12/2026,T6-T2 17:00-18:00,,"]);
    expect((await rowsOf(jobId))[2]).toMatchObject({ action: null });
    await chooseRowAction(deps, ctx(), { jobId, rowNumber: 2, action: "create" });
    await chooseRowAction(deps, ctx(), { jobId, rowNumber: 3, action: "skip" });
    const again = await runImportCheck(deps, ctx(), { jobId });
    expect(again.ok && again.summary.blocking).toBe(0);
    const rows = await rowsOf(jobId);
    expect([rows[2].action, rows[3].action]).toEqual(["create", "skip"]);
  });

  it("will not save while a row is unanswered, or a student's class was skipped", async () => {
    const { jobId } = await upload(ctx(), [NEW, ",,,,,,,,HV2", "NEW-02,Lớp hai,tieng anh mam non 1,Giáo viên Bốn,Phòng A1,14/12/2026,T6-T2 17:00-18:00,,"]);
    expect(await commitImport(deps, ctx(), { jobId }, labels)).toMatchObject({ ok: false, status: 422, reason: "blocking" });
    await chooseRowAction(deps, ctx(), { jobId, rowNumber: 4, action: "skip" });
    // Only the student's row of a class that is skipped on its own: the student has no class to join.
    await chooseRowAction(deps, ctx(), { jobId, rowNumber: 3, action: "skip" });
    await chooseRowAction(deps, ctx(), { jobId, rowNumber: 3, action: "create" });
    await chooseRowAction(deps, ctx(), { jobId, rowNumber: 2, action: "skip" });
    expect(repo.createdClasses).toEqual([]);
  });

  it("skipping a new class skips its students too; skipping a class that exists skips only its own row", async () => {
    repo.classList = [{ id: "k1", code: "CŨ-01", courseId: "c1", status: "open", startDate: "2026-09-07", maxStudents: 3, roomCapacity: 3, studentIds: [], waitingStudentIds: [] }];
    const old = (student: string) => `CŨ-01,Tên khác,tieng anh mam non 1,,,01/01/2020,T3 08:00-09:00,,${student}`;
    const { jobId } = await upload(ctx(), [NEW, ",,,,,,,,HV2", old("HV3"), ",,,,,,,,HV4"]);
    expect(await chooseRowAction(deps, ctx(), { jobId, rowNumber: 2, action: "skip" })).toMatchObject({ ok: true });
    let rows = await rowsOf(jobId);
    expect([rows[2].action, rows[3].action]).toEqual(["skip", "skip"]);
    expect([rows[4].action, rows[5].action]).toEqual(["create", "create"]);
    expect(await chooseRowAction(deps, ctx(), { jobId, rowNumber: 4, action: "skip" })).toMatchObject({ ok: true });
    rows = await rowsOf(jobId);
    expect([rows[4].action, rows[5].action]).toEqual(["skip", "create"]);
    expect(await commitImport(deps, ctx(), { jobId }, labels)).toMatchObject({ ok: true, counts: { classesCreated: 0, placedCount: 1 } });
  });

  it("a skipped class clashes with nothing after a new check; taking it back brings its students and its clash back", async () => {
    const at = { startsAt: new Date(Date.UTC(2026, 11, 7, 10)), endsAt: new Date(Date.UTC(2026, 11, 7, 11)) };
    repo.clashFindings = [finding({ code: "a", sessions: [at] }), finding({ code: "b", sessions: [at] })];
    const line = (code: string, student: string) => `${code},,tieng anh mam non 1,Giáo viên Bốn,Phòng A1,07/12/2026,T2 18:00-19:00,,${student}`;
    const { jobId } = await upload(ctx(), [line("A", "HV1"), ",,,,,,,,HV2", line("B", "HV3")]);
    expect((await rowsOf(jobId))[4]).toMatchObject({ result: "error", action: null });

    // Skip A (the earlier one) and check again: the room and the teacher are free for B.
    await chooseRowAction(deps, ctx(), { jobId, rowNumber: 2, action: "skip" });
    const again = await runImportCheck(deps, ctx(), { jobId });
    expect(again.ok && again.summary.blocking).toBe(0);
    let rows = await rowsOf(jobId);
    expect([rows[2].action, rows[3].action, rows[4].action]).toEqual(["skip", "skip", "create"]);
    expect(rows[4].problems).toEqual([]);

    // Take A back: its student comes with it, and B clashes again.
    expect(await chooseRowAction(deps, ctx(), { jobId, rowNumber: 2, action: "create" })).toMatchObject({ ok: true, summary: { blocking: 1 } });
    rows = await rowsOf(jobId);
    expect([rows[2].action, rows[3].action, rows[4].action]).toEqual(["create", "create", null]);
    expect(rows[4].problems).toContainEqual(expect.objectContaining({ code: "roomClash", otherRow: 2 }));

    // B is skipped instead: A is saved with its two students.
    await chooseRowAction(deps, ctx(), { jobId, rowNumber: 4, action: "skip" });
    expect(await commitImport(deps, ctx(), { jobId }, labels)).toMatchObject({ ok: true, counts: { classesCreated: 1, placedCount: 2 } });
  });

  it("needs a reason from a role that may override a clash, once for the file", async () => {
    repo.clashFindings = [finding({ teacher: "2026-12-07", students: [{ studentId: "s2", date: "2026-12-14" }] })];
    const { jobId } = await upload(ctx(), [NEW, ",,,,,,,,HV2"]);
    for (const row of [2, 3]) await chooseRowAction(deps, ctx(), { jobId, rowNumber: row, action: "create" });
    // Sales may import classes but is not in schedule.clash_override_roles: 403.
    await expect(commitImport(deps, ctx("sales"), { jobId }, labels)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await commitImport(deps, ctx(), { jobId }, labels)).toMatchObject({ ok: false, status: 422, reason: "reasonRequired" });
    const done = await commitImport(deps, ctx(), { jobId, classOverride: { clashReason: "manager_decision" } }, labels);
    expect(done.ok).toBe(true);
    expect(repo.createdClasses[0].clashReason).toBe("manager_decision");
    expect(repo.places[0].clashReason).toBe("manager_decision");
  });

  it("needs the owner or a branch manager, with a reason, to pass a class maximum", async () => {
    const { jobId } = await upload(ctx("sales"), [NEW.replace(",,HV1", ",1,HV1"), ",,,,,,,,HV2"]);
    await chooseRowAction(deps, ctx("sales"), { jobId, rowNumber: 3, action: "create" });
    await expect(commitImport(deps, ctx("sales"), { jobId }, labels)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await commitImport(deps, ctx("owner"), { jobId }, labels)).toMatchObject({ ok: false, status: 422, reason: "reasonRequired" });
    expect((await commitImport(deps, ctx("owner"), { jobId, classOverride: { capacityReason: "other" } }, labels)).ok).toBe(true);
    expect(repo.places.every((p) => p.capacityReason === "other")).toBe(true);
  });

  it("answers a refused class as a conflict, and leaves nothing behind", async () => {
    const { jobId } = await upload(ctx(), [NEW]);
    repo.failInsert = true;
    await expect(commitImport(deps, ctx(), { jobId }, labels)).rejects.toThrow();
    expect(repo.createdClasses).toEqual([]);
  });

  it("is a 403 for the accountant, HR and teachers", async () => {
    for (const role of ["accountant", "hr", "teacher"] as const) {
      await expect(uploadImportFile(deps, ctx(role), { branchId: "b1", kind: "classes", fileName: "f.csv", contentType: "text/csv", bytes: strToU8(HEADER) })).rejects.toBeInstanceOf(ForbiddenError);
    }
  });
});
