// Enrolment import check (issue #30): turns mapped rows of an enrolment history file into
// enrolments to save, before anything is written. Pure functions: the service loads the file,
// the job branch's students, the active courses and existing enrolments.
//
// Rules (issue #30 and docs/decisions/defaults.md row 17):
// - The student is found in the job's branch by student code first, else by name + parent
//   phone (same normalised name, case and accent-insensitive). Not found, or two students
//   with the same name and phone = error.
// - The course is an active course with the same normalised name, offered at the job's branch.
//   Unknown names are errors and are grouped in the summary, so staff can add them to the
//   course catalogue and check again.
// - Agreed price: read as whole VND (parseVnd). Missing = warning, saved as unknown (no price
//   row), never 0. Unreadable = error (a wrong amount must not be saved as unknown silently).
// - Sessions purchased: courses sold by sessions only; missing or unreadable = the course's
//   length. A value for a course sold by months is ignored (warning).
// - Status: "current" or "finished" from the file. GUESS (defaults row 17): missing or unknown
//   = finished when the end date is before today, otherwise current.
// - The same student, course and start date as an existing enrolment, or as an earlier row,
//   is a likely duplicate: skipped unless staff choose to create it.
import { formatVnd, parseVnd } from "@/lib/format/money";
import { normalizeVnPhone } from "@/lib/phone";
import {
  cleanName,
  compareNames,
  normalizeName,
  parseDate,
  type CheckedRow,
  type CheckSummary,
  type EnrolmentStatusValue,
  type Problem,
  type ProblemCode,
  type ProblemLevel,
  type RowAction,
  type RowData,
  type StudentStatusValue,
} from "./check";
import type { ImportFieldKey } from "./fields";
import { isCustomTarget, type ColumnMapping } from "./mapping";
import type { SheetRow } from "./parse";

/** A student of the job's branch, found by one of the file's codes or parent phones. */
export type BranchStudent = {
  id: string;
  studentCode: string;
  fullName: string;
  status: StudentStatusValue;
  /** Phones of this student's guardians that are among the file's phones. */
  guardianPhones: readonly string[];
};

/** An active course of the tenant. */
export type ActiveCourse = {
  id: string;
  name: string;
  billingUnit: "sessions" | "months";
  sessionCount: number | null;
  /** Months of a course sold by months (class imports, #177); its sessionCount is null. */
  monthCount?: number | null;
  /** Offered at the job's branch. */
  offeredHere: boolean;
  /** The course's fee at the job's branch, when the user may read it (list price of the import). */
  feeVnd: number | null;
};

export type EnrolmentCheckContext = {
  /** Today's date in the tenant's time zone, YYYY-MM-DD. */
  today: string;
  students: readonly BranchStudent[];
  courses: readonly ActiveCourse[];
  /** Enrolments the matched students already have. */
  existing: readonly { studentId: string; courseId: string; startDate: string }[];
  /**
   * Overdue tuition (VND) by student id, only for an importer who may not override it (not the
   * owner or a branch manager of the branch) and only while payments.overdue_blocks_enrolment is
   * on. The database guard refuses their rows at commit (#120, 0056), so the check flags them.
   */
  overdueVnd?: ReadonlyMap<string, number>;
};

/** What the commit saves for a row, worked out again at commit time. */
export type EnrolmentPlan = {
  studentId: string;
  studentStatus: StudentStatusValue;
  courseId: string;
  startDate: string;
  endDate: string | null;
  sessionsPurchased: number | null;
  status: EnrolmentStatusValue;
  agreedPriceVnd: number | null;
  listPriceVnd: number | null;
};

export type CheckedEnrolmentRow = CheckedRow & { plan: EnrolmentPlan | null };

// GUESS: status words seen in center spreadsheets; unknown words are a warning.
const STATUS_WORDS: Record<string, EnrolmentStatusValue> = {
  "dang hoc": "active",
  "con hoc": "active",
  "dang theo hoc": "active",
  "hien tai": "active",
  current: "active",
  active: "active",
  "da hoc xong": "finished",
  "hoc xong": "finished",
  "hoan thanh": "finished",
  "da hoan thanh": "finished",
  "ket thuc": "finished",
  "da ket thuc": "finished",
  xong: "finished",
  "da nghi": "finished",
  "nghi hoc": "finished",
  finished: "finished",
  completed: "finished",
};

export function parseEnrolmentStatus(value: string): EnrolmentStatusValue | null {
  return STATUS_WORDS[normalizeName(value)] ?? null;
}

const MAX_SESSIONS = 1000;

type Values = { data: RowData; problems: Problem[]; startDate: string | null; priceVnd: number | null; sessions: number | null };

/** Normalises one row's values and finds its own problems (no matching yet). */
export function enrolmentValues(row: SheetRow, mapping: ColumnMapping, today: string): Values {
  const raw: Partial<Record<ImportFieldKey, string>> = {};
  mapping.forEach((field, i) => {
    const v = row.cells[i]?.trim();
    if (field && !isCustomTarget(field) && v) raw[field] = v;
  });
  const data: RowData = {};
  const problems: Problem[] = [];
  const problem = (field: ImportFieldKey, code: ProblemCode, level: ProblemLevel) => problems.push({ field, code, level });
  let startDate: string | null = null;
  let priceVnd: number | null = null;
  let sessions: number | null = null;

  if (raw.studentCode) data.studentCode = raw.studentCode.replace(/\s+/g, "");
  if (raw.studentFullName) data.studentFullName = cleanName(raw.studentFullName);
  if (raw.parentPhone) {
    const phone = normalizeVnPhone(raw.parentPhone);
    // Only needed to find the student when there is no code: an error then, a warning otherwise.
    if (phone) data.parentPhone = phone;
    else problem("parentPhone", "invalidPhone", data.studentCode ? "warning" : "error");
  }
  if (!data.studentCode && !(data.studentFullName && raw.parentPhone)) {
    if (!raw.studentFullName) problem("studentFullName", "required", "error");
    if (!raw.parentPhone) problem("parentPhone", "required", "error");
  }

  if (raw.courseName) data.courseName = raw.courseName.replace(/\s+/g, " ");
  else problem("courseName", "required", "error");

  if (raw.startDate) {
    const parsed = parseDate(raw.startDate, today);
    if (!parsed) problem("startDate", "invalidDate", "error");
    else {
      startDate = parsed.date;
      data.startDate = parsed.date;
      if (parsed.monthFirst) problem("startDate", "dateMonthFirst", "warning");
    }
  } else problem("startDate", "required", "error");

  if (raw.endDate) {
    const parsed = parseDate(raw.endDate, today);
    if (!parsed) problem("endDate", "invalidDate", "warning");
    else if (startDate && parsed.date < startDate) problem("endDate", "endBeforeStart", "error");
    else {
      data.endDate = parsed.date;
      if (parsed.monthFirst) problem("endDate", "dateMonthFirst", "warning");
    }
  }

  if (raw.sessionsPurchased) {
    const n = Number(raw.sessionsPurchased.replace(/\s+/g, ""));
    if (Number.isInteger(n) && n > 0 && n <= MAX_SESSIONS) {
      sessions = n;
      data.sessionsPurchased = String(n);
    } else problem("sessionsPurchased", "invalidSessions", "warning");
  }

  if (raw.agreedPrice) {
    priceVnd = parseVnd(raw.agreedPrice);
    if (priceVnd === null) problem("agreedPrice", "invalidPrice", "error");
    else data.agreedPrice = String(priceVnd);
  } else problem("agreedPrice", "priceMissing", "warning");

  if (raw.enrolmentStatus) {
    const status = parseEnrolmentStatus(raw.enrolmentStatus);
    if (status) data.enrolmentStatus = status;
    else problem("enrolmentStatus", "unknownStatus", "warning");
  }
  if (!data.enrolmentStatus) data.enrolmentStatus = data.endDate && data.endDate < today ? "finished" : "active";

  return { data, problems, startDate, priceVnd, sessions };
}

const resultOf = (problems: readonly Problem[]) =>
  problems.some((p) => p.level === "error") ? "error" : problems.some((p) => p.level === "warning") ? "warning" : "ready";

/** Finds the row's student in the job's branch: by code, else by name + parent phone. */
export function findStudent(
  data: RowData,
  byCode: ReadonlyMap<string, BranchStudent>,
  byPhone: ReadonlyMap<string, BranchStudent[]>,
): { student: BranchStudent } | { problem: ProblemCode } {
  if (data.studentCode) {
    const st = byCode.get(data.studentCode);
    if (st) return { student: st };
  }
  if (data.studentFullName && data.parentPhone) {
    const name = normalizeName(data.studentFullName);
    const hits = (byPhone.get(data.parentPhone) ?? []).filter((s) => compareNames(name, normalizeName(s.fullName)) === "same");
    if (hits.length === 1) return { student: hits[0] };
    if (hits.length > 1) return { problem: "studentAmbiguous" };
  }
  return { problem: "studentNotFound" };
}

/** Checks every row of an enrolment file. Row order matters: a later row is the duplicate of an earlier one. */
export function checkEnrolmentRows(
  rows: readonly SheetRow[],
  mapping: ColumnMapping,
  ctx: EnrolmentCheckContext,
): CheckedEnrolmentRow[] {
  const byCode = new Map(ctx.students.map((s) => [s.studentCode, s]));
  const byPhone = new Map<string, BranchStudent[]>();
  for (const s of ctx.students) for (const p of s.guardianPhones) byPhone.set(p, [...(byPhone.get(p) ?? []), s]);
  const coursesByName = new Map<string, ActiveCourse[]>();
  for (const c of ctx.courses) {
    const key = normalizeName(c.name);
    coursesByName.set(key, [...(coursesByName.get(key) ?? []), c]);
  }
  const existing = new Set(ctx.existing.map((e) => `${e.studentId}|${e.courseId}|${e.startDate}`));
  const earlier = new Map<string, number>();

  return rows.map((row) => {
    const { data, problems, startDate, priceVnd, sessions } = enrolmentValues(row, mapping, ctx.today);
    const ownErrors = problems.some((p) => p.level === "error" && (p.field === "studentFullName" || p.field === "parentPhone"));

    let student: BranchStudent | null = null;
    if (!ownErrors) {
      const found = findStudent(data, byCode, byPhone);
      if ("student" in found) student = found.student;
      else problems.push({ code: found.problem, level: "error" });
    }

    let course: ActiveCourse | null = null;
    if (data.courseName) {
      const hits = coursesByName.get(normalizeName(data.courseName)) ?? [];
      if (hits.length === 0) problems.push({ field: "courseName", code: "courseNotFound", level: "error", value: data.courseName });
      else if (hits.length > 1) problems.push({ field: "courseName", code: "courseAmbiguous", level: "error", value: data.courseName });
      else if (!hits[0].offeredHere) problems.push({ field: "courseName", code: "courseNotOffered", level: "error", value: hits[0].name });
      else course = hits[0];
    }

    let sessionsPurchased: number | null = null;
    if (course?.billingUnit === "sessions") sessionsPurchased = sessions ?? course.sessionCount;
    else if (course && data.sessionsPurchased) {
      problems.push({ field: "sessionsPurchased", code: "sessionsIgnored", level: "warning" });
      delete data.sessionsPurchased;
    }

    // GUESS (defaults row 17): the course's current fee is the list price of a current enrolment
    // only; for finished history it may have changed since, so it stays unknown.
    const listPriceVnd = course && data.enrolmentStatus === "active" ? course.feeVnd : null;
    if (student && course && startDate) {
      data.match = {
        studentId: student.id,
        studentCode: student.studentCode,
        studentFullName: student.fullName,
        studentStatus: student.status,
        courseId: course.id,
        sessionsPurchased,
        listPriceVnd,
      };
      const owed = ctx.overdueVnd?.get(student.id);
      if (owed !== undefined) problems.push({ code: "studentOverdue", level: "error", studentCode: student.studentCode, value: formatVnd(owed) });
      const key = `${student.id}|${course.id}|${startDate}`;
      const first = earlier.get(key);
      if (existing.has(key)) problems.push({ code: "existingEnrolment", level: "warning", studentCode: student.studentCode });
      else if (first !== undefined) problems.push({ code: "likelyDuplicateRow", level: "warning", otherRow: first });
      if (first === undefined) earlier.set(key, row.rowNumber);
    }

    const result = resultOf(problems);
    const codes = new Set(problems.map((p) => p.code));
    let actions: RowAction[];
    if (result === "error") actions = ["skip"];
    else if (codes.has("existingEnrolment") || codes.has("likelyDuplicateRow")) actions = ["skip", "create"];
    else actions = ["create", "skip"];
    const plan: EnrolmentPlan | null =
      result !== "error" && student && course && startDate
        ? {
            studentId: student.id,
            studentStatus: student.status,
            courseId: course.id,
            startDate,
            endDate: data.endDate ?? null,
            sessionsPurchased,
            status: data.enrolmentStatus ?? "active",
            agreedPriceVnd: priceVnd,
            listPriceVnd,
          }
        : null;
    return {
      rowNumber: row.rowNumber,
      data,
      result,
      problems,
      actions,
      action: result === "error" ? null : actions[0],
      fillStudentId: student?.id ?? null,
      plan,
    };
  });
}

const DUPLICATE_CODES: ReadonlySet<ProblemCode> = new Set(["existingEnrolment", "likelyDuplicateRow"]);
const MAX_UNKNOWN_COURSES = 50;

/** Counts for the summary of an enrolment import, from stored row results and the actions chosen. */
export function summarizeEnrolments(rows: readonly Pick<CheckedRow, "data" | "result" | "problems" | "action">[]): CheckSummary {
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
  const e = { toCreate: 0, current: 0, finished: 0, pricesUnknown: 0, studentsToEnrol: 0, unknownCourses: [] as { name: string; rows: number }[] };
  const toEnrol = new Set<string>();
  const unknown = new Map<string, { name: string; rows: number }>();
  for (const r of rows) {
    s[r.result]++;
    if (r.problems.some((p) => DUPLICATE_CODES.has(p.code))) s.duplicate++;
    for (const p of r.problems) {
      if (p.code !== "courseNotFound" || !p.value) continue;
      const key = normalizeName(p.value);
      const entry = unknown.get(key) ?? { name: p.value, rows: 0 };
      entry.rows++;
      unknown.set(key, entry);
    }
    if (r.action === "skip") s.skipped++;
    else if (r.action === null) s.blocking++;
    else {
      e.toCreate++;
      if (r.data.enrolmentStatus === "finished") e.finished++;
      else {
        e.current++;
        if (r.data.match && r.data.match.studentStatus !== "enrolled") toEnrol.add(r.data.match.studentId);
      }
      if (r.data.agreedPrice === undefined) e.pricesUnknown++;
    }
  }
  e.studentsToEnrol = toEnrol.size;
  e.unknownCourses = [...unknown.values()].sort((a, b) => b.rows - a.rows || a.name.localeCompare(b.name, "vi")).slice(0, MAX_UNKNOWN_COURSES);
  return { ...s, enrolments: e };
}
