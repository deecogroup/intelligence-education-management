// Session generation (issue #38) as the APP role under row-level security, through the class
// service and the session hook: N sessions numbered 1..N with the class's teacher and room
// (AC1), month-based courses (AC2), closures of the center or the class's branch skipped and
// pushed to the end, other branches ignored (AC3, AC4), 18:00 local stored as 11:00 UTC (AC5),
// regeneration replacing untaught sessions and never touching taught ones or ones with
// attendance (AC7; a schedule change is refused while there are any), the planned end
// date, the audit entry, two concurrent runs not doubling sessions, and who may read the class
// detail (AC8). Every case rolls back, except the concurrency case, which removes its class and
// audit entries afterwards.
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { createClass, getClassDetail, listClasses, updateClass, type ClassView } from "@/features/classes/service";
import { classSessionHooks, ScheduleLockedError, type ClassSessionHooks } from "@/features/classes/sessions";
import { planSessions } from "@/features/classes/plan";
import type { StaffContext } from "@/lib/auth/session";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const { rooms, teachers, classes: seedClasses } = A.records.schedule;
const [starters, , monthly] = A.records.courses;
const [T1, T2, T3] = teachers;
// Rooms free at the test classes' times: since 0086 (#76) a room cannot be double booked, and
// Phòng 101 (12) holds TN1-A on Monday and Wednesday evenings, Phòng 201 (12) LT-T on Saturdays.
const roomB1 = rooms.find((r) => r.branchId === B1 && r.capacity === 16)!;
const roomB2 = rooms.find((r) => r.branchId === B2 && r.capacity === 10)!;
const placed = new Set(A.records.schedule.classEnrolments.map((ce) => ce.enrolmentId));
/** A branch-1 enrolment in the starters course that is in no class yet (an imported one). */
const waitingB1 = A.records.enrolments.find((e) => e.branchId === B1 && e.courseId === starters.id && !placed.has(e.id))!;
const tn1a = seedClasses.find((c) => c.code === "TN1-A")!; // B1, teacher 1 (the teacher login)
const gtb1 = seedClasses.find((c) => c.code === "GT-B1")!; // B1, teacher 2; teacher 1 substitutes one session
const ltt = seedClasses.find((c) => c.code === "LT-T")!; // B2

function ctx(role: StaffRole): StaffContext {
  const u = A.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? A.branches.map((b) => b.id) : u.branchIds };
}
const owner = ctx("owner");

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 3 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function rolledBack<T>(c: StaffContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
    async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    },
    app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
async function refusal(p: Promise<unknown>): Promise<ForbiddenError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ForbiddenError) return e;
    throw e;
  }
  throw new Error("expected a ForbiddenError");
}

type SessionRow = { id: string; seq: number; starts: string; ends: string; local_date: string; local_start: string; teacher: string | null; room: string | null; status: string; version: number };
const sessionsOf = (tx: Tx, classId: string) =>
  tx.execute(sql`select s.id::text, s.sequence_no as seq,
      to_char(s.starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI') as starts,
      to_char(s.ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI') as ends,
      to_char(s.starts_at at time zone t.time_zone, 'YYYY-MM-DD') as local_date,
      to_char(s.starts_at at time zone t.time_zone, 'HH24:MI') as local_start,
      s.teacher_id::text as teacher, s.room_id::text as room, s.status, s.version
    from class_session s join tenant t on t.id = s.tenant_id
    where s.class_id = ${classId} order by s.starts_at`) as unknown as Promise<SessionRow[]>;
const plannedEnd = async (tx: Tx, classId: string) =>
  ((await tx.execute(sql`select planned_end_date::text as d from class where id = ${classId}`)) as unknown as { d: string | null }[])[0].d;
type Entry = { action: string; branch_id: string | null; data: Record<string, unknown> };
const generatedAudits = (tx: Tx, id: string) =>
  tx.execute(
    sql`select action, branch_id, data from audit_log where entity_type = 'class' and entity_id = ${id} and action = 'class.sessions_generated' order by id`,
  ) as unknown as Promise<Entry[]>;
/** Puts the waiting branch-1 student on the class and records them present in one session. */
async function attend(tx: Tx, classId: string, sessionId: string) {
  const [ce] = (await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
      values (${A.id}, ${B1}, ${classId}, ${waitingB1.id}, ${waitingB1.studentId}, '2026-01-01') returning id::text`)) as unknown as { id: string }[];
  await tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status)
      values (${A.id}, ${B1}, ${sessionId}, ${classId}, ${ce.id}, ${waitingB1.studentId}, 'present')`);
}
const addHoliday = (tx: Tx, branchId: string | null, start: string, end = start) =>
  tx.execute(sql`insert into holiday (tenant_id, branch_id, name, start_date, end_date) values (${A.id}, ${branchId}, 'Nghỉ kiểm thử', ${start}, ${end})`);

const monWed = [
  { weekday: 1, startTime: "18:00", endTime: "19:30" },
  { weekday: 3, startTime: "18:00", endTime: "19:30" },
];
const newClass = (over: Record<string, unknown> = {}) => ({
  branchId: B1,
  courseId: starters.id,
  code: "SG-01",
  name: "Lớp Sinh Buổi",
  startDate: "2027-01-04",
  slots: monWed,
  teacherId: T1.id,
  roomId: roomB1.id,
  maxStudents: 10,
  minStudents: null,
  // The seeded classes of teacher 1 meet at the same times: these tests are about something else (#100 has its own).
  clashOverride: { reasonCode: "other" },
  ...over,
});
async function create(tx: Tx, c: StaffContext, over: Record<string, unknown> = {}): Promise<string> {
  const r = await createClass({ tx }, c, newClass(over));
  if (!r.ok) throw new Error(JSON.stringify(r));
  return r.data.id;
}
const find = async (tx: Tx, c: StaffContext, id: string) => (await listClasses(tx, c, c.branchIds)).find((x) => x.id === id)!;
const asUpdate = (c: ClassView, over: Record<string, unknown> = {}) => ({
  id: c.id,
  version: c.version,
  code: c.code,
  name: c.name,
  startDate: c.startDate,
  slots: c.slots,
  teacherId: c.teacherId,
  roomId: c.roomId,
  maxStudents: c.maxStudents,
  minStudents: c.minStudents,
  status: c.status,
  ...over,
});
const plainPlan = (startDate: string, count: number) =>
  planSessions({ startDate, slots: monWed.map((s) => ({ ...s, timeZone: "Asia/Ho_Chi_Minh" })), length: { unit: "sessions", count }, branchId: B1, closures: [] });

describe("generation when a class is created", () => {
  it("AC1/AC5: a branch manager's new class gets exactly N sessions numbered 1..N with its teacher and room; 18:00 local is 11:00 UTC; planned end date and audit", async () => {
    const bm = ctx("branch_manager");
    const seen = await rolledBack(bm, async (tx) => {
      const id = await create(tx, bm);
      return { id, sessions: await sessionsOf(tx, id), end: await plannedEnd(tx, id), audits: await generatedAudits(tx, id), listed: await find(tx, bm, id) };
    });
    const expected = plainPlan("2027-01-04", starters.sessionCount!).sessions;
    expect(seen.sessions).toHaveLength(24);
    expect(seen.sessions.map((s) => s.seq)).toEqual(Array.from({ length: 24 }, (_, i) => i + 1));
    expect(seen.sessions.map((s) => s.local_date)).toEqual(expected.map((s) => s.date));
    expect(seen.sessions[0]).toMatchObject({ starts: "2027-01-04T11:00", ends: "2027-01-04T12:30", local_start: "18:00", teacher: T1.id, room: roomB1.id, status: "scheduled" });
    for (const s of seen.sessions) expect(s).toMatchObject({ teacher: T1.id, room: roomB1.id, status: "scheduled", local_start: "18:00" });
    expect(seen.end).toBe(expected.at(-1)!.date);
    expect(seen.listed.plannedEndDate).toBe(seen.end);
    expect(seen.audits).toEqual([
      {
        action: "class.sessions_generated",
        branch_id: B1,
        data: { created: 24, removed: 0, kept: 0, closedDaysSkipped: 0, firstDate: "2027-01-04", plannedEndDate: seen.end },
      },
    ]);
  });

  it("AC3/AC4: closures of the center and of the class's branch are skipped and pushed to the end; another branch's closure is ignored", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      await addHoliday(tx, null, "2027-01-06"); // Wednesday, center-wide
      await addHoliday(tx, B1, "2027-01-13"); // Wednesday, this branch
      await addHoliday(tx, B2, "2027-01-11", "2027-01-18"); // another branch: ignored
      const id = await create(tx, owner);
      return { sessions: await sessionsOf(tx, id), end: await plannedEnd(tx, id), audits: await generatedAudits(tx, id) };
    });
    const dates = seen.sessions.map((s) => s.local_date);
    expect(seen.sessions).toHaveLength(24);
    expect(seen.sessions.map((s) => s.seq)).toEqual(Array.from({ length: 24 }, (_, i) => i + 1));
    expect(dates).not.toContain("2027-01-06");
    expect(dates).not.toContain("2027-01-13");
    expect(dates).toEqual(expect.arrayContaining(["2027-01-04", "2027-01-11", "2027-01-18"]));
    // Two sessions pushed to the end: one week later than without closures.
    const plain = plainPlan("2027-01-04", 26).sessions.map((s) => s.date);
    expect(seen.end).toBe(plain.at(-1));
    expect(seen.audits[0].data).toMatchObject({ created: 24, closedDaysSkipped: 2, plannedEndDate: seen.end });
  });

  it("AC2: a month-based course of 3 months gets every Saturday slot from the start to the day before the same date 3 months later, closed days pushed to the end", async () => {
    const sales = ctx("sales"); // branch 2
    const seen = await rolledBack(owner, async (tx) => {
      const open = await create(tx, owner, { branchId: B2, courseId: monthly.id, code: "SG-M1", startDate: "2027-01-09", slots: [{ weekday: 6, startTime: "08:00", endTime: "10:00" }], teacherId: T3.id, roomId: roomB2.id });
      await addHoliday(tx, B2, "2027-01-30");
      // After SG-M1 in the same room (no double booking, 0086).
      const closed = await create(tx, owner, { branchId: B2, courseId: monthly.id, code: "SG-M2", startDate: "2027-01-09", slots: [{ weekday: 6, startTime: "10:30", endTime: "12:30" }], teacherId: T3.id, roomId: roomB2.id });
      return { open: await sessionsOf(tx, open), openEnd: await plannedEnd(tx, open), closed: await sessionsOf(tx, closed), closedEnd: await plannedEnd(tx, closed), salesSees: await getClassDetail(tx, sales, closed) };
    });
    // 09/01–08/04/2027: Saturdays 9, 16, 23, 30 Jan; 6, 13, 20, 27 Feb; 6, 13, 20, 27 Mar; 3 Apr = 13.
    expect(seen.open).toHaveLength(13);
    expect(seen.openEnd).toBe("2027-04-03");
    expect(seen.open[0]).toMatchObject({ starts: "2027-01-09T01:00", local_start: "08:00", teacher: T3.id, room: roomB2.id });
    expect(seen.closed).toHaveLength(13);
    expect(seen.closed.map((s) => s.local_date)).not.toContain("2027-01-30");
    expect(seen.closedEnd).toBe("2027-04-10");
    expect(seen.salesSees?.sessions).toHaveLength(13);
  });
});

describe("regeneration", () => {
  it("AC7: a new start date replaces the untaught sessions (any status), keeps the count, numbers 1..N again and moves the end date", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const id = await create(tx, owner);
      const before = await sessionsOf(tx, id);
      // A one-off cancellation or move under the old plan is part of it and goes too.
      await tx.execute(sql`update class_session set status = 'cancelled' where id = ${before[1].id}`);
      await tx.execute(sql`update class_session set status = 'moved' where id = ${before[2].id}`);
      const c = await find(tx, owner, id);
      const r = await updateClass({ tx }, owner, asUpdate(c, { startDate: "2027-02-01" }));
      return { r, before, after: await sessionsOf(tx, id), end: await plannedEnd(tx, id), audits: await generatedAudits(tx, id) };
    });
    expect(seen.r).toMatchObject({ ok: true });
    expect(seen.after).toHaveLength(24);
    expect(seen.after.map((s) => s.seq)).toEqual(Array.from({ length: 24 }, (_, i) => i + 1));
    expect(seen.after[0].local_date).toBe("2027-02-01");
    expect(seen.after.map((s) => s.id).filter((x) => seen.before.some((b) => b.id === x))).toEqual([]);
    expect(seen.end).toBe(plainPlan("2027-02-01", 24).sessions.at(-1)!.date);
    expect(seen.audits.map((a) => a.data)).toEqual([
      expect.objectContaining({ created: 24, removed: 0, kept: 0 }),
      { created: 24, removed: 24, kept: 0, closedDaysSkipped: 0, firstDate: "2027-02-01", plannedEndDate: seen.end },
    ]);
  });

  it("a pattern change regenerates on the new weekdays and times", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const id = await create(tx, owner);
      const c = await find(tx, owner, id);
      // Before 18:00: GT-B1 holds the room on Tuesday evenings.
      await updateClass({ tx }, owner, asUpdate(c, { slots: [{ weekday: 2, startTime: "16:00", endTime: "17:30" }] }));
      return sessionsOf(tx, id);
    });
    expect(seen).toHaveLength(24);
    expect(new Set(seen.map((s) => `${s.local_start} ${new Date(`${s.local_date}T00:00:00Z`).getUTCDay()}`))).toEqual(new Set(["16:00 2"]));
  });

  it("AC7: a schedule change is refused while a session is taught; called directly, regeneration refuses too and changes nothing", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      // Started in the past so sessions can be taught (taught_at >= starts_at).
      const id = await create(tx, owner, { startDate: "2026-10-05" });
      const before = await sessionsOf(tx, id);
      await tx.execute(sql`update class_session set status = 'taught' where id in (${before[0].id}, ${before[1].id})`);
      const marked = await sessionsOf(tx, id);
      const c = await find(tx, owner, id);
      const r = await updateClass({ tx }, owner, asUpdate(c, { startDate: "2026-10-12" }));
      const direct = await tx
        .transaction((sp) => classSessionHooks.regenerate(sp, owner, { classId: id, reason: "schedule_changed" }))
        .then(() => null, (e: unknown) => e);
      return { r, direct, marked, after: await sessionsOf(tx, id) };
    });
    expect(seen.r).toEqual({ ok: false, error: { code: "classes.schedule_locked", fields: { startDate: "classes.schedule_locked" } } });
    expect(seen.direct).toBeInstanceOf(ScheduleLockedError);
    expect(seen.after).toEqual(seen.marked);
  });

  it("an untaught session with attendance locks the schedule (no 500): refused, nothing changes", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const id = await create(tx, owner);
      const before = await sessionsOf(tx, id);
      await attend(tx, id, before[2].id); // a scheduled (not yet taught) session
      const c = await find(tx, owner, id);
      const r = await updateClass({ tx }, owner, asUpdate(c, { startDate: "2027-02-01", slots: [{ weekday: 2, startTime: "17:00", endTime: "18:30" }] }));
      return { r, before, after: await sessionsOf(tx, id), cls: await find(tx, owner, id) };
    });
    expect(seen.r).toEqual({
      ok: false,
      error: { code: "classes.schedule_locked", fields: { startDate: "classes.schedule_locked", slots: "classes.schedule_locked" } },
    });
    expect(seen.after).toEqual(seen.before);
    expect(seen.cls.startDate).toBe("2027-01-04");
  });

  it("a session taught between the check and the regeneration (race): refused, and the class edit is rolled back", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const id = await create(tx, owner, { startDate: "2026-10-05" });
      const before = await sessionsOf(tx, id);
      const racing: ClassSessionHooks = {
        ...classSessionHooks,
        async regenerate(sp, c, input) {
          await sp.execute(sql`update class_session set status = 'taught' where id = ${before[3].id}`);
          return classSessionHooks.regenerate(sp, c, input);
        },
      };
      const c = await find(tx, owner, id);
      const r = await updateClass({ tx, sessions: racing }, owner, asUpdate(c, { startDate: "2026-10-12", name: "Lớp Đổi Tên", clashOverride: { reasonCode: "other" } }));
      return { r, before, after: await sessionsOf(tx, id), cls: await find(tx, owner, id), audits: await generatedAudits(tx, id) };
    });
    expect(seen.r).toEqual({ ok: false, error: { code: "classes.schedule_locked", fields: { startDate: "classes.schedule_locked" } } });
    expect(seen.after).toEqual(seen.before);
    expect(seen.cls).toMatchObject({ startDate: "2026-10-05", name: "Lớp Sinh Buổi", version: 1 });
    expect(seen.audits).toHaveLength(1);
  });

  it("AC7: regeneration keeps taught sessions and those with attendance, plans the rest after the last kept one, numbered with the free numbers up to N", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const id = await create(tx, owner, { startDate: "2026-10-05" });
      const before = await sessionsOf(tx, id);
      await tx.execute(sql`update class_session set status = 'taught' where id = ${before[0].id}`);
      await attend(tx, id, before[3].id); // session 4 has attendance; 2 and 3 have none
      const keptBefore = [(await sessionsOf(tx, id))[0], (await sessionsOf(tx, id))[3]];
      // Not a schedule change (that is refused): the direct run used for a new class.
      const r = await classSessionHooks.regenerate(tx, owner, { classId: id, reason: "created" });
      return { r, before, keptBefore, after: await sessionsOf(tx, id), end: await plannedEnd(tx, id) };
    });
    expect(seen.r).toMatchObject({ created: 22, removed: 22, kept: 2 });
    expect(seen.after).toHaveLength(24);
    expect(seen.after.slice(0, 2)).toEqual(seen.keptBefore);
    expect(seen.after.map((s) => s.seq)).toEqual([1, 4, 2, 3, ...Array.from({ length: 20 }, (_, i) => i + 5)]);
    expect(Math.max(...seen.after.map((s) => s.seq))).toBe(24);
    expect(new Set(seen.after.map((s) => s.seq)).size).toBe(24);
    expect(seen.after[2].local_date > seen.keptBefore[1].local_date).toBe(true);
    expect(seen.end).toBe(seen.after.at(-1)!.local_date);
  });

  it("running twice in one transaction leaves N sessions; a duplicate start instant is refused by the database (23505)", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const id = await create(tx, owner);
      await classSessionHooks.regenerate(tx, owner, { classId: id, reason: "schedule_changed" });
      const count = (await sessionsOf(tx, id)).length;
      const dup = await tx
        .transaction(async (sp) => {
          await sp.execute(sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at)
            select tenant_id, branch_id, class_id, 99, starts_at, ends_at from class_session where class_id = ${id} and sequence_no = 1`);
        })
        .then(
          () => "inserted",
          (e: { code?: string; cause?: { code?: string } }) => e.cause?.code ?? e.code,
        );
      return { count, dup };
    });
    expect(seen.count).toBe(24);
    expect(seen.dup).toBe("23505");
  });

  it("two concurrent regenerations of one class wait for each other and never double the sessions", async () => {
    const code = `SG-CC-${Date.now().toString(36)}`.slice(0, 30);
    const id = await withTenant(owner, (tx) => create(tx, owner, { code }), app.db);
    try {
      const run = () => withTenant(owner, (tx) => classSessionHooks.regenerate(tx, owner, { classId: id, reason: "schedule_changed" }), app.db);
      const results = await Promise.all([run(), run()]);
      expect(results.map((r) => r.created)).toEqual([24, 24]);
      expect(results.map((r) => r.removed).sort()).toEqual([24, 24]);
      const rows = await withTenant(owner, (tx) => sessionsOf(tx, id), app.db);
      expect(rows).toHaveLength(24);
      expect(rows.map((s) => s.seq)).toEqual(Array.from({ length: 24 }, (_, i) => i + 1));
    } finally {
      await withTenant(owner, (tx) => tx.execute(sql`delete from class where id = ${id}`), app.db);
      // Committed audit entries of this class would block the migration rollback tests (they
      // refuse while audit_log holds class.* actions): removed as the database owner.
      const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
      try {
        // FORCE RLS applies to the owner too and audit_log has no delete policy: lifted for
        // this delete only (same transaction), as the migration tests do.
        await s.begin(async (tx) => {
          await tx`alter table audit_log no force row level security`;
          await tx`delete from audit_log where tenant_id = ${A.id} and entity_type = 'class' and entity_id = ${id} and action like 'class.%'`;
          await tx`alter table audit_log force row level security`;
        });
      } finally {
        await s.end();
      }
    }
  });

  it("a schedule change while the class teacher is no longer active is refused with a field error before anything is written", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const id = await create(tx, owner, { teacherId: T2.id });
      await tx.execute(sql`update teacher set is_active = false where id = ${T2.id}`);
      const c = await find(tx, owner, id);
      const r = await updateClass({ tx }, owner, asUpdate(c, { startDate: "2027-02-01" }));
      return { r, after: await sessionsOf(tx, id), start: (await find(tx, owner, id)).startDate };
    });
    expect(seen.r).toEqual({ ok: false, error: { code: "classes.teacher_inactive", fields: { teacherId: "classes.teacher_inactive" } } });
    expect(seen.after[0].local_date).toBe("2027-01-04");
    expect(seen.start).toBe("2027-01-04");
  });

  it("generation is refused to accountant, HR and teachers (403), even called directly", async () => {
    for (const role of ["accountant", "hr", "teacher"] as const) {
      const c = ctx(role);
      const e = await refusal(rolledBack(c, (tx) => classSessionHooks.regenerate(tx, c, { classId: tn1a.id, reason: "schedule_changed" })));
      expect(e.reason, role).toBe("role");
    }
  });
});

describe("class detail (AC6, AC8)", () => {
  it("planners, accountant and HR of the branch see every session with local date, weekday, times, room, teacher and status; only planners may edit", async () => {
    for (const role of ["owner", "branch_manager", "accountant", "hr"] as const) {
      const c = ctx(role);
      const d = await rolledBack(c, (tx) => getClassDetail(tx, c, tn1a.id));
      expect(d, role).not.toBeNull();
      expect(d!.cls).toMatchObject({ id: tn1a.id, code: "TN1-A", canEdit: role === "owner" || role === "branch_manager" });
      expect(d!.timeZone).toBe("Asia/Ho_Chi_Minh");
      expect(d!.sessions.length, role).toBe(24);
      expect(d!.sessions[0]).toMatchObject({ sequenceNo: 1, date: "2026-11-02", weekday: 1, startTime: "18:00", endTime: "19:30", teacherName: T1.fullName, status: "taught" });
      expect(Object.keys(d!.sessions[0]).sort()).toEqual([
        // #102: the closure re-plan's "needs fixing" flag.
        "clashFlagged",
        "date",
        "endTime",
        // #101: the session editor's ids, version and attendance lock (no names or figures beyond the above).
        "hasAttendance",
        "id",
        "lessonNumber",
        "lessonTitle",
        "roomId",
        "roomName",
        "sequenceNo",
        "startTime",
        "status",
        "substituteName",
        "teacherId",
        "teacherName",
        "version",
        "weekday",
      ]);
    }
  });

  it("a class of a branch the user does not have is not found (null → 404)", async () => {
    const bm = ctx("branch_manager"); // branch 1
    const sales = ctx("sales"); // branch 2
    expect(await rolledBack(bm, (tx) => getClassDetail(tx, bm, ltt.id))).toBeNull();
    expect(await rolledBack(sales, (tx) => getClassDetail(tx, sales, tn1a.id))).toBeNull();
    expect(await rolledBack(bm, (tx) => getClassDetail(tx, bm, "00000000-0000-4000-8000-000000000000"))).toBeNull();
  });

  it("a teacher sees their own class's sessions, but not a class they only substitute in", async () => {
    const teacher = ctx("teacher");
    const own = await rolledBack(teacher, (tx) => getClassDetail(tx, teacher, tn1a.id));
    expect(own?.cls.canEdit).toBe(false);
    expect(own?.sessions.length).toBe(24);
    expect(await rolledBack(teacher, (tx) => getClassDetail(tx, teacher, gtb1.id))).toBeNull();
  });
});
