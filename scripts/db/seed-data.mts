// Deterministic, obviously fake seed data for local development and the DB test suite.
// Never put real centers, people, phone numbers or prices here (public repository).
import type {
  BillingUnit,
  ConsentScope,
  GuardianRelationship,
  LeavingReason,
  StaffRole,
  StudentStatus,
} from "../../src/db/schema";
import { fakeName } from "../../src/lib/fake/names";
import { fakeStudents } from "../../src/lib/fake/people";
import { createRng, DEFAULT_SEED, deriveSeed, type Rng } from "../../src/lib/fake/random";

/** Marks every generated person as fake wherever their name is shown. */
export const FAKE_MARK = "(Mẫu)";

const id = (tenant: "a" | "b", n: string) => `00000000-0000-4000-8000-00000000${tenant}${n}`;
/** Ids for records: one "kind" digit per table, then a running number. */
const recId = (tenant: "a" | "b", kind: number, n: number) =>
  `00000000-0000-4000-800${kind}-0000000${tenant}${String(n).padStart(4, "0")}`;
const RECORD_KIND = { course: 1, guardian: 2, student: 3, enrolment: 4, importJob: 5, importRow: 6, portal: 7 };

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
export type SeedConsent = {
  studentId: string;
  guardianId: string;
  scope: ConsentScope;
  decision: "granted" | "withdrawn";
  recordedByUserId: string;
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
export type SeedPortalAccount = { id: string; guardianId: string; phone: string; studentIds: string[] };
export type SeedRecords = {
  courses: SeedCourse[];
  guardians: SeedGuardian[];
  students: SeedStudent[];
  studentGuardians: SeedStudentGuardian[];
  enrolments: SeedEnrolment[];
  consents: SeedConsent[];
  importJob: SeedImport;
  portalAccount: SeedPortalAccount;
};

function makeTenant(rng: Rng, t: "a" | "b", color: string): SeedTenant {
  const T = t.toUpperCase();
  const b1 = id(t, "011");
  const b2 = id(t, "012");
  // IDs, emails and branches stay fixed whatever the seed, so tests and sign-in can rely on
  // them; only the generated names change with the seed.
  const user = (n: string, role: StaffRole, branchIds: string[]): SeedUser => ({
    id: id(t, n),
    role,
    email: `${role.replace("_", ".")}@mau-${t}.example`,
    fullName: `${fakeName(rng).fullName} ${FAKE_MARK}`,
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
  ];
  return {
    id: id(t, "000"),
    subdomain: `mau-${t}`,
    name: `Trung tâm Mẫu ${T}`,
    primaryColor: color,
    branches: [
      { id: b1, code: "CS1", name: `Cơ sở 1 (Mẫu ${T})` },
      { id: b2, code: "CS2", name: `Cơ sở 2 (Mẫu ${T})` },
    ],
    users,
    records: makeRecords(rng, t, [b1, b2], users),
  };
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
        // Most pay the course fee; every fourth has an owner-agreed lower price.
        agreedPriceVnd: i % 4 === 1 ? course.feeVnd - 200_000 : course.feeVnd,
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
      ? [{ ...base, scope: "messages", decision: "withdrawn" }]
      : [{ ...base, scope: "messages", decision: "granted" }, { ...base, scope: "data_use", decision: "granted" }];
  });

  const portalGuardian = guardians[0];
  return {
    courses,
    guardians,
    students,
    studentGuardians,
    enrolments,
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
    portalAccount: {
      id: recId(t, RECORD_KIND.portal, 1),
      guardianId: portalGuardian.id,
      phone: portalGuardian.phone,
      studentIds: studentGuardians.filter((l) => l.guardianId === portalGuardian.id).map((l) => l.studentId),
    },
  };
}

/** The two seed tenants for a seed value. Same seed, same data. */
export function buildSeedTenants(seed = DEFAULT_SEED): [SeedTenant, SeedTenant] {
  return [
    makeTenant(createRng(deriveSeed(seed, "tenant-a")), "a", "#1d4ed8"),
    makeTenant(createRng(deriveSeed(seed, "tenant-b")), "b", "#047857"),
  ];
}

export const SEED_TENANTS = buildSeedTenants();

/**
 * Sign-in password of every seeded staff user in the two fake centers (mau-a, mau-b), for
 * local development and e2e tests only. Obviously fake and public; never used for a real
 * center (real accounts get no password from the seed). Because it is public, the seed refuses
 * to run against a non-local database unless ALLOW_FAKE_SEED=1 (seed-guard.mts).
 */
export const SEED_PASSWORD = "MatKhauMau#2026";

/** Example tenant settings (non-commercial defaults from docs/decisions/defaults.md). */
export const SEED_SETTINGS: Record<string, unknown> = {
  "schedule.travel_buffer_minutes": 30,
  "care.quiet_hours": { start: "21:00", end: "07:00" },
};
