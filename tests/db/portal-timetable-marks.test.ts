// Portal timetable marks (#139 AC4) through the service's definer call app_portal_session_changes, with
// FEATURE_SCHEDULE_MESSAGES on (the flag module is mocked): a changed session of the child's class gets
// its marks; another student's class in the same center and another center's sessions get none. Fixtures
// are written as the seed owner inside rolled-back transactions; the service runs as the portal (anonymous) context.
import { randomInt } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext, type UserContext } from "@/db/context";
import { setRequestContext, withTenant } from "@/db/tenant";
import { portalStudentSessions } from "@/features/portal-timetable/service";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

vi.mock("@/lib/messaging/schedule-messages-flag", () => ({ scheduleMessagesEnabled: () => true }));

const [A, B] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const TZ = "Asia/Ho_Chi_Minh";
const course = A.records.courses.find((c) => c.branchIds.includes(B1))!;
const ownerCtx = (): UserContext => {
  const u = A.users.find((x) => x.role === "owner")!;
  return { tenantId: A.id, userId: u.id, role: "owner", branchIds: A.branches.map((b) => b.id) };
};

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRolledBack<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let result: T | undefined;
  try {
    await withTenant(
      c,
      async (tx) => {
        result = await fn(tx);
        throw new Rollback();
      },
      app.db,
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result as T;
}
async function one<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T> {
  return ((await tx.execute(q)) as unknown as T[])[0];
}

let phoneSeq = Math.floor(Math.random() * 400_000);

/** A class with a student, 3 upcoming sessions (0 moved, 1 substitute, 2 untouched), and a portal account for the student's parent. */
async function classWithStudent(tx: Tx, label: string, withChanges: boolean) {
  const id = String(randomInt(10_000_000, 100_000_000));
  const teacher = await one<{ id: string }>(
    tx,
    sql`insert into teacher (tenant_id, full_name, display_name, home_branch_id, employment_type)
        values (${A.id}, ${`Giáo viên ${label} (Mẫu)`}, ${`Cô ${label}`}, ${B1}, 'part_time') returning id`,
  );
  await tx.execute(sql`insert into teacher_branch (tenant_id, teacher_id, branch_id) values (${A.id}, ${teacher.id}, ${B1})`);
  const room = await one<{ id: string }>(tx, sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${B1}, ${`Phòng M-${id}`}, 12) returning id`);
  const cls = await one<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, room_id, start_date, max_students, status)
        values (${A.id}, ${B1}, ${course.id}, ${`PM-${id}`}, ${`Lớp ${label} ${id} (Mẫu)`}, ${teacher.id}, ${room.id}, current_date - 7, 12, 'open') returning id`,
  );
  const stu = await one<{ id: string }>(
    tx,
    sql`insert into student (tenant_id, branch_id, student_code, status, full_name, date_of_birth, portal_access)
        values (${A.id}, ${B1}, ${`PM-${randomInt(10_000_000, 100_000_000)}`}, 'enrolled', ${`Học sinh ${label} (Mẫu)`}, (current_date - interval '10 years')::date, false) returning id`,
  );
  const enr = await one<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date) values (${A.id}, ${B1}, ${stu.id}, ${course.id}, current_date - 7) returning id`,
  );
  await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on) values (${A.id}, ${B1}, ${cls.id}, ${enr.id}, ${stu.id}, current_date - 7)`);
  const phone = `0107${String(++phoneSeq).padStart(6, "0")}`;
  const guardian = await one<{ id: string }>(tx, sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, ${`Phụ huynh ${label} (Mẫu)`}, ${phone}) returning id`);
  await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${A.id}, ${stu.id}, ${guardian.id}, 'mother')`);
  const acc = await one<{ id: string }>(tx, sql`insert into portal_account (tenant_id, kind, guardian_id, phone) values (${A.id}, 'guardian', ${guardian.id}, ${phone}) returning id`);
  await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${acc.id}, ${stu.id})`);

  const sessions: { id: string; startsAt: Date; endsAt: Date }[] = [];
  for (let i = 0; i < 3; i++) {
    const s = await one<{ id: string; starts_at: string; ends_at: string }>(
      tx,
      sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id, status)
          values (${A.id}, ${B1}, ${cls.id}, ${i + 1},
                  date_trunc('minute', now()) + make_interval(days => ${i + 1}, hours => 1),
                  date_trunc('minute', now()) + make_interval(days => ${i + 1}, hours => 2, mins => 30),
                  ${room.id}, ${teacher.id}, 'scheduled') returning id, starts_at, ends_at`,
    );
    sessions.push({ id: s.id, startsAt: new Date(s.starts_at), endsAt: new Date(s.ends_at) });
  }
  let originalStartsAt: Date | undefined;
  let substituteId: string | undefined;
  if (withChanges) {
    const iso = (d: Date) => d.toISOString();
    const [s0, s1] = sessions;
    const movedStart = new Date(s0.startsAt.getTime() + 2 * 3_600_000);
    const movedEnd = new Date(s0.endsAt.getTime() + 2 * 3_600_000);
    await tx.execute(sql`update class_session set status = 'moved', starts_at = ${iso(movedStart)}, ends_at = ${iso(movedEnd)} where id = ${s0.id}`);
    await tx.execute(sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind, previous_starts_at, previous_ends_at, previous_room_id, previous_teacher_id, starts_at, ends_at, room_id, teacher_id)
                         values (${A.id}, ${B1}, ${cls.id}, ${s0.id}, 'moved', ${iso(s0.startsAt)}, ${iso(s0.endsAt)}, ${room.id}, ${teacher.id}, ${iso(movedStart)}, ${iso(movedEnd)}, ${room.id}, ${teacher.id})`);
    sessions[0] = { ...s0, startsAt: movedStart, endsAt: movedEnd };
    originalStartsAt = s0.startsAt;
    const sub = await one<{ id: string }>(
      tx,
      sql`insert into teacher (tenant_id, full_name, display_name, home_branch_id, employment_type)
          values (${A.id}, ${`Giáo viên dạy thay ${label} (Mẫu)`}, ${`Thầy Thay ${label}`}, ${B1}, 'part_time') returning id`,
    );
    await tx.execute(sql`insert into teacher_branch (tenant_id, teacher_id, branch_id) values (${A.id}, ${sub.id}, ${B1})`);
    await tx.execute(sql`update class_session set substitute_teacher_id = ${sub.id} where id = ${s1.id}`);
    await tx.execute(sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind, starts_at, ends_at, room_id, teacher_id)
                         values (${A.id}, ${B1}, ${cls.id}, ${s1.id}, 'substitute', ${iso(s1.startsAt)}, ${iso(s1.endsAt)}, ${room.id}, ${sub.id})`);
    substituteId = sub.id;
  }
  return { account: acc.id, student: stu.id, sessions, originalStartsAt, substituteId };
}

describe("portal timetable marks, flag on (#139 AC4)", () => {
  it("a changed session gets its marks; unchanged ones and other students' sessions do not", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const mine = await classWithStudent(tx, "Một", true);
      const other = await classWithStudent(tx, "Hai", true);
      await setRequestContext(tx, anonymousContext(A.id));
      const own = await portalStudentSessions(tx, mine.account, mine.student, TZ);
      // The other family's changed sessions, asked for through this account: not_found, nothing listed.
      const crossAccount = await portalStudentSessions(tx, mine.account, other.student, TZ);
      // The definer call itself with the other student's session ids under this child: no rows.
      const ids = other.sessions.map((s) => s.id);
      const direct = (await tx.execute(
        sql`select class_session_id from app_portal_session_changes(${mine.account}::uuid, ${mine.student}::uuid, ${sql.raw(`array['${ids.join("','")}']`)}::uuid[])`,
      )) as unknown as unknown[];
      // Another center's account asking about this child: nothing.
      const otherCenter = (await tx.execute(
        sql`select class_session_id from app_portal_session_changes(${B.records.portalAccount.id}::uuid, ${mine.student}::uuid, ${sql.raw(`array['${mine.sessions.map((s) => s.id).join("','")}']`)}::uuid[])`,
      )) as unknown as unknown[];
      return { mine, own, crossAccount, direct, otherCenter };
    });
    expect(r.own.map((s) => s.id)).toEqual(r.mine.sessions.map((s) => s.id));
    const [moved, substitute, plain] = r.own;
    expect(JSON.stringify(moved)).toContain(
      new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(r.mine.originalStartsAt!),
    );
    expect(JSON.stringify(substitute)).toContain("Thầy Thay Một");
    expect(JSON.stringify(plain)).not.toContain("Thầy Thay");
    expect(JSON.stringify(r.own)).not.toContain("Hai");
    expect(r.crossAccount).toEqual([]);
    expect(r.direct).toEqual([]);
    expect(r.otherCenter).toEqual([]);
  });
});
