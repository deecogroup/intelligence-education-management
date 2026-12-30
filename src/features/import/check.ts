// Import check (issue #27): turns mapped spreadsheet rows into normalised values, problems,
// likely duplicates and siblings, before anything is saved. Pure functions: the service
// (check-service.ts) loads the file and the database matches and stores the result.
//
// Rules (docs/decisions/defaults.md):
// - Required fields: student name and parent phone (row 14). Missing or unusable = error.
// - Duplicates (row 16): same normalised name (case and accent-insensitive) + same parent
//   phone = likely duplicate; similar name + same phone = possible duplicate; different names
//   + same phone = siblings sharing one guardian. Never merged automatically.
// - Student code (row 19): kept unless already used in the tenant or repeated in the file;
//   a clash is an error for staff to fix.
// - Optional fields with an unusable value are a warning, and the value is not imported.
// GUESS (no real files yet): the status words and the "similar name" rule below.
import { normalizeVnPhone } from "@/lib/phone";
import type { ImportFieldKey } from "./fields";
import { requiredFieldKeys } from "./fields";
import { customKeyOf, isCustomTarget, type ColumnMapping } from "./mapping";
import type { CustomFieldValue } from "@/db/schema";
import { foldLabel, parseFieldValue } from "@/features/student-fields/values";
import type { StudentFormField } from "@/features/student-fields/types";
import type { SheetRow } from "./parse";

export type ProblemLevel = "error" | "warning" | "info";

export type ProblemCode =
  | "required"
  | "invalidDate"
  | "futureDate"
  | "dateMonthFirst"
  | "invalidPhone"
  | "invalidEmail"
  | "unknownStatus"
  | "codeTaken"
  | "codeRepeated"
  | "likelyDuplicateRow"
  | "possibleDuplicateRow"
  | "likelyDuplicateStudent"
  | "possibleDuplicateStudent"
  | "siblingRow"
  | "existingGuardian"
  // Enrolment imports (#30, enrolment-check.ts)
  | "studentNotFound"
  | "studentAmbiguous"
  | "courseNotFound"
  | "courseAmbiguous"
  | "courseNotOffered"
  | "endBeforeStart"
  | "invalidPrice"
  | "priceMissing"
  | "invalidSessions"
  | "sessionsIgnored"
  | "existingEnrolment"
  | "studentOverdue"
  // Payment imports (#87, payment-check.ts)
  | "enrolmentNotFound"
  | "enrolmentAmbiguous"
  | "invalidAmount"
  | "zeroAmount"
  | "unknownMethod"
  | "overpayment"
  | "enrolmentClosed"
  | "existingPayment"
  | "likelyDuplicatePayment"
  | "invalidPaymentDate"
  | "futurePaymentDate"
  | "paymentDateTooOld"
  | "receiptNumberUsed"
  // Syllabus imports (#91, syllabus-check.ts)
  | "invalidLessonNumber"
  | "lessonNumberRepeated"
  | "lessonNumberMissing"
  | "tooLong"
  | "linkIgnored"
  | "tooManyItems"
  // Room and teacher imports (#177, place-check.ts)
  | "invalidCapacity"
  | "roomExists"
  | "unknownEmploymentType"
  | "teacherNoContact"
  | "possibleTeacher"
  // Class imports (#177, class-check.ts)
  | "scheduleUnreadable"
  | "courseUnknown"
  | "teacherUnknown"
  | "teacherAmbiguous"
  | "roomUnknown"
  | "classFieldsDiffer"
  | "classFinished"
  | "classExists"
  | "invalidNumber"
  // The center's own student fields (#172, students files): the value does not fit, or a required one is empty
  | "customFieldInvalid"
  | "customFieldRequired"
  | "roomClash"
  | "studentUnknown"
  | "noActiveEnrolment"
  | "onWaitingList"
  | "overRoomCapacity"
  | "teacherClash"
  | "studentClash"
  | "overClassMax"
  | "classNotCreated"
  | "invalidSchedule"
  | "classClosed"
  | "teacherUnavailable"
  | "closedDay";

export type Problem = {
  code: ProblemCode;
  level: ProblemLevel;
  field?: ImportFieldKey;
  /** `customFieldInvalid` and `customFieldRequired` (#172): the key of the center's own field (not its label). */
  customField?: string;
  /** The other file row (1-based, as in the file). */
  otherRow?: number;
  /** An existing student: its id (only when the user may open it), code and branch. */
  studentId?: string;
  studentCode?: string;
  branchId?: string;
  /** The value as written in the file, when staff need it to fix the problem (an unknown course name). */
  value?: string;
  /** `scheduleUnreadable` (#177): why the schedule text could not be read (ScheduleTextProblem). */
  reason?: string;
};

export type RowResult = "ready" | "warning" | "error";

/** What the row can do at commit. "fill" = update the existing student's empty fields. */
export type RowAction = "create" | "fill" | "skip" | "link";

/**
 * A teacher a teacher-file row (or a class row) may mean (#177, ADR 0022 section 3): the name, the branches
 * and why it matched; never its stored phone or email.
 */
export type TeacherCandidate = {
  teacherId: string;
  fullName: string;
  branchNames: string[];
  isActive: boolean;
  matchedOn: ("phone" | "email" | "name")[];
};

export type StudentStatusValue = "lead" | "enrolled" | "left";

/** Normalised values, as they would be saved. Absent = not imported. */
export type EnrolmentStatusValue = "active" | "finished";

/** Enrolment imports: the student and course a row was matched to at the check (for the screen and the summary). */
export type EnrolmentMatch = {
  studentId: string;
  studentCode: string;
  studentFullName: string;
  studentStatus: StudentStatusValue;
  courseId: string;
  /** What the commit would save beyond the file's own values (compared again at commit). */
  sessionsPurchased: number | null;
  listPriceVnd: number | null;
};

/** Payment imports (#87): the student and enrolment a row was matched to, and the values the commit saves. */
export type PaymentMatch = {
  studentId: string;
  studentCode: string;
  studentFullName: string;
  enrolmentId: string;
  courseName: string;
  /** Whole VND. */
  amountVnd: number;
  method: "cash" | "bank_transfer" | "card" | "other";
  /** The paid day as written in the file's calendar (YYYY-MM-DD); the commit stores its start in the tenant's time zone. */
  paidOn: string;
};

export type RowData = Partial<Record<ImportFieldKey, string>> & {
  /** Students files (#172): values of the center's own fields by key, as they would be saved (empty ones are left out). */
  customFields?: Record<string, CustomFieldValue>;
  studentStatus?: StudentStatusValue;
  enrolmentStatus?: EnrolmentStatusValue;
  match?: EnrolmentMatch;
  payment?: PaymentMatch;
  /** Teacher files: the teachers the row may mean, computed at the check (the server validates a chosen id against them). */
  teacherCandidates?: TeacherCandidate[];
  /** Class files (#177), on the first row of a class that is new: what the save creates. */
  classPlan?: ClassPlan;
  /** Class files, on a row with a student: who is placed in which class. */
  roster?: RosterMatch;
};

/** A weekly slot (ISO weekday 1..7, local `HH:mm`). */
export type ImportSlot = { weekday: number; startTime: string; endTime: string };

/** What the save creates for a new class of a class file (#177, ADR 0022), as the check worked it out. */
export type ClassPlan = {
  code: string;
  name: string;
  courseId: string;
  teacherId: string | null;
  roomId: string | null;
  startDate: string;
  slots: ImportSlot[];
  maxStudents: number;
  minStudents: number | null;
  /** Lessons held before the save (from the file, else counted from the pattern); sessions start after them. */
  priorSessionCount: number;
  /** Class and pattern only; no sessions (an unknown teacher or room, a clash, or staff's choice). */
  scheduleLater: boolean;
  /** The lessons the save plans (set by the clash step from the same plan the save follows; absent for a class scheduled later). */
  lessonCount?: number;
  /** The rows of the class, first row first. */
  rowNumbers: number[];
};

/** The student a class-file row places in its class (the check's match, compared again at the save). */
export type RosterMatch = {
  studentId: string;
  studentCode: string;
  studentFullName: string;
  enrolmentId: string;
  /** The class code (as in the file) the student joins; an existing class at the branch when `classId` is set. */
  classCode: string;
  classId: string | null;
};

export type CheckedRow = {
  rowNumber: number;
  data: RowData;
  result: RowResult;
  problems: Problem[];
  /** Actions the user may choose; the first is the default (null = must fix the file or skip). */
  actions: RowAction[];
  action: RowAction | null;
  /** Existing student this row may fill (likely duplicate in the user's branches). */
  fillStudentId: string | null;
  /** Teacher files (#177): the teacher a "link" row names (the sole exact match, or the one staff chose). */
  teacherId?: string | null;
};

/** An existing student linked to a guardian with one of the file's phones (any branch). */
export type ExistingMatch = {
  guardianId: string;
  guardianPhone: string;
  studentId: string | null;
  studentBranchId: string | null;
  studentFullName: string | null;
  studentCode: string | null;
};

export type CheckContext = {
  /** Today's date in the tenant's time zone, YYYY-MM-DD. */
  today: string;
  /** Branches the user works in: only their students can be filled (and linked). */
  userBranchIds: readonly string[];
  existing: readonly ExistingMatch[];
  takenCodes: ReadonlySet<string>;
  /** The center's own student fields in use (#172): what a `custom:` column can be checked against. */
  customFields?: readonly StudentFormField[];
};

// ---------------------------------------------------------------------------------------------
// Values

/** Accent-, case- and spacing-insensitive form of a person's name. */
export function normalizeName(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Tidies a name for saving: single spaces, each word capitalised when typed all in one case. */
export function cleanName(value: string): string {
  const spaced = value.trim().replace(/\s+/g, " ");
  const oneCase = spaced === spaced.toUpperCase() || spaced === spaced.toLowerCase();
  if (!oneCase) return spaced;
  return spaced
    .toLowerCase()
    .split(" ")
    .map((w) => w.charAt(0).toLocaleUpperCase("vi") + w.slice(1))
    .join(" ");
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/**
 * Compares two normalised names. "same": equal. "similar": the same family and given name with
 * a different or missing middle name, the same words in another order, or one word of 4+
 * letters a single typo apart. Siblings often share the family and middle names and have short
 * given names a letter or two apart ("Gia Hân", "Gia Bảo"), so given names are never compared
 * by edit distance alone below 4 letters.
 */
export function compareNames(a: string, b: string): "same" | "similar" | "different" {
  if (a === b) return "same";
  const wa = a.split(" ");
  const wb = b.split(" ");
  if (wa.at(-1) === wb.at(-1) && wa[0] === wb[0]) return "similar";
  if ([...wa].sort().join(" ") === [...wb].sort().join(" ")) return "similar";
  if (wa.length === wb.length) {
    const differing = wa.map((w, i) => [w, wb[i]] as const).filter(([x, y]) => x !== y);
    if (differing.length === 1) {
      const [x, y] = differing[0];
      if (Math.min(x.length, y.length) >= 4 && levenshtein(x, y) <= 1) return "similar";
    }
  }
  return "different";
}

const EXCEL_EPOCH = Date.UTC(1899, 11, 30);

function isoDate(y: number, m: number, d: number): string | null {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCMonth() !== m - 1) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function fullYear(y: string, today: string): number {
  const n = Number(y);
  if (y.length !== 2) return n;
  // Two-digit years: the latest year that is not in the future.
  const current = Number(today.slice(0, 4));
  const century = Math.floor(current / 100) * 100;
  return century + n > current ? century - 100 + n : century + n;
}

/**
 * Reads a date written as dd/mm/yyyy, d/m/yy (also with - or .), yyyy-mm-dd, or an Excel serial
 * number. A first number up to 12 with a second over 12 is read month-first (US style) and
 * flagged. Returns null when the value is not a date.
 */
export function parseDate(value: string, today: string): { date: string; monthFirst: boolean } | null {
  const v = value.trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(v);
  if (m) {
    const date = isoDate(Number(m[1]), Number(m[2]), Number(m[3]));
    return date ? { date, monthFirst: false } : null;
  }
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(v);
  if (m) {
    const y = fullYear(m[3], today);
    const a = Number(m[1]);
    const b = Number(m[2]);
    const dayFirst = isoDate(y, b, a);
    if (dayFirst) return { date: dayFirst, monthFirst: false };
    const monthFirst = a <= 12 && b > 12 ? isoDate(y, a, b) : null;
    return monthFirst ? { date: monthFirst, monthFirst: true } : null;
  }
  // Excel serial day numbers between 1920 and 2100.
  if (/^\d{4,5}(\.0+)?$/.test(v)) {
    const serial = Number(v);
    if (serial >= 7306 && serial <= 73415) {
      const d = new Date(EXCEL_EPOCH + serial * 86_400_000);
      return { date: isoDate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate())!, monthFirst: false };
    }
  }
  return null;
}

// GUESS: status words seen in center spreadsheets; unknown words are a warning.
const STATUS_WORDS: Record<string, StudentStatusValue> = {
  "dang hoc": "enrolled",
  "con hoc": "enrolled",
  hoc: "enrolled",
  "dang theo hoc": "enrolled",
  enrolled: "enrolled",
  active: "enrolled",
  "da nghi": "left",
  nghi: "left",
  "nghi hoc": "left",
  "thoi hoc": "left",
  "da nghi hoc": "left",
  left: "left",
  "tiem nang": "lead",
  "hoc vien tiem nang": "lead",
  "hoc thu": "lead",
  "quan tam": "lead",
  "cho xep lop": "lead",
  lead: "lead",
};

export function parseStatus(value: string): StudentStatusValue | null {
  return STATUS_WORDS[normalizeName(value)] ?? null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ---------------------------------------------------------------------------------------------
// Rows

/** Normalises one row's mapped values and finds its own problems (no duplicates yet). */
export function checkValues(
  row: SheetRow,
  mapping: ColumnMapping,
  today: string,
  customFields: readonly StudentFormField[] = [],
): { data: RowData; problems: Problem[] } {
  const raw: Partial<Record<ImportFieldKey, string>> = {};
  mapping.forEach((field, i) => {
    const v = row.cells[i]?.trim();
    if (field && !isCustomTarget(field) && v) raw[field] = v;
  });

  const data: RowData = {};
  const problems: Problem[] = [];
  const problem = (field: ImportFieldKey, code: ProblemCode, level: ProblemLevel) => problems.push({ field, code, level });

  for (const [field, value] of Object.entries(raw) as [ImportFieldKey, string][]) {
    switch (field) {
      case "studentFullName":
      case "parentFullName":
        data[field] = cleanName(value);
        break;
      case "parentPhone":
      case "studentPhone": {
        const phone = normalizeVnPhone(value);
        if (phone) data[field] = phone;
        else problem(field, "invalidPhone", field === "parentPhone" ? "error" : "warning");
        break;
      }
      case "dateOfBirth": {
        const parsed = parseDate(value, today);
        if (!parsed) problem(field, "invalidDate", "warning");
        else if (parsed.date > today) problem(field, "futureDate", "warning");
        else {
          data[field] = parsed.date;
          if (parsed.monthFirst) problem(field, "dateMonthFirst", "warning");
        }
        break;
      }
      case "parentEmail":
        if (EMAIL.test(value)) data[field] = value.toLowerCase();
        else problem(field, "invalidEmail", "warning");
        break;
      case "studentStatus": {
        const status = parseStatus(value);
        if (status) data.studentStatus = status;
        else problem(field, "unknownStatus", "warning");
        break;
      }
      case "studentCode":
        data[field] = value.replace(/\s+/g, "");
        break;
      default:
        (data as Record<string, string>)[field] = value.replace(/\s+/g, " ");
    }
  }

  for (const field of requiredFieldKeys) {
    if (!raw[field]) problem(field, "required", "error");
  }
  checkCustomValues(row, mapping, today, customFields, data, problems);
  return { data, problems };
}

/** A cell of a list column: the option in use whose label equals it (accents and case do not matter). */
const optionIdOf = (f: StudentFormField, cell: string) => f.options.find((o) => !o.archived && foldLabel(o.label) === foldLabel(cell))?.id ?? null;

/**
 * The columns mapped to the center's own fields (#172): a value that does not fit, and so an empty required field, is
 * left empty with a warning, never an error (defaults row 450). A column of a field that is no longer in use is ignored.
 */
function checkCustomValues(
  row: SheetRow,
  mapping: ColumnMapping,
  today: string,
  customFields: readonly StudentFormField[],
  data: RowData,
  problems: Problem[],
) {
  const byKey = new Map(customFields.map((f) => [f.key, f]));
  const values: Record<string, CustomFieldValue> = {};
  mapping.forEach((target, i) => {
    if (!isCustomTarget(target)) return;
    const f = byKey.get(customKeyOf(target));
    if (!f) return;
    const cell = (row.cells[i] ?? "").trim();
    const warn = (code: "customFieldInvalid" | "customFieldRequired") => problems.push({ customField: f.key, code, level: "warning" });
    if (cell === "") {
      if (f.required) warn("customFieldRequired");
      return;
    }
    let parsed;
    if (f.type === "list") {
      const id = optionIdOf(f, cell);
      parsed = id ? parseFieldValue(f, id) : null;
    } else if (f.type === "date") {
      const d = parseDate(cell, today);
      parsed = d ? parseFieldValue(f, d.date) : null;
    } else parsed = parseFieldValue(f, cell);
    if (!parsed || !parsed.ok || parsed.value === null) {
      warn("customFieldInvalid");
      return;
    }
    values[f.key] = parsed.value;
  });
  if (Object.keys(values).length > 0) data.customFields = values;
}

const resultOf = (problems: readonly Problem[]): RowResult =>
  problems.some((p) => p.level === "error") ? "error" : problems.some((p) => p.level === "warning") ? "warning" : "ready";

/**
 * Checks every row: values, student codes, duplicates and siblings within the file and against
 * existing students. Row order matters: a later row is the duplicate of an earlier one.
 */
export function checkRows(rows: readonly SheetRow[], mapping: ColumnMapping, ctx: CheckContext): CheckedRow[] {
  const out = rows.map((row) => ({ rowNumber: row.rowNumber, ...checkValues(row, mapping, ctx.today, ctx.customFields) }));

  // Student codes: taken in the tenant, or repeated in the file.
  const firstWithCode = new Map<string, number>();
  for (const r of out) {
    const code = r.data.studentCode;
    if (!code) continue;
    if (ctx.takenCodes.has(code)) r.problems.push({ field: "studentCode", code: "codeTaken", level: "error" });
    const first = firstWithCode.get(code);
    if (first !== undefined) {
      r.problems.push({ field: "studentCode", code: "codeRepeated", level: "error", otherRow: first });
    } else firstWithCode.set(code, r.rowNumber);
  }

  // Existing students and guardians by phone.
  const existingByPhone = new Map<string, ExistingMatch[]>();
  for (const m of ctx.existing) existingByPhone.set(m.guardianPhone, [...(existingByPhone.get(m.guardianPhone) ?? []), m]);
  const ownBranches = new Set(ctx.userBranchIds);

  const earlierByPhone = new Map<string, { rowNumber: number; name: string }[]>();
  const fill = new Map<number, string>();

  for (const r of out) {
    const phone = r.data.parentPhone;
    const name = r.data.studentFullName ? normalizeName(r.data.studentFullName) : null;
    if (!phone || !name) continue;

    // Against earlier rows of the file with the same phone: an exact name beats a similar one.
    const earlier = earlierByPhone.get(phone) ?? [];
    const rowHits = earlier
      .map((e) => ({ e, cmp: compareNames(name, e.name) }))
      .filter((x) => x.cmp !== "different")
      .sort((a, b) => (a.cmp === b.cmp ? 0 : a.cmp === "same" ? -1 : 1));
    const duplicateRow = rowHits.length > 0;
    if (duplicateRow) {
      const { e, cmp } = rowHits[0];
      r.problems.push({ code: cmp === "same" ? "likelyDuplicateRow" : "possibleDuplicateRow", level: "warning", otherRow: e.rowNumber });
    }
    if (!duplicateRow && earlier.length > 0) {
      r.problems.push({ code: "siblingRow", level: "info", otherRow: earlier[0].rowNumber });
    }
    earlierByPhone.set(phone, [...earlier, { rowNumber: r.rowNumber, name }]);

    // Against existing students linked to a guardian with this phone (any branch).
    // Best candidate: an exact name before a similar one, then a student the user can see.
    const matches = existingByPhone.get(phone) ?? [];
    const hits = matches
      .flatMap((m) => {
        if (!m.studentId || !m.studentFullName) return [];
        const cmp = compareNames(name, normalizeName(m.studentFullName));
        const visible = m.studentBranchId !== null && ownBranches.has(m.studentBranchId);
        return cmp === "different" ? [] : [{ m, cmp, visible }];
      })
      .sort((a, b) => (a.cmp !== b.cmp ? (a.cmp === "same" ? -1 : 1) : Number(b.visible) - Number(a.visible)));
    if (hits.length > 0) {
      const { m, cmp, visible } = hits[0];
      r.problems.push({
        code: cmp === "same" ? "likelyDuplicateStudent" : "possibleDuplicateStudent",
        level: "warning",
        studentId: visible ? m.studentId! : undefined,
        studentCode: m.studentCode ?? undefined,
        branchId: m.studentBranchId ?? undefined,
      });
      if (visible && cmp === "same") fill.set(r.rowNumber, m.studentId!);
    } else if (matches.length > 0) r.problems.push({ code: "existingGuardian", level: "info" });
  }

  return out.map((r) => {
    const result = resultOf(r.problems);
    const codes = new Set(r.problems.map((p) => p.code));
    const fillStudentId = fill.get(r.rowNumber) ?? null;
    let actions: RowAction[];
    if (result === "error") actions = ["skip"];
    else if (codes.has("likelyDuplicateStudent")) actions = fillStudentId ? ["skip", "fill"] : ["skip"];
    else if (codes.has("likelyDuplicateRow")) actions = ["skip", "create"];
    else if (codes.has("possibleDuplicateStudent")) actions = fillStudentId ? ["create", "skip", "fill"] : ["create", "skip"];
    else actions = ["create", "skip"];
    // An error row has no default: staff fix the file or choose to skip it.
    return { ...r, result, actions, action: result === "error" ? null : actions[0], fillStudentId };
  });
}

/** Enrolment imports (#30): what the commit would save. */
export type EnrolmentSummary = {
  toCreate: number;
  current: number;
  finished: number;
  /** Enrolments saved without an agreed price (unknown, AC4). */
  pricesUnknown: number;
  /** Matched students who are not enrolled yet and get a current enrolment (AC5). */
  studentsToEnrol: number;
  /** Course names that match no active course, with how many rows use each (AC3). */
  unknownCourses: { name: string; rows: number }[];
};

export type CheckSummary = {
  total: number;
  ready: number;
  warning: number;
  error: number;
  duplicate: number;
  studentsToCreate: number;
  studentsToFill: number;
  guardiansToCreate: number;
  siblingsLinked: number;
  skipped: number;
  /** Error rows not set to skip: the commit stays disabled while this is above zero. */
  blocking: number;
  crossBranchMatches: number;
  /** Enrolment imports only. */
  enrolments?: EnrolmentSummary;
  /** Syllabus imports only (#91). */
  syllabus?: SyllabusSummary;
  /** Payment imports only (#87). Held on the job, which only tuition roles can read. */
  payments?: PaymentSummary;
  /** Room and teacher imports only (#177): records the save would create, and teachers it would link. */
  places?: { toCreate: number; toLink: number };
  /** Class imports only (#177). */
  classes?: {
    toCreate: number;
    existing: number;
    placements: number;
    scheduleLater: number;
    /** Lessons the save would plan for the classes it creates (estimate: the save plans them again). */
    lessons: number;
    /** Rows the save would import that have a teacher or student clash: the save then needs one clash reason. */
    clashRows: number;
    /** Rows the save would import that are past a class maximum: the save then needs a capacity reason. */
    overMaxRows: number;
  };
};

/** What a payment import would save (#87). */
export type PaymentSummary = {
  /** Payments the file would create (rows not skipped and without errors). */
  toCreate: number;
  /** Their total in VND. */
  totalVnd: number;
  /** Distinct enrolments that get a payment. */
  enrolments: number;
  /** Payments with a method the file gave that is not known (saved as "Khác"). */
  unknownMethod: number;
  /** Payments that take an enrolment past its agreed price. */
  overpaid: number;
};

/** What a syllabus import would do to the course (#91 AC3: the preview of the change). */
export type SyllabusSummary = {
  /** Lessons the file would create (rows not skipped and without errors). */
  lessonsToCreate: number;
  /** The course's lessons now. */
  existingLessons: number;
  /** Of those, lessons linked to a taught session or a lesson report: replace is refused then. */
  taughtLessons: number;
};

const DUPLICATE_CODES: ReadonlySet<ProblemCode> = new Set([
  "likelyDuplicateRow",
  "possibleDuplicateRow",
  "likelyDuplicateStudent",
  "possibleDuplicateStudent",
]);

/** Counts for the summary, from stored row results and the actions chosen. */
export function summarize(
  rows: readonly Pick<CheckedRow, "data" | "result" | "problems" | "action">[],
  ctx: { userBranchIds: readonly string[]; existingGuardianPhones: ReadonlySet<string> },
): CheckSummary {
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
  const own = new Set(ctx.userBranchIds);
  const newGuardianPhones = new Set<string>();
  const createdPerPhone = new Map<string, number>();
  for (const r of rows) {
    s[r.result]++;
    if (r.problems.some((p) => DUPLICATE_CODES.has(p.code))) s.duplicate++;
    if (r.problems.some((p) => p.branchId && !own.has(p.branchId))) s.crossBranchMatches++;
    if (r.action === "skip") s.skipped++;
    else if (r.action === null) s.blocking++;
    else if (r.action === "fill") s.studentsToFill++;
    else {
      s.studentsToCreate++;
      const phone = r.data.parentPhone;
      if (phone) {
        createdPerPhone.set(phone, (createdPerPhone.get(phone) ?? 0) + 1);
        if (!ctx.existingGuardianPhones.has(phone)) newGuardianPhones.add(phone);
      }
    }
  }
  s.guardiansToCreate = newGuardianPhones.size;
  // A new student joins a guardian who already has another child: in the file or already saved.
  for (const [phone, n] of createdPerPhone) {
    s.siblingsLinked += ctx.existingGuardianPhones.has(phone) ? n : n - 1;
  }
  return s;
}
