// Check of class files (issue #177, ADR 0022 sections 2, 4, 5 and 7): reading and checking the rows of a
// job of kind "classes". Pure functions: the service adds what the database knows (courses, rooms, teachers,
// classes, students and their enrolments, closed days) and, later, the #100 clash checks.
//
// GUESS (no sample files yet): the layout. One row per class, or one row per class and student; rows of a class
// are grouped by class code, and a row with student columns and no class columns belongs to the class above.
// - Class fields come from the first row where they are filled; two different values in one group are an error.
// - A class (or a code) that already exists at the branch is never changed: its rows only add students.
// - Course, start date and schedule text are required once per new class. The schedule text is read by
//   parseScheduleText; unreadable is an error row showing the text; staff fix it with `corrections.slots`.
// - Max students defaults to the room's capacity when the file has none (GUESS, open question in the PR).
// - A running class (start date in the past): sessions start after the lessons already held (from the file,
//   else the pattern's days from the start date to yesterday, closed days left out).
// - A roster row finds the student at the job's branch (code, else name + parent phone) with exactly one active
//   enrolment in the class's course; the student joins from the first planned day.
import { parseScheduleText } from "@/features/classes/schedule-text";
import { addDays, isoWeekday, totalSessions, type Closure } from "@/features/classes/plan";
import { MAX_SLOTS } from "@/features/classes/pattern";
import { normalizeVnPhone } from "@/lib/phone";
import { cleanName, normalizeName, parseDate, type CheckedRow, type CheckSummary, type ClassPlan, type ImportSlot, type Problem, type ProblemCode, type ProblemLevel, type RowAction, type RowData, type TeacherCandidate } from "./check";
import type { ImportCorrections } from "./corrections";
import type { ActiveCourse, BranchStudent } from "./enrolment-check";
import type { ImportFieldKey } from "./fields";
import { isCustomTarget, type ColumnMapping } from "./mapping";
import type { SheetRow } from "./parse";
import { teacherCandidates, type TeacherContactMatch, type TeacherDirectoryEntry } from "./place-check";

export const MAX_CLASSES_PER_FILE = 200;
const MAX_CLASS_SIZE = 500;
/** class_prior_session_count_check (0175). */
const MAX_PRIOR_SESSIONS = 1000;
const CLASS_FIELDS = ["className", "courseName", "teacherFullName", "teacherPhone", "teacherEmail", "roomName", "startDate", "scheduleText", "maxStudents", "minStudents", "sessionsHeld"] as const;
const STUDENT_FIELDS = ["studentCode", "studentFullName", "parentPhone"] as const;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A class of the branch as the check knows it (the file's code names it). Sizes and status are optional for the unit tests. */
export type ExistingClass = {
  id: string;
  courseId: string;
  /** Only a planned or open class takes students (the roster service refuses the rest). */
  status?: string;
  startDate?: string;
  maxStudents?: number;
  roomCapacity?: number | null;
  studentIds: ReadonlySet<string>;
  waitingStudentIds: ReadonlySet<string>;
};

export type ClassCheckContext = {
  today: string;
  courses: readonly ActiveCourse[];
  /** Rooms of the job's branch by lower-case name. */
  rooms: ReadonlyMap<string, { id: string; capacity: number }>;
  /** Teachers of the whole center, and the hits of app_import_match_teachers; a class teacher must teach at the job's branch. */
  directory: ReadonlyMap<string, TeacherDirectoryEntry & { atBranch: boolean }>;
  matches: readonly TeacherContactMatch[];
  /** Classes of the branch by lower-case code. `studentIds`: in the class now; `waitingStudentIds`: on its waiting list. */
  classes: ReadonlyMap<string, ExistingClass>;
  students: readonly BranchStudent[];
  /** Active enrolments of the matched students: course id by student id (a list: more than one means ambiguous). */
  activeEnrolments: ReadonlyMap<string, readonly { enrolmentId: string; courseId: string }[]>;
  /** Closed days of the center and the branch, for the number of lessons already held. */
  closures: readonly Closure[];
  /** Staff's fixes by row number (they survive a re-check). */
  corrections: ReadonlyMap<number, ImportCorrections>;
};

/** Lessons a running class has held: the pattern's days from the start date to yesterday, closed days left out. */
export function defaultPriorSessions(startDate: string, slots: readonly ImportSlot[], today: string, closures: readonly Closure[]): number {
  const perDay = new Map<number, number>();
  for (const s of slots) perDay.set(s.weekday, (perDay.get(s.weekday) ?? 0) + 1);
  let n = 0;
  for (let day = startDate; day < today; day = addDays(day, 1)) {
    if (closures.some((c) => c.startDate <= day && day <= c.endDate)) continue;
    n += perDay.get(isoWeekday(day)) ?? 0;
  }
  return n;
}

const oneLine = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim();
const same = (a: string, b: string) => oneLine(a).toLowerCase() === oneLine(b).toLowerCase();

type Raw = Partial<Record<ImportFieldKey, string>>;
type Line = { row: SheetRow; raw: Raw; data: RowData; problems: Problem[]; group: string | null; startDate: string | null };

function readLine(row: SheetRow, mapping: ColumnMapping, today: string): Omit<Line, "group"> {
  const raw: Raw = {};
  mapping.forEach((field, i) => {
    const v = row.cells[i]?.trim();
    if (field && !isCustomTarget(field) && v) raw[field] = v;
  });
  const data: RowData = {};
  const problems: Problem[] = [];
  const problem = (field: ImportFieldKey, code: ProblemCode, level: ProblemLevel) => problems.push({ field, code, level });
  let startDate: string | null = null;
  if (raw.classCode) data.classCode = oneLine(raw.classCode);
  if (data.classCode && data.classCode.length > 30) problem("classCode", "tooLong", "error");
  if (raw.className) data.className = oneLine(raw.className);
  if (data.className && data.className.length > 120) problem("className", "tooLong", "error");
  if (raw.courseName) data.courseName = oneLine(raw.courseName);
  if (raw.teacherFullName) data.teacherFullName = cleanName(raw.teacherFullName);
  if (raw.teacherPhone) {
    const phone = normalizeVnPhone(raw.teacherPhone);
    if (phone) data.teacherPhone = phone;
    else problem("teacherPhone", "invalidPhone", "warning");
  }
  if (raw.teacherEmail) {
    const email = raw.teacherEmail.trim().toLowerCase();
    if (EMAIL.test(email)) data.teacherEmail = email;
    else problem("teacherEmail", "invalidEmail", "warning");
  }
  if (raw.roomName) data.roomName = oneLine(raw.roomName);
  if (raw.startDate) {
    const d = parseDate(raw.startDate, today);
    if (d) {
      startDate = d.date;
      data.startDate = d.date;
      if (d.monthFirst) problem("startDate", "dateMonthFirst", "warning");
    } else problem("startDate", "invalidDate", "error");
  }
  if (raw.scheduleText) data.scheduleText = raw.scheduleText.normalize("NFC").trim();
  for (const [field, min, max] of [["maxStudents", 1, MAX_CLASS_SIZE], ["minStudents", 1, MAX_CLASS_SIZE], ["sessionsHeld", 0, MAX_PRIOR_SESSIONS]] as const) {
    const v = raw[field]?.replace(/\.0+$/, "");
    if (v === undefined) continue;
    if (/^\d+$/.test(v) && Number(v) >= min && Number(v) <= max) data[field] = String(Number(v));
    else problem(field, "invalidNumber", "error");
  }
  if (raw.studentCode) data.studentCode = raw.studentCode.replace(/\s+/g, "");
  if (raw.studentFullName) data.studentFullName = cleanName(raw.studentFullName);
  if (raw.parentPhone) {
    const phone = normalizeVnPhone(raw.parentPhone);
    if (phone) data.parentPhone = phone;
    else problem("parentPhone", "invalidPhone", "warning");
  }
  return { row, raw, data, problems, startDate };
}

const hasClassFields = (raw: Raw) => CLASS_FIELDS.some((f) => raw[f] !== undefined);
const hasStudent = (raw: Raw) => STUDENT_FIELDS.some((f) => raw[f] !== undefined);

/** Checks every row of a class file. Rows of one class are checked together; see the header. */
export function checkClassRows(rows: readonly SheetRow[], mapping: ColumnMapping, ctx: ClassCheckContext): CheckedRow[] {
  // 1. Values, and the group each row belongs to (the code, or the class above for a student-only row).
  const lines: Line[] = [];
  let current: string | null = null;
  for (const r of rows) {
    const l = readLine(r, mapping, ctx.today);
    let group: string | null = null;
    if (l.data.classCode) {
      current = l.data.classCode.toLowerCase();
      group = current;
    } else if (!hasClassFields(l.raw) && hasStudent(l.raw) && current) group = current;
    else l.problems.push({ field: "classCode", code: "required", level: "error" });
    lines.push({ ...l, group });
  }
  const groups = new Map<string, Line[]>();
  for (const l of lines) if (l.group) groups.set(l.group, [...(groups.get(l.group) ?? []), l]);

  // 2. Each group: the class, once.
  const plans = new Map<string, ClassPlan | null>();
  const classErrors = new Map<string, boolean>();
  let created = 0;
  for (const [code, group] of groups) {
    const first = group[0];
    const existing = ctx.classes.get(code);
    if (existing) {
      first.problems.push({ field: "classCode", code: "classExists", level: "info", value: first.data.classCode });
      plans.set(code, null);
      continue;
    }
    const failed = checkNewClass(group, ctx);
    plans.set(code, failed.plan);
    classErrors.set(code, failed.plan === null);
    if (failed.plan) {
      created++;
      if (created > MAX_CLASSES_PER_FILE) {
        first.problems.push({ field: "classCode", code: "tooManyItems", level: "error" });
        classErrors.set(code, true);
        plans.set(code, null);
      }
    }
  }

  // 3. Roster rows.
  const placed = new Map<string, Set<string>>();
  const roomCapacity = new Map<string, number>([...ctx.rooms.values()].map((r) => [r.id, r.capacity]));
  const out: CheckedRow[] = lines.map((l) => {
    const group = l.group ? groups.get(l.group)! : null;
    const plan = l.group ? plans.get(l.group) : null;
    const existing = l.group ? ctx.classes.get(l.group) : undefined;
    if (l.group && l.row === group![0].row && plan) l.data.classPlan = plan;
    if (hasStudent(l.raw) && l.group) {
      if (!existing && classErrors.get(l.group)) {
        l.problems.push({ code: "classNotCreated", level: "error" });
      } else if (existing?.status !== undefined && existing.status !== "planned" && existing.status !== "open") {
        l.problems.push({ field: "classCode", code: "classClosed", level: "error", value: l.data.classCode ?? group![0].data.classCode });
      } else {
        const courseId = existing ? existing.courseId : plan!.courseId;
        const here = placed.get(l.group) ?? new Set<string>();
        matchStudent(l, ctx, courseId, existing ?? null, l.data.classCode ?? group![0].data.classCode!, here);
        const m = l.data.roster;
        if (m) {
          placed.set(l.group, here.add(m.studentId));
          // Nobody passes the room capacity; past the class maximum is a question for the owner or a branch manager.
          const room = existing ? (existing.roomCapacity ?? null) : plan!.roomId ? (roomCapacity.get(plan!.roomId) ?? null) : null;
          const max = existing ? (existing.maxStudents ?? null) : plan!.maxStudents;
          const total = (existing?.studentIds.size ?? 0) + here.size;
          if (room !== null && total > room) l.problems.push({ field: "studentCode", code: "overRoomCapacity", level: "error", studentCode: m.studentCode });
          else if (max !== null && total > max) l.problems.push({ field: "studentCode", code: "overClassMax", level: "warning", studentCode: m.studentCode });
        }
      }
    }
    return finishRow(l.row.rowNumber, l.data, l.problems);
  });
  return out;
}

/** Problems that need staff's answer before the save (action null until they choose). */
export const CLASS_QUESTION_CODES: ReadonlySet<ProblemCode> = new Set<ProblemCode>(["teacherClash", "studentClash", "overClassMax"]);

const resultOf = (problems: readonly Problem[]) =>
  problems.some((p) => p.level === "error") ? ("error" as const) : problems.some((p) => p.level === "warning") ? ("warning" as const) : ("ready" as const);

/** What staff may choose for a row of a class file. A row with nothing to do (an existing class and no student) or a duplicate roster row is skipped. */
export function classRowActions(result: "ready" | "warning" | "error", data: RowData, problems: readonly Pick<Problem, "code">[]): RowAction[] {
  if (result === "error") return ["skip"];
  const nothing = !data.classPlan && !data.roster;
  if (nothing || problems.some((p) => p.code === "likelyDuplicateRow")) return ["skip"];
  return ["create", "skip"];
}

/** The action a row starts with: none for an error and for a question, else the first allowed one. */
export function classRowDefaultAction(result: "ready" | "warning" | "error", data: RowData, problems: readonly Problem[]): RowAction | null {
  if (result === "error" || problems.some((p) => CLASS_QUESTION_CODES.has(p.code))) return null;
  return classRowActions(result, data, problems)[0];
}

/** A checked row from its values and problems (also used again when the clash findings add problems). */
export function finishRow(rowNumber: number, data: RowData, problems: Problem[]): CheckedRow {
  const result = resultOf(problems);
  return {
    rowNumber,
    data,
    result,
    problems,
    actions: classRowActions(result, data, problems),
    action: classRowDefaultAction(result, data, problems),
    fillStudentId: null,
  };
}

/** First row of the class each row belongs to (null: no class, an error row); rows of one class are grouped as in checkClassRows. */
export function classGroups(rows: readonly SheetRow[], mapping: ColumnMapping, today: string): Map<number, number | null> {
  const out = new Map<number, number | null>();
  const first = new Map<string, number>();
  let current: string | null = null;
  for (const r of rows) {
    const l = readLine(r, mapping, today);
    let group: string | null = null;
    if (l.data.classCode) {
      current = l.data.classCode.toLowerCase();
      group = current;
    } else if (!hasClassFields(l.raw) && hasStudent(l.raw) && current) group = current;
    if (group && !first.has(group)) first.set(group, r.rowNumber);
    out.set(r.rowNumber, group ? first.get(group)! : null);
  }
  return out;
}

/** The first day the system plans a class: the save day for a class that already runs, else its start date (null). */
export const sessionsFromFor = (startDate: string, today: string): string | null => (startDate <= today ? today : null);

function checkNewClass(group: Line[], ctx: ClassCheckContext): { plan: ClassPlan | null } {
  const first = group[0];
  const problem = (line: Line, field: ImportFieldKey | undefined, c: ProblemCode, level: ProblemLevel, extra: Partial<Problem> = {}) =>
    line.problems.push({ ...(field ? { field } : {}), code: c, level, ...extra });
  // Class fields: the first filled value wins; a different one in the group is an error on its row.
  const value: Partial<Record<(typeof CLASS_FIELDS)[number], string>> = {};
  for (const l of group) {
    for (const f of CLASS_FIELDS) {
      const v = l.data[f];
      if (v === undefined) continue;
      if (value[f] === undefined) value[f] = v;
      else if (!same(value[f]!, v)) problem(l, f, "classFieldsDiffer", "error", { otherRow: group[0].row.rowNumber });
    }
  }
  const corrections = group.map((l) => ctx.corrections.get(l.row.rowNumber)).find((c) => c !== undefined) ?? {};
  const later = corrections.scheduleLater === true;
  let failed = group.some((l) => l.problems.some((p) => p.level === "error" && p.code !== "required"));
  const fail = (field: ImportFieldKey | undefined, c: ProblemCode, extra: Partial<Problem> = {}) => {
    problem(first, field, c, "error", extra);
    failed = true;
  };

  // Course.
  let course: ActiveCourse | undefined;
  if (!value.courseName) fail("courseName", "required");
  else {
    const found = ctx.courses.filter((c) => normalizeName(c.name) === normalizeName(value.courseName!));
    if (found.length !== 1) fail("courseName", "courseUnknown", { value: value.courseName });
    else if (!found[0].offeredHere) fail("courseName", "courseNotOffered", { value: value.courseName });
    else course = found[0];
  }
  // Start date.
  const startDate = first.startDate ?? group.find((l) => l.startDate)?.startDate ?? null;
  if (!value.startDate && !group.some((l) => l.problems.some((p) => p.code === "invalidDate"))) fail("startDate", "required");
  // Weekly pattern: staff's correction wins; the text is never guessed.
  let slots: ImportSlot[] | null = null;
  if (corrections.slots) slots = corrections.slots;
  else if (!value.scheduleText) fail("scheduleText", "required");
  else {
    const parsed = parseScheduleText(value.scheduleText);
    if (parsed.ok) slots = parsed.slots;
    else fail("scheduleText", "scheduleUnreadable", { reason: parsed.reason, value: value.scheduleText });
  }
  if (slots && slots.length > MAX_SLOTS) fail("scheduleText", "invalidSchedule");
  // Room and teacher: unknown = an error, or a warning when staff chose "schedule later".
  const soft = (field: ImportFieldKey | undefined, c: ProblemCode, extra: Partial<Problem> = {}) => {
    if (later) problem(first, field, c, "warning", extra);
    else fail(field, c, extra);
  };
  let roomId: string | null = null;
  let roomCapacity: number | null = null;
  if (!value.roomName) soft("roomName", "roomUnknown");
  else {
    const r = ctx.rooms.get(value.roomName.toLowerCase());
    if (!r) soft("roomName", "roomUnknown", { value: value.roomName });
    else {
      roomId = r.id;
      roomCapacity = r.capacity;
    }
  }
  let teacherId: string | null = null;
  if (value.teacherFullName || value.teacherPhone || value.teacherEmail) {
    const data: RowData = { teacherFullName: value.teacherFullName, teacherPhone: value.teacherPhone, teacherEmail: value.teacherEmail };
    const byName = new Map<string, string[]>();
    for (const t of ctx.directory.values()) byName.set(normalizeName(t.fullName), [...(byName.get(normalizeName(t.fullName)) ?? []), t.teacherId]);
    // Only active teachers of the job's branch can take a class.
    const candidates: TeacherCandidate[] = teacherCandidates(data, ctx.matches, ctx.directory, byName).filter((c) => ctx.directory.get(c.teacherId)!.atBranch && c.isActive);
    // Kept on the first row even when one is chosen: the server checks a chosen id against this list.
    if (candidates.length > 0) first.data.teacherCandidates = candidates;
    const chosen = corrections.teacherId ? candidates.find((c) => c.teacherId === corrections.teacherId) : undefined;
    if (chosen) teacherId = chosen.teacherId;
    else if (candidates.length === 0) soft("teacherFullName", "teacherUnknown", { value: value.teacherFullName });
    else {
      // Contact and name together with one candidate: that teacher. Anything else: staff choose.
      const exact = candidates.filter((c) => c.matchedOn.includes("name") && (c.matchedOn.includes("phone") || c.matchedOn.includes("email") || !(value.teacherPhone || value.teacherEmail)));
      if (exact.length === 1 && candidates.length === 1) teacherId = exact[0].teacherId;
      else fail("teacherFullName", "teacherAmbiguous", { value: value.teacherFullName });
    }
  } else soft("teacherFullName", "teacherUnknown");
  // Sizes.
  const maxStudents: number | null = value.maxStudents ? Number(value.maxStudents) : roomCapacity;
  if (maxStudents === null) fail("maxStudents", "required");
  const minStudents = value.minStudents ? Number(value.minStudents) : null;
  if (maxStudents !== null && minStudents !== null && minStudents > maxStudents) fail("minStudents", "invalidNumber");
  if (failed || !course || !startDate || !slots || maxStudents === null) return { plan: null };

  // Running class: lessons already held, and whether any lesson is left.
  const prior = value.sessionsHeld !== undefined ? Number(value.sessionsHeld) : defaultPriorSessions(startDate, slots, ctx.today, ctx.closures);
  const total = totalSessions(startDate, slots, course.billingUnit === "months" ? { unit: "months", months: course.monthCount ?? 0 } : { unit: "sessions", count: course.sessionCount ?? 0 });
  if (total > 0 && prior >= total) {
    fail("sessionsHeld", "classFinished");
    return { plan: null };
  }
  if (total === 0) {
    fail("courseName", "courseUnknown", { value: value.courseName });
    return { plan: null };
  }
  const plan: ClassPlan = {
    code: first.data.classCode!,
    name: value.className ?? first.data.classCode!,
    courseId: course.id,
    teacherId,
    roomId,
    startDate,
    slots,
    maxStudents,
    minStudents,
    priorSessionCount: prior,
    scheduleLater: later || teacherId === null || roomId === null,
    rowNumbers: group.map((l) => l.row.rowNumber),
  };
  return { plan };
}

function matchStudent(
  l: Line,
  ctx: ClassCheckContext,
  courseId: string,
  existing: { id: string; studentIds: ReadonlySet<string>; waitingStudentIds: ReadonlySet<string> } | null,
  classCode: string,
  placedHere: ReadonlySet<string>,
): void {
  const err = (c: ProblemCode, field?: ImportFieldKey, extra: Partial<Problem> = {}): void => {
    l.problems.push({ ...(field ? { field } : {}), code: c, level: "error", ...extra });
  };
  const { studentCode, studentFullName, parentPhone } = l.data;
  let found: BranchStudent[];
  if (studentCode) found = ctx.students.filter((s) => s.studentCode.toLowerCase() === studentCode.toLowerCase());
  else if (studentFullName && parentPhone) found = ctx.students.filter((s) => normalizeName(s.fullName) === normalizeName(studentFullName) && s.guardianPhones.includes(parentPhone));
  else {
    err("studentUnknown", "studentCode");
    return;
  }
  if (found.length === 0) return err("studentUnknown", studentCode ? "studentCode" : "studentFullName", { value: studentCode ?? studentFullName });
  if (found.length > 1) return err("studentAmbiguous" as ProblemCode, studentCode ? "studentCode" : "studentFullName");
  const s = found[0];
  const enrolments = (ctx.activeEnrolments.get(s.id) ?? []).filter((e) => e.courseId === courseId);
  if (enrolments.length === 0) return err("noActiveEnrolment", "studentCode", { studentCode: s.studentCode });
  if (enrolments.length > 1) return err("enrolmentAmbiguous", "studentCode", { studentCode: s.studentCode });
  if (existing?.waitingStudentIds.has(s.id)) return err("onWaitingList", "studentCode", { studentCode: s.studentCode });
  if (existing?.studentIds.has(s.id)) {
    l.problems.push({ code: "likelyDuplicateRow", level: "info", studentCode: s.studentCode });
    return;
  }
  if (placedHere.has(s.id)) {
    l.problems.push({ code: "likelyDuplicateRow", level: "warning", studentCode: s.studentCode });
    return;
  }
  l.data.roster = {
    studentId: s.id,
    studentCode: s.studentCode,
    studentFullName: s.fullName,
    enrolmentId: enrolments[0].enrolmentId,
    classCode,
    classId: existing?.id ?? null,
  };
}

export function summarizeClasses(rows: readonly Pick<CheckedRow, "result" | "problems" | "action" | "data">[]): CheckSummary {
  const s: CheckSummary = {
    total: rows.length,
    ready: 0,
    warning: 0,
    error: 0,
    duplicate: 0,
    studentsToCreate: 0,
    studentsToFill: 0,
    guardiansToCreate: 0,
    siblingsLinked: 0,
    skipped: 0,
    blocking: 0,
    crossBranchMatches: 0,
  };
  const c = { toCreate: 0, existing: 0, placements: 0, scheduleLater: 0, lessons: 0, clashRows: 0, overMaxRows: 0 };
  for (const r of rows) {
    s[r.result]++;
    if (r.problems.some((p) => p.code === "likelyDuplicateRow")) s.duplicate++;
    if (r.problems.some((p) => p.code === "classExists")) c.existing++;
    if (r.action === "skip") s.skipped++;
    else if (r.action === null) s.blocking++;
    else {
      if (r.data.classPlan) {
        c.toCreate++;
        if (r.data.classPlan.scheduleLater) c.scheduleLater++;
        else c.lessons += r.data.classPlan.lessonCount ?? 0;
      }
      if (r.data.roster) c.placements++;
      if (r.action === "create") {
        if (r.problems.some((p) => p.code === "teacherClash" || p.code === "studentClash")) c.clashRows++;
        if (r.problems.some((p) => p.code === "overClassMax")) c.overMaxRows++;
      }
    }
  }
  return { ...s, classes: c };
}
