import { describe, expect, it } from "vitest";
import { checkClassRows, defaultPriorSessions, summarizeClasses, type ClassCheckContext } from "./class-check";
import type { ColumnMapping } from "./mapping";
import type { SheetRow } from "./parse";

// Invented sample data (fake 0100 phones). 2026-12-07 is a Monday.
const HEADERS = ["classCode", "className", "courseName", "teacherFullName", "roomName", "startDate", "scheduleText", "maxStudents", "sessionsHeld", "studentCode", "studentFullName", "parentPhone"] as const;
const MAPPING = [...HEADERS] as ColumnMapping;
const sheet = (...lines: string[][]): SheetRow[] => lines.map((cells, i) => ({ rowNumber: i + 2, cells }));
const row = (o: Partial<Record<(typeof HEADERS)[number], string>>) => HEADERS.map((h) => o[h] ?? "");

const ctx = (over: Partial<ClassCheckContext> = {}): ClassCheckContext => ({
  today: "2026-12-07",
  courses: [
    { id: "c1", name: "Tiếng Anh Mầm Non 1", billingUnit: "sessions", sessionCount: 24, offeredHere: true, feeVnd: null },
    { id: "c2", name: "Khóa Chi Nhánh Khác", billingUnit: "sessions", sessionCount: 10, offeredHere: false, feeVnd: null },
  ],
  rooms: new Map([["phòng a1", { id: "r1", capacity: 12 }]]),
  directory: new Map([
    ["t1", { teacherId: "t1", fullName: "Giáo Viên Một", branchNames: ["Chi nhánh 1"], isActive: true, atBranch: true }],
    ["t2", { teacherId: "t2", fullName: "Giáo Viên Một", branchNames: ["Chi nhánh 1"], isActive: true, atBranch: true }],
    ["t3", { teacherId: "t3", fullName: "Giáo Viên Ba", branchNames: ["Chi nhánh 2"], isActive: true, atBranch: false }],
    ["t4", { teacherId: "t4", fullName: "Giáo Viên Bốn", branchNames: ["Chi nhánh 1"], isActive: true, atBranch: true }],
  ]),
  matches: [],
  classes: new Map([["cũ-01", { id: "k1", courseId: "c1", studentIds: new Set(["s2"]), waitingStudentIds: new Set(["s3"]) }]]),
  students: [
    { id: "s1", studentCode: "HV1", fullName: "Học Viên Một", status: "enrolled", guardianPhones: ["0100000001"] },
    { id: "s2", studentCode: "HV2", fullName: "Học Viên Hai", status: "enrolled", guardianPhones: ["0100000002"] },
    { id: "s3", studentCode: "HV3", fullName: "Học Viên Ba", status: "enrolled", guardianPhones: [] },
    { id: "s4", studentCode: "HV4", fullName: "Học Viên Bốn", status: "enrolled", guardianPhones: [] },
    { id: "s5", studentCode: "HV5", fullName: "Học Viên Năm", status: "enrolled", guardianPhones: [] },
  ],
  activeEnrolments: new Map([
    ["s1", [{ enrolmentId: "e1", courseId: "c1" }]],
    ["s2", [{ enrolmentId: "e2", courseId: "c1" }]],
    ["s3", [{ enrolmentId: "e3", courseId: "c1" }]],
    ["s4", [{ enrolmentId: "e4a", courseId: "c1" }, { enrolmentId: "e4b", courseId: "c1" }]],
  ]),
  closures: [],
  corrections: new Map(),
  ...over,
});
const base = { classCode: "MN-01", className: "Mầm non 1 - tối", courseName: "tieng anh mam non 1", teacherFullName: "Giáo viên Bốn", roomName: "Phòng A1", startDate: "07/12/2026", scheduleText: "T2-T4 18:00-19:30" };
const codes = (r: { problems: { code: string }[] }) => r.problems.map((p) => p.code);

describe("checkClassRows", () => {
  it("plans a new class from one row", () => {
    const [r] = checkClassRows(sheet(row(base)), MAPPING, ctx());
    expect(r).toMatchObject({ result: "ready", action: "create" });
    expect(r.data.classPlan).toMatchObject({
      code: "MN-01",
      name: "Mầm non 1 - tối",
      courseId: "c1",
      teacherId: "t4",
      roomId: "r1",
      startDate: "2026-12-07",
      slots: [
        { weekday: 1, startTime: "18:00", endTime: "19:30" },
        { weekday: 3, startTime: "18:00", endTime: "19:30" },
      ],
      maxStudents: 12, // the room's capacity when the file has none
      priorSessionCount: 0,
      scheduleLater: false,
    });
  });

  it("flags a schedule text it cannot read, shows the text, and takes staff's slots instead", () => {
    const rows = sheet(row({ ...base, scheduleText: "T2 đến T6 18:00-19:30" }));
    const [bad] = checkClassRows(rows, MAPPING, ctx());
    expect(bad).toMatchObject({ result: "error", action: null, actions: ["skip"] });
    expect(bad.problems).toContainEqual({ field: "scheduleText", code: "scheduleUnreadable", level: "error", reason: "dayRange", value: "T2 đến T6 18:00-19:30" });
    expect(bad.data.classPlan).toBeUndefined();
    const fixed = checkClassRows(rows, MAPPING, ctx({ corrections: new Map([[2, { slots: [{ weekday: 2, startTime: "17:00", endTime: "18:30" }] }]]) }));
    expect(fixed[0].result).toBe("ready");
    expect(fixed[0].data.classPlan?.slots).toEqual([{ weekday: 2, startTime: "17:00", endTime: "18:30" }]);
  });

  it("groups rows by class code and merged student rows, and refuses two values in one group", () => {
    const rows = sheet(
      row({ ...base, studentCode: "HV1" }),
      row({ classCode: "MN-01", studentCode: "HV5" }),
      row({ studentFullName: "Học Viên Một", parentPhone: "0100000001" }), // merged cell: the class above
    );
    const r = checkClassRows(rows, MAPPING, ctx());
    expect(r[0].data.classPlan?.rowNumbers).toEqual([2, 3, 4]);
    expect(r[0].data.roster).toMatchObject({ studentId: "s1", enrolmentId: "e1", classCode: "MN-01", classId: null });
    expect(codes(r[1])).toContain("noActiveEnrolment"); // HV5 has no enrolment
    expect(r[2].data.roster).toBeUndefined();
    expect(r[2]).toMatchObject({ result: "warning", action: "skip" });
    expect(codes(r[2])).toContain("likelyDuplicateRow"); // same student twice in the class
    // Two different values in one group: an error on the row, and the class is not created.
    const differ = checkClassRows(sheet(row(base), row({ classCode: "MN-01", roomName: "Phòng Z9" }), row({ classCode: "MN-01", studentCode: "HV1" })), MAPPING, ctx());
    expect(differ[1].problems).toContainEqual({ field: "roomName", code: "classFieldsDiffer", level: "error", otherRow: 2 });
    expect(differ[0].data.classPlan).toBeUndefined();
    expect(codes(differ[2])).toContain("classNotCreated");
  });

  it("flags unknown course, course not offered, bad date, missing required fields", () => {
    const rows = sheet(
      row({ ...base, classCode: "A", courseName: "Khóa Lạ" }),
      row({ ...base, classCode: "B", courseName: "Khóa Chi Nhánh Khác" }),
      row({ ...base, classCode: "C", startDate: "không rõ" }),
      row({ classCode: "D", courseName: base.courseName }),
      row({ studentCode: "HV1" }), // no class above... but D is above: a roster row of the failed class D
    );
    const r = checkClassRows(rows, MAPPING, ctx());
    expect(r[0].problems).toContainEqual({ field: "courseName", code: "courseUnknown", level: "error", value: "Khóa Lạ" });
    expect(codes(r[1])).toContain("courseNotOffered");
    expect(codes(r[2])).toContain("invalidDate");
    expect(codes(r[3])).toEqual(expect.arrayContaining(["required"]));
    expect(codes(r[4])).toContain("classNotCreated");
    expect(r.every((x) => x.result === "error")).toBe(true);
  });

  it("a row with no code and no student is an error", () => {
    const [r] = checkClassRows(sheet(row({ courseName: "x" })), MAPPING, ctx());
    expect(r.problems).toContainEqual({ field: "classCode", code: "required", level: "error" });
  });

  it("teacher: unknown, other branch, two of one name: staff choose; schedule later softens unknown teacher and room", () => {
    const rows = sheet(
      row({ ...base, classCode: "A", teacherFullName: "Ai Đó" }),
      row({ ...base, classCode: "B", teacherFullName: "Giáo Viên Ba" }), // teaches at another branch only
      row({ ...base, classCode: "C", teacherFullName: "Giáo Viên Một" }), // two teachers of that name
    );
    const r = checkClassRows(rows, MAPPING, ctx());
    expect(codes(r[0])).toContain("teacherUnknown");
    expect(codes(r[1])).toContain("teacherUnknown");
    expect(codes(r[2])).toContain("teacherAmbiguous");
    expect(r[2].data.teacherCandidates?.map((c) => c.teacherId)).toEqual(["t1", "t2"]);
    const chosen = checkClassRows(rows, MAPPING, ctx({ corrections: new Map([[4, { teacherId: "t2" }]]) }));
    expect(chosen[2].data.classPlan?.teacherId).toBe("t2");
    const later = checkClassRows(
      sheet(row({ ...base, teacherFullName: "Ai Đó", roomName: "Phòng Lạ", maxStudents: "10" })),
      MAPPING,
      ctx({ corrections: new Map([[2, { scheduleLater: true }]]) }),
    );
    expect(later[0]).toMatchObject({ result: "warning", action: "create" });
    expect(later[0].data.classPlan).toMatchObject({ teacherId: null, roomId: null, scheduleLater: true, maxStudents: 10 });
  });

  it("needs a size from the file or the room", () => {
    const [r] = checkClassRows(sheet(row({ ...base, roomName: "", teacherFullName: "" })), MAPPING, ctx({ corrections: new Map([[2, { scheduleLater: true }]]) }));
    expect(r.problems).toContainEqual({ field: "maxStudents", code: "required", level: "error" });
    const [ok] = checkClassRows(sheet(row({ ...base, maxStudents: "15" })), MAPPING, ctx());
    expect(ok.data.classPlan?.maxStudents).toBe(15);
    const [bad] = checkClassRows(sheet(row({ ...base, maxStudents: "abc" })), MAPPING, ctx());
    expect(codes(bad)).toContain("invalidNumber");
  });

  it("a running class: lessons held from the file, else counted from the pattern; none left is an error", () => {
    // Start 2026-11-09 (Monday), today Monday 2026-12-07; Monday and Wednesday: 4 weeks x 2 = 8 held.
    const running = { ...base, startDate: "09/11/2026" };
    const [counted] = checkClassRows(sheet(row(running)), MAPPING, ctx());
    expect(counted.data.classPlan?.priorSessionCount).toBe(8);
    const [given] = checkClassRows(sheet(row({ ...running, sessionsHeld: "5" })), MAPPING, ctx());
    expect(given.data.classPlan?.priorSessionCount).toBe(5);
    const [done] = checkClassRows(sheet(row({ ...running, sessionsHeld: "24" })), MAPPING, ctx());
    expect(done.problems).toContainEqual({ field: "sessionsHeld", code: "classFinished", level: "error" });
    expect(defaultPriorSessions("2026-11-09", [{ weekday: 1, startTime: "18:00", endTime: "19:30" }], "2026-12-07", [{ branchId: null, startDate: "2026-11-16", endDate: "2026-11-16" }])).toBe(3);
  });

  it("an existing class is never changed: its rows only add students; waiting list and members are handled", () => {
    const rows = sheet(
      row({ classCode: "CŨ-01", courseName: "Khóa Lạ", studentCode: "HV1" }), // class fields ignored
      row({ classCode: "CŨ-01", studentCode: "HV2" }), // already in the class
      row({ classCode: "CŨ-01", studentCode: "HV3" }), // on the waiting list
    );
    const r = checkClassRows(rows, MAPPING, ctx());
    expect(r[0]).toMatchObject({ result: "ready", action: "create" });
    expect(codes(r[0])).toContain("classExists");
    expect(r[0].data.classPlan).toBeUndefined();
    expect(r[0].data.roster).toMatchObject({ studentId: "s1", classId: "k1" });
    expect(r[1]).toMatchObject({ result: "ready", action: "skip" });
    expect(codes(r[2])).toContain("onWaitingList");
  });

  it("student problems: unknown, two enrolments, no key", () => {
    const rows = sheet(
      row({ ...base, studentCode: "HV9" }),
      row({ classCode: "MN-01", studentCode: "HV4" }),
      row({ classCode: "MN-01", studentFullName: "Ai Đó" }),
    );
    const r = checkClassRows(rows, MAPPING, ctx());
    expect(codes(r[0])).toContain("studentUnknown");
    expect(codes(r[1])).toContain("enrolmentAmbiguous");
    expect(codes(r[2])).toContain("studentUnknown");
  });

  it("summarises what the save would do", () => {
    const rows = checkClassRows(sheet(row({ ...base, studentCode: "HV1" }), row({ classCode: "CŨ-01", studentCode: "HV1" })), MAPPING, ctx());
    expect(summarizeClasses(rows).classes).toEqual({ toCreate: 1, existing: 1, placements: 2, scheduleLater: 0, lessons: 0, clashRows: 0, overMaxRows: 0 });
  });

  it("counts the chosen rows that need a clash or a capacity reason", () => {
    const problem = (code: "teacherClash" | "studentClash" | "overClassMax") => [{ code, level: "info" as const }];
    const row = (action: "create" | "skip" | null, problems: ReturnType<typeof problem>) => ({ result: "ready" as const, action, problems, data: {} });
    const s = summarizeClasses([
      row("create", problem("teacherClash")),
      row("create", problem("studentClash")),
      row("create", problem("overClassMax")),
      row("skip", problem("teacherClash")),
      row(null, problem("overClassMax")),
    ]);
    expect(s.classes).toMatchObject({ clashRows: 2, overMaxRows: 1 });
    expect(s.blocking).toBe(1);
  });
});
