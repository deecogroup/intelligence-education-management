// Migration 0015_schedule_chain (issues #35-#41 and #44): teacher-branch writers, what a new
// class may use, one session per class and start, one open roster row per enrolment and no
// overlapping roster rows, owner-only tenant settings, the teacher's attendance window, HR
// attendance reads, app_class_roster, the portal timetable functions, and the rollback. Runs as the APP role; fixtures are written inside rolled-back
// transactions, so the seed stays intact. Older schedule rules: schema-v2-schedule.test.ts.
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { anonymousContext, type RequestContext, type UserContext } from "@/db/context";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { ROLLBACK_0117 } from "./rollback-0117";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;

function ctx(role: StaffRole, overrides: Partial<UserContext> = {}, t = A): UserContext {
  const u = user(role, t);
  return {
    tenantId: t.id,
    userId: u.id,
    role,
    branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds,
    ...overrides,
  };
}
const branchOneOnly = () => ctx("branch_manager"); // branch 1
const branchTwoManager = () => ctx("branch_manager", { branchIds: [B2] });
const teacherCtx = () => ctx("teacher"); // teacher 1, branches 1 and 2

let app: { db: Db; close: () => Promise<void> };
let owner: postgres.Sql;

beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
});
afterAll(async () => {
  await app?.close();
  await owner?.end({ timeout: 5 });
});

async function rows<T>(db: Db | Tx, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}
async function pgError(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const err = e as { message: string; cause?: { message?: string } };
    return err.cause?.message ?? err.message;
  }
  throw new Error("expected the query to fail");
}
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
const failsIn = (c: RequestContext, q: ReturnType<typeof sql>) => pgError(inRolledBack(c, (tx) => tx.execute(q)));
const read = <T,>(c: RequestContext, q: ReturnType<typeof sql>) => withTenant(c, (tx) => rows<T>(tx, q), app.db);
/** The error of one statement inside a transaction that goes on afterwards. */
async function failsHere(tx: Tx, q: ReturnType<typeof sql>): Promise<string> {
  await tx.execute(sql`savepoint s`);
  const err = await pgError(tx.execute(q));
  await tx.execute(sql`rollback to savepoint s`);
  return err;
}

const sc = A.records.schedule;
const [T1, T2, T3] = sc.teachers;
const cls = (code: string) => sc.classes.find((c) => c.code === code)!;
const C1 = cls("TN1-A"); // branch 1, teacher 1 (the teacher login)
const C2 = cls("GT-B1"); // branch 1, teacher 2
const C3 = cls("LT-T"); // branch 2, teacher 3
const C4 = cls("TN1-B"); // branch 2, teacher 1
const sessionsOf = (c: { id: string }) => sc.sessions.filter((s) => s.classId === c.id);
const futureOf = (c: { id: string }) => sessionsOf(c).find((s) => s.status === "scheduled")!;
const taughtOf = (c: { id: string }) => sessionsOf(c).find((s) => s.status === "taught")!;
const rosterOf = (c: { id: string }) => sc.classEnrolments.filter((ce) => ce.classId === c.id && ce.leftOn === null);
const placed = new Set(sc.classEnrolments.map((ce) => ce.enrolmentId));
/** Manual branch-1 enrolment in C2's course that is in no class yet. */
const waitingB1 = A.records.enrolments.find(
  (e) => e.branchId === B1 && e.source === "manual" && !placed.has(e.id) && e.courseId === C2.courseId,
)!;
const portal = A.records.portalAccount;
const child = portal.studentIds[0];
/** The child's enrolment (branch 1, C1's course), not placed in a class by the seed. */
const childEnrolment = A.records.enrolments.find((e) => e.studentId === child)!;

const insertClass = (over: { teacherId?: string | null; roomId?: string | null; courseId?: string; code?: string } = {}) =>
  sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, room_id, start_date, max_students)
      values (${A.id}, ${B1}, ${over.courseId ?? C1.courseId}, ${over.code ?? "NEW-1"}, 'Lớp mới (Mẫu)',
              ${over.teacherId === undefined ? T1.id : over.teacherId}, ${over.roomId === undefined ? C1.roomId : over.roomId},
              '2027-01-04', 10)
      returning id`;
const addToClass = (classId: string, e: { id: string; studentId: string; branchId: string }, joined = "2027-01-04") =>
  sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
      values (${A.id}, ${e.branchId}, ${classId}, ${e.id}, ${e.studentId}, ${joined}) returning id`;
const insertAttendance = (s: (typeof sc.sessions)[number], ce: (typeof sc.classEnrolments)[number], status = "present") =>
  sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status)
      values (${A.id}, ${s.branchId}, ${s.id}, ${s.classId}, ${ce.id}, ${ce.studentId}, ${status}) returning id`;
/** Move a session so it started `minutesAgo` minutes ago (negative: starts in the future). The room is cleared so no
 * seeded session in the same room at the current time of day can trigger the room-clash check. */
const startedAgo = (tx: Tx, s: { id: string }, minutesAgo: number) =>
  tx.execute(sql`update class_session set room_id = null, starts_at = now() - make_interval(mins => ${minutesAgo}),
                   ends_at = now() - make_interval(mins => ${minutesAgo}) + interval '90 minutes'
                 where id = ${s.id}`);
const setSetting = (tx: Tx, key: string, value: unknown) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);

describe("teacher branches (#36 AC3)", () => {
  const link = (teacherId: string, b: string) =>
    sql`insert into teacher_branch (tenant_id, teacher_id, branch_id) values (${A.id}, ${teacherId}, ${b})`;
  const unlink = (teacherId: string, b: string) =>
    sql`delete from teacher_branch where teacher_id = ${teacherId} and branch_id = ${b} returning 1`;

  it("only the owner, HR or the home-branch manager change branches, each only for their own branches", async () => {
    // Teacher 2: home branch 1, teaches at branch 1 only.
    expect(await inRolledBack(ctx("owner"), (tx) => tx.execute(link(T2.id, B2)))).toBeDefined();
    expect(await inRolledBack(ctx("hr"), (tx) => tx.execute(link(T2.id, B2)))).toBeDefined();
    // The home-branch manager lacks branch 2; the branch-2 manager is not the home manager.
    expect(await failsIn(branchOneOnly(), link(T2.id, B2))).toMatch(/row-level security/);
    expect(await failsIn(branchTwoManager(), link(T2.id, B2))).toMatch(/row-level security/);
    // Teacher 1: home branch 1, teaches at 1 and 2. Removing branch 2.
    const removed = async (c: RequestContext) => inRolledBack(c, async (tx) => (await rows(tx, unlink(T1.id, B2))).length);
    expect(await removed(ctx("owner"))).toBe(1);
    expect(await removed(ctx("hr"))).toBe(1);
    expect(await removed(branchOneOnly())).toBe(0); // home manager, but not of branch 2
    expect(await removed(branchTwoManager())).toBe(0); // branch 2, but not the home manager
    // The home-branch manager manages links at the home branch.
    expect(await inRolledBack(branchOneOnly(), async (tx) => (await rows(tx, unlink(T2.id, B1))).length)).toBe(1);
  });

  it("refuses sales, accountants, teachers, other tenants and HR without the branch", async () => {
    for (const role of ["sales", "accountant", "teacher"] as const) {
      expect(await failsIn(ctx(role, { branchIds: [B1, B2] }), link(T2.id, B2)), role).toMatch(/row-level security/);
    }
    expect(await failsIn(ctx("hr", { branchIds: [B1] }), link(T2.id, B2))).toMatch(/row-level security/);
    // Teacher 3 (home branch 2) through an HR user of branch 1 only.
    expect(await failsIn(ctx("hr", { branchIds: [B1] }), link(T3.id, B1))).toMatch(/row-level security/);
    // Another tenant's teacher or branch: not visible / foreign key.
    const [BT1] = B.records.schedule.teachers;
    expect(await failsIn(ctx("owner"), link(BT1.id, B1))).toMatch(/row-level security|teacher_branch_teacher_fk/);
    expect(await failsIn(ctx("owner"), link(T2.id, B.branches[0].id))).toMatch(
      /row-level security|teacher_branch_branch_fk/,
    );
  });

  it("display names are optional, never blank, at most 60 characters", async () => {
    const set = (v: string) => sql`update teacher set display_name = ${v} where id = ${T1.id}`;
    expect(await inRolledBack(ctx("owner"), (tx) => tx.execute(set("Cô Mẫu")))).toBeDefined();
    expect(await failsIn(ctx("owner"), set("  "))).toMatch(/teacher_display_name_check/);
    expect(await failsIn(ctx("owner"), set("x".repeat(61)))).toMatch(/teacher_display_name_check/);
  });
});

describe("what a new class may use (#36 AC4, #37 AC1)", () => {
  it("refuses an inactive teacher, an inactive room or a retired course; existing classes keep them", async () => {
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      await tx.execute(sql`update teacher set is_active = false where id = ${T2.id}`);
      await tx.execute(sql`update room set is_active = false where id = ${C2.roomId}`);
      const teacher = await failsHere(tx, insertClass({ teacherId: T2.id }));
      const room = await failsHere(tx, insertClass({ roomId: C2.roomId }));
      const swapTeacher = await failsHere(tx, sql`update class set teacher_id = ${T2.id} where id = ${C1.id}`);
      // C2 already uses teacher 2 and its room: other edits still work.
      const kept = await rows(tx, sql`update class set name = name || ' ' where id = ${C2.id} returning 1`);
      await tx.execute(sql`update course set status = 'retired' where id = ${C1.courseId}`);
      const course = await failsHere(tx, insertClass());
      return { teacher, room, swapTeacher, kept: kept.length, course };
    });
    expect(r.teacher).toMatch(/teacher is not active/);
    expect(r.room).toMatch(/room is not active/);
    expect(r.swapTeacher).toMatch(/teacher is not active/);
    expect(r.kept).toBe(1);
    expect(r.course).toMatch(/course is not active/);
  });

  it("planners create classes in their branches; accountant, HR and teachers cannot", async () => {
    expect(await inRolledBack(branchOneOnly(), (tx) => rows(tx, insertClass()))).toHaveLength(1);
    expect(await inRolledBack(ctx("sales", { branchIds: [B1] }), (tx) => rows(tx, insertClass()))).toHaveLength(1);
    expect(await failsIn(branchTwoManager(), insertClass())).toMatch(/row-level security/);
    for (const role of ["accountant", "hr", "teacher"] as const) {
      expect(await failsIn(ctx(role), insertClass()), role).toMatch(/row-level security/);
    }
    // Another tenant's room or teacher: composite keys (404 in the app).
    const BT = B.records.schedule;
    expect(await failsIn(ctx("owner"), insertClass({ roomId: BT.rooms[0].id }))).toMatch(/class_room_fk/);
    expect(await failsIn(ctx("owner"), insertClass({ teacherId: BT.teachers[0].id }))).toMatch(/class_teacher_fk/);
  });
});

describe("session generation (#38)", () => {
  it("one session per class and start instant: a second run fails instead of doubling sessions", async () => {
    const s = sessionsOf(C1)[0];
    const dup = sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, teacher_id)
        values (${A.id}, ${B1}, ${C1.id}, 99, ${s.startsAt}, ${s.endsAt}, ${T1.id})`;
    expect(await failsIn(ctx("owner"), dup)).toMatch(/class_session_tenant_class_starts_key/);
  });

  it("a session gets only an active teacher, substitute and room; existing sessions keep them", async () => {
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      await tx.execute(sql`update teacher set is_active = false where id = ${T2.id}`);
      await tx.execute(sql`update room set is_active = false where id = ${C2.roomId}`);
      const insert = (teacherId: string | null, roomId: string | null) =>
        sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, teacher_id, room_id)
            values (${A.id}, ${B1}, ${C2.id}, 99, '2027-05-01T01:00Z', '2027-05-01T03:00Z', ${teacherId}, ${roomId})`;
      const teacher = await failsHere(tx, insert(T2.id, null));
      const room = await failsHere(tx, insert(null, C2.roomId));
      const s1 = futureOf(C1);
      const substitute = await failsHere(tx, sql`update class_session set substitute_teacher_id = ${T2.id} where id = ${s1.id}`);
      const swapTeacher = await failsHere(tx, sql`update class_session set teacher_id = ${T2.id} where id = ${s1.id}`);
      const swapRoom = await failsHere(tx, sql`update class_session set room_id = ${C2.roomId} where id = ${s1.id}`);
      // C2's sessions already have teacher 2 and the room: moving one still works.
      const s2 = futureOf(C2);
      const kept = await rows(
        tx,
        sql`update class_session set starts_at = starts_at + interval '1 hour', ends_at = ends_at + interval '1 hour'
            where id = ${s2.id} returning 1`,
      );
      return { teacher, room, substitute, swapTeacher, swapRoom, kept: kept.length };
    });
    expect(r.teacher).toMatch(/teacher is not active/);
    expect(r.room).toMatch(/room is not active/);
    expect(r.substitute).toMatch(/substitute is not active/);
    expect(r.swapTeacher).toMatch(/teacher is not active/);
    expect(r.swapRoom).toMatch(/room is not active/);
    expect(r.kept).toBe(1);
  });

  it("local pattern times convert to UTC as documented (18:00 in Asia/Ho_Chi_Minh is 11:00 UTC)", async () => {
    const [r] = await read<{ utc: string }>(
      ctx("owner"),
      sql`select to_char((('2026-12-14'::date + '18:00'::time) at time zone 'Asia/Ho_Chi_Minh') at time zone 'UTC',
                         'YYYY-MM-DD"T"HH24:MI') as utc`,
    );
    expect(r.utc).toBe("2026-12-14T11:00");
  });

  it("sales regenerate: future untaught sessions are replaced, taught ones never change", async () => {
    const c = C3; // branch 2, the seed sales user's branch
    const r = await inRolledBack(ctx("sales"), async (tx) => {
      const removed = await rows(tx, sql`delete from class_session where class_id = ${c.id} returning status`);
      const inserted = await rows(
        tx,
        sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, teacher_id, room_id)
            values (${A.id}, ${B2}, ${c.id}, 99, '2027-05-01T01:00Z', '2027-05-01T03:00Z', ${T3.id}, ${c.roomId})
            returning 1`,
      );
      const plan = await rows(tx, sql`update class set planned_end_date = '2027-05-01' where id = ${c.id} returning 1`);
      return { removed, inserted: inserted.length, plan: plan.length };
    });
    // The taught sessions with attendance are not deletable by sales (policy hides them).
    expect(r.removed.every((x) => (x as { status: string }).status !== "taught")).toBe(true);
    expect(r.inserted).toBe(1);
    expect(r.plan).toBe(1);
    for (const role of ["accountant", "hr", "teacher"] as const) {
      expect(
        await failsIn(
          ctx(role),
          sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at)
              values (${A.id}, ${B2}, ${c.id}, 99, '2027-05-01T01:00Z', '2027-05-01T03:00Z')`,
        ),
        role,
      ).toMatch(/row-level security/);
    }
    expect(await inRolledBack(ctx("accountant"), (tx) => rows(tx, sql`delete from class_session returning 1`))).toEqual([]);
  });
});

describe("rosters (#39)", () => {
  it("an enrolment is in one class at a time; only active enrolments are placed", async () => {
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      const [first] = await rows<{ id: string }>(tx, addToClass(C2.id, waitingB1));
      const [other] = await rows<{ id: string }>(tx, insertClass({ courseId: C2.courseId, teacherId: T2.id, roomId: C2.roomId }));
      const second = await failsHere(tx, addToClass(other.id, waitingB1));
      await tx.execute(sql`update class_enrolment set left_on = '2027-01-10' where id = ${first.id}`);
      const afterLeaving = (await rows(tx, addToClass(other.id, waitingB1, "2027-01-11"))).length;
      return { second, afterLeaving };
    });
    expect(r.second).toMatch(/class_enrolment_tenant_enrolment_open_key/);
    expect(r.afterLeaving).toBe(1);
    const finished = await pgError(
      inRolledBack(ctx("owner"), async (tx) => {
        await tx.execute(sql`update enrolment set status = 'finished' where id = ${waitingB1.id}`);
        await tx.execute(addToClass(C2.id, waitingB1));
      }),
    );
    expect(finished).toMatch(/only an active enrolment/);
  });

  it("one enrolment's roster rows never overlap, open or closed; a transfer the next day works", async () => {
    const closedRow = (classId: string, joined: string, left: string) =>
      sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on)
          values (${A.id}, ${waitingB1.branchId}, ${classId}, ${waitingB1.id}, ${waitingB1.studentId}, ${joined}, ${left})
          returning id`;
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      const [first] = await rows<{ id: string }>(tx, addToClass(C2.id, waitingB1));
      await tx.execute(sql`update class_enrolment set left_on = '2027-01-10' where id = ${first.id}`);
      const [other] = await rows<{ id: string }>(tx, insertClass({ courseId: C2.courseId, teacherId: T2.id, roomId: C2.roomId }));
      // Same day as the left date: overlaps (both dates inclusive).
      const sameDay = await failsHere(tx, addToClass(other.id, waitingB1, "2027-01-10"));
      // A closed row inside the first row's dates: the open-row unique index does not see it.
      const closedInside = await failsHere(tx, closedRow(other.id, "2027-01-05", "2027-01-08"));
      const closedAcross = await failsHere(tx, closedRow(other.id, "2026-12-20", "2027-01-04"));
      // Before the first row: fine; then extending the first row back over it is refused.
      const before = (await rows(tx, closedRow(other.id, "2026-12-20", "2027-01-03"))).length;
      const earlier = await failsHere(tx, sql`update class_enrolment set joined_on = '2027-01-02' where id = ${first.id}`);
      // Reopening the first row while a later row exists is refused too.
      await tx.execute(sql`delete from class_enrolment where class_id = ${other.id}`);
      const [later] = await rows<{ id: string }>(tx, addToClass(other.id, waitingB1, "2027-01-11"));
      const reopen = await failsHere(tx, sql`update class_enrolment set left_on = '2027-01-11' where id = ${first.id}`);
      const shorten = (await rows(tx, sql`update class_enrolment set left_on = '2027-01-09' where id = ${first.id} returning 1`)).length;
      return { sameDay, closedInside, closedAcross, before, earlier, later: later.id, reopen, shorten };
    });
    for (const e of [r.sameDay, r.closedInside, r.closedAcross, r.earlier, r.reopen]) {
      expect(e).toMatch(/one class roster at a time/);
    }
    expect(r.before).toBe(1);
    expect(r.later).toBeTruthy();
    expect(r.shorten).toBe(1);
  });

  it("a closed roster row of a cancelled or finished enrolment cannot be reopened or extended", async () => {
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      const [row] = await rows<{ id: string }>(tx, addToClass(C2.id, waitingB1));
      await tx.execute(sql`update class_enrolment set left_on = '2027-01-10' where id = ${row.id}`);
      await tx.execute(sql`update enrolment set status = 'cancelled' where id = ${waitingB1.id}`);
      const reopen = await failsHere(tx, sql`update class_enrolment set left_on = null where id = ${row.id}`);
      const extend = await failsHere(tx, sql`update class_enrolment set left_on = '2027-02-10' where id = ${row.id}`);
      const joinEarlier = await failsHere(tx, sql`update class_enrolment set joined_on = joined_on - 30 where id = ${row.id}`);
      // Correcting a closed row inside its dates is still allowed.
      const shorten = (await rows(tx, sql`update class_enrolment set left_on = '2027-01-08' where id = ${row.id} returning 1`)).length;
      await tx.execute(sql`update enrolment set status = 'finished' where id = ${waitingB1.id}`);
      const reopenFinished = await failsHere(tx, sql`update class_enrolment set left_on = null where id = ${row.id}`);
      return { reopen, extend, joinEarlier, shorten, reopenFinished };
    });
    expect(r.reopen).toMatch(/only an active enrolment/);
    expect(r.extend).toMatch(/only an active enrolment/);
    expect(r.reopenFinished).toMatch(/only an active enrolment/);
    expect(r.joinEarlier).toMatch(/only an active enrolment/);
    expect(r.shorten).toBe(1);
    // An active enrolment may be reopened (a removal undone).
    const undo = await inRolledBack(ctx("owner"), async (tx) => {
      const [row] = await rows<{ id: string }>(tx, addToClass(C2.id, waitingB1));
      await tx.execute(sql`update class_enrolment set left_on = '2027-01-10' where id = ${row.id}`);
      return rows(tx, sql`update class_enrolment set left_on = null where id = ${row.id} returning 1`);
    });
    expect(undo).toHaveLength(1);
  });

  it("planners of the branch add and remove; accountant, HR, teachers and other branches cannot", async () => {
    expect(await inRolledBack(branchOneOnly(), (tx) => rows(tx, addToClass(C2.id, waitingB1)))).toHaveLength(1);
    expect(await inRolledBack(ctx("sales", { branchIds: [B1] }), (tx) => rows(tx, addToClass(C2.id, waitingB1)))).toHaveLength(1);
    for (const role of ["accountant", "hr", "teacher"] as const) {
      expect(await failsIn(ctx(role, { branchIds: [B1, B2] }), addToClass(C2.id, waitingB1)), role).toMatch(
        /row-level security/,
      );
    }
    expect(await failsIn(branchTwoManager(), addToClass(C2.id, waitingB1))).toMatch(/row-level security/);
    // A student of branch 2 in a branch-1 class: the composite key refuses it (422 in the app).
    const b2Enrolment = A.records.enrolments.find((e) => e.branchId === B2 && !placed.has(e.id))!;
    expect(
      await failsIn(
        ctx("owner"),
        sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
            values (${A.id}, ${B1}, ${C2.id}, ${b2Enrolment.id}, ${b2Enrolment.studentId}, '2027-01-04')`,
      ),
    ).toMatch(/class_enrolment_enrolment_fk/);
    // Removing = setting the left date; teachers cannot.
    const ce = rosterOf(C1)[0];
    const leave = sql`update class_enrolment set left_on = '2027-01-10' where id = ${ce.id} returning 1`;
    expect(await inRolledBack(branchOneOnly(), (tx) => rows(tx, leave))).toHaveLength(1);
    expect(await inRolledBack(teacherCtx(), (tx) => rows(tx, leave))).toHaveLength(0);
    expect(await inRolledBack(ctx("hr"), (tx) => rows(tx, leave))).toHaveLength(0);
  });

  it("app_class_roster: names and codes for planners and the class's teacher only", async () => {
    const roster = (classId: string, on: string | null = null) =>
      sql`select student_id, full_name, student_code, joined_on, left_on from app_class_roster(${classId}, ${on}::date)`;
    const own = await read<{ student_id: string; full_name: string }>(teacherCtx(), roster(C1.id));
    expect(own.map((x) => x.student_id).sort()).toEqual(rosterOf(C1).map((x) => x.studentId).sort());
    expect(Object.keys(own[0]).sort()).toEqual(["full_name", "joined_on", "left_on", "student_code", "student_id"]);
    // Not their class: a substitute of one session gets that session's roster only.
    expect(await read(teacherCtx(), roster(C2.id))).toEqual([]);
    expect(await read(teacherCtx(), roster(C3.id))).toEqual([]); // branch 2, not theirs
    expect((await read(teacherCtx(), roster(C4.id))).length).toBe(rosterOf(C4).length); // branch 2, theirs
    expect(await read(ctx("hr"), roster(C1.id))).toEqual([]);
    expect(await read(branchOneOnly(), roster(C3.id))).toEqual([]); // other branch
    expect((await read(ctx("sales"), roster(C3.id))).length).toBe(rosterOf(C3).length);
    expect(await read(ctx("owner", {}, B), roster(C1.id))).toEqual([]); // other tenant
    // p_on: the roster of one day; a student who left drops off after their left date.
    const left = sc.classEnrolments.find((x) => x.leftOn !== null)!;
    const before = await read<{ student_id: string }>(ctx("owner"), roster(left.classId, left.leftOn));
    const after = await read<{ student_id: string }>(ctx("owner"), roster(left.classId, "2026-12-01"));
    expect(before.map((x) => x.student_id)).toContain(left.studentId);
    expect(after.map((x) => x.student_id)).not.toContain(left.studentId);
    expect((await read(ctx("owner"), roster(left.classId))).map((x) => (x as { student_id: string }).student_id)).not.toContain(
      left.studentId,
    );
  });
});

describe("teacher timetable (#40)", () => {
  it("a teacher reads their sessions at both branches with class, course, room and branch labels", async () => {
    const r = await read<{ branch: string; course: string; room: string | null; klass: string }>(
      teacherCtx(),
      sql`select b.name as branch, co.name as course, r.name as room, c.name as klass
          from app_teacher_timetable(${T1.id}, '2026-11-01T00:00Z', '2027-06-01T00:00Z') tt
          join class c on c.id = tt.class_id
          join course co on co.id = c.course_id
          join branch b on b.id = tt.branch_id
          left join room r on r.id = tt.room_id
          where tt.kind <> 'busy'`,
    );
    const own = sc.sessions.filter((s) => s.teacherId === T1.id || s.substituteTeacherId === T1.id);
    expect(r.length).toBe(own.length);
    expect(new Set(r.map((x) => x.branch)).size).toBe(2);
    expect(r.every((x) => x.course && x.room && x.klass)).toBe(true);
  });
});

describe("attendance window (#41, defaults row 22)", () => {
  it("app_attendance_window: 30 minutes before the start until the end of the next local day, by default", async () => {
    const [w] = await read<{ opens_at: string; closes_at: string }>(
      ctx("teacher"),
      sql`select opens_at, closes_at from app_attendance_window('2026-12-14T11:00Z')`,
    );
    expect(new Date(w.opens_at).toISOString()).toBe("2026-12-14T10:30:00.000Z");
    expect(new Date(w.closes_at).toISOString()).toBe("2026-12-15T17:00:00.000Z"); // 2026-12-16 00:00 local
  });

  it("reads the two tenant settings and refuses malformed ones", async () => {
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      await setSetting(tx, "attendance.opens_minutes_before", 60);
      await setSetting(tx, "attendance.teacher_edit_days_after", 0);
      const [w] = await rows<{ opens_at: string; closes_at: string }>(
        tx,
        sql`select opens_at, closes_at from app_attendance_window('2026-12-14T11:00Z')`,
      );
      const errs: string[] = [];
      for (const bad of ["30", 1.5, -1, 2000]) {
        await setSetting(tx, "attendance.opens_minutes_before", bad);
        errs.push(await failsHere(tx, sql`select * from app_attendance_window('2026-12-14T11:00Z')`));
      }
      return { w, errs };
    });
    expect(new Date(r.w.opens_at).toISOString()).toBe("2026-12-14T10:00:00.000Z");
    expect(new Date(r.w.closes_at).toISOString()).toBe("2026-12-14T17:00:00.000Z");
    for (const e of r.errs) expect(e).toMatch(/attendance.opens_minutes_before must be a whole number from 0 to 1440/);
    // Without a tenant context: nothing.
    const none = await withTenant(
      ctx("owner", {}, B),
      (tx) => rows(tx, sql`select * from app_attendance_window(null)`),
      app.db,
    );
    expect(none).toEqual([]);
  });

  it("a JSON 1.0 is a whole number", async () => {
    const [w] = await inRolledBack(ctx("owner"), async (tx) => {
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value)
                           values (${A.id}, 'attendance.teacher_edit_days_after', '1.0'::jsonb)`);
      return rows<{ n: number }>(tx, sql`select app_setting_int('attendance.teacher_edit_days_after', 5, 0, 31) as n`);
    });
    expect(w.n).toBe(1);
  });

  it("only the owner (or a system or platform actor) writes tenant settings", async () => {
    const write = {
      insert: sql`insert into tenant_setting (tenant_id, key, value)
                  values (${A.id}, 'attendance.teacher_edit_days_after', '31'::jsonb) returning 1`,
      update: sql`update tenant_setting set value = value where key = 'schedule.travel_buffer_minutes' returning 1`,
      upsert: sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'schedule.travel_buffer_minutes', '1'::jsonb)
                  on conflict (tenant_id, key) do update set value = excluded.value returning 1`,
      delete: sql`delete from tenant_setting where key = 'schedule.travel_buffer_minutes' returning 1`,
    };
    const denied: [string, RequestContext][] = [
      ...(["teacher", "sales", "hr", "branch_manager", "accountant"] as const).map(
        (role) => [role, ctx(role)] as [string, RequestContext],
      ),
      ["anonymous", anonymousContext(A.id)],
    ];
    for (const [name, c] of denied) {
      expect(await failsIn(c, write.insert), name).toMatch(/row-level security/);
      expect(await failsIn(c, write.upsert), name).toMatch(/row-level security/);
      expect(await inRolledBack(c, (tx) => rows(tx, write.update)), name).toHaveLength(0);
      expect(await inRolledBack(c, (tx) => rows(tx, write.delete)), name).toHaveLength(0);
      // Still readable by staff: the attendance window and the import code prefix need it. The
      // anonymous context reads only the portal's keys (0129, #196).
      expect((await read(c, sql`select 1 from tenant_setting where key = 'schedule.travel_buffer_minutes'`)).length, name).toBe(name === "anonymous" ? 0 : 1);
    }
    const system: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [] };
    for (const c of [ctx("owner"), system]) {
      for (const q of Object.values(write)) {
        expect(await inRolledBack(c, (tx) => rows(tx, q))).toHaveLength(1);
      }
    }
  });

  it("the effective teacher records inside the window only; owner and branch manager at any time", async () => {
    const s = futureOf(C1);
    const ce = rosterOf(C1)[0];
    const attempt = (minutesAgo: number, c: RequestContext) =>
      inRolledBack(ctx("owner"), async (tx) => {
        await startedAgo(tx, s, minutesAgo);
        await setRequestContext(tx, c);
        return failsHere(tx, insertAttendance(s, ce)).catch(() => "ok");
      });
    // Inside: 20 minutes before the start, and well after it on the same day.
    expect(await attempt(-20, teacherCtx())).toBe("ok");
    expect(await attempt(60, teacherCtx())).toBe("ok");
    // Too early (opens 30 minutes before) and too late (closed after the next local day).
    expect(await attempt(-45, teacherCtx())).toMatch(/row-level security/);
    expect(await attempt(3 * 24 * 60, teacherCtx())).toMatch(/row-level security/);
    // Late corrections by the owner or the branch manager.
    expect(await attempt(3 * 24 * 60, branchOneOnly())).toBe("ok");
    expect(await attempt(3 * 24 * 60, ctx("owner"))).toBe("ok");
    // HR, sales and accountants never write attendance.
    for (const role of ["hr", "sales", "accountant"] as const) {
      expect(await attempt(60, ctx(role, { branchIds: [B1, B2] })), role).toMatch(/row-level security/);
    }
  });

  it("after the window the teacher can no longer edit marks or mark the session taught", async () => {
    const taught = taughtOf(C1); // weeks ago, with seed attendance
    const edit = sql`update attendance set status = 'absent' where class_session_id = ${taught.id} returning 1`;
    expect(await inRolledBack(teacherCtx(), (tx) => rows(tx, edit))).toHaveLength(0);
    expect((await inRolledBack(branchOneOnly(), (tx) => rows(tx, edit))).length).toBeGreaterThan(0);
    const s = futureOf(C1);
    const markTaught = sql`update class_session set status = 'taught' where id = ${s.id} returning 1`;
    const late = await pgError(
      inRolledBack(ctx("owner"), async (tx) => {
        await startedAgo(tx, s, 3 * 24 * 60);
        await setRequestContext(tx, teacherCtx());
        await tx.execute(markTaught);
      }),
    );
    expect(late).toMatch(/attendance window of this session has closed/);
    const inTime = await inRolledBack(ctx("owner"), async (tx) => {
      await startedAgo(tx, s, 30);
      await setRequestContext(tx, teacherCtx());
      return rows(tx, markTaught);
    });
    expect(inTime).toHaveLength(1);
  });

  it("other teachers and branches: nothing", async () => {
    const s = futureOf(C3); // branch 2, teacher 3
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      await startedAgo(tx, s, 10);
      await setRequestContext(tx, teacherCtx());
      const teacher = await failsHere(tx, insertAttendance(s, rosterOf(C3)[0]));
      await setRequestContext(tx, branchOneOnly());
      const manager = await failsHere(tx, insertAttendance(s, rosterOf(C3)[0]));
      return { teacher, manager };
    });
    expect(r.teacher).toMatch(/session of this attendance was not found|row-level security/);
    expect(r.manager).toMatch(/session of this attendance was not found|row-level security/);
  });
});

describe("portal timetable (#44)", () => {
  const anon = () => anonymousContext(A.id);
  /** Place the portal child in C1, give C1 a session tomorrow at 02:00 UTC (the seed only uses daytime/evening slots, so no clash at any run time) (and a cancelled one), name teacher 1. */
  async function fixture(tx: Tx) {
    await tx.execute(addToClass(C1.id, childEnrolment, "2026-11-02"));
    await tx.execute(sql`update teacher set display_name = 'Cô Mẫu' where id = ${T1.id}`);
    const [next] = await rows<{ id: string }>(
      tx,
      sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, teacher_id, room_id)
          values (${A.id}, ${B1}, ${C1.id}, 98, date_trunc('day', now() at time zone 'UTC') at time zone 'UTC' + interval '1 day 2 hours', date_trunc('day', now() at time zone 'UTC') at time zone 'UTC' + interval '1 day 3 hours 30 minutes', ${T1.id}, ${C1.roomId})
          returning id`,
    );
    const [cancelled] = await rows<{ id: string }>(
      tx,
      sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, teacher_id, status)
          values (${A.id}, ${B1}, ${C1.id}, 99, now() + interval '2 days', now() + interval '2 days 90 minutes', ${T1.id}, 'cancelled')
          returning id`,
    );
    await setRequestContext(tx, anon());
    return { next: next.id, cancelled: cancelled.id };
  }

  it("children: the account's eligible students with names, for the switcher", async () => {
    const r = await read<{ student_id: string; full_name: string }>(
      anon(),
      sql`select * from app_portal_children(${portal.id})`,
    );
    const expected = A.records.students.find((s) => s.id === child)!;
    expect(r).toEqual([{ student_id: child, full_name: expected.fullName }]);
    expect(await read(anon(), sql`select * from app_portal_children(${B.records.portalAccount.id})`)).toEqual([]);
    expect(await read(anon(), sql`select * from app_portal_children(gen_random_uuid())`)).toEqual([]);
  });

  it("classes and next sessions of a linked child, with the teacher's display name only", async () => {
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      const ids = await fixture(tx);
      const classes = await rows<Record<string, unknown>>(
        tx,
        sql`select * from app_portal_student_classes(${portal.id}, ${child})`,
      );
      const sessions = await rows<{ class_session_id: string; status: string; teacher_display_name: string }>(
        tx,
        sql`select * from app_portal_student_sessions(${portal.id}, ${child}, 10)`,
      );
      return { ids, classes, sessions };
    });
    expect(r.classes).toHaveLength(1);
    expect(r.classes[0]).toMatchObject({ class_id: C1.id, teacher_display_name: "Cô Mẫu" });
    expect(["planned", "open"]).toContain(r.classes[0].class_status);
    expect(Object.keys(r.classes[0]).sort()).toEqual([
      "branch_name",
      "class_id",
      "class_name",
      "class_status",
      "course_name",
      "joined_on",
      "left_on",
      "room_name",
      "teacher_display_name",
    ]);
    const ids = r.sessions.map((s) => s.class_session_id);
    expect(ids).toContain(r.ids.next);
    expect(r.sessions.find((s) => s.class_session_id === r.ids.cancelled)?.status).toBe("cancelled");
    expect(r.sessions.length).toBeLessThanOrEqual(10);
    expect(r.sessions.every((s) => s.teacher_display_name === "Cô Mẫu")).toBe(true);
  });

  it("a finished or cancelled class, or a roster row already left, shows no upcoming sessions", async () => {
    const count = (tx: Tx) => rows(tx, sql`select 1 from app_portal_student_sessions(${portal.id}, ${child}, 50)`);
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      await fixture(tx);
      const open = (await count(tx)).length;
      const out: Record<string, number> = { open };
      for (const status of ["finished", "cancelled"]) {
        await setRequestContext(tx, ctx("owner"));
        await tx.execute(sql`update class set status = ${status} where id = ${C1.id}`);
        await setRequestContext(tx, anon());
        out[status] = (await count(tx)).length;
      }
      await setRequestContext(tx, ctx("owner"));
      await tx.execute(sql`update class set status = 'open' where id = ${C1.id}`);
      await tx.execute(sql`update class_enrolment set left_on = (now() at time zone 'Asia/Ho_Chi_Minh')::date - 1
                           where enrolment_id = ${childEnrolment.id}`);
      await setRequestContext(tx, anon());
      out.left = (await count(tx)).length;
      out.leftClasses = (await rows(tx, sql`select 1 from app_portal_student_classes(${portal.id}, ${child})`)).length;
      return out;
    });
    expect(r.open).toBeGreaterThan(0);
    expect(r).toMatchObject({ finished: 0, cancelled: 0, left: 0, leftClasses: 0 });
  });

  it("an unlinked child (same or other tenant) gets nothing; limits are enforced", async () => {
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      await fixture(tx);
      const other = rosterOf(C1)[0].studentId; // same tenant, not linked to the account
      const otherTenant = B.records.portalAccount.studentIds[0];
      const q = (studentId: string) => [
        sql`select 1 from app_portal_student_classes(${portal.id}, ${studentId})`,
        sql`select 1 from app_portal_student_sessions(${portal.id}, ${studentId}, 10)`,
      ];
      const out: number[] = [];
      for (const s of [other, otherTenant]) for (const x of q(s)) out.push((await rows(tx, x)).length);
      // Another tenant's account with its own child, asked in tenant A: nothing.
      out.push((await rows(tx, sql`select 1 from app_portal_student_sessions(${B.records.portalAccount.id}, ${otherTenant}, 10)`)).length);
      const zero = (await rows(tx, sql`select 1 from app_portal_student_sessions(${portal.id}, ${child}, 0)`)).length;
      const tooMany = await failsHere(tx, sql`select 1 from app_portal_student_sessions(${portal.id}, ${child}, 51)`);
      // The app role itself still reads no schedule rows in the anonymous context.
      const direct = await rows<{ n: number }>(
        tx,
        sql`select (select count(*) from class) + (select count(*) from class_session)
                 + (select count(*) from class_enrolment) + (select count(*) from room) as n`,
      );
      return { out, zero, tooMany, direct: Number(direct[0].n) };
    });
    expect(r.out).toEqual([0, 0, 0, 0, 0]);
    expect(r.zero).toBe(0);
    expect(r.tooMany).toMatch(/at most 50 sessions/);
    expect(r.direct).toBe(0);
  });

  it("staff contexts cannot call the portal functions (42501)", async () => {
    for (const q of [
      sql`select * from app_portal_children(${portal.id})`,
      sql`select * from app_portal_student_classes(${portal.id}, ${child})`,
      sql`select * from app_portal_student_sessions(${portal.id}, ${child}, 10)`,
    ]) {
      expect(await failsIn(ctx("owner"), q)).toMatch(/anonymous actor/);
    }
  });
});

describe("rollback of 0015", () => {
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  const upSql = readFileSync(path.join(DIR, "0015_schedule_chain.sql"), "utf8");
  const downSql = readFileSync(path.join(DIR, "down", "0015_schedule_chain.sql"), "utf8");
  async function ownerRolledBack(fn: (tx: postgres.TransactionSql) => Promise<void>) {
    try {
      await owner.begin(async (tx) => {
        await fn(tx);
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
  }

  it("refuses while audit_log holds entries with the new actions", async () => {
    let err = "";
    await ownerRolledBack(async (tx) => {
      await tx`select set_config('app.tenant_id', ${A.id}, true)`;
      await tx`insert into audit_log (tenant_id, actor_type, action, entity_type, entity_id)
               values (${A.id}, 'system', 'room.created', 'room', ${sc.rooms[0].id})`;
      err = await tx.unsafe(downSql).then(
        () => "",
        (e: Error) => e.message,
      );
    });
    expect(err).toMatch(/remove them by hand before rolling back 0015/);
  });

  it("runs down and up again cleanly (inside one rolled-back transaction)", async () => {
    const seen: Record<string, unknown> = {};
    await ownerRolledBack(async (tx) => {
      // Other test files commit audit rows with actions of later migrations (e.g. import.undone from
      // syllabus-import-service); the down script restores an older action list, so the log is
      // cleared inside this rolled-back transaction.
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY; DELETE FROM audit_log;
        ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`);
      // 0117 (#102) turned 0015's class_session_tenant_class_starts_key into a partial unique index of
      // the same name, which 0015's down (DROP CONSTRAINT IF EXISTS) leaves and its up cannot re-add:
      // 0117 goes first, as `pnpm db:rollback` would (newest first).
      await tx.unsafe(ROLLBACK_0117);
      await tx.unsafe(downSql);
      const [d] = await tx`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'audit_log_action_check'`;
      seen.downHasRoom = String(d.def).includes("room.created");
      // Down restores the 0013 list (course.* stays), not the 0012 one.
      seen.downHasCourse = String(d.def).includes("course.fee_changed");
      seen.downRoster = (await tx`select count(*)::int as n from pg_proc where proname = 'app_class_roster'`)[0].n;
      const state = async () => ({
        settingPolicies: (await tx`select count(*)::int as n from pg_policies where tablename = 'tenant_setting'`)[0].n,
        helpers: (await tx`select count(*)::int as n from pg_proc
                          where proname in ('app_setting_int', 'app_attendance_window', 'app_attendance_teacher_may_write',
                                            'app_portal_children', 'app_portal_student_classes', 'app_portal_student_sessions')`)[0].n,
        // Bit 4 of tgtype = UPDATE: the roster guard fires on updates only after 0015.
        rosterGuardOnUpdate: (await tx`select (tgtype & 16) <> 0 as u from pg_trigger
                                      where tgname = 'class_enrolment_course_guard'`)[0].u,
        displayName: (await tx`select count(*)::int as n from information_schema.columns
                              where table_name = 'teacher' and column_name = 'display_name'`)[0].n,
        portalPolicies: (await tx`select count(*)::int as n from pg_policies where policyname like '%_portal_read'
                                  and tablename in ('class', 'class_session', 'class_enrolment', 'room')`)[0].n,
      });
      seen.down = await state();
      await tx.unsafe(upSql);
      const [u] = await tx`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'audit_log_action_check'`;
      seen.upHasRoom = String(u.def).includes("room.created");
      seen.up = await state();
    });
    expect(seen).toEqual({
      downHasRoom: false,
      downHasCourse: true,
      downRoster: 0,
      upHasRoom: true,
      down: { settingPolicies: 1, helpers: 0, rosterGuardOnUpdate: false, displayName: 0, portalPolicies: 0 },
      up: { settingPolicies: 4, helpers: 6, rosterGuardOnUpdate: true, displayName: 1, portalPolicies: 4 },
    });
  });
});
