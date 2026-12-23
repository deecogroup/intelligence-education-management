// Classes service (issue #37) as the APP role under row-level security: who creates and edits
// classes (owner, branch manager, sales of the branch; accountant, HR, teacher 403; another
// branch 403 or 404; another center's teacher or room 404), the weekly pattern rules (AC3),
// the room-capacity warning (AC2), class_guard's refusals as field errors, edits before and
// after a taught session (AC5), status (AC6), the list (AC8: a teacher sees their own classes,
// counts of current roster rows), the session hook for #38, and the audit entries. Every case
// rolls back.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { createClass, listClasses, lockTeacherAssignment, listClassFormOptions, updateClass, type ClassView } from "@/features/classes/service";
import { classSessionHooks, type ClassSessionHooks } from "@/features/classes/sessions";
import type { StaffContext } from "@/lib/auth/session";
import { todayIn } from "@/lib/format/date";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TAUGHT_BEFORE, SEED_TENANTS } from "../../scripts/db/seed-data.mts";

// Fixed clock for edits: the hard-coded 2027 dates below stay in the future whatever the real date (#458).
const NOW = new Date("2026-12-01T00:00:00.000Z");

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const { rooms, teachers, classes: seedClasses, sessions: seedSessions, classEnrolments } = A.records.schedule;
const [starters, b1Course, monthly] = A.records.courses;
const [T1, T2, T3] = teachers;
const roomB1 = rooms.find((r) => r.branchId === B1 && r.capacity === 12)!; // Phòng 101, 12
const roomB1Big = rooms.find((r) => r.branchId === B1 && r.capacity === 16)!; // Phòng 102, 16
const roomB2 = rooms.find((r) => r.branchId === B2)!;
const taughtClass = seedClasses.find((c) => c.code === "TN1-A")!; // B1, teacher 1, sessions taught

function ctx(role: StaffRole, t = A): StaffContext {
  const u = t.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
}

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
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
type Entry = { action: string; branch_id: string | null; data: Record<string, unknown> };
const audits = (tx: Tx, id: string) =>
  tx.execute(sql`select action, branch_id, data from audit_log where entity_type = 'class' and entity_id = ${id} order by id`) as unknown as Promise<Entry[]>;
const one = <T,>(rows: unknown) => (rows as T[])[0];

/** Hooks that record their calls and do nothing (the real ones are tested separately). */
function spyHooks() {
  const hooks: ClassSessionHooks = {
    regenerate: vi.fn(async () => ({ created: 0, removed: 0, kept: 0, closedDaysSkipped: 0, plannedEndDate: null })),
    carryTeacherAndRoom: vi.fn(async () => ({ changed: 0 })),
  };
  return hooks;
}

const newClass = (over: Record<string, unknown> = {}) => ({
  branchId: B1,
  courseId: starters.id,
  code: "KT-01",
  name: "Lớp Kiểm Thử",
  startDate: "2027-02-01",
  slots: [
    { weekday: 1, startTime: "18:00", endTime: "19:30" },
    { weekday: 3, startTime: "18:00", endTime: "19:30" },
  ],
  teacherId: T1.id,
  roomId: roomB1.id,
  maxStudents: 10,
  minStudents: 4,
  ...over,
});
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
const find = async (tx: Tx, c: StaffContext, id: string) => (await listClasses(tx, c, c.branchIds)).find((x) => x.id === id)!;

const lockedFor = async (tx: Tx, id: string) => {
  await lockTeacherAssignment(tx, A.id, id);
  return one<{ n: number }>(
    await tx.execute(sql`select count(*)::int as n from pg_locks where locktype = 'advisory' and pid = pg_backend_pid() and granted
      and ((classid::bigint << 32) | objid::bigint) = hashtextextended(${`substitute:${A.id}:${T1.id.toLowerCase()}`}, 0)`),
  ).n;
};

describe("create", () => {
  it("#364: saving a class with a teacher takes the per-teacher advisory lock (shared with substitute saves), keyed on the lower-case teacher id", async () => {
    const bm = ctx("branch_manager");
    const key = (id: string) => sql`select count(*)::int as n from pg_locks where locktype = 'advisory' and pid = pg_backend_pid() and granted
      and ((classid::bigint << 32) | objid::bigint) = hashtextextended(${`substitute:${A.id}:${id}`}, 0)`;
    const seen = await rolledBack(bm, async (tx) => {
      const before = one<{ n: number }>(await tx.execute(key(T1.id))).n;
      const created = await createClass({ tx, sessions: spyHooks() }, bm, newClass());
      if (!created.ok) throw new Error(JSON.stringify(created));
      return { before, after: one<{ n: number }>(await tx.execute(key(T1.id))).n };
    });
    expect(seen.before).toBe(0);
    expect(seen.after).toBe(1);
  });

  it("#364: the lock key is the same for an upper-case teacher id", async () => {
    const bm = ctx("branch_manager");
    expect(await rolledBack(bm, (tx) => lockedFor(tx, T1.id.toUpperCase()))).toBe(1);
  });

  it("a branch manager creates a planned class with its pattern in the tenant's zone; listed with course, teacher, room, pattern; audited; generation hook called", async () => {
    const bm = ctx("branch_manager"); // branch 1
    const hooks = spyHooks();
    const seen = await rolledBack(bm, async (tx) => {
      const created = await createClass({ tx, sessions: hooks }, bm, newClass());
      if (!created.ok) throw new Error(JSON.stringify(created));
      const id = created.data.id;
      return {
        created,
        listed: await find(tx, bm, id),
        patterns: (await tx.execute(
          sql`select weekday, to_char(start_time, 'HH24:MI') as s, to_char(end_time, 'HH24:MI') as e, time_zone from class_pattern where class_id = ${id} order by weekday`,
        )) as unknown as { weekday: number; s: string; e: string; time_zone: string }[],
        tz: one<{ tz: string }>(await tx.execute(sql`select time_zone as tz from tenant where id = ${A.id}`)).tz,
        audits: await audits(tx, id),
      };
    });
    expect(seen.created).toEqual({ ok: true, data: { id: expect.any(String), overRoomCapacity: false, clashWarnings: expect.any(Array), guests: [], familiesNotified: null } });
    expect(seen.listed).toMatchObject({
      branchId: B1,
      courseId: starters.id,
      courseName: starters.name,
      code: "KT-01",
      name: "Lớp Kiểm Thử",
      teacherId: T1.id,
      teacherName: T1.fullName,
      roomId: roomB1.id,
      roomName: roomB1.name,
      roomCapacity: 12,
      startDate: "2027-02-01",
      plannedEndDate: null, // AC4: until sessions are generated (#38)
      maxStudents: 10,
      minStudents: 4,
      status: "planned", // AC6
      studentCount: 0,
      hasTaughtSessions: false,
      canEdit: true,
      slots: [
        { weekday: 1, startTime: "18:00", endTime: "19:30" },
        { weekday: 3, startTime: "18:00", endTime: "19:30" },
      ],
    });
    expect(seen.patterns).toEqual([
      { weekday: 1, s: "18:00", e: "19:30", time_zone: seen.tz },
      { weekday: 3, s: "18:00", e: "19:30", time_zone: seen.tz },
    ]);
    expect(hooks.regenerate).toHaveBeenCalledWith(expect.anything(), bm, { classId: seen.created.ok && seen.created.data.id, reason: "created", request: undefined });
    expect(seen.audits).toEqual([
      {
        action: "class.created",
        branch_id: B1,
        data: { courseId: starters.id, teacherId: T1.id, roomId: roomB1.id, startDate: "2027-02-01", maxSize: 10, minToOpen: 4, slots: 2, scheduleLater: false },
      },
    ]);
  });

  it("AC2: a maximum above the room capacity saves with a warning; equal does not warn", async () => {
    const owner = ctx("owner");
    const seen = await rolledBack(owner, async (tx) => ({
      // On evenings when Phòng 101 is free, and not at the same time as each other (no double booking, 0086).
      over: await createClass({ tx }, owner, newClass({ code: "KT-02", maxStudents: 14, slots: [{ weekday: 2, startTime: "18:00", endTime: "19:30" }] })),
      equal: await createClass({ tx }, owner, newClass({ code: "KT-03", maxStudents: 12, slots: [{ weekday: 4, startTime: "18:00", endTime: "19:30" }] })),
    }));
    expect(seen.over).toMatchObject({ ok: true, data: { overRoomCapacity: true } });
    expect(seen.equal).toMatchObject({ ok: true, data: { overRoomCapacity: false, clashWarnings: expect.any(Array) } });
  });

  it("AC3: an end not after the start, or overlapping slots, block saving with per-slot errors; nothing is written", async () => {
    const owner = ctx("owner");
    const seen = await rolledBack(owner, async (tx) => ({
      backwards: await createClass({ tx }, owner, newClass({ slots: [{ weekday: 2, startTime: "19:30", endTime: "18:00" }] })),
      overlap: await createClass(
        { tx },
        owner,
        newClass({
          slots: [
            { weekday: 2, startTime: "18:00", endTime: "19:30" },
            { weekday: 4, startTime: "18:00", endTime: "19:30" },
            { weekday: 2, startTime: "19:00", endTime: "20:30" },
          ],
        }),
      ),
      minOverMax: await createClass({ tx }, owner, newClass({ maxStudents: 6, minStudents: 8 })),
      written: one<{ n: number }>(await tx.execute(sql`select count(*)::int as n from class where code = 'KT-01'`)).n,
    }));
    expect(seen.backwards).toEqual({ ok: false, error: { code: "classes.slot_end_before_start", fields: { "slots.0": "classes.slot_end_before_start" } } });
    expect(seen.overlap).toEqual({ ok: false, error: { code: "classes.slots_overlap", fields: { "slots.2": "classes.slots_overlap" } } });
    expect(seen.minOverMax).toEqual({ ok: false, error: { code: "classes.min_over_max", fields: { minStudents: "classes.min_over_max" } } });
    expect(seen.written).toBe(0);
  });

  it("class_guard's refusals answer field errors: course not offered or retired, teacher not at the branch or inactive, room inactive; a duplicate code too", async () => {
    const owner = ctx("owner");
    const seen = await rolledBack(owner, async (tx) => {
      const notOffered = await createClass({ tx }, owner, newClass({ branchId: B2, courseId: b1Course.id, roomId: roomB2.id, teacherId: T1.id }));
      const teacherElsewhere = await createClass({ tx }, owner, newClass({ branchId: B2, courseId: monthly.id, roomId: roomB2.id, teacherId: T2.id }));
      const duplicate = await createClass({ tx }, owner, newClass({ code: ` ${taughtClass.code} ` }));
      await tx.execute(sql`update course set status = 'retired' where id = ${starters.id}`);
      const retired = await createClass({ tx }, owner, newClass({ code: "KT-04" }));
      await tx.execute(sql`update course set status = 'active' where id = ${starters.id}`);
      await tx.execute(sql`update teacher set is_active = false where id = ${T2.id}`);
      const inactiveTeacher = await createClass({ tx }, owner, newClass({ code: "KT-05", teacherId: T2.id }));
      await tx.execute(sql`update room set is_active = false where id = ${roomB1Big.id}`);
      const inactiveRoom = await createClass({ tx }, owner, newClass({ code: "KT-06", roomId: roomB1Big.id }));
      return { notOffered, teacherElsewhere, duplicate, retired, inactiveTeacher, inactiveRoom };
    });
    expect(seen.notOffered).toEqual({ ok: false, error: { code: "classes.course_not_offered", fields: { courseId: "classes.course_not_offered" } } });
    expect(seen.teacherElsewhere).toEqual({ ok: false, error: { code: "classes.teacher_not_at_branch", fields: { teacherId: "classes.teacher_not_at_branch" } } });
    expect(seen.duplicate).toEqual({ ok: false, error: { code: "classes.code_taken", fields: { code: "classes.code_taken" } } });
    expect(seen.retired).toEqual({ ok: false, error: { code: "classes.course_retired", fields: { courseId: "classes.course_retired" } } });
    expect(seen.inactiveTeacher).toEqual({ ok: false, error: { code: "classes.teacher_inactive", fields: { teacherId: "classes.teacher_inactive" } } });
    expect(seen.inactiveRoom).toEqual({ ok: false, error: { code: "classes.room_inactive", fields: { roomId: "classes.room_inactive" } } });
  });

  it("#100: a class whose sessions would overlap another class in the same room is refused as classes.clashes (409, a room clash), and nothing is written", async () => {
    const owner = ctx("owner");
    const slots = [{ weekday: 6, startTime: "18:00", endTime: "19:30" }];
    const seen = await rolledBack(owner, async (tx) => {
      const first = await createClass({ tx }, owner, newClass({ code: "KT-07", slots }));
      const countsOf = async () => ({
        created: one<{ n: number }>(await tx.execute(sql`select count(*)::int as n from audit_log where action = 'class.created'`)).n,
        sessions: one<{ n: number }>(await tx.execute(sql`select count(*)::int as n from class_session where room_id = ${roomB1.id}`)).n,
      });
      const before = await countsOf();
      // Another teacher, so the room is the only clash; an override does not help a room clash.
      const second = await createClass({ tx }, owner, newClass({ code: "KT-08", teacherId: T2.id, slots: [{ weekday: 6, startTime: "19:00", endTime: "20:00" }] }));
      return {
        first,
        second,
        written: one<{ n: number }>(await tx.execute(sql`select count(*)::int as n from class where code = 'KT-08'`)).n,
        // The refused class left no audit row and no session in the room (a foreign key forbids orphans, so count the room's sessions).
        before,
        after: await countsOf(),
      };
    });
    expect(seen.first).toMatchObject({ ok: true });
    expect(seen.second).toMatchObject({ ok: false, error: { code: "classes.clashes", details: { canOverride: true } } });
    const clashes = (seen.second as unknown as { error: { details: { clashes: { kind: string; severity: string; with: { kind: string; classCode: string } }[] } } }).error.details.clashes;
    expect(clashes.length).toBeGreaterThan(0);
    expect(clashes.filter((c) => c.kind === "room").every((c) => c.severity === "block" && c.with.kind === "session" && c.with.classCode === "KT-07")).toBe(true);
    expect(clashes.some((c) => c.kind === "room")).toBe(true);
    expect(seen.written).toBe(0);
    expect(seen.before.sessions).toBeGreaterThan(0);
    expect(seen.after).toEqual(seen.before);
  });

  it("#100: editing a class so that its room, or its pattern, overlaps another class in the room is refused as classes.clashes (a room clash) and nothing is saved", async () => {
    const owner = ctx("owner");
    const sat = [{ weekday: 6, startTime: "18:00", endTime: "19:30" }];
    const seen = await rolledBack(owner, async (tx) => {
      const first = await createClass({ tx }, owner, newClass({ code: "KT-10", slots: sat }));
      // Another teacher and room, so the edit below is the first time the two classes share the room.
      const second = await createClass({ tx }, owner, newClass({ code: "KT-11", teacherId: T2.id, roomId: roomB1Big.id, slots: sat }));
      if (!first.ok || !second.ok) throw new Error(JSON.stringify({ first, second }));
      const c2 = await find(tx, owner, second.data.id);
      const room = await updateClass({ tx, now: () => NOW }, owner, asUpdate(c2, { roomId: roomB1.id }));
      const pattern = await updateClass({ tx, now: () => NOW }, owner, asUpdate(c2, { slots: [{ weekday: 6, startTime: "19:00", endTime: "20:00" }], roomId: roomB1.id }));
      // A later slot of the same day in the room it already has: no clash, saves.
      const free = await updateClass({ tx, now: () => NOW }, owner, asUpdate(c2, { slots: [{ weekday: 6, startTime: "20:00", endTime: "21:30" }] }));
      const after = await find(tx, owner, second.data.id);
      // A pattern-only change in the room the class already has, onto a time another class holds in that room.
      const third = await createClass({ tx }, owner, newClass({ code: "KT-12", teacherId: T2.id, roomId: roomB1Big.id, slots: [{ weekday: 6, startTime: "21:30", endTime: "22:30" }] }));
      if (!third.ok) throw new Error(JSON.stringify(third));
      const c3 = await find(tx, owner, third.data.id);
      const own = await updateClass({ tx, now: () => NOW }, owner, asUpdate(c3, { slots: [{ weekday: 6, startTime: "21:00", endTime: "22:00" }] }));
      const ownAfter = await find(tx, owner, third.data.id);
      return { room, pattern, free, c2, after, own, ownAfter };
    });
    for (const r of [seen.room, seen.pattern]) {
      expect(r).toMatchObject({ ok: false, error: { code: "classes.clashes" } });
      const clashes = (r as unknown as { error: { details: { clashes: { kind: string; with: { classCode: string } }[] } } }).error.details.clashes;
      expect(clashes.some((c) => c.kind === "room" && c.with.classCode === "KT-10")).toBe(true);
    }
    expect(seen.free).toMatchObject({ ok: true });
    expect(seen.after).toMatchObject({ roomId: roomB1Big.id, slots: [{ weekday: 6, startTime: "20:00", endTime: "21:30" }] });
    expect(seen.own).toMatchObject({ ok: false, error: { code: "classes.clashes" } });
    const ownClashes = (seen.own as unknown as { error: { details: { clashes: { kind: string; with: { classCode: string } }[] } } }).error.details.clashes;
    expect(ownClashes.some((c) => c.kind === "room" && c.with.classCode === "KT-11")).toBe(true);
    expect(seen.ownAfter).toMatchObject({ roomId: roomB1Big.id, slots: [{ weekday: 6, startTime: "21:30", endTime: "22:30" }] });
  });

  it("#455: an edit changing both room and pattern saves when only the old slot overlaps another class in the new room (sessions are replaced before the room is carried)", async () => {
    const owner = ctx("owner");
    const sat = [{ weekday: 6, startTime: "18:00", endTime: "19:30" }];
    const seen = await rolledBack(owner, async (tx) => {
      const first = await createClass({ tx }, owner, newClass({ code: "KT-20", slots: sat }));
      // Another teacher and room: the class's old slot in roomB1 would overlap KT-20, its new slot does not.
      const second = await createClass({ tx }, owner, newClass({ code: "KT-21", teacherId: T2.id, roomId: roomB1Big.id, slots: sat }));
      if (!first.ok || !second.ok) throw new Error(JSON.stringify({ first, second }));
      const c2 = await find(tx, owner, second.data.id);
      const r = await updateClass({ tx, now: () => NOW }, owner, asUpdate(c2, { roomId: roomB1.id, slots: [{ weekday: 6, startTime: "20:00", endTime: "21:30" }] }));
      const after = await find(tx, owner, second.data.id);
      const sessions = (await tx.execute(
        sql`select room_id::text as room, teacher_id::text as teacher, to_char(starts_at at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI') as local_start from class_session where class_id = ${second.data.id}`,
      )) as unknown as { room: string; teacher: string; local_start: string }[];
      return { r, after, sessions };
    });
    expect(seen.r).toMatchObject({ ok: true });
    expect(seen.after).toMatchObject({ roomId: roomB1.id, slots: [{ weekday: 6, startTime: "20:00", endTime: "21:30" }] });
    expect(seen.sessions.length).toBeGreaterThan(0);
    expect(seen.sessions.every((x) => x.room === roomB1.id && x.teacher === T2.id && x.local_start === "20:00")).toBe(true);
  });

  it("0086 backstop: a writer that takes the room after the check (23P01) is still classes.room_double_booked on roomId, with details.clashes, and nothing is written", async () => {
    const owner = ctx("owner");
    const seen = await rolledBack(owner, async (tx) => {
      // Takes the room between the check and the write: the hook runs inside the save's savepoint.
      const hooks: ClassSessionHooks = {
        ...classSessionHooks,
        regenerate: async (sp, c, input) => {
          // A session of another class (the writer that won the race), in the room at the first planned time.
          await sp.execute(sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id)
            select tenant_id, branch_id, id, 98, '2027-02-01T11:00:00Z', '2027-02-01T12:30:00Z', ${roomB1.id}, null from class where id = ${taughtClass.id}`);
          return classSessionHooks.regenerate(sp, c, input);
        },
      };
      const r = await createClass({ tx, sessions: hooks }, owner, newClass({ code: "KT-09" }));
      return { r, written: one<{ n: number }>(await tx.execute(sql`select count(*)::int as n from class where code = 'KT-09'`)).n };
    });
    // The savepoint rolled the competing row back too, so the clash list may be empty ("just taken").
    expect(seen.r).toEqual({ ok: false, error: { code: "classes.room_double_booked", fields: { roomId: "classes.room_double_booked" }, details: { clashes: expect.any(Array) } } });
    expect(seen.written).toBe(0);
  });

  it("sales create classes at their branch (2) only; another branch is 403", async () => {
    const sales = ctx("sales"); // branch 2
    const seen = await rolledBack(sales, async (tx) => ({
      mine: await createClass({ tx }, sales, newClass({ branchId: B2, courseId: monthly.id, teacherId: T3.id, roomId: roomB2.id })),
      other: await refusal(createClass({ tx }, sales, newClass())),
    }));
    expect(seen.mine).toMatchObject({ ok: true });
    expect(seen.other).toMatchObject({ permission: "classes.write", reason: "branch", branchId: B1 });
  });

  it("AC7: a teacher or room of another center, or a room of another branch, is not found", async () => {
    const owner = ctx("owner");
    const bm = ctx("branch_manager");
    const foreignTeacher = B.records.schedule.teachers[0];
    const foreignRoom = B.records.schedule.rooms[0];
    const seen = {
      ...(await rolledBack(owner, async (tx) => ({
        teacher: await createClass({ tx }, owner, newClass({ teacherId: foreignTeacher.id })),
        room: await createClass({ tx }, owner, newClass({ roomId: foreignRoom.id })),
        roomOtherBranch: await createClass({ tx }, owner, newClass({ roomId: roomB2.id })),
        course: await createClass({ tx }, owner, newClass({ courseId: B.records.courses[0].id })),
      }))),
      bmRoomOtherBranch: await rolledBack(bm, (tx) => createClass({ tx }, bm, newClass({ roomId: roomB2.id }))),
    };
    for (const r of Object.values(seen)) expect(r).toEqual({ ok: false, error: { code: "not_found" } });
  });

  it.each(["accountant", "hr", "teacher"] as const)("AC7: %s cannot create or edit a class (403); they read the list without edit rights", async (role) => {
    const c = ctx(role);
    const seen = await rolledBack(c, async (tx) => {
      const listed = await listClasses(tx, c, c.branchIds);
      return {
        listed,
        create: await refusal(createClass({ tx }, c, newClass())),
        update: await refusal(updateClass({ tx, now: () => NOW }, c, { ...asUpdate(listed[0] ?? ({ id: taughtClass.id } as ClassView)), name: "X" })),
        options: await listClassFormOptions(tx, c, c.branchIds),
      };
    });
    expect(seen.listed.length).toBeGreaterThan(0);
    expect(seen.listed.every((x) => !x.canEdit)).toBe(true);
    expect(seen.create).toMatchObject({ permission: "classes.write", reason: "role" });
    expect(seen.update).toMatchObject({ permission: "classes.write", reason: "role" });
    expect(seen.options).toEqual([]);
  });
});

describe("edit", () => {
  it("AC5: name, limits, teacher and room change after sessions are taught; future scheduled sessions take the new teacher and room, taught ones keep theirs", async () => {
    const bm = ctx("branch_manager");
    const now = new Date(SEED_TAUGHT_BEFORE);
    const seen = await rolledBack(bm, async (tx) => {
      const before = await find(tx, bm, taughtClass.id);
      const saved = await updateClass({ tx, now: () => now }, bm, asUpdate(before, { name: "Lớp Đổi Tên", maxStudents: 18, minStudents: "", teacherId: T2.id, roomId: roomB1Big.id }));
      const after = await find(tx, bm, taughtClass.id);
      const sessions = (await tx.execute(
        sql`select status, teacher_id::text as teacher, room_id::text as room, starts_at >= ${now.toISOString()}::timestamptz as future from class_session where class_id = ${taughtClass.id}`,
      )) as unknown as { status: string; teacher: string; room: string; future: boolean }[];
      return { before, saved, after, sessions, audits: await audits(tx, taughtClass.id) };
    });
    expect(seen.before.hasTaughtSessions).toBe(true);
    expect(seen.saved).toEqual({ ok: true, data: { id: taughtClass.id, overRoomCapacity: true, clashWarnings: expect.any(Array), guests: [], familiesNotified: false } });
    expect(seen.after).toMatchObject({ name: "Lớp Đổi Tên", maxStudents: 18, minStudents: null, teacherId: T2.id, roomId: roomB1Big.id, version: seen.before.version + 1 });
    const future = seen.sessions.filter((s) => s.future && s.status === "scheduled");
    const taught = seen.sessions.filter((s) => s.status === "taught");
    expect(future.length).toBe(seedSessions.filter((s) => s.classId === taughtClass.id && s.status === "scheduled").length);
    expect(future.length).toBeGreaterThan(0);
    expect(future.every((s) => s.teacher === T2.id && s.room === roomB1Big.id)).toBe(true);
    expect(taught.length).toBeGreaterThan(0);
    expect(taught.every((s) => s.teacher === T1.id && s.room === roomB1.id)).toBe(true);
    expect(seen.audits.at(-1)).toEqual({
      action: "class.updated",
      branch_id: B1,
      data: { fields: ["name", "teacherId", "roomId", "maxSize", "minToOpen"], status: seen.before.status, teacherId: T2.id, roomId: roomB1Big.id, appliedFrom: "2026-11-28", changeId: expect.any(String), familiesNotified: false },
    });
  });

  it("AC5/AC6: once a session is taught, start date and pattern are refused and open cannot go back to planned", async () => {
    const bm = ctx("branch_manager");
    const seen = await rolledBack(bm, async (tx) => {
      const before = await find(tx, bm, taughtClass.id);
      const pattern = await updateClass({ tx, now: () => NOW }, bm, asUpdate(before, { slots: [{ weekday: 2, startTime: "18:00", endTime: "19:30" }] }));
      const start = await updateClass({ tx, now: () => NOW }, bm, asUpdate(before, { startDate: "2026-11-09" }));
      const open = await updateClass({ tx, now: () => NOW }, bm, asUpdate(before, { status: "open" }));
      const opened = await find(tx, bm, taughtClass.id);
      const back = await updateClass({ tx, now: () => NOW }, bm, asUpdate(opened, { status: "planned" }));
      const finished = await updateClass({ tx, now: () => NOW }, bm, asUpdate(opened, { status: "finished" }));
      return { pattern, start, open, opened, back, finished };
    });
    expect(seen.pattern).toEqual({ ok: false, error: { code: "classes.schedule_locked", fields: { slots: "classes.schedule_locked" } } });
    expect(seen.start).toEqual({ ok: false, error: { code: "classes.schedule_locked", fields: { startDate: "classes.schedule_locked" } } });
    expect(seen.open).toMatchObject({ ok: true });
    expect(seen.opened.status).toBe("open");
    expect(seen.back).toEqual({ ok: false, error: { code: "classes.status_locked", fields: { status: "classes.status_locked" } } });
    expect(seen.finished).toEqual({ ok: false, error: { code: "validation.invalid", fields: { status: "validation.invalid" } } });
  });

  it("before any session is taught, the pattern and start date change and generation is asked to regenerate; open goes back to planned", async () => {
    const owner = ctx("owner");
    const hooks = spyHooks();
    const seen = await rolledBack(owner, async (tx) => {
      // Tuesday and Thursday: Phòng 101 holds TN1-A on Monday and Wednesday evenings (no double booking, 0086).
      const tueThu = [{ weekday: 2, startTime: "18:00", endTime: "19:30" }, { weekday: 4, startTime: "18:00", endTime: "19:30" }];
      const created = await createClass({ tx }, owner, newClass({ slots: tueThu }));
      if (!created.ok) throw new Error(JSON.stringify(created));
      const c1 = await find(tx, owner, created.data.id);
      const nameOnly = await updateClass({ tx, sessions: hooks, now: () => NOW }, owner, asUpdate(c1, { name: "Tên Mới" }));
      const regenAfterName = (hooks.regenerate as ReturnType<typeof vi.fn>).mock.calls.length;
      const c2 = await find(tx, owner, c1.id);
      const slots = [{ weekday: 6, startTime: "08:00", endTime: "09:30" }, { weekday: 2, startTime: "17:00", endTime: "18:30" }];
      const pattern = await updateClass({ tx, sessions: hooks, now: () => NOW }, owner, asUpdate(c2, { slots, startDate: "2027-01-05", status: "open" }));
      const c3 = await find(tx, owner, c1.id);
      const back = await updateClass({ tx, sessions: hooks, now: () => NOW }, owner, asUpdate(c3, { status: "planned" }));
      const stale = await updateClass({ tx, now: () => NOW }, owner, asUpdate(c2, { name: "Cũ" }));
      return { nameOnly, regenAfterName, pattern, c3, back, stale, audits: await audits(tx, c1.id) };
    });
    expect(seen.nameOnly).toMatchObject({ ok: true });
    expect(seen.regenAfterName).toBe(0);
    expect(seen.pattern).toMatchObject({ ok: true });
    expect(hooks.regenerate).toHaveBeenCalledTimes(1);
    expect(hooks.regenerate).toHaveBeenCalledWith(expect.anything(), owner, { classId: seen.c3.id, reason: "schedule_changed", request: undefined });
    expect(seen.c3).toMatchObject({
      startDate: "2027-01-05",
      status: "open",
      slots: [
        { weekday: 2, startTime: "17:00", endTime: "18:30" },
        { weekday: 6, startTime: "08:00", endTime: "09:30" },
      ],
    });
    expect(seen.back).toMatchObject({ ok: true });
    expect(seen.stale).toEqual({ ok: false, error: { code: "conflict.stale" } });
    expect(seen.audits.map((a) => a.data?.fields ?? a.action)).toEqual(["class.created", "class.sessions_generated", ["name"], ["startDate", "status", "pattern"], ["status"]]);
  });

  it("a branch manager cannot see or edit a class of another branch (404); sales of branch 2 cannot edit branch 1's (404)", async () => {
    const bm = ctx("branch_manager");
    const sales = ctx("sales");
    const b2Class = seedClasses.find((c) => c.branchId === B2)!;
    const base = { code: "X", name: "X", startDate: "2027-02-01", slots: [{ weekday: 1, startTime: "18:00", endTime: "19:00" }], teacherId: T1.id, roomId: roomB1.id, maxStudents: 5, minStudents: "", status: "planned" };
    const seen = {
      bm: await rolledBack(bm, async (tx) => ({
        listed: (await listClasses(tx, bm, [B1, B2])).map((c) => c.branchId),
        update: await updateClass({ tx, now: () => NOW }, bm, { ...base, id: b2Class.id, version: 1 }),
      })),
      sales: await rolledBack(sales, (tx) => updateClass({ tx, now: () => NOW }, sales, { ...base, id: taughtClass.id, version: 1 })),
    };
    expect(new Set(seen.bm.listed)).toEqual(new Set([B1]));
    expect(seen.bm.update).toEqual({ ok: false, error: { code: "not_found" } });
    expect(seen.sales).toEqual({ ok: false, error: { code: "not_found" } });
  });
});

describe("list", () => {
  const today = todayIn("Asia/Ho_Chi_Minh");
  const current = (classId: string) => classEnrolments.filter((e) => e.classId === classId && (e.leftOn === null || e.leftOn >= today)).length;

  it("AC8: shows the classes of the allowed branches with the number of current students", async () => {
    const accountant = ctx("accountant"); // branches 1 and 2
    const listed = await rolledBack(accountant, (tx) => listClasses(tx, accountant, [B1, B2]));
    expect(listed.map((c) => c.id).sort()).toEqual(seedClasses.map((c) => c.id).sort());
    for (const c of listed) expect(c.studentCount, c.code).toBe(current(c.id));
    expect(listed.some((c) => c.studentCount > 0)).toBe(true);
    // No price or fee on a class.
    for (const c of listed) expect(Object.keys(c).some((k) => /fee|price|vnd|tuition/i.test(k))).toBe(false);
  });

  it("AC8: a teacher sees only the classes they are the class teacher of (not one they substitute a session in), read-only, with the same counts", async () => {
    const teacher = ctx("teacher");
    const listed = await rolledBack(teacher, (tx) => listClasses(tx, teacher, teacher.branchIds));
    const own = seedClasses.filter((c) => c.teacherId === T1.id);
    expect(listed.map((c) => c.id).sort()).toEqual(own.map((c) => c.id).sort());
    expect(listed.every((c) => !c.canEdit)).toBe(true);
    for (const c of listed) expect(c.studentCount, c.code).toBe(current(c.id));
  });

  it("form options: active courses offered at the branch, active teachers teaching there, active rooms of the branch", async () => {
    const bm = ctx("branch_manager");
    const seen = await rolledBack(bm, async (tx) => {
      await tx.execute(sql`update room set is_active = false where id = ${roomB1Big.id}`);
      return listClassFormOptions(tx, bm, [B1, B2]);
    });
    expect(seen).toHaveLength(1);
    expect(seen[0].branchId).toBe(B1);
    expect(seen[0].courses.map((c) => c.id).sort()).toEqual([starters.id, b1Course.id].sort());
    expect(seen[0].teachers.map((t) => t.id).sort()).toEqual([T1.id, T2.id].sort());
    expect(seen[0].rooms).toEqual([{ id: roomB1.id, name: roomB1.name, capacity: 12 }]);
  });
});

describe("session hooks", () => {
  it("carryTeacherAndRoom leaves sessions with another teacher or room (one-off changes) and clears a substitute who becomes the teacher", async () => {
    const owner = ctx("owner");
    const covered = seedSessions.find((s) => s.substituteTeacherId === T1.id)!; // GT-B1: teacher 2, room 102; teacher 1 substitutes one session
    const seen = await rolledBack(owner, async (tx) => {
      // Make the covered session a future scheduled one, and give another future session its own room.
      const future = seedSessions.filter((s) => s.classId === covered.classId && s.status === "scheduled");
      await tx.execute(sql`update class_session set status = 'scheduled', substitute_teacher_id = ${T1.id} where id = ${future[0].id}`);
      await tx.execute(sql`update class_session set room_id = null where id = ${future[1].id}`);
      const cls = seedClasses.find((c) => c.id === covered.classId)!;
      const r = await classSessionHooks.carryTeacherAndRoom(tx, owner, {
        classId: cls.id,
        teacher: { from: cls.teacherId, to: T1.id },
        room: { from: cls.roomId, to: roomB1.id },
        from: new Date(SEED_TAUGHT_BEFORE),
      });
      const rows = (await tx.execute(
        sql`select id::text, teacher_id::text as teacher, substitute_teacher_id::text as sub, room_id::text as room from class_session where id in (${future[0].id}, ${future[1].id})`,
      )) as unknown as { id: string; teacher: string; sub: string | null; room: string | null }[];
      return { r, rows, future, cls };
    });
    expect(seen.r.changed).toBeGreaterThan(0);
    const first = seen.rows.find((x) => x.id === seen.future[0].id)!;
    const second = seen.rows.find((x) => x.id === seen.future[1].id)!;
    expect(first).toMatchObject({ teacher: T1.id, sub: null });
    expect(first.room).toBe(roomB1.id);
    // The session with its own room (here none) keeps it.
    expect(second.room).toBeNull();
  });
});

// Schedule later (issue #145): a planned class without sessions, teacher and room optional; nothing is
// generated or checked; an unscheduled class is edited without regeneration and cannot be opened by edit.
describe("schedule later (#145)", () => {
  const later = (over: Record<string, unknown> = {}) => newClass({ code: "KT-L1", scheduleLater: true, teacherId: "", roomId: null, ...over });

  it("creates a planned class with no teacher, room, clash check or sessions; audited with scheduleLater; listed as unscheduled", async () => {
    const bm = ctx("branch_manager");
    const hooks = spyHooks();
    const seen = await rolledBack(bm, async (tx) => {
      const created = await createClass({ tx, sessions: hooks }, bm, later());
      if (!created.ok) throw new Error(JSON.stringify(created));
      return { created, listed: await find(tx, bm, created.data.id), audits: await audits(tx, created.data.id), sessions: one<{ n: number }>(await tx.execute(sql`select count(*)::int as n from class_session where class_id = ${created.data.id}`)).n };
    });
    expect(seen.created).toMatchObject({ ok: true, data: { overRoomCapacity: false, clashWarnings: [] } });
    expect(hooks.regenerate).not.toHaveBeenCalled();
    expect(seen.sessions).toBe(0);
    expect(seen.listed).toMatchObject({ status: "planned", teacherId: null, roomId: null, teacherName: null, roomName: null, plannedEndDate: null, unscheduled: true });
    expect(seen.audits).toEqual([{ action: "class.created", branch_id: B1, data: expect.objectContaining({ teacherId: null, roomId: null, scheduleLater: true, slots: 2 }) }]);
  });

  it("a teacher and room may still be given (checked as today); without scheduleLater both stay required", async () => {
    const bm = ctx("branch_manager");
    const seen = await rolledBack(bm, async (tx) => ({
      given: await createClass({ tx, sessions: spyHooks() }, bm, later({ teacherId: T1.id, roomId: roomB1.id })),
      otherBranchRoom: await createClass({ tx, sessions: spyHooks() }, bm, later({ code: "KT-L2", roomId: roomB2.id })),
      required: await createClass({ tx, sessions: spyHooks() }, bm, newClass({ code: "KT-L3", teacherId: "", roomId: null })),
    }));
    expect(seen.given.ok).toBe(true);
    expect(seen.otherBranchRoom).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(seen.required).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { teacherId: "validation.invalid", roomId: "validation.invalid" } } });
  });

  it("edit of an unscheduled class: no regeneration, no readiness or clash check, null teacher and room accepted, status open refused", async () => {
    const bm = ctx("branch_manager");
    const hooks = spyHooks();
    const seen = await rolledBack(bm, async (tx) => {
      const created = await createClass({ tx, sessions: hooks }, bm, later());
      if (!created.ok) throw new Error("create");
      const cls = await find(tx, bm, created.data.id);
      const moved = await updateClass({ tx, sessions: hooks, now: () => NOW }, bm, asUpdate(cls, { startDate: "2027-03-01", slots: [{ weekday: 2, startTime: "17:00", endTime: "18:30" }], name: "Lớp Chờ Mở" }));
      const withTeacher = await updateClass({ tx, sessions: hooks, now: () => NOW }, bm, asUpdate(await find(tx, bm, cls.id), { teacherId: T1.id, roomId: roomB1.id }));
      const open = await updateClass({ tx, sessions: hooks, now: () => NOW }, bm, asUpdate(await find(tx, bm, cls.id), { status: "open" }));
      const after = await find(tx, bm, cls.id);
      return { moved, withTeacher, open, after, sessions: one<{ n: number }>(await tx.execute(sql`select count(*)::int as n from class_session where class_id = ${cls.id}`)).n };
    });
    expect(seen.moved.ok).toBe(true);
    expect(seen.withTeacher.ok).toBe(true);
    expect(seen.open).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { status: "validation.invalid" } } });
    expect(hooks.regenerate).not.toHaveBeenCalled();
    expect(hooks.carryTeacherAndRoom).not.toHaveBeenCalled();
    expect(seen.sessions).toBe(0);
    expect(seen.after).toMatchObject({ status: "planned", startDate: "2027-03-01", name: "Lớp Chờ Mở", teacherId: T1.id, roomId: roomB1.id, unscheduled: true });
  });

  it("a class with sessions still requires teacher and room on edit", async () => {
    const owner = ctx("owner");
    const seen = await rolledBack(owner, async (tx) => {
      const cls = await find(tx, owner, taughtClass.id);
      return updateClass({ tx, sessions: spyHooks(), now: () => NOW }, owner, asUpdate(cls, { teacherId: null }));
    });
    expect(seen).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { teacherId: "validation.invalid" } } });
  });
});
