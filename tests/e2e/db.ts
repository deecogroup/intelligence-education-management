// Database access for end-to-end checks (audit entries) and clean-up of test data, as the APP
// role with the owner's context of a seed center: RLS applies as in the app. Uses DATABASE_URL from the
// environment or .env.local (playwright.config.ts loads it).
import { hash } from "@node-rs/argon2";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { createDb } from "../../src/db/client";
import { anonymousContext } from "../../src/db/context";
import { withTenant } from "../../src/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

export const SEED = { A: SEED_TENANTS[0], B: SEED_TENANTS[1] };
export type SeedCenter = (typeof SEED_TENANTS)[number];

export const seedUser = (t: SeedCenter, role: string) => t.users.find((u) => u.role === role)!;

type Tx = Parameters<Parameters<typeof withTenant>[1]>[0];

/** Runs `fn` in the owner's context of a seed center, as the APP role (RLS applies). */
async function asOwner<T>(t: SeedCenter, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is needed for end-to-end database checks (see .env.example)");
  const { db, close } = createDb(url, { max: 1 });
  try {
    const owner = seedUser(t, "owner");
    return await withTenant({ tenantId: t.id, userId: owner.id, role: "owner", branchIds: t.branches.map((b) => b.id) }, fn, db);
  } finally {
    await close();
  }
}

export type DeniedEntry = {
  branch_id: string | null;
  actor_user_id: string | null;
  entity_type: string;
  data: { permission?: string; role?: string } | null;
};

/** `permission.denied` entries of a user since `since`, newest first. */
export async function deniedEntriesOf(t: SeedCenter, userId: string, since: Date): Promise<DeniedEntry[]> {
  return asOwner(t, async (tx) =>
    (await tx.execute(sql`select branch_id, actor_user_id, entity_type, data from audit_log
      where action = 'permission.denied' and actor_user_id = ${userId} and occurred_at >= ${since.toISOString()}::timestamptz
      order by occurred_at desc`)) as unknown as DeniedEntry[],
  );
}

/**
 * A user agent unique to one test or one request. The app stores the user agent on every
 * audit entry, so entries can be attributed to exactly the requests that sent it: parallel
 * tests (phone and desktop projects, other specs signing in as the same seed user) can never
 * satisfy each other's audit checks. Letters only, so the audit's personal-data filter keeps it.
 */
export function auditMarker(): string {
  const letters = Array.from({ length: 16 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
  return `iem-e2e-audit-${letters}`;
}

export type TaggedDeniedEntry = DeniedEntry & { id: string; user_agent: string | null };

/** `permission.denied` entries of `userId` sent with user agent `userAgent` (auditMarker()), oldest first. */
export async function deniedEntriesTagged(t: SeedCenter, userId: string, userAgent: string): Promise<TaggedDeniedEntry[]> {
  return asOwner(t, async (tx) =>
    (await tx.execute(sql`select id::text, branch_id, actor_user_id, entity_type, data, user_agent from audit_log
      where action = 'permission.denied' and actor_user_id = ${userId} and user_agent = ${userAgent}
      order by id`)) as unknown as TaggedDeniedEntry[],
  );
}

/** Entries in `after` whose id is not in `before`. */
export function newEntries<T extends { id: string }>(before: T[], after: T[]): T[] {
  const seen = new Set(before.map((e) => e.id));
  return after.filter((e) => !seen.has(e.id));
}

/** Removes courses an end-to-end test created (exact names), with their offers and fees, as the owner. */
export async function deleteCoursesNamed(t: SeedCenter, names: string[]): Promise<void> {
  if (names.length === 0) return;
  await asOwner(t, async (tx) => {
    for (const name of names) {
      const ids = sql`(select id from course where tenant_id = ${t.id} and name = ${name})`;
      await tx.execute(sql`delete from course_fee where course_id in ${ids}`);
      await tx.execute(sql`delete from course_branch where course_id in ${ids}`);
      await tx.execute(sql`delete from course where tenant_id = ${t.id} and name = ${name}`);
    }
  });
}

/** Removes enrolments an end-to-end import created (one student, one start date), with their prices, as the owner. */
export async function deleteEnrolmentsOf(t: SeedCenter, studentId: string, startDate: string): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is needed for clean-up (see .env.example)");
  const { db, close } = createDb(url, { max: 1 });
  try {
    const owner = seedUser(t, "owner");
    await withTenant({ tenantId: t.id, userId: owner.id, role: "owner", branchIds: t.branches.map((b) => b.id) }, async (tx) => {
      // Prices go with their enrolment (cascade); import rows keep their history (enrolment_id set to null).
      await tx.execute(sql`delete from enrolment where tenant_id = ${t.id} and student_id = ${studentId} and start_date = ${startDate}::date`);
    }, db);
  } finally {
    await close();
  }
}

export type AuditEntry = { action: string; entity_type: string; entity_id: string | null; branch_id: string | null; data: Record<string, unknown> | null };

/** Audit entries with `action` written by a user since `since`, newest first. */
export async function auditEntriesOf(t: SeedCenter, userId: string, action: string, since: Date): Promise<AuditEntry[]> {
  return asOwner(t, async (tx) =>
    (await tx.execute(sql`select action, entity_type, entity_id, branch_id, data from audit_log
      where action = ${action} and actor_user_id = ${userId} and occurred_at >= ${since.toISOString()}::timestamptz
      order by occurred_at desc`)) as unknown as AuditEntry[],
  );
}

/** Removes rooms an end-to-end test created (exact names; unused rooms only). */
export async function deleteRoomsNamed(t: SeedCenter, names: string[]): Promise<void> {
  if (names.length === 0) return;
  await asOwner(t, async (tx) => {
    for (const name of names) await tx.execute(sql`delete from room where tenant_id = ${t.id} and name = ${name}`);
  });
}

/** Removes closures an end-to-end test created: by exact name, or EVERY closure (center-wide and branch) starting in `years`; pass only far-future test years. */
export async function deleteHolidays(t: SeedCenter, opts: { names?: string[]; years?: number[] }): Promise<void> {
  await asOwner(t, async (tx) => {
    for (const name of opts.names ?? []) await tx.execute(sql`delete from holiday where tenant_id = ${t.id} and name = ${name}`);
    for (const y of opts.years ?? []) {
      await tx.execute(sql`delete from holiday where tenant_id = ${t.id} and start_date between ${`${y}-01-01`}::date and ${`${y}-12-31`}::date`);
    }
  });
}

/** Adds a closure (fixture for an end-to-end test; remove with deleteHolidays, far-future years only). */
export async function insertHoliday(t: SeedCenter, input: { name: string; branchId: string | null; startDate: string; endDate?: string }): Promise<void> {
  await asOwner(t, (tx) =>
    tx.execute(sql`insert into holiday (tenant_id, branch_id, name, start_date, end_date)
      values (${t.id}, ${input.branchId}, ${input.name}, ${input.startDate}, ${input.endDate ?? input.startDate})`),
  );
}

/** Adds a teacher profile without a login (fixture for an end-to-end test; remove with deleteTeachersNamed). */
export async function insertTeacher(t: SeedCenter, input: { fullName: string; homeBranchId: string; branchIds: string[] }): Promise<void> {
  await asOwner(t, async (tx) => {
    const [row] = (await tx.execute(
      sql`insert into teacher (tenant_id, full_name, home_branch_id, employment_type) values (${t.id}, ${input.fullName}, ${input.homeBranchId}, 'part_time') returning id`,
    )) as unknown as { id: string }[];
    for (const b of new Set([input.homeBranchId, ...input.branchIds])) {
      await tx.execute(sql`insert into teacher_branch (tenant_id, teacher_id, branch_id) values (${t.id}, ${row.id}, ${b})`);
    }
  });
}

/** Removes teacher profiles an end-to-end test created (exact names; profiles without classes). */
export async function deleteTeachersNamed(t: SeedCenter, names: string[]): Promise<void> {
  if (names.length === 0) return;
  await asOwner(t, async (tx) => {
    for (const name of names) {
      const ids = sql`(select id from teacher where tenant_id = ${t.id} and full_name = ${name})`;
      await tx.execute(sql`delete from teacher_branch where teacher_id in ${ids}`);
      await tx.execute(sql`delete from teacher where tenant_id = ${t.id} and full_name = ${name}`);
    }
  });
}

/** Removes classes an end-to-end test created (exact codes; their patterns go with them). */
export async function deleteClassesCoded(t: SeedCenter, codes: string[]): Promise<void> {
  if (codes.length === 0) return;
  await asOwner(t, async (tx) => {
    for (const code of codes) await tx.execute(sql`delete from class where tenant_id = ${t.id} and code = ${code}`);
  });
}

export type RosterFixture = { classId: string; roomId: string; students: { id: string; enrolmentId: string; fullName: string; code: string }[] };

/**
 * Class roster fixture (issue #39): a room and an open class of `courseId` at `branchId`
 * (class teacher `teacherId`, started on `startDate`), and fake students with an active
 * enrolment in that course; the first `placed` of them already on the roster from the start
 * date. Remove with deleteRosterFixture.
 */
export async function insertRosterFixture(
  t: SeedCenter,
  input: { code: string; branchId: string; courseId: string; teacherId: string; startDate: string; max: number; roomCapacity: number; names: string[]; placed?: number },
): Promise<RosterFixture> {
  return asOwner(t, async (tx) => {
    const one = async <T,>(q: ReturnType<typeof sql>) => ((await tx.execute(q)) as unknown as T[])[0];
    const room = await one<{ id: string }>(
      sql`insert into room (tenant_id, branch_id, name, capacity) values (${t.id}, ${input.branchId}, ${`Phòng ${input.code}`}, ${input.roomCapacity}) returning id`,
    );
    const cls = await one<{ id: string }>(
      sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, room_id, start_date, max_students, status)
          values (${t.id}, ${input.branchId}, ${input.courseId}, ${input.code}, ${`Lớp ${input.code} (Mẫu)`}, ${input.teacherId}, ${room.id},
                  ${input.startDate}, ${input.max}, 'open') returning id`,
    );
    const students: RosterFixture["students"] = [];
    for (const [i, fullName] of input.names.entries()) {
      const code = `${input.code}-${i + 1}`.slice(0, 40);
      const s = await one<{ id: string }>(
        sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${t.id}, ${input.branchId}, ${code}, ${fullName}) returning id`,
      );
      const e = await one<{ id: string }>(
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date) values (${t.id}, ${input.branchId}, ${s.id}, ${input.courseId}, ${input.startDate}) returning id`,
      );
      if (i < (input.placed ?? 0)) {
        await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
          values (${t.id}, ${input.branchId}, ${cls.id}, ${e.id}, ${s.id}, ${input.startDate})`);
      }
      students.push({ id: s.id, enrolmentId: e.id, fullName, code });
    }
    return { classId: cls.id, roomId: room.id, students };
  });
}

/**
 * Removes a roster fixture: its roster rows, class, room, enrolments and students, and the
 * class.student_* audit entries the flows wrote for it (committed entries would block the
 * migration rollback tests). The audit entries are removed as the database owner with FORCE
 * RLS lifted inside one transaction (as the DB race test and session generation do), scoped
 * by tenant, action and class.
 */
export async function deleteRosterFixture(t: SeedCenter, f: RosterFixture | undefined): Promise<void> {
  if (!f) return;
  await asOwner(t, async (tx) => {
    // Attendance taken in the tests (#41) blocks deleting the roster rows and sessions.
    await tx.execute(sql`delete from attendance where class_id = ${f.classId}`);
    await tx.execute(sql`delete from class_enrolment where class_id = ${f.classId}`);
    await tx.execute(sql`delete from class where id = ${f.classId}`);
    await tx.execute(sql`delete from room where id = ${f.roomId}`);
    for (const s of f.students) {
      await tx.execute(sql`delete from enrolment where id = ${s.enrolmentId}`);
      await tx.execute(sql`delete from student where id = ${s.id}`);
    }
  });
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove the roster fixture's audit entries (see .env.example)");
  const s = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  try {
    await s.begin(async (q) => {
      await q`alter table audit_log no force row level security`;
      await q`delete from audit_log where tenant_id = ${t.id} and action in ('class.student_added', 'class.student_updated', 'class.student_removed')
        and entity_type = 'class_enrolment' and data->>'classId' = ${f.classId}`;
      await q`delete from audit_log where tenant_id = ${t.id} and action in ('attendance.recorded', 'attendance.corrected')
        and data->>'classId' = ${f.classId}`;
      await q`alter table audit_log force row level security`;
    });
  } finally {
    await s.end();
  }
}

/** Adds a course offered at one branch, with no syllabus, for a syllabus import test (#91). Returns its id. */
export async function insertCourse(t: SeedCenter, input: { name: string; branchId: string }): Promise<string> {
  return asOwner(t, async (tx) => {
    const [c] = (await tx.execute(
      sql`insert into course (tenant_id, name, billing_unit, session_count, session_minutes)
          values (${t.id}, ${input.name}, 'sessions', 12, 90) returning id`,
    )) as unknown as { id: string }[];
    await tx.execute(sql`insert into course_branch (tenant_id, course_id, branch_id) values (${t.id}, ${c.id}, ${input.branchId})`);
    return c.id;
  });
}

/** Removes a course made by insertCourse() with its syllabus, its import jobs and the saved syllabus mappings. */
export async function deleteSyllabusImportCourse(t: SeedCenter, courseId: string | undefined): Promise<void> {
  if (!courseId) return;
  await asOwner(t, async (tx) => {
    await tx.execute(sql`delete from import_job where tenant_id = ${t.id} and course_id = ${courseId}`);
    await tx.execute(sql`delete from import_mapping where tenant_id = ${t.id} and kind = 'syllabus'`);
    await tx.execute(sql`delete from syllabus where tenant_id = ${t.id} and course_id = ${courseId}`);
    await tx.execute(sql`delete from course_branch where course_id = ${courseId}`);
    await tx.execute(sql`delete from course where tenant_id = ${t.id} and id = ${courseId}`);
  });
}

/**
 * Teacher timetable fixture (issue #40): a roster fixture (see insertRosterFixture, every student
 * placed) whose class has the given sessions (UTC instants, numbered in order). Remove with
 * deleteRosterFixture (the sessions go with the class).
 */
export async function insertTimetableFixture(
  t: SeedCenter,
  input: { code: string; branchId: string; courseId: string; teacherId: string; startDate: string; names: string[]; sessions: { startsAt: Date; endsAt: Date; status?: "scheduled" | "cancelled" }[] },
): Promise<RosterFixture & { sessionIds: string[] }> {
  const f = await insertRosterFixture(t, { ...input, max: 12, roomCapacity: 12, placed: input.names.length });
  const sessionIds = await asOwner(t, async (tx) => {
    const ids: string[] = [];
    for (const [i, s] of input.sessions.entries()) {
      const [row] = (await tx.execute(
        sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id, status)
            values (${t.id}, ${input.branchId}, ${f.classId}, ${i + 1}, ${s.startsAt.toISOString()}, ${s.endsAt.toISOString()}, ${f.roomId},
                    ${input.teacherId}, ${s.status ?? "scheduled"}) returning id`,
      )) as unknown as { id: string }[];
      ids.push(row.id);
    }
    return ids;
  });
  return { ...f, sessionIds };
}

/** Attendance saved for a fixture session, as the owner (who may write at any time). */
export async function insertAttendance(t: SeedCenter, sessionId: string, marks: { studentId: string; status: string; note?: string | null }[]): Promise<void> {
  await asOwner(t, async (tx) => {
    for (const m of marks) {
      await tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status, note)
        select s.tenant_id, s.branch_id, s.id, s.class_id, ce.id, ce.student_id, ${m.status}, ${m.note ?? null}
          from class_session s join class_enrolment ce on ce.tenant_id = s.tenant_id and ce.class_id = s.class_id
         where s.id = ${sessionId} and ce.student_id = ${m.studentId}`);
    }
  });
}

/** Someone else changes a stored mark (status, version + 1), as the owner. */
export async function changeAttendance(t: SeedCenter, sessionId: string, studentId: string, status: string): Promise<void> {
  await asOwner(t, async (tx) => {
    await tx.execute(sql`update attendance set status = ${status}, version = version + 1 where class_session_id = ${sessionId} and student_id = ${studentId}`);
  });
}

/** Stored marks of a session (student id → status and note). */
export async function attendanceOf(t: SeedCenter, sessionId: string): Promise<Map<string, { status: string; note: string | null }>> {
  return asOwner(t, async (tx) => {
    const rows = (await tx.execute(sql`select student_id, status, note from attendance where class_session_id = ${sessionId}`)) as unknown as {
      student_id: string;
      status: string;
      note: string | null;
    }[];
    return new Map(rows.map((r) => [r.student_id, { status: r.status, note: r.note }]));
  });
}

/** A session's status. */
export async function sessionStatusOf(t: SeedCenter, sessionId: string): Promise<string> {
  return asOwner(t, async (tx) => {
    const [row] = (await tx.execute(sql`select status from class_session where id = ${sessionId}`)) as unknown as { status: string }[];
    return row.status;
  });
}

export type TeacherLoginFixture = { userId: string; teacherId: string; email: string };

/**
 * A fake teacher login (role teacher, signs in with `password`) whose only teacher profile is
 * deactivated (issue #40 AC8: a login without an active profile). Its own email, so it never
 * shares a session with other tests. Remove with deleteTeacherLoginFixture.
 */
export async function insertTeacherLoginFixture(
  t: SeedCenter,
  input: { email: string; fullName: string; branchId: string; password: string },
): Promise<TeacherLoginFixture> {
  const ids = await asOwner(t, async (tx) => {
    const one = async <T,>(q: ReturnType<typeof sql>) => ((await tx.execute(q)) as unknown as T[])[0];
    const user = await one<{ id: string }>(
      sql`insert into app_user (tenant_id, email, full_name, role) values (${t.id}, ${input.email}, ${input.fullName}, 'teacher') returning id`,
    );
    await tx.execute(sql`insert into user_branch (tenant_id, user_id, branch_id) values (${t.id}, ${user.id}, ${input.branchId})`);
    const profile = await one<{ id: string }>(
      sql`insert into teacher (tenant_id, full_name, home_branch_id, employment_type, app_user_id, is_active)
          values (${t.id}, ${input.fullName}, ${input.branchId}, 'part_time', ${user.id}, false) returning id`,
    );
    await tx.execute(sql`insert into teacher_branch (tenant_id, teacher_id, branch_id) values (${t.id}, ${profile.id}, ${input.branchId})`);
    return { userId: user.id, teacherId: profile.id };
  });
  // Credentials are written by the anonymous actor, as the invite flow does (drizzle/0008).
  const url = process.env.DATABASE_URL!;
  const { db, close } = createDb(url, { max: 1 });
  try {
    const passwordHash = await hash(input.password, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
    await withTenant(
      anonymousContext(t.id),
      (tx) => tx.execute(sql`insert into user_credential (tenant_id, user_id, password_hash) values (${t.id}, ${ids.userId}, ${passwordHash})`),
      db,
    );
  } finally {
    await close();
  }
  return { ...ids, email: input.email };
}

/** Removes a teacher login fixture: the profile, then the login (credential, sessions and branches go with it). */
export async function deleteTeacherLoginFixture(t: SeedCenter, f: TeacherLoginFixture | undefined): Promise<void> {
  if (!f) return;
  await asOwner(t, async (tx) => {
    await tx.execute(sql`delete from teacher_branch where tenant_id = ${t.id} and teacher_id = ${f.teacherId}`);
    await tx.execute(sql`delete from teacher where tenant_id = ${t.id} and id = ${f.teacherId}`);
    await tx.execute(sql`delete from app_user where tenant_id = ${t.id} and id = ${f.userId}`);
  });
}
