// Deterministic, obviously fake seed data for local development and the DB test suite.
// Never put real centers, people, phone numbers or prices here (public repository).
import type {
  AbsenceReportSource,
  AbsenceReportStatus,
  AttendanceStatus,
  BillingUnit,
  ClassSessionStatus,
  ConsentScope,
  GuardianRelationship,
  LeadSourceKey,
  LeadStage,
  LeavingReason,
  LessonCoverage,
  StaffRole,
  StudentStatus,
} from "../../src/db/schema";
import { fakeName } from "../../src/lib/fake/names";
import { fakeStudents } from "../../src/lib/fake/people";
import { fakePhone } from "../../src/lib/fake/phone";
import { createRng, DEFAULT_SEED, deriveSeed, type Rng } from "../../src/lib/fake/random";

/** Marks every generated person as fake wherever their name is shown. */
export const FAKE_MARK = "(Mẫu)";

const id = (tenant: "a" | "b", n: string) => `00000000-0000-4000-8000-00000000${tenant}${n}`;
/** Ids for records: one "kind" digit per table, then a running number. */
const recId = (tenant: "a" | "b", kind: number, n: number) =>
  `00000000-0000-4000-800${kind}-0000000${tenant}${String(n).padStart(4, "0")}`;
const RECORD_KIND = { course: 1, guardian: 2, student: 3, enrolment: 4, importJob: 5, importRow: 6, portal: 7 };
/** Schedule ids use kind digits 8 and 9 with a sub-kind prefix in the running number. */
const schedId = (tenant: "a" | "b", sub: number, n: number) =>
  `00000000-0000-4000-8008-0000000${tenant}${String(sub * 1000 + n).padStart(4, "0")}`;
const SCHED_KIND = { room: 1, teacher: 2, class: 3, session: 4, classEnrolment: 5, holiday: 6 };
/** Student-care ids (#73) use kind digit 9 with a sub-kind prefix, like schedule ids. */
const careId = (tenant: "a" | "b", sub: number, n: number) =>
  `00000000-0000-4000-8009-0000000${tenant}${String(sub * 1000 + n).padStart(4, "0")}`;
const CARE_KIND = { syllabus: 1, lesson: 2, report: 3, exercise: 4, absence: 5 };

const RELATION: Record<string, GuardianRelationship> = { "Bố": "father", "Mẹ": "mother", "Ông": "grandfather", "Bà": "grandmother" };
const GOALS = ["Giao tiếp tự tin", "Thi chứng chỉ", "Học tốt trên lớp"];

export type SeedUser = { id: string; role: StaffRole; email: string; fullName: string; branchIds: string[] };
export type SeedTenant = {
  id: string;
  subdomain: string;
  name: string;
  primaryColor: string;
  branches: { id: string; code: string; name: string }[];
  users: SeedUser[];
  records: SeedRecords;
};

export type SeedCourse = {
  id: string;
  name: string;
  level: string;
  billingUnit: BillingUnit;
  sessionCount: number | null;
  monthCount: number | null;
  sessionMinutes: number;
  /** Made-up amount in whole VND, not any center's price. */
  feeVnd: number;
  branchIds: string[];
};
export type SeedGuardian = { id: string; fullName: string; phone: string };
export type SeedStudent = {
  id: string;
  branchId: string;
  studentCode: string;
  status: StudentStatus;
  leavingReason: LeavingReason | null;
  fullName: string;
  dateOfBirth: string;
  school: string;
  grade: string;
  level: string | null;
  learningGoal: string | null;
  importJobId: string | null;
};
export type SeedStudentGuardian = {
  studentId: string;
  guardianId: string;
  relationship: GuardianRelationship;
  isPrimary: boolean;
};
export type SeedEnrolment = {
  id: string;
  branchId: string;
  studentId: string;
  courseId: string;
  startDate: string;
  sessionsPurchased: number | null;
  agreedPriceVnd: number;
  salespersonUserId: string | null;
  source: "manual" | "import";
  importJobId: string | null;
};
/**
 * A sample payment (#72): an enrolment's two-instalment plan and a payment of the first
 * instalment, recorded through app_record_payment() so the receipt and the commission accrual
 * request are the database's. Amounts are made up and add up to the agreed price.
 */
export type SeedPayment = {
  enrolmentId: string;
  branchId: string;
  /**
   * ADR 0007 idempotency key, fixed so seeded data is predictable. The seed records each payment
   * once; it is not a replay guard: paid_at is relative to the time of seeding, so the same call
   * made later would differ in input and raise payment_idempotency_mismatch.
   */
  idempotencyKey: string;
  method: "cash" | "bank_transfer";
  instalments: { sequence: number; dueDate: string; amountVnd: number }[];
};
export type SeedConsent = {
  studentId: string;
  guardianId: string;
  scope: ConsentScope;
  decision: "granted" | "withdrawn";
  recordedByUserId: string;
  /** Staff note; required for a staff withdrawal since 0154 (#175). */
  note?: string;
};
export type SeedImport = {
  job: {
    id: string;
    branchId: string;
    createdBy: string;
    fileKey: string;
    fileName: string;
    headers: string[];
    mapping: (string | null)[];
    headerSignature: string;
  };
  rows: { id: string; rowNumber: number; studentId: string; guardianId: string; data: Record<string, string> }[];
};
/**
 * An upload in progress (status `mapping`, rows `pending`) in the other branch, so every
 * import table has rows in both branches of a center (branch-isolation suite, issue #7).
 */
export type SeedDraftImport = {
  job: { id: string; branchId: string; createdBy: string; fileKey: string; fileName: string; headers: string[]; headerSignature: string; mapping: (string | null)[] };
  rows: { id: string; rowNumber: number; data: Record<string, string> }[];
};
export type SeedPortalAccount = { id: string; guardianId: string; phone: string; studentIds: string[] };
export type SeedRoom = { id: string; branchId: string; name: string; capacity: number; equipmentNote: string | null };
export type SeedHoliday = { id: string; branchId: string | null; name: string; startDate: string; endDate: string };
export type SeedTeacher = {
  id: string;
  fullName: string;
  /** The seed `teacher` login, or null for a profile without a login. */
  appUserId: string | null;
  homeBranchId: string;
  branchIds: string[];
  levels: string[];
  employmentType: "full_time" | "part_time";
};
export type SeedClass = {
  id: string;
  branchId: string;
  courseId: string;
  code: string;
  name: string;
  teacherId: string;
  roomId: string;
  startDate: string;
  plannedEndDate: string;
  maxStudents: number;
  minStudents: number;
  /** ISO weekday (1 = Monday) and local times in the tenant's zone (Asia/Ho_Chi_Minh). */
  patterns: { weekday: number; startTime: string; endTime: string }[];
};
export type SeedSession = {
  id: string;
  classId: string;
  branchId: string;
  sequenceNo: number;
  startsAt: string;
  endsAt: string;
  roomId: string;
  teacherId: string;
  substituteTeacherId: string | null;
  status: ClassSessionStatus;
  taughtAt: string | null;
  /** The syllabus lesson with the same number, while the course's syllabus has one (#73). */
  syllabusLessonId: string | null;
};
export type SeedClassEnrolment = {
  id: string;
  branchId: string;
  classId: string;
  enrolmentId: string;
  studentId: string;
  joinedOn: string;
  leftOn: string | null;
};
export type SeedAttendance = {
  classSessionId: string;
  classId: string;
  branchId: string;
  classEnrolmentId: string;
  studentId: string;
  status: AttendanceStatus;
  note: string | null;
};
export type SeedSyllabus = { id: string; courseId: string };
export type SeedSyllabusLesson = {
  id: string;
  syllabusId: string;
  courseId: string;
  sequenceNo: number;
  title: string;
  vocabulary: string;
  grammar: string;
  skills: string;
  materials: { label: string; url: string }[];
  plannedExercises: { title: string; instructions: string }[];
};
export type SeedLessonReport = {
  id: string;
  branchId: string;
  classSessionId: string;
  classId: string;
  syllabusLessonId: string;
  coverage: LessonCoverage;
  topic: string;
  coveredContent: Record<string, string>;
  carryOver: Record<string, string> | null;
  teacherNote: string | null;
};
export type SeedExercise = {
  id: string;
  branchId: string;
  lessonReportId: string;
  classSessionId: string;
  title: string;
  instructions: string;
  dueDate: string;
};
export type SeedAbsenceReport = {
  id: string;
  branchId: string;
  studentId: string;
  fromDate: string;
  toDate: string;
  classSessionId: string | null;
  reason: string | null;
  source: AbsenceReportSource;
  status: AbsenceReportStatus;
  originalMessage: string | null;
};
export type SeedSchedule = {
  rooms: SeedRoom[];
  holidays: SeedHoliday[];
  teachers: SeedTeacher[];
  classes: SeedClass[];
  sessions: SeedSession[];
  classEnrolments: SeedClassEnrolment[];
  attendance: SeedAttendance[];
  /** Student care (#73): one syllabus per course, reports of taught sessions, absences. */
  syllabi: SeedSyllabus[];
  syllabusLessons: SeedSyllabusLesson[];
  lessonReports: SeedLessonReport[];
  exercises: SeedExercise[];
  absenceReports: SeedAbsenceReport[];
};
/** Slice D sample data (#75): promotions, the discounts they gave, and pipeline leads. */
export type SeedPromotion = {
  id: string;
  name: string;
  discountType: "percent" | "amount";
  percentBp: number | null;
  amountVnd: number | null;
  allCourses: boolean;
  courseIds: string[];
  branchIds: string[];
  validFrom: string;
  combinable: boolean;
  status: "draft" | "active";
};
export type SeedLead = {
  studentId: string;
  branchId: string;
  sourceKey: LeadSourceKey;
  nextFollowUpDate: string;
  /** A stage move after creation (app_lead_move), if any. */
  moveTo: LeadStage | null;
  /** Assign round-robin among the branch's sales users (app_lead_assign_round_robin); nobody when there is none. */
  roundRobin: boolean;
};
export type SeedGrowth = {
  promotions: SeedPromotion[];
  /** Enrolments whose revision-1 price got the first promotion, with the amount. */
  discounts: { enrolmentId: string; branchId: string; promotionId: string; amountVnd: number }[];
  leads: SeedLead[];
  /** Week 4 of slice D (#117, 0055): one of each per branch, so every branch has rows. */
  referrals: { studentId: string; branchId: string; referringGuardianId: string }[];
  vouchers: {
    id: string;
    branchId: string;
    code: string;
    discountType: "percent" | "amount";
    percentBp: number | null;
    amountVnd: number | null;
    expiresOn: string;
    usageLimit: number;
  }[];
  /** Gifts on the paid enrolments (payments), from the branch's voucher on branch 1. */
  gifts: { enrolmentId: string; branchId: string; description: string; valueVnd: number | null; voucherId: string | null }[];
  /** Pending manual discount requests on the paid enrolments, proposed by the owner. */
  discountRequests: { enrolmentId: string; branchId: string; requestedAmountVnd: number; reason: string }[];
  /** Branch 1: the branch target; branch 2: the sales user's own target. */
  salesTargets: { branchId: string; month: string; salesUserId: string | null; revenueTargetVnd: number; enrolmentTarget: number }[];
  /**
   * Commission rules, before the payments are accrued: 5 % of every payment at both branches, and
   * at branch 2 a fixed amount per new enrolment. The seed's payments are then accrued by
   * app_commission_accrue_pending as the system actor (one line per branch).
   */
  commissionRules: {
    id: string;
    branchId: string;
    kind: "percent" | "fixed_per_enrolment";
    percentBp: number | null;
    amountVnd: number | null;
    enrolmentKind: "any" | "new";
    fromMonth: string;
  }[];
  /**
   * Approved statements, one per branch, with no lines (#153): sample rows for the isolation suites, in the fixed far-past
   * month 2020-01 so they can never be the current or previous month that end-to-end tests build in (#294). They are
   * approved, never drafts: an earlier draft blocks building the next month of the branch, so an empty seeded
   * draft would stop a dev center building December. Credited to a second, dedicated sales user (not the first sales user any test signs in as), so the first sales user sees none.
   * The seeded payments' commission lines are dated in the month the seed runs (seedPayments), so the sales user has no
   * line of an earlier month without a statement and building that month is not refused as a skipped month (#153).
   */
  commissionStatements: { branchId: string; salesUserId: string; periodMonth: string }[];
};
export type SeedRecords = {
  growth: SeedGrowth;
  courses: SeedCourse[];
  guardians: SeedGuardian[];
  students: SeedStudent[];
  studentGuardians: SeedStudentGuardian[];
  enrolments: SeedEnrolment[];
  payments: SeedPayment[];
  consents: SeedConsent[];
  importJob: SeedImport;
  draftImport: SeedDraftImport;
  portalAccount: SeedPortalAccount;
  schedule: SeedSchedule;
  week4: SeedWeek4;
  pay: SeedPay;
  guardianMerge: SeedGuardianMerge;
};
/**
 * A parent entered twice (#171, 0153): two parent records linked to no student, merged by the owner
 * (app_merge_parents), so record_merge has a row in every center. Not part of `guardians`: the merged
 * record is archived (no phone) and neither has children, so no list of the seeded families changes.
 */
export type SeedGuardianMerge = { kept: SeedGuardian; merged: SeedGuardian };
/**
 * Teacher pay and waiting lists (#116, 0087), in both branches. Rates: the login teacher at both
 * branches (a center-wide rate is one row per branch), the other two at their branch (one by level,
 * one by course). Two far-past periods, so they never overlap a period that tests or a dev center
 * open: 2020-01, approved, with approved statements; 2020-02, open, with draft statements. Each
 * statement has one adjustment line (session lines need taught sessions in the period; the DB
 * tests build those). One waiting entry per branch.
 */
export type SeedPay = {
  rates: {
    id: string;
    branchId: string;
    teacherId: string;
    unit: "per_session" | "per_hour";
    amountVnd: number;
    courseId: string | null;
    level: string | null;
    effectiveFrom: string;
  }[];
  periods: { id: string; startsOn: string; endsOn: string; approve: boolean }[];
  statements: { id: string; branchId: string; periodId: string; teacherId: string; approve: boolean }[];
  lines: { id: string; branchId: string; statementId: string; teacherId: string; amountVnd: number; note: string }[];
  waitingList: { id: string; branchId: string; classId: string; studentId: string; note: string | null }[];
};
/**
 * Refunds, transfers, pauses and follow-up tasks (#114, 0050), in both branches. Two extra
 * students (one per branch, appended after everyone else and placed in no class) are moved to
 * another course of their branch (a course transfer with no money carried), so the other
 * seeded records keep their state. The new enrolments get a pause and a renewal task; the paid enrolments get a refund
 * request that is not decided (it changes no balance).
 */
export type SeedWeek4 = {
  transfers: {
    fromEnrolmentId: string;
    /** Listed in `enrolments` (inserted with the others, revision-1 price included). */
    toEnrolmentId: string;
    branchId: string;
    transferOn: string;
    reason: string;
    idempotencyKey: string;
    /** Pause of the new enrolment. */
    pause: { startsOn: string; endsOn: string; reason: string };
    /** Renewal task of the new enrolment. */
    task: { assignedUserId: string; dueOn: string };
  }[];
  refunds: { enrolmentId: string; branchId: string; amountVnd: number; effectiveOn: string; reason: string; idempotencyKey: string }[];
  /**
   * Branch transfers (#273): two more students (one per branch, appended after the transfer
   * students, in no class, nothing paid) are moved to the other branch by app_transfer_enrolment()
   * itself, the only way a student changes branch (0067). Each leaves a finished enrolment and a
   * student_former_branch row (code and name as on leaving) at the branch left, so every branch
   * has one. The new enrolment is created by the transfer (its id is not fixed).
   */
  moves: {
    studentId: string;
    fromEnrolmentId: string;
    fromBranchId: string;
    toBranchId: string;
    courseId: string;
    transferOn: string;
    /** The old enrolment's price, released in full: nothing was paid, nothing stays owed. */
    priceReleasedVnd: number;
    reason: string;
    idempotencyKey: string;
  }[];
};

function makeTenant(rng: Rng, t: "a" | "b", color: string): SeedTenant {
  const T = t.toUpperCase();
  const b1 = id(t, "011");
  const b2 = id(t, "012");
  // IDs, emails and branches stay fixed whatever the seed, so tests and sign-in can rely on
  // them; only the generated names change with the seed.
  const user = (n: string, role: StaffRole, branchIds: string[], emailTag = "", nameRng: Rng = rng): SeedUser => ({
    id: id(t, n),
    role,
    email: `${role.replace("_", ".")}${emailTag}@mau-${t}.example`,
    fullName: `${fakeName(nameRng).fullName} ${FAKE_MARK}`,
    branchIds,
  });
  const users = [
    // Owners see all branches implicitly; no user_branch rows.
    user("101", "owner", []),
    user("102", "branch_manager", [b1]),
    user("103", "accountant", [b1, b2]),
    user("104", "hr", [b1, b2]),
    user("105", "sales", [b2]),
    user("106", "teacher", [b1, b2]),
    // A second salesperson, used only to hold the seeded approved commission statements (#283 item 2); the first
    // sales user (105) stays the one tests and the sign-in rely on, so this one never owns leads, targets or tasks.
    user("107", "sales", [], ".2", createRng(deriveSeed(DEFAULT_SEED, `extra-sales-${t}`))),
  ];
  return {
    id: id(t, "000"),
    subdomain: `mau-${t}`,
    name: `Trung tâm Mẫu ${T}`,
    primaryColor: color,
    branches: [
      { id: b1, code: "CS1", name: `Chi nhánh 1 (Mẫu ${T})` },
      { id: b2, code: "CS2", name: `Chi nhánh 2 (Mẫu ${T})` },
    ],
    users,
    records: makeRecords(rng, t, [b1, b2], users),
  };
}

/** The seed's center time zone, Asia/Ho_Chi_Minh, is UTC+7 all year (no daylight saving). */
const SEED_UTC_OFFSET_HOURS = 7;
/** Sessions that ended before this instant are "taught" and have attendance; later ones are
 * scheduled. Fixed, so the seed is the same whatever day it runs. */
export const SEED_TAUGHT_BEFORE = "2026-11-28T00:00:00.000Z";

const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
/** ISO weekday (1 = Monday ... 7 = Sunday) of a calendar date. */
const isoWeekday = (iso: string) => ((new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
/** Local date and time in the seed zone to a UTC ISO instant. */
const localToUtc = (day: string, time: string) => {
  const [h, m] = time.split(":").map(Number);
  const [y, mo, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, mo - 1, d, h - SEED_UTC_OFFSET_HOURS, m)).toISOString();
};

/**
 * Simple session generator for the seed only (the real one is slice C, issue #38): walks the
 * calendar from the class start, takes each pattern day that is not a closed day (center-wide
 * or the class's branch), converts local times to UTC, and stops after `count` sessions, so a
 * closed day pushes the class end back (defaults rows 20 and 28).
 */
export function generateSeedSessions(
  c: SeedClass,
  count: number,
  holidays: readonly SeedHoliday[],
  sessionId: (n: number) => string,
): SeedSession[] {
  const closed = (day: string) =>
    holidays.some((h) => (h.branchId === null || h.branchId === c.branchId) && h.startDate <= day && day <= h.endDate);
  const out: SeedSession[] = [];
  for (let day = c.startDate; out.length < count; day = addDays(day, 1)) {
    if (closed(day)) continue;
    for (const p of c.patterns.filter((x) => x.weekday === isoWeekday(day))) {
      if (out.length >= count) break;
      const startsAt = localToUtc(day, p.startTime);
      const endsAt = localToUtc(day, p.endTime);
      const taught = endsAt < SEED_TAUGHT_BEFORE;
      out.push({
        id: sessionId(out.length + 1),
        classId: c.id,
        branchId: c.branchId,
        sequenceNo: out.length + 1,
        startsAt,
        endsAt,
        roomId: c.roomId,
        teacherId: c.teacherId,
        substituteTeacherId: null,
        status: taught ? "taught" : "scheduled",
        taughtAt: taught ? endsAt : null,
        syllabusLessonId: null,
      });
    }
  }
  return out;
}

/** Local date (seed zone) of a UTC instant. */
const localDay = (utc: string) =>
  new Date(new Date(utc).getTime() + SEED_UTC_OFFSET_HOURS * 3600 * 1000).toISOString().slice(0, 10);

/**
 * Rooms, holidays, teachers, classes with weekly patterns, generated sessions, rosters and
 * attendance for one tenant. Uses its own random stream, so adding it did not change the
 * records above. Teacher 1 is the seed teacher login (branches 1 and 2); teachers 2 and 3 have
 * no login. Teacher 1 substitutes one session of teacher 2's class, so tests can check that a
 * substitute sees that session only.
 */
function makeSchedule(
  rng: Rng,
  t: "a" | "b",
  [b1, b2]: string[],
  users: SeedUser[],
  courses: SeedCourse[],
  students: SeedStudent[],
  enrolments: SeedEnrolment[],
): SeedSchedule {
  const T = t.toUpperCase();
  const teacherUser = users.find((u) => u.role === "teacher")!;
  const rooms: SeedRoom[] = [
    { branchId: b1, name: "Phòng 101", capacity: 12, equipmentNote: "Máy chiếu" },
    { branchId: b1, name: "Phòng 102", capacity: 16, equipmentNote: null },
    { branchId: b2, name: "Phòng 201", capacity: 12, equipmentNote: "Bảng tương tác" },
    { branchId: b2, name: "Phòng 202", capacity: 10, equipmentNote: null },
  ].map((r, i) => ({ ...r, id: schedId(t, SCHED_KIND.room, i + 1) }));
  const holidays: SeedHoliday[] = [
    { branchId: null, name: `Nghỉ lễ chung (Mẫu ${T})`, startDate: "2026-11-18", endDate: "2026-11-18" },
    { branchId: b2, name: `Bảo trì cơ sở 2 (Mẫu ${T})`, startDate: "2026-11-21", endDate: "2026-11-21" },
  ].map((h, i) => ({ ...h, id: schedId(t, SCHED_KIND.holiday, i + 1) }));
  const teacherName = () => `${fakeName(rng).fullName} ${FAKE_MARK}`;
  const teachers: SeedTeacher[] = [
    { fullName: teacherUser.fullName, appUserId: teacherUser.id, homeBranchId: b1, branchIds: [b1, b2], levels: ["Starters", "B1"], employmentType: "full_time" as const },
    { fullName: teacherName(), appUserId: null, homeBranchId: b1, branchIds: [b1], levels: ["B1"], employmentType: "part_time" as const },
    { fullName: teacherName(), appUserId: null, homeBranchId: b2, branchIds: [b2], levels: ["Starters", "B2"], employmentType: "part_time" as const },
  ].map((x, i) => ({ ...x, id: schedId(t, SCHED_KIND.teacher, i + 1) }));
  const [t1, t2, t3] = teachers;
  const [starters, b1Course, monthly] = courses;
  const classes: SeedClass[] = [
    { branchId: b1, course: starters, code: "TN1-A", teacherId: t1.id, roomId: rooms[0].id, startDate: "2026-11-02",
      patterns: [{ weekday: 1, startTime: "18:00", endTime: "19:30" }, { weekday: 3, startTime: "18:00", endTime: "19:30" }] },
    { branchId: b1, course: b1Course, code: "GT-B1", teacherId: t2.id, roomId: rooms[1].id, startDate: "2026-11-03",
      patterns: [{ weekday: 2, startTime: "18:00", endTime: "19:30" }, { weekday: 4, startTime: "18:00", endTime: "19:30" }] },
    { branchId: b2, course: monthly, code: "LT-T", teacherId: t3.id, roomId: rooms[2].id, startDate: "2026-11-07",
      patterns: [{ weekday: 6, startTime: "08:00", endTime: "10:00" }] },
    { branchId: b2, course: starters, code: "TN1-B", teacherId: t1.id, roomId: rooms[3].id, startDate: "2026-11-06",
      patterns: [{ weekday: 5, startTime: "17:30", endTime: "19:00" }] },
  ].map(({ course, ...c }, i) => ({
    ...c,
    id: schedId(t, SCHED_KIND.class, i + 1),
    courseId: course.id,
    name: `${course.name.replace(/ \(Mẫu [AB]\)$/, "")} – ${c.code} (Mẫu ${T})`,
    plannedEndDate: "2027-03-31",
    maxStudents: 12,
    minStudents: 4,
  }));
  // Session-based courses get their full length; a month-based course about 4 sessions a month.
  const sessionCount = (c: SeedClass) => {
    const course = courses.find((x) => x.id === c.courseId)!;
    return course.sessionCount ?? (course.monthCount ?? 1) * 4 * c.patterns.length;
  };
  let n = 0;
  const sessions = classes.flatMap((c) =>
    generateSeedSessions(c, sessionCount(c), holidays, () => schedId(t, SCHED_KIND.session, ++n)),
  );
  // Teacher 1 substitutes session 3 of teacher 2's class (taught).
  const covered = sessions.find((s) => s.classId === classes[1].id && s.sequenceNo === 3)!;
  covered.substituteTeacherId = t1.id;

  const leftStudent = new Set(students.filter((s) => s.status === "left").map((s) => s.id));
  // Not placed in a class yet: imported enrolments (so the sample import can still be undone,
  // defaults row 18: a class place "uses" a record) and the first manual enrolment of each
  // branch (waiting for a class). Everyone else joins the class of their course and branch.
  const waiting = new Set(
    [b1, b2].map((b) => enrolments.find((e) => e.branchId === b && e.source === "manual")?.id),
  );
  const classEnrolments: SeedClassEnrolment[] = [];
  for (const e of enrolments) {
    const c = classes.find((x) => x.branchId === e.branchId && x.courseId === e.courseId);
    if (!c || e.source === "import" || waiting.has(e.id)) continue;
    classEnrolments.push({
      id: schedId(t, SCHED_KIND.classEnrolment, classEnrolments.length + 1),
      branchId: c.branchId,
      classId: c.id,
      enrolmentId: e.id,
      studentId: e.studentId,
      joinedOn: c.startDate,
      leftOn: leftStudent.has(e.studentId) ? "2026-11-16" : null,
    });
  }

  const attendance: SeedAttendance[] = [];
  for (const s of sessions.filter((x) => x.status === "taught")) {
    const day = localDay(s.startsAt);
    for (const ce of classEnrolments.filter(
      (x) => x.classId === s.classId && x.joinedOn <= day && (x.leftOn === null || x.leftOn >= day),
    )) {
      const status = rng.weighted<AttendanceStatus>([["present", 8], ["late", 1], ["absent", 1], ["excused", 1]]);
      attendance.push({
        classSessionId: s.id,
        classId: s.classId,
        branchId: s.branchId,
        classEnrolmentId: ce.id,
        studentId: ce.studentId,
        status,
        note: status === "excused" ? "Phụ huynh báo nghỉ (mẫu)" : null,
      });
    }
  }
  return { rooms, holidays, teachers, classes, sessions, classEnrolments, attendance, ...makeCare(t, courses, classes, sessions, classEnrolments) };
}

/** Plain topic names for the seed lessons (the screens add "Bài n" themselves; fake, generic topics). */
const SEED_LESSON_TOPICS = [
  "Chào hỏi và giới thiệu bản thân",
  "Gia đình và bạn bè",
  "Số đếm và màu sắc",
  "Trường học và đồ dùng học tập",
  "Thức ăn và đồ uống",
  "Động vật quanh em",
  "Thời tiết và các mùa",
  "Đồ chơi và sở thích",
  "Ngôi nhà và các phòng",
  "Nghề nghiệp",
  "Đi chợ và mua sắm",
  "Kỳ nghỉ và du lịch",
];

/** Lessons per seed syllabus: fewer than every course's session count (the editor's warning case). */
export const SEED_SYLLABUS_LESSONS = 12;

/**
 * Student care for one tenant (#73), fully deterministic (no random stream): a syllabus of
 * SEED_SYLLABUS_LESSONS lessons per course; sessions numbered up to that linked to the lesson
 * with their number (sets `syllabusLessonId` on the sessions); a lesson report with one
 * exercise for each linked taught session (the last one of each class partly covered); and per
 * branch one recorded absence (staff, the next session of the branch's first class) and one
 * needing review (Zalo, a date range from the next session of its second class).
 */
function makeCare(
  t: "a" | "b",
  courses: SeedCourse[],
  classes: SeedClass[],
  sessions: SeedSession[],
  classEnrolments: SeedClassEnrolment[],
): Pick<SeedSchedule, "syllabi" | "syllabusLessons" | "lessonReports" | "exercises" | "absenceReports"> {
  const syllabi: SeedSyllabus[] = courses.map((c, i) => ({ id: careId(t, CARE_KIND.syllabus, i + 1), courseId: c.id }));
  const syllabusLessons: SeedSyllabusLesson[] = syllabi.flatMap((sy, i) =>
    Array.from({ length: SEED_SYLLABUS_LESSONS }, (_, k) => ({
      id: careId(t, CARE_KIND.lesson, i * 100 + k + 1),
      syllabusId: sy.id,
      courseId: sy.courseId,
      sequenceNo: k + 1,
      title: SEED_LESSON_TOPICS[k % SEED_LESSON_TOPICS.length],
      vocabulary: `Từ vựng mẫu của bài ${k + 1}`,
      grammar: `Ngữ pháp mẫu của bài ${k + 1}`,
      skills: "Nghe, nói",
      materials: [{ label: "Tài liệu mẫu", url: `https://example.com/tai-lieu/bai-${k + 1}` }],
      plannedExercises: [{ title: `Bài tập ${k + 1}`, instructions: "Làm bài trong sách (mẫu)" }],
    })),
  );
  const lessonOf = (courseId: string, n: number) =>
    syllabusLessons.find((l) => l.courseId === courseId && l.sequenceNo === n) ?? null;
  for (const s of sessions) {
    const c = classes.find((x) => x.id === s.classId)!;
    s.syllabusLessonId = lessonOf(c.courseId, s.sequenceNo)?.id ?? null;
  }

  const lessonReports: SeedLessonReport[] = [];
  const exercises: SeedExercise[] = [];
  for (const c of classes) {
    const taught = sessions.filter((s) => s.classId === c.id && s.status === "taught" && s.syllabusLessonId !== null);
    taught.forEach((s, i) => {
      const lesson = syllabusLessons.find((l) => l.id === s.syllabusLessonId)!;
      const partial = i === taught.length - 1;
      const report: SeedLessonReport = {
        id: careId(t, CARE_KIND.report, lessonReports.length + 1),
        branchId: s.branchId,
        classSessionId: s.id,
        classId: s.classId,
        syllabusLessonId: lesson.id,
        coverage: partial ? "partial" : "full",
        topic: lesson.title,
        coveredContent: { vocabulary: lesson.vocabulary, grammar: lesson.grammar, skills: lesson.skills },
        carryOver: partial ? { grammar: lesson.grammar } : null,
        teacherNote: i === 0 ? "Lớp học sôi nổi (mẫu)" : null,
      };
      lessonReports.push(report);
      exercises.push({
        id: careId(t, CARE_KIND.exercise, exercises.length + 1),
        branchId: s.branchId,
        lessonReportId: report.id,
        classSessionId: s.id,
        title: lesson.plannedExercises[0].title,
        instructions: lesson.plannedExercises[0].instructions,
        dueDate: addDays(localDay(s.startsAt), 2),
      });
    });
  }

  const absenceReports: SeedAbsenceReport[] = [];
  for (const branchId of [...new Set(classes.map((c) => c.branchId))]) {
    // The first two classes of the branch with a student still on the roster: a recorded report
    // for the next session of the first, one needing review (a week from the next session) in
    // the second.
    const withRoster = classes
      .filter((c) => c.branchId === branchId)
      .map((c) => ({
        c,
        student: classEnrolments.find((ce) => ce.classId === c.id && ce.leftOn === null)?.studentId,
        next: sessions.find((s) => s.classId === c.id && s.status === "scheduled"),
      }))
      .filter((x) => x.student !== undefined && x.next !== undefined);
    const [first, second] = withRoster;
    if (first) {
      const day = localDay(first.next!.startsAt);
      absenceReports.push({
        id: careId(t, CARE_KIND.absence, absenceReports.length + 1),
        branchId,
        studentId: first.student!,
        fromDate: day,
        toDate: day,
        classSessionId: first.next!.id,
        reason: "Ốm (mẫu)",
        source: "staff",
        status: "recorded",
        originalMessage: null,
      });
    }
    if (second) {
      const day = localDay(second.next!.startsAt);
      absenceReports.push({
        id: careId(t, CARE_KIND.absence, absenceReports.length + 1),
        branchId,
        studentId: second.student!,
        fromDate: day,
        toDate: addDays(day, 6),
        classSessionId: null,
        reason: null,
        source: "zalo",
        status: "needs_review",
        originalMessage: "Cháu xin nghỉ mấy buổi tới ạ (tin nhắn mẫu)",
      });
    }
  }
  return { syllabi, syllabusLessons, lessonReports, exercises, absenceReports };
}

/**
 * Fake students, guardians, courses and enrolments for one tenant. Branch 1 gets the even
 * students, branch 2 the odd ones, so branch-scoping tests always find rows in both.
 */
function makeRecords(rng: Rng, t: "a" | "b", [b1, b2]: string[], users: SeedUser[]): SeedRecords {
  const T = t.toUpperCase();
  const byRole = (role: StaffRole) => users.find((u) => u.role === role)!.id;
  const courses: SeedCourse[] = [
    { name: "Tiếng Anh Thiếu nhi 1", level: "Starters", billingUnit: "sessions", sessionCount: 24, monthCount: null, sessionMinutes: 90, branchIds: [b1, b2] },
    { name: "Giao tiếp B1", level: "B1", billingUnit: "sessions", sessionCount: 36, monthCount: null, sessionMinutes: 90, branchIds: [b1] },
    { name: "Luyện thi theo tháng", level: "B2", billingUnit: "months", sessionCount: null, monthCount: 3, sessionMinutes: 120, branchIds: [b2] },
  ].map((c, i) => ({
    ...c,
    billingUnit: c.billingUnit as BillingUnit,
    id: recId(t, RECORD_KIND.course, i + 1),
    name: `${c.name} (Mẫu ${T})`,
    feeVnd: rng.int(20, 60) * 100_000,
  }));

  const people = fakeStudents(rng, 12, t === "a" ? 0 : 500);
  const guardians: SeedGuardian[] = [];
  const guardianByPhone = new Map<string, SeedGuardian>();
  const students: SeedStudent[] = [];
  const studentGuardians: SeedStudentGuardian[] = [];
  const enrolments: SeedEnrolment[] = [];
  const importJobId = recId(t, RECORD_KIND.importJob, 1);
  const importRows: SeedImport["rows"] = [];

  people.forEach((p, i) => {
    let g = guardianByPhone.get(p.parentPhone);
    if (!g) {
      g = { id: recId(t, RECORD_KIND.guardian, guardians.length + 1), fullName: `${p.parentName} ${FAKE_MARK}`, phone: p.parentPhone };
      guardians.push(g);
      guardianByPhone.set(p.parentPhone, g);
    }
    const branchId = i % 2 === 0 ? b1 : b2;
    const status: StudentStatus = i === people.length - 1 ? "left" : i % 5 === 3 ? "lead" : "enrolled";
    // The first two branch-1 students came in through the sample import job.
    const imported = branchId === b1 && i < 4;
    const course = courses.find((c) => c.branchIds.includes(branchId) && (i % 3 === 0 || c.branchIds.length === 1)) ?? courses[0];
    const grade = 2026 - Number(p.dateOfBirth.slice(0, 4)) - 5;
    const s: SeedStudent = {
      id: recId(t, RECORD_KIND.student, i + 1),
      branchId,
      studentCode: `HV${T}${String(i + 1).padStart(4, "0")}`,
      status,
      leavingReason: status === "left" ? "moved" : null,
      fullName: `${p.fullName} ${FAKE_MARK}`,
      dateOfBirth: p.dateOfBirth,
      school: p.school,
      grade: grade >= 1 ? `Lớp ${grade}` : "Mầm non",
      level: status === "lead" ? null : course.level,
      learningGoal: rng.pick(GOALS),
      importJobId: imported ? importJobId : null,
    };
    students.push(s);
    studentGuardians.push({ studentId: s.id, guardianId: g.id, relationship: RELATION[p.parentRelation], isPrimary: true });
    if (status !== "lead") {
      const enrolmentId = recId(t, RECORD_KIND.enrolment, enrolments.length + 1);
      enrolments.push({
        id: enrolmentId,
        branchId,
        studentId: s.id,
        courseId: course.id,
        startDate: p.enrolledOn,
        sessionsPurchased: course.sessionCount,
        // Most pay the course fee; every fourth, and one at branch 1, have an owner-agreed lower
        // price: the seeded promotion's discount (#75).
        agreedPriceVnd: i % 4 === 1 || i === 6 ? course.feeVnd - 200_000 : course.feeVnd,
        salespersonUserId: imported ? null : byRole("sales"),
        source: imported ? "import" : "manual",
        importJobId: imported ? importJobId : null,
      });
    }
    if (imported) {
      importRows.push({
        id: recId(t, RECORD_KIND.importRow, importRows.length + 1),
        rowNumber: importRows.length + 2, // row 1 holds the headers
        studentId: s.id,
        guardianId: g.id,
        data: { studentFullName: s.fullName, dateOfBirth: s.dateOfBirth, parentFullName: g.fullName, parentPhone: g.phone },
      });
    }
  });

  const owner = byRole("owner");
  const consents: SeedConsent[] = students.slice(0, 3).flatMap((s, i): SeedConsent[] => {
    const guardianId = studentGuardians.find((l) => l.studentId === s.id)!.guardianId;
    const base = { studentId: s.id, guardianId, recordedByUserId: owner };
    return i === 2
      ? [{ ...base, scope: "messages", decision: "withdrawn", note: "Ghi chú mẫu (FAKE)" }]
      : [{ ...base, scope: "messages", decision: "granted" }, { ...base, scope: "data_use", decision: "granted" }];
  });

  // One paid instalment per branch (#72), on the branch's last manual enrolment: imported
  // enrolments stay without payments so the sample import can still be undone (defaults row 18).
  const payments: SeedPayment[] = [b1, b2].map((b, i) => {
    const e = enrolments.filter((x) => x.branchId === b && x.source === "manual").at(-1)!;
    const first = Math.floor(e.agreedPriceVnd / 2 / 1000) * 1000;
    const later = new Date(`${e.startDate}T00:00:00Z`);
    later.setUTCDate(later.getUTCDate() + 30);
    return {
      enrolmentId: e.id,
      branchId: b,
      idempotencyKey: `00000000-0000-4000-800c-0000000${t}${String(i + 1).padStart(4, "0")}`,
      method: i === 0 ? "cash" : "bank_transfer",
      instalments: [
        { sequence: 1, dueDate: e.startDate, amountVnd: first },
        { sequence: 2, dueDate: later.toISOString().slice(0, 10), amountVnd: e.agreedPriceVnd - first },
      ],
    };
  });

  // Slice D (#75): one active promotion at both branches (the discount of the enrolments with a
  // lower agreed price, all manual ones), one branch-1 draft for the first course, and a
  // pipeline row for every lead.
  const promoId = (n: number) => `00000000-0000-4000-800d-0000000${t}${String(n).padStart(4, "0")}`;
  const promotions: SeedPromotion[] = [
    {
      id: promoId(1),
      name: `Ưu đãi khai giảng (Mẫu ${T})`,
      discountType: "amount",
      percentBp: null,
      amountVnd: 200_000,
      allCourses: true,
      courseIds: [],
      branchIds: [b1, b2],
      validFrom: "2026-01-01",
      combinable: false,
      status: "active",
    },
    {
      id: promoId(2),
      name: `Giảm học phí mùa hè (Mẫu ${T})`,
      discountType: "percent",
      percentBp: 1000,
      amountVnd: null,
      allCourses: false,
      courseIds: [courses[0].id],
      branchIds: [b1],
      validFrom: "2026-01-01",
      combinable: true,
      status: "draft",
    },
  ];
  const discounts = enrolments
    .filter((e) => e.source === "manual" && e.agreedPriceVnd < courses.find((c) => c.id === e.courseId)!.feeVnd)
    .map((e) => ({ enrolmentId: e.id, branchId: e.branchId, promotionId: promotions[0].id, amountVnd: 200_000 }));
  const leads: SeedLead[] = students
    .filter((s) => s.status === "lead")
    .map((s, i) => ({
      studentId: s.id,
      branchId: s.branchId,
      sourceKey: i % 2 === 0 ? "facebook" : "walk_in",
      nextFollowUpDate: "2026-12-15",
      moveTo: s.branchId === b1 ? "placement_test" : null,
      // Branch 1 has no sales user: its lead stays unassigned, but the pointer row exists.
      roundRobin: true,
    }));

  // Week 4 of slice D (#117): referrals, vouchers, gifts, discount requests, targets and
  // commission rules and statements, one of each (at least) per branch.
  const sales = byRole("sales");
  const referralGuardian = (studentId: string) =>
    guardians.find(
      (g) =>
        !studentGuardians.some((l) => l.guardianId === g.id && l.studentId === studentId) &&
        !studentGuardians.some((l) => l.guardianId === g.id && students.find((x) => x.id === l.studentId)!.importJobId !== null),
    )!.id;
  const referrals = leads.map((l) => ({ studentId: l.studentId, branchId: l.branchId, referringGuardianId: referralGuardian(l.studentId) }));
  const growthId = (n: number) => `00000000-0000-4000-800d-0001000${t}${String(n).padStart(4, "0")}`;
  const vouchers = [b1, b2].map((b, i) => ({
    id: growthId(i + 1),
    branchId: b,
    code: `MAU${T}-CN${i + 1}`,
    discountType: (i === 0 ? "amount" : "percent") as "amount" | "percent",
    percentBp: i === 0 ? null : 500,
    amountVnd: i === 0 ? 100_000 : null,
    expiresOn: "2027-12-31",
    usageLimit: 10,
  }));
  const gifts = payments.map((p, i) => ({
    enrolmentId: p.enrolmentId,
    branchId: p.branchId,
    description: i === 0 ? "Sách giáo trình (mẫu)" : "Balo (mẫu)",
    valueVnd: i === 0 ? 150_000 : null,
    voucherId: i === 0 ? vouchers[0].id : null,
  }));
  const discountRequests = payments.map((p) => ({
    enrolmentId: p.enrolmentId,
    branchId: p.branchId,
    requestedAmountVnd: 300_000,
    reason: "Gia đình có hai con học tại trung tâm (mẫu)",
  }));
  const salesTargets = [
    { branchId: b1, month: "2026-12-01", salesUserId: null, revenueTargetVnd: 50_000_000, enrolmentTarget: 10 },
    { branchId: b2, month: "2026-12-01", salesUserId: sales, revenueTargetVnd: 30_000_000, enrolmentTarget: 6 },
  ];
  const commissionRules = [
    ...[b1, b2].map((b, i) => ({
      id: growthId(10 + i),
      branchId: b,
      kind: "percent" as const,
      percentBp: 500,
      amountVnd: null,
      enrolmentKind: "any" as const,
      fromMonth: "2026-01-01",
    })),
    { id: growthId(20), branchId: b2, kind: "fixed_per_enrolment" as const, percentBp: null, amountVnd: 100_000, enrolmentKind: "new" as const, fromMonth: "2026-01-01" },
  ];
  const statementsSalesId = users.filter((u) => u.role === "sales")[1].id;
  const commissionStatements = [b1, b2].map((b) => ({ branchId: b, salesUserId: statementsSalesId, periodMonth: "2020-01-01" }));

  const portalGuardian = guardians[0];
  const schedule = makeSchedule(
    createRng(deriveSeed(rng.int(0, 2 ** 31), `schedule-${t}`)),
    t,
    [b1, b2],
    users,
    courses,
    students,
    enrolments,
  );
  const week4 = makeWeek4(t, [b1, b2], users, courses, guardians, students, studentGuardians, enrolments, payments);
  const pay = makePay(t, [b1, b2], courses, students, schedule);
  // Fixed values, no rng draw, so every other seeded value stays as it was.
  const duplicateName = `Phụ huynh nhập hai lần ${FAKE_MARK}`;
  const guardianMerge: SeedGuardianMerge = {
    kept: { id: recId(t, RECORD_KIND.guardian, 9001), fullName: duplicateName, phone: fakePhone(990_000 + (t === "a" ? 0 : 10)) },
    merged: { id: recId(t, RECORD_KIND.guardian, 9002), fullName: duplicateName, phone: fakePhone(990_001 + (t === "a" ? 0 : 10)) },
  };
  return {
    week4,
    pay,
    guardianMerge,
    growth: {
      promotions,
      discounts,
      leads,
      referrals,
      vouchers,
      gifts,
      discountRequests,
      salesTargets,
      commissionRules,
      commissionStatements,
    },
    schedule,
    courses,
    guardians,
    students,
    studentGuardians,
    enrolments,
    payments,
    consents,
    importJob: {
      job: {
        id: importJobId,
        branchId: b1,
        createdBy: byRole("owner"),
        fileKey: `imports/sample-${t}/danh-sach-mau.xlsx`,
        fileName: "danh-sach-mau.xlsx",
        headers: ["Họ tên học viên", "Ngày sinh", "Họ tên phụ huynh", "SĐT phụ huynh"],
        mapping: ["studentFullName", "dateOfBirth", "parentFullName", "parentPhone"],
        headerSignature: "ho ten hoc vien|ngay sinh|ho ten phu huynh|sdt phu huynh",
      },
      rows: importRows,
    },
    draftImport: {
      job: {
        id: recId(t, RECORD_KIND.importJob, 2),
        branchId: b2,
        createdBy: byRole("owner"),
        fileKey: `imports/sample-${t}/danh-sach-cho-xu-ly.csv`,
        fileName: "danh-sach-cho-xu-ly.csv",
        headers: ["Họ tên học viên", "SĐT phụ huynh"],
        headerSignature: "ho ten hoc vien|sdt phu huynh",
        mapping: ["studentFullName", "parentPhone"],
      },
      rows: [1, 2].map((n) => {
        const p = fakeName(rng);
        return {
          id: recId(t, RECORD_KIND.importRow, importRows.length + n),
          rowNumber: n + 1,
          data: { studentFullName: `${p.fullName} ${FAKE_MARK}`, parentPhone: `01000005${t === "a" ? 1 : 2}${n}` },
        };
      }),
    },
    portalAccount: {
      id: recId(t, RECORD_KIND.portal, 1),
      guardianId: portalGuardian.id,
      phone: portalGuardian.phone,
      studentIds: studentGuardians.filter((l) => l.guardianId === portalGuardian.id).map((l) => l.studentId),
    },
  };
}

/**
 * Week-4 rows (#114). Uses its own random stream, so the records above do not change. Appends
 * its two students, guardians and enrolments to the record lists (the seed inserts them with the
 * others); they are created after the schedule, so no class has them.
 */
function makeWeek4(
  t: "a" | "b",
  [b1, b2]: string[],
  users: SeedUser[],
  courses: SeedCourse[],
  guardians: SeedGuardian[],
  students: SeedStudent[],
  studentGuardians: SeedStudentGuardian[],
  enrolments: SeedEnrolment[],
  payments: SeedPayment[],
): SeedWeek4 {
  const T = t.toUpperCase();
  const rng = createRng(deriveSeed(DEFAULT_SEED, `week4-${t}`));
  const byRole = (role: StaffRole) => users.find((u) => u.role === role)!.id;
  const [starters, b1Course, monthly] = courses;
  const people = fakeStudents(rng, 2, t === "a" ? 50 : 550);
  const key = (n: number) => `00000000-0000-4000-800d-0000000${t}${String(n).padStart(4, "0")}`;
  const transfers = [b1, b2].map((branchId, i): SeedWeek4["transfers"][number] => {
    const p = people[i];
    // Siblings share a parent (fakeStudents), so a guardian may already be there.
    let g = guardians.find((x) => x.phone === p.parentPhone);
    if (!g) {
      g = { id: recId(t, RECORD_KIND.guardian, guardians.length + 1), fullName: `${p.parentName} ${FAKE_MARK}`, phone: p.parentPhone };
      guardians.push(g);
    }
    const s: SeedStudent = {
      id: recId(t, RECORD_KIND.student, students.length + 1),
      branchId,
      studentCode: `HV${T}${String(students.length + 1).padStart(4, "0")}`,
      status: "enrolled",
      leavingReason: null,
      fullName: `${p.fullName} ${FAKE_MARK}`,
      dateOfBirth: p.dateOfBirth,
      school: p.school,
      grade: "Lớp 5",
      level: starters.level,
      learningGoal: GOALS[0],
      importJobId: null,
    };
    students.push(s);
    studentGuardians.push({ studentId: s.id, guardianId: g.id, relationship: RELATION[p.parentRelation], isPrimary: true });
    const e: SeedEnrolment = {
      id: recId(t, RECORD_KIND.enrolment, enrolments.length + 1),
      branchId,
      studentId: s.id,
      courseId: starters.id,
      startDate: "2026-10-01",
      sessionsPurchased: starters.sessionCount,
      agreedPriceVnd: starters.feeVnd,
      salespersonUserId: byRole("sales"),
      source: "manual",
      importJobId: null,
    };
    enrolments.push(e);
    // The enrolment the transfer creates (app_transfer_enrolment step 3), listed with the others.
    const to = branchId === b1 ? b1Course : monthly;
    const n: SeedEnrolment = {
      id: recId(t, RECORD_KIND.enrolment, enrolments.length + 1),
      branchId,
      studentId: s.id,
      courseId: to.id,
      startDate: "2026-11-23",
      sessionsPurchased: to.sessionCount,
      agreedPriceVnd: to.feeVnd,
      salespersonUserId: byRole("sales"),
      source: "manual",
      importJobId: null,
    };
    enrolments.push(n);
    return {
      fromEnrolmentId: e.id,
      toEnrolmentId: n.id,
      branchId,
      transferOn: "2026-11-20",
      reason: "Đổi sang khóa phù hợp trình độ (mẫu)",
      idempotencyKey: key(i + 1),
      pause: { startsOn: "2027-01-04", endsOn: "2027-01-24", reason: "Gia đình đi xa (mẫu)" },
      // Owner at branch 1: tests delete the branch manager's user (tenancy.test.ts).
      task: { assignedUserId: branchId === b1 ? byRole("owner") : byRole("sales"), dueOn: "2027-02-15" },
    };
  });
  const refunds = payments.map((p, i) => ({
    enrolmentId: p.enrolmentId,
    branchId: p.branchId,
    amountVnd: 100_000,
    effectiveOn: "2026-11-25",
    reason: "Hoàn một phần học phí (mẫu)",
    idempotencyKey: key(i + 11),
  }));
  // Students who change branch (#273): enrolled at one branch, moved to the other by a transfer.
  const movers = fakeStudents(rng, 2, t === "a" ? 60 : 560);
  const moves = [b1, b2].map((branchId, i): SeedWeek4["moves"][number] => {
    const p = movers[i];
    let g = guardians.find((x) => x.phone === p.parentPhone);
    if (!g) {
      g = { id: recId(t, RECORD_KIND.guardian, guardians.length + 1), fullName: `${p.parentName} ${FAKE_MARK}`, phone: p.parentPhone };
      guardians.push(g);
    }
    const s: SeedStudent = {
      id: recId(t, RECORD_KIND.student, students.length + 1),
      branchId,
      studentCode: `HV${T}${String(students.length + 1).padStart(4, "0")}`,
      status: "enrolled",
      leavingReason: null,
      fullName: `${p.fullName} ${FAKE_MARK}`,
      dateOfBirth: p.dateOfBirth,
      school: p.school,
      grade: "Lớp 4",
      level: starters.level,
      learningGoal: GOALS[0],
      importJobId: null,
    };
    students.push(s);
    studentGuardians.push({ studentId: s.id, guardianId: g.id, relationship: RELATION[p.parentRelation], isPrimary: true });
    const e: SeedEnrolment = {
      id: recId(t, RECORD_KIND.enrolment, enrolments.length + 1),
      branchId,
      studentId: s.id,
      courseId: starters.id,
      startDate: "2026-09-07",
      sessionsPurchased: starters.sessionCount,
      agreedPriceVnd: starters.feeVnd,
      salespersonUserId: byRole("sales"),
      source: "manual",
      importJobId: null,
    };
    enrolments.push(e);
    return {
      studentId: s.id,
      fromEnrolmentId: e.id,
      fromBranchId: branchId,
      toBranchId: branchId === b1 ? b2 : b1,
      courseId: starters.id,
      transferOn: "2026-11-16",
      priceReleasedVnd: e.agreedPriceVnd,
      reason: "Chuyển sang cơ sở gần nhà (mẫu)",
      idempotencyKey: key(i + 3),
    };
  });
  return { transfers, refunds, moves };
}

/**
 * The seeded students as they are at the end of the seed: a student moved by one of the seed's
 * branch transfers (`week4.moves`, #273) is at the branch they moved to. `records.students` keeps
 * the branch each student was created at.
 */
export function studentsAfterMoves(t: SeedTenant): SeedStudent[] {
  return t.records.students.map((s) => {
    const m = t.records.week4.moves.find((x) => x.studentId === s.id);
    return m ? { ...s, branchId: m.toBranchId } : s;
  });
}

/** The two seed tenants for a seed value. Same seed, same data. */
export function buildSeedTenants(seed = DEFAULT_SEED): [SeedTenant, SeedTenant] {
  return [
    makeTenant(createRng(deriveSeed(seed, "tenant-a")), "a", "#1d4ed8"),
    makeTenant(createRng(deriveSeed(seed, "tenant-b")), "b", "#047857"),
  ];
}

/** The seed teacher's own leave request (one part per branch); the seed submits it and demo scripts look it up. */
export const SEED_LEAVE_STARTS_ON = "2027-01-11";
export const SEED_LEAVE_ENDS_ON = "2027-01-15";

export const SEED_TENANTS = buildSeedTenants();

/**
 * Sign-in password of every seeded staff user in the two fake centers (mau-a, mau-b), for
 * local development and e2e tests only. Obviously fake and public; never used for a real
 * center (real accounts get no password from the seed). Because it is public, the seed refuses
 * to run against a non-local database unless ALLOW_FAKE_SEED=1 (seed-guard.mts).
 */
export const SEED_PASSWORD = "MatKhauMau#2026";

/**
 * Example tenant settings: registered keys (src/lib/settings/registry.ts, ADR 0013) with
 * non-commercial values, only settings that no code reads yet (the DB tests rely on the
 * defaults of the others). The travel buffer equals its default (shown as "default" on Center
 * rules); make-up credits expire after 90 days, so the screen has one changed value.
 * The import limit (#575, support only) is raised: the Playwright suite runs every import as a few users.
 * tests/db/tenant-settings.test.ts checks every key is registered and valid.
 */
export const SEED_SETTINGS: Record<string, unknown> = {
  "schedule.travel_buffer_minutes": 30,
  "makeup.credit_valid_days": 90,
  "limits.import_max": 2000,
};

/**
 * Settings only one center has, by subdomain (#136): center A agrees to AI reading absence messages, B does not.
 * Both are on no screen (support only).
 */
export const SEED_CENTER_SETTINGS: Readonly<Record<string, Record<string, unknown>>> = {
  "mau-a": { "absence.ai_enabled": true },
};

/** Every setting row the seed stores for a center. */
export function seedSettingsOf(t: { subdomain: string }): Record<string, unknown> {
  return { ...SEED_SETTINGS, ...SEED_CENTER_SETTINGS[t.subdomain] };
}

/** Teacher pay and waiting lists (#116, 0087); see SeedPay. */
function makePay(t: "a" | "b", [b1, b2]: string[], courses: SeedCourse[], students: SeedStudent[], schedule: SeedSchedule): SeedPay {
  const payId = (n: number) => `00000000-0000-4000-800e-0001000${t}${String(n).padStart(4, "0")}`;
  const [t1, t2, t3] = schedule.teachers;
  const courseAtB2 = courses.find((c) => c.branchIds.includes(b2))!;
  const rates: SeedPay["rates"] = [
    ...[b1, b2].map((b, i) => ({
      id: payId(1 + i),
      branchId: b,
      teacherId: t1.id,
      unit: "per_session" as const,
      amountVnd: 250_000,
      courseId: null,
      level: null,
      effectiveFrom: "2020-01-01",
    })),
    { id: payId(3), branchId: b1, teacherId: t2.id, unit: "per_hour", amountVnd: 180_000, courseId: null, level: t2.levels[0], effectiveFrom: "2020-01-01" },
    { id: payId(4), branchId: b2, teacherId: t3.id, unit: "per_session", amountVnd: 220_000, courseId: courseAtB2.id, level: null, effectiveFrom: "2020-01-01" },
  ];
  const periods: SeedPay["periods"] = [
    { id: payId(11), startsOn: "2020-01-01", endsOn: "2020-01-31", approve: true },
    { id: payId(12), startsOn: "2020-02-01", endsOn: "2020-02-29", approve: false },
  ];
  const statements: SeedPay["statements"] = [
    { id: payId(21), branchId: b1, periodId: periods[0].id, teacherId: t1.id, approve: true },
    { id: payId(22), branchId: b2, periodId: periods[0].id, teacherId: t1.id, approve: true },
    { id: payId(23), branchId: b1, periodId: periods[0].id, teacherId: t2.id, approve: true },
    { id: payId(24), branchId: b2, periodId: periods[0].id, teacherId: t3.id, approve: true },
    { id: payId(25), branchId: b1, periodId: periods[1].id, teacherId: t1.id, approve: false },
    { id: payId(26), branchId: b2, periodId: periods[1].id, teacherId: t3.id, approve: false },
  ];
  const notes = ["Thưởng chuyên cần (mẫu)", "Phụ cấp đi lại (mẫu)", "Trừ đi muộn (mẫu)"];
  const lines: SeedPay["lines"] = statements.map((s, i) => ({
    id: payId(31 + i),
    branchId: s.branchId,
    statementId: s.id,
    teacherId: s.teacherId,
    amountVnd: i % 3 === 2 ? -50_000 : 100_000 * (1 + (i % 2)),
    note: notes[i % 3],
  }));
  const waitingList: SeedPay["waitingList"] = [b1, b2].map((b, i) => ({
    id: payId(41 + i),
    branchId: b,
    classId: schedule.classes.find((c) => c.branchId === b)!.id,
    studentId: students.find((s) => s.branchId === b && s.status !== "left")!.id,
    note: i === 0 ? "Chờ lớp buổi tối (mẫu)" : null,
  }));
  return { rates, periods, statements, lines, waitingList };
}

/**
 * The first class-roster row of a branch whose student belongs to that branch: the seed's "first rostered
 * student of the branch". The seeded class test result (seedStudentCare) is written for this student, and the
 * design capture (scripts/design/lib.mts) signs in as one of their guardians so "Kết quả học tập" is not empty.
 * One rule, here, so the two cannot drift apart.
 */
export function firstRosteredEnrolment(records: Pick<SeedRecords, "students" | "schedule">, branchId: string): SeedClassEnrolment | undefined {
  return records.schedule.classEnrolments.find((ce) => ce.branchId === branchId && records.students.find((s) => s.id === ce.studentId)?.branchId === branchId);
}
