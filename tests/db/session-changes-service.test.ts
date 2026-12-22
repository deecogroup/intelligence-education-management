// One-off session changes service (issue #101) as the APP role under row-level security: move,
// cancel (with and without a replacement) and add a session, the 409 refusals (taught, attendance,
// cancelled, closed class, stale version, sales into the past), clashes with #100's override rules,
// who may call it (owner, branch manager and sales of the branch; HR, accountant and teacher 403;
// another branch 404), the schedule_change rows and audit entries, the busy slot, the roster of an
// added session and the planned end date. Every case rolls back.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { toLocal } from "@/features/classes/plan";
import { createClass } from "@/features/classes/service";
import { addSession, cancelSession, listScheduleChanges, moveSession, previewSessionChange } from "@/features/classes/session-changes";
import type { StaffContext } from "@/lib/auth/session";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const { rooms, teachers, classes: seedClasses, sessions: seedSessions } = A.records.schedule;
const [starters, , monthly] = A.records.courses;
const [T1, T2, T3] = teachers;
const roomB1 = rooms.find((r) => r.branchId === B1 && r.capacity === 12)!;
const roomB1Big = rooms.find((r) => r.branchId === B1 && r.capacity === 16)!;
const roomB2 = rooms.find((r) => r.branchId === B2)!;
const taughtClass = seedClasses.find((c) => c.code === "TN1-A")!;

// All sessions of the classes made here are in 2030, far from the seed's, so nothing else clashes.
const NOW = new Date("2030-03-01T00:00:00Z");
const deps = (tx: Tx, now: Date = NOW) => ({ tx, now: () => now });
const VN = "Asia/Ho_Chi_Minh";
/** Local Vietnam time to a UTC ISO instant (UTC+7, no daylight saving). */
const at = (date: string, time: string) => new Date(new Date(`${date}T${time}:00Z`).getTime() - 7 * 3600_000).toISOString();

function ctx(role: StaffRole): StaffContext {
  const u = A.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? A.branches.map((b) => b.id) : u.branchIds };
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
const rowsOf = async <T,>(tx: Tx, query: ReturnType<typeof sql>) => (await tx.execute(query)) as unknown as T[];

type SessionRow = { id: string; sequence_no: number; status: string; version: number; starts_at: Date | string; ends_at: Date | string; room_id: string | null; teacher_id: string | null; syllabus_lesson_id: string | null };
const sessionsOf = (tx: Tx, classId: string) =>
  rowsOf<SessionRow>(tx, sql`select id, sequence_no, status, version, starts_at, ends_at, room_id, teacher_id, syllabus_lesson_id from class_session where class_id = ${classId} order by starts_at`);
const iso = (v: Date | string) => new Date(v).toISOString();
const changesOf = (tx: Tx, classId: string) =>
  rowsOf<{
    id: string;
    kind: string;
    class_session_id: string | null;
    previous_starts_at: Date | string | null;
    previous_room_id: string | null;
    starts_at: Date | string | null;
    room_id: string | null;
    teacher_id: string | null;
    reason_code: string | null;
    reason_note: string | null;
    replaces_change_id: string | null;
    changed_by: string | null;
  }>(tx, sql`select * from schedule_change where class_id = ${classId} order by changed_at, (replaces_change_id is not null), id`);
const auditsOf = (tx: Tx, classId: string, action?: string) =>
  rowsOf<{ action: string; entity_id: string; branch_id: string | null; data: Record<string, unknown> }>(
    tx,
    sql`select action, entity_id::text as entity_id, branch_id::text as branch_id, data from audit_log
         where (data->>'classId' = ${classId} or entity_id = ${classId}) and action ~ '^class(_session)?\\.'
           ${action ? sql`and action = ${action}` : sql``} order by id`,
  );

const newClass = (over: Record<string, unknown> = {}) => ({
  branchId: B1,
  courseId: starters.id,
  code: `SC-${Math.random().toString(36).slice(2, 8)}`,
  name: "Lớp Đổi Lịch (mẫu)",
  startDate: "2030-03-04", // a Monday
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
async function makeClass(tx: Tx, c: StaffContext, over: Record<string, unknown> = {}) {
  const made = await createClass({ tx }, c, newClass(over));
  if (!made.ok) throw new Error(JSON.stringify(made));
  return made.data.id;
}
type Answer = { ok: true; data: unknown } | { ok: false; error: { code: string; details?: unknown } };
const ok = <T,>(r: Answer): T => {
  if (!r.ok) throw new Error(JSON.stringify(r));
  return r.data as T;
};
const failure = (r: Answer) => (r.ok ? "ok" : r.error.code);
const detailsOf = <T,>(r: Answer) => (r.ok ? null : (r.error.details as T));

const owner = ctx("owner");
const bm = ctx("branch_manager"); // branch 1
const sales = ctx("sales"); // branch 2

describe("move (AC1)", () => {
  it("moves a session, keeps the old values in the log, follows the busy slot and audits", async () => {
    const seen = await rolledBack(bm, async (tx) => {
      const classId = await makeClass(tx, bm);
      const before = await sessionsOf(tx, classId);
      const target = before[2]; // the third session
      const moved = await moveSession(deps(tx), bm, {
        id: target.id,
        version: target.version,
        startsAt: at("2030-03-08", "09:00"),
        endsAt: at("2030-03-08", "10:30"),
        roomId: roomB1Big.id,
        teacherId: T2.id,
        reasonCode: "room_unavailable",
        reasonNote: "  Phòng sửa chữa  ",
      });
      return {
        before,
        target,
        moved,
        after: await sessionsOf(tx, classId),
        changes: await changesOf(tx, classId),
        // iem_app reads teacher_busy_slot without source_type / source_id (0086): by teacher and start.
        busy: await rowsOf<{ starts_at: Date | string; teacher_id: string }>(
          tx,
          sql`select starts_at, teacher_id::text as teacher_id from teacher_busy_slot
               where teacher_id in (${T1.id}, ${T2.id}) and starts_at in (${iso(target.starts_at)}::timestamptz, ${at("2030-03-08", "09:00")}::timestamptz)`,
        ),
        audits: await auditsOf(tx, classId, "class_session.moved"),
        planned: (await rowsOf<{ d: string }>(tx, sql`select planned_end_date::text as d from class where id = ${classId}`))[0].d,
      };
    });
    const data = ok<{ version: number; status: string; changeId: string; sequenceNo: number }>(seen.moved);
    expect(data).toMatchObject({ status: "moved", version: seen.target.version + 1, sequenceNo: seen.target.sequence_no });
    const row = seen.after.find((s) => s.id === seen.target.id)!;
    expect(row).toMatchObject({ status: "moved", sequence_no: seen.target.sequence_no, room_id: roomB1Big.id, teacher_id: T2.id });
    expect(iso(row.starts_at)).toBe(at("2030-03-08", "09:00"));
    expect(seen.changes).toHaveLength(1);
    expect(seen.changes[0]).toMatchObject({ id: data.changeId, kind: "moved", class_session_id: seen.target.id, previous_room_id: roomB1.id, room_id: roomB1Big.id, teacher_id: T2.id, reason_code: "room_unavailable", reason_note: "Phòng sửa chữa", changed_by: bm.userId });
    expect(iso(seen.changes[0].previous_starts_at!)).toBe(iso(seen.target.starts_at));
    expect(seen.busy.map((b) => [iso(b.starts_at), b.teacher_id])).toEqual([[at("2030-03-08", "09:00"), T2.id]]);
    expect(seen.audits).toHaveLength(1);
    expect(seen.audits[0]).toMatchObject({ entity_id: seen.target.id, branch_id: B1, data: { changeId: data.changeId, reasonCode: "room_unavailable", fields: ["startsAt", "endsAt", "roomId", "teacherId"] } });
    // The audit entry never carries the note.
    expect(JSON.stringify(seen.audits[0].data)).not.toContain("sửa chữa");
    expect(seen.planned).toBeTruthy();
  });

  it("refuses a move that changes nothing, and a stale version (409)", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const classId = await makeClass(tx, owner);
      const [s] = await sessionsOf(tx, classId);
      const same = { id: s.id, version: s.version, startsAt: iso(s.starts_at), endsAt: iso(s.ends_at), roomId: roomB1.id, teacherId: T1.id };
      // Before the first move: the session as it is.
      const unchanged = await moveSession(deps(tx), owner, same);
      const first = await moveSession(deps(tx), owner, { ...same, startsAt: at("2030-03-05", "18:00"), endsAt: at("2030-03-05", "19:30") });
      return {
        unchanged,
        first,
        stale: await moveSession(deps(tx), owner, { ...same, startsAt: at("2030-03-06", "18:00"), endsAt: at("2030-03-06", "19:30") }),
      };
    });
    expect(failure(seen.unchanged)).toBe("validation.invalid");
    expect(failure(seen.first)).toBe("ok");
    expect(failure(seen.stale)).toBe("conflict.stale");
  });

  it("clears the substitute when the new teacher is the substitute", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const classId = await makeClass(tx, owner);
      const [s] = await sessionsOf(tx, classId);
      // A direct write does not bump the version (the services do).
      await tx.execute(sql`update class_session set substitute_teacher_id = ${T2.id} where id = ${s.id}`);
      const [{ version }] = await rowsOf<{ version: number }>(tx, sql`select version from class_session where id = ${s.id}`);
      const moved = await moveSession(deps(tx), owner, { id: s.id, version, startsAt: iso(s.starts_at), endsAt: iso(s.ends_at), roomId: roomB1.id, teacherId: T2.id });
      return { moved, sub: (await rowsOf<{ sub: string | null }>(tx, sql`select substitute_teacher_id::text as sub from class_session where id = ${s.id}`))[0].sub };
    });
    expect(failure(seen.moved)).toBe("ok");
    expect(seen.sub).toBeNull();
  });
});

describe("refusals (AC4)", () => {
  it("a taught session cannot be moved or cancelled", async () => {
    const taught = seedSessions.find((s) => s.classId === taughtClass.id && s.status === "taught")!;
    const seen = await rolledBack(owner, async (tx) => {
      const [row] = await rowsOf<{ version: number; starts_at: Date | string; ends_at: Date | string }>(tx, sql`select version, starts_at, ends_at from class_session where id = ${taught.id}`);
      return {
        move: await moveSession(deps(tx), owner, { id: taught.id, version: row.version, startsAt: at("2030-03-05", "18:00"), endsAt: at("2030-03-05", "19:30"), roomId: null, teacherId: null }),
        cancel: await cancelSession(deps(tx), owner, { id: taught.id, version: row.version, reasonCode: "other" }),
        changes: (await rowsOf<{ n: number }>(tx, sql`select count(*)::int as n from schedule_change where class_session_id = ${taught.id}`))[0].n,
      };
    });
    expect(failure(seen.move)).toBe("class_sessions.taught");
    expect(failure(seen.cancel)).toBe("class_sessions.taught");
    expect(seen.changes).toBe(0);
  });

  it("a session with attendance cannot be moved or cancelled even when it is not taught", async () => {
    const taught = seedSessions.find((s) => s.classId === taughtClass.id && s.status === "taught")!;
    const seen = await rolledBack(owner, async (tx) => {
      // The owner may set a taught session back to scheduled (0027); its attendance stays.
      await tx.execute(sql`update class_session set status = 'scheduled' where id = ${taught.id}`);
      const [row] = await rowsOf<{ version: number }>(tx, sql`select version from class_session where id = ${taught.id}`);
      return {
        move: await moveSession(deps(tx), owner, { id: taught.id, version: row.version, startsAt: at("2030-03-05", "18:00"), endsAt: at("2030-03-05", "19:30"), roomId: null, teacherId: null }),
        cancel: await cancelSession(deps(tx), owner, { id: taught.id, version: row.version, reasonCode: "other" }),
      };
    });
    expect(failure(seen.move)).toBe("class_sessions.has_attendance");
    expect(failure(seen.cancel)).toBe("class_sessions.has_attendance");
  });

  it("a cancelled session cannot be moved or cancelled again", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const classId = await makeClass(tx, owner);
      const [s] = await sessionsOf(tx, classId);
      const cancelled = await cancelSession(deps(tx), owner, { id: s.id, version: s.version, reasonCode: "other", addReplacement: false });
      const v = s.version + 1;
      return {
        cancelled,
        again: await cancelSession(deps(tx), owner, { id: s.id, version: v, reasonCode: "other" }),
        move: await moveSession(deps(tx), owner, { id: s.id, version: v, startsAt: at("2030-03-05", "18:00"), endsAt: at("2030-03-05", "19:30"), roomId: roomB1.id, teacherId: T1.id }),
      };
    });
    expect(failure(seen.cancelled)).toBe("ok");
    expect(failure(seen.again)).toBe("class_sessions.cancelled");
    expect(failure(seen.move)).toBe("class_sessions.cancelled");
  });

  it("a finished or cancelled class is closed (409), for every change", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const classId = await makeClass(tx, owner);
      const [s] = await sessionsOf(tx, classId);
      await tx.execute(sql`update class set status = 'finished' where id = ${classId}`);
      return {
        move: await moveSession(deps(tx), owner, { id: s.id, version: s.version, startsAt: at("2030-03-05", "18:00"), endsAt: at("2030-03-05", "19:30"), roomId: roomB1.id, teacherId: T1.id }),
        cancel: await cancelSession(deps(tx), owner, { id: s.id, version: s.version, reasonCode: "other" }),
        add: await addSession(deps(tx), owner, { classId, startsAt: at("2030-03-05", "18:00"), endsAt: at("2030-03-05", "19:30") }),
      };
    });
    for (const r of [seen.move, seen.cancel, seen.add]) expect(failure(r)).toBe("classes.class_closed");
  });

  it("sales cannot put a session at a time already past; the owner and branch managers can (row 242)", async () => {
    const later = new Date("2030-03-10T00:00:00Z");
    const seen = await rolledBack(owner, async (tx) => {
      const salesClass = await makeClass(tx, owner, { branchId: B2, courseId: monthly.id, teacherId: T3.id, roomId: roomB2.id });
      const [s, s2] = await sessionsOf(tx, salesClass);
      const bmClass = await makeClass(tx, owner);
      const [b] = await sessionsOf(tx, bmClass);
      const past = { startsAt: at("2030-03-05", "18:00"), endsAt: at("2030-03-05", "19:30") };
      return {
        sales: await moveSession(deps(tx, later), sales, { id: s.id, version: s.version, ...past, roomId: roomB2.id, teacherId: T3.id }),
        salesAdd: await addSession(deps(tx, later), sales, { classId: salesClass, ...past }),
        owner: await moveSession(deps(tx, later), owner, { id: s2.id, version: s2.version, ...past, roomId: roomB2.id, teacherId: T3.id }),
        manager: await moveSession(deps(tx, later), bm, { id: b.id, version: b.version, ...past, roomId: roomB1.id, teacherId: T1.id }),
      };
    });
    expect(failure(seen.sales)).toBe("class_sessions.in_past");
    expect(failure(seen.salesAdd)).toBe("class_sessions.in_past");
    expect(failure(seen.owner)).toBe("ok");
    expect(failure(seen.manager)).toBe("ok");
  });
});

describe("cancel (AC2)", () => {
  it("adds a replacement after the last session by default: next number, class teacher and room, two log rows, two audit entries, lessons and planned end follow", async () => {
    const seen = await rolledBack(bm, async (tx) => {
      const classId = await makeClass(tx, bm);
      const before = await sessionsOf(tx, classId);
      const target = before[1];
      const cancelled = await cancelSession(deps(tx), bm, { id: target.id, version: target.version, reasonCode: "teacher_unavailable", reasonNote: "Giáo viên ốm" });
      return {
        before,
        target,
        cancelled,
        after: await sessionsOf(tx, classId),
        changes: await changesOf(tx, classId),
        audits: await auditsOf(tx, classId),
        planned: (await rowsOf<{ d: string }>(tx, sql`select planned_end_date::text as d from class where id = ${classId}`))[0].d,
      };
    });
    const data = ok<{ replacement: { id: string; sequenceNo: number; startsAt: string }; changeId: string; plannedEndDate: string }>(seen.cancelled);
    const last = seen.before.at(-1)!;
    expect(data.replacement.sequenceNo).toBe(Math.max(...seen.before.map((s) => s.sequence_no)) + 1);
    expect(new Date(data.replacement.startsAt).getTime()).toBeGreaterThan(new Date(last.starts_at).getTime());
    // The class meets on Mondays and Wednesdays at 18:00.
    expect(toLocal(new Date(data.replacement.startsAt), VN)).toMatchObject({ time: "18:00" });
    expect([1, 3]).toContain(toLocal(new Date(data.replacement.startsAt), VN).weekday);
    const cancelledRow = seen.after.find((s) => s.id === seen.target.id)!;
    expect(cancelledRow).toMatchObject({ status: "cancelled", version: seen.target.version + 1, syllabus_lesson_id: null });
    const added = seen.after.find((s) => s.id === data.replacement.id)!;
    expect(added).toMatchObject({ status: "scheduled", room_id: roomB1.id, teacher_id: T1.id });
    expect(seen.changes.map((c) => c.kind)).toEqual(["cancelled", "replacement"]);
    expect(seen.changes[1].replaces_change_id).toBe(seen.changes[0].id);
    expect(seen.changes[0]).toMatchObject({ reason_code: "teacher_unavailable", reason_note: "Giáo viên ốm" });
    expect(seen.audits.map((a) => a.action).filter((a) => a.startsWith("class_session."))).toEqual(["class_session.cancelled", "class_session.added"]);
    expect(seen.audits.find((a) => a.action === "class_session.cancelled")!.data).toMatchObject({ replacementId: data.replacement.id, reasonCode: "teacher_unavailable" });
    expect(seen.audits.find((a) => a.action === "class_session.added")!.data).toMatchObject({ kind: "replacement", replacesId: seen.target.id, sequenceNo: data.replacement.sequenceNo });
    expect(data.plannedEndDate).toBe(toLocal(new Date(data.replacement.startsAt), VN).date);
    expect(seen.planned).toBe(data.plannedEndDate);
  });

  it("with the replacement unticked, adds nothing: one log row, one audit entry", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const classId = await makeClass(tx, owner);
      const before = await sessionsOf(tx, classId);
      const cancelled = await cancelSession(deps(tx), owner, { id: before[0].id, version: before[0].version, reasonCode: "center_closed", addReplacement: false });
      return { before, cancelled, after: await sessionsOf(tx, classId), changes: await changesOf(tx, classId), audits: (await auditsOf(tx, classId)).filter((a) => a.action.startsWith("class_session.")) };
    });
    expect(ok<{ replacement: unknown }>(seen.cancelled).replacement).toBeNull();
    expect(seen.after).toHaveLength(seen.before.length);
    expect(seen.changes.map((c) => c.kind)).toEqual(["cancelled"]);
    expect(seen.audits.map((a) => a.action)).toEqual(["class_session.cancelled"]);
  });

  it("the session's busy slot goes away", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const classId = await makeClass(tx, owner);
      const [s] = await sessionsOf(tx, classId);
      const count = async () =>
        (await rowsOf<{ n: number }>(tx, sql`select count(*)::int as n from teacher_busy_slot where teacher_id = ${T1.id} and starts_at = ${iso(s.starts_at)}::timestamptz`))[0].n;
      const before = await count();
      await cancelSession(deps(tx), owner, { id: s.id, version: s.version, reasonCode: "other", addReplacement: false });
      return { before, after: await count() };
    });
    expect(seen).toEqual({ before: 1, after: 0 });
  });
});

describe("add (AC3)", () => {
  it("gets the next sequence number and the class's teacher and room; audited as a one-off", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const classId = await makeClass(tx, owner);
      const before = await sessionsOf(tx, classId);
      const added = await addSession(deps(tx), owner, { classId, startsAt: at("2030-03-09", "09:00"), endsAt: at("2030-03-09", "10:30"), reasonCode: "other" });
      return { before, added, after: await sessionsOf(tx, classId), changes: await changesOf(tx, classId), audits: await auditsOf(tx, classId, "class_session.added") };
    });
    const data = ok<{ id: string; sequenceNo: number; status: string }>(seen.added);
    expect(data).toMatchObject({ status: "scheduled", sequenceNo: Math.max(...seen.before.map((s) => s.sequence_no)) + 1 });
    expect(seen.after.find((s) => s.id === data.id)).toMatchObject({ room_id: roomB1.id, teacher_id: T1.id, status: "scheduled" });
    expect(seen.changes.map((c) => c.kind)).toEqual(["added"]);
    expect(seen.audits).toHaveLength(1);
    expect(seen.audits[0].data).toMatchObject({ kind: "one_off", replacesId: null });
  });

  it("appears on the roster of the students whose place covers its day", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const added = await addSession(deps(tx), owner, { classId: taughtClass.id, startsAt: at("2030-03-09", "09:00"), endsAt: at("2030-03-09", "10:30"), roomId: roomB1.id, teacherId: T1.id });
      const id = ok<{ id: string }>(added).id;
      const roster = await rowsOf<{ student_id: string }>(tx, sql`select student_id::text as student_id from app_session_roster(${id}::uuid)`);
      const places = await rowsOf<{ student_id: string }>(
        tx,
        sql`select student_id::text as student_id from class_enrolment where class_id = ${taughtClass.id} and joined_on <= '2030-03-09' and (left_on is null or left_on >= '2030-03-09')`,
      );
      return { roster: roster.map((r) => r.student_id).sort(), places: places.map((r) => r.student_id).sort() };
    });
    expect(seen.roster.length).toBeGreaterThan(0);
    expect(seen.roster).toEqual(seen.places);
  });

  it("two adds at different times take different numbers", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const classId = await makeClass(tx, owner);
      const a = await addSession(deps(tx), owner, { classId, startsAt: at("2030-03-09", "09:00"), endsAt: at("2030-03-09", "10:30") });
      const b = await addSession(deps(tx), owner, { classId, startsAt: at("2030-03-09", "11:00"), endsAt: at("2030-03-09", "12:30"), roomId: roomB1Big.id });
      return [ok<{ sequenceNo: number }>(a).sequenceNo, ok<{ sequenceNo: number }>(b).sequenceNo];
    });
    expect(seen[1]).toBe(seen[0] + 1);
  });
});

describe("clashes (#100's rules)", () => {
  /** Two classes at branch 1: X (teacher 1, room 101) and Y (teacher 2, room 102), same pattern. */
  async function twoClasses(tx: Tx) {
    const x = await makeClass(tx, owner);
    const y = await makeClass(tx, owner, { teacherId: T2.id, roomId: roomB1Big.id });
    return { x: (await sessionsOf(tx, x))[0], y: (await sessionsOf(tx, y))[0] };
  }

  it("a room already used is refused for everybody (classes.clashes, 409)", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const { x, y } = await twoClasses(tx);
      return moveSession(deps(tx), owner, { id: y.id, version: y.version, startsAt: iso(x.starts_at), endsAt: iso(x.ends_at), roomId: roomB1.id, teacherId: T2.id, clashOverride: { reasonCode: "other" } });
    });
    expect(failure(seen)).toBe("classes.clashes");
    expect(detailsOf<{ clashes: { kind: string }[] }>(seen)!.clashes.some((c) => c.kind === "room")).toBe(true);
  });

  it("a teacher clash needs an override reason from the owner or a branch manager, and is audited via session_moved", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const { x, y } = await twoClasses(tx);
      const input = { id: y.id, version: y.version, startsAt: iso(x.starts_at), endsAt: iso(x.ends_at), roomId: roomB1Big.id, teacherId: T1.id };
      const preview = await previewSessionChange(tx, bm, { action: "move", ...input });
      const without = await moveSession(deps(tx), bm, input);
      const withReason = await moveSession(deps(tx), bm, { ...input, clashOverride: { reasonCode: "teacher_agreed" } });
      const overrides = await rowsOf<{ data: Record<string, unknown> }>(tx, sql`select data from audit_log where action = 'class.clash_overridden' order by id`);
      return { without, withReason, overrides, preview };
    });
    expect(failure(seen.without)).toBe("classes.clashes");
    expect(detailsOf<{ canOverride: boolean }>(seen.without)!.canOverride).toBe(true);
    expect(failure(seen.withReason)).toBe("ok");
    expect(seen.overrides.at(-1)!.data).toMatchObject({ via: "session_moved", reasonCode: "teacher_agreed", kinds: ["teacher"] });
    expect(failure(seen.preview)).toBe("ok");
    const report = ok<{ clashes: { kind: string }[]; needsOverride: boolean }>(seen.preview);
    expect(report.needsOverride).toBe(true);
    expect(report.clashes.some((c) => c.kind === "teacher")).toBe(true);
  });

  it("sales may not override: classes.clash_override_not_allowed (403); without a reason it is the clash list", async () => {
    const roomsB2 = rooms.filter((r) => r.branchId === B2);
    const seen = await rolledBack(owner, async (tx) => {
      const monday = [{ weekday: 1, startTime: "18:00", endTime: "19:30" }];
      const make = (over: Record<string, unknown>) => makeClass(tx, owner, { branchId: B2, courseId: monthly.id, slots: monday, ...over });
      const x = (await sessionsOf(tx, await make({ teacherId: T1.id, roomId: roomsB2[0].id })))[0];
      const y = (await sessionsOf(tx, await make({ teacherId: T3.id, roomId: roomsB2[1].id, startDate: "2030-03-11" })))[0];
      // Y's first session goes to X's time with X's teacher: a teacher clash.
      const input = { id: y.id, version: y.version, startsAt: iso(x.starts_at), endsAt: iso(x.ends_at), roomId: roomsB2[1].id, teacherId: T1.id };
      return {
        without: await moveSession(deps(tx), sales, input),
        withReason: await moveSession(deps(tx), sales, { ...input, clashOverride: { reasonCode: "other" } }),
      };
    });
    expect(failure(seen.without)).toBe("classes.clashes");
    expect(detailsOf<{ canOverride: boolean }>(seen.without)!.canOverride).toBe(false);
    expect(failure(seen.withReason)).toBe("classes.clash_override_not_allowed");
  });

  it("a cancel with a replacement checks the replacement's clashes; without one it checks nothing", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const classId = await makeClass(tx, owner);
      const [s] = await sessionsOf(tx, classId);
      const withReplacement = await previewSessionChange(tx, owner, { action: "cancel", id: s.id, addReplacement: true });
      const without = await previewSessionChange(tx, owner, { action: "cancel", id: s.id, addReplacement: false });
      return { withReplacement, without };
    });
    const w = ok<{ replacement: { startsAt: string } | null; clashes: unknown[] }>(seen.withReplacement);
    expect(w.replacement).not.toBeNull();
    const n = ok<{ replacement: unknown; clashes: unknown[] }>(seen.without);
    expect(n.replacement).toBeNull();
    expect(n.clashes).toEqual([]);
  });
});

describe("who may change a session (AC6)", () => {
  it("HR, accountant and teacher are refused (403) and nothing is written", async () => {
    for (const role of ["hr", "accountant", "teacher"] as const) {
      const c = ctx(role);
      const target = seedSessions.find((s) => s.classId === taughtClass.id && s.status === "scheduled")!;
      const err = await rolledBack(c, async (tx) => {
        const attempts = [
          () => moveSession(deps(tx), c, { id: target.id, version: 1, startsAt: at("2030-03-05", "18:00"), endsAt: at("2030-03-05", "19:30"), roomId: null, teacherId: null }),
          () => cancelSession(deps(tx), c, { id: target.id, version: 1, reasonCode: "other" }),
          () => addSession(deps(tx), c, { classId: taughtClass.id, startsAt: at("2030-03-05", "18:00"), endsAt: at("2030-03-05", "19:30") }),
        ];
        const out: unknown[] = [];
        for (const run of attempts) out.push(await run().then(() => null, (e: unknown) => e));
        return { out, rows: (await rowsOf<{ n: number }>(tx, sql`select count(*)::int as n from schedule_change where class_id = ${taughtClass.id}`))[0].n };
      });
      for (const e of err.out) expect(e).toBeInstanceOf(ForbiddenError);
      expect(err.rows).toBe(0);
    }
  });

  it("another branch's class is not found (404) for a branch manager and for sales", async () => {
    // Seeded sessions: committed rows, so each user's own row security decides what is visible.
    const b1Seed = seedSessions.find((s) => s.classId === taughtClass.id && s.status === "scheduled")!;
    const b2Class = seedClasses.find((c) => c.branchId === B2)!;
    const b2Seed = seedSessions.find((s) => s.classId === b2Class.id && s.status === "scheduled")!;
    const bmOnB2 = await rolledBack(bm, async (tx) => cancelSession(deps(tx), bm, { id: b2Seed.id, version: 1, reasonCode: "other" }));
    const salesOnB1 = await rolledBack(sales, async (tx) => cancelSession(deps(tx), sales, { id: b1Seed.id, version: 1, reasonCode: "other" }));
    const bmAddB2 = await rolledBack(bm, async (tx) => addSession(deps(tx), bm, { classId: b2Class.id, startsAt: at("2030-03-20", "18:00"), endsAt: at("2030-03-20", "19:30") }));
    expect(failure(bmOnB2)).toBe("not_found");
    expect(failure(salesOnB1)).toBe("not_found");
    expect(failure(bmAddB2)).toBe("not_found");
  });

  it("sales of the branch change a session of their branch", async () => {
    const seen = await rolledBack(sales, async (tx) => {
      const classId = await makeClass(tx, sales, { branchId: B2, courseId: monthly.id, teacherId: T3.id, roomId: roomB2.id, slots: [{ weekday: 1, startTime: "18:00", endTime: "19:30" }] });
      const [s] = await sessionsOf(tx, classId);
      return {
        move: await moveSession(deps(tx), sales, { id: s.id, version: s.version, startsAt: at("2030-03-12", "18:00"), endsAt: at("2030-03-12", "19:30"), roomId: roomB2.id, teacherId: T3.id }),
        add: await addSession(deps(tx), sales, { classId, startsAt: at("2030-03-13", "09:00"), endsAt: at("2030-03-13", "10:30") }),
      };
    });
    expect(failure(seen.move)).toBe("ok");
    expect(failure(seen.add)).toBe("ok");
  });
});

describe("the log (#139 reads it)", () => {
  it("lists a class's changes in order, with the values before and after", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const classId = await makeClass(tx, owner);
      const [s, t] = await sessionsOf(tx, classId);
      await moveSession(deps(tx), owner, { id: s.id, version: s.version, startsAt: at("2030-03-06", "09:00"), endsAt: at("2030-03-06", "10:30"), roomId: roomB1.id, teacherId: T1.id });
      await cancelSession(deps(tx), owner, { id: t.id, version: t.version, reasonCode: "low_attendance", addReplacement: false });
      // changed_at is the transaction's time (now()): both rows of this one transaction share it.
      return listScheduleChanges(tx, owner, { branchIds: [B1], from: "2000-01-01T00:00:00Z", to: "2999-01-01T00:00:00Z", classId });
    });
    expect(seen.map((c) => c.kind).sort()).toEqual(["cancelled", "moved"]);
    const moved = seen.find((c) => c.kind === "moved")!;
    expect(moved.previous).not.toBeNull();
    expect(moved.next).toMatchObject({ startsAt: at("2030-03-06", "09:00") });
    expect(seen.find((c) => c.kind === "cancelled")).toMatchObject({ reasonCode: "low_attendance", next: null });
  });

  it("a replacement is listed after the cancellation it makes up for (same changed_at)", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const classId = await makeClass(tx, owner);
      const [s] = await sessionsOf(tx, classId);
      await cancelSession(deps(tx), owner, { id: s.id, version: s.version, reasonCode: "other" });
      return listScheduleChanges(tx, owner, { branchIds: [B1], from: "2000-01-01T00:00:00Z", to: "2999-01-01T00:00:00Z", classId });
    });
    expect(seen.map((c) => c.kind)).toEqual(["cancelled", "replacement"]);
  });

  it("changes of one transaction are listed in the order they were made, also when only the newest are read (#399)", async () => {
    const r = await rolledBack(owner, async (tx) => {
      const classId = await makeClass(tx, owner);
      const sessions = (await sessionsOf(tx, classId)).slice(0, 6);
      for (const s of sessions) await cancelSession(deps(tx), owner, { id: s.id, version: s.version, reasonCode: "other", addReplacement: false });
      const q = { branchIds: [B1], from: "2000-01-01T00:00:00Z", to: "2999-01-01T00:00:00Z", classId };
      return { made: sessions.map((s) => s.id), all: await listScheduleChanges(tx, owner, q), newest: await listScheduleChanges(tx, owner, q, { newest: 2 }) };
    });
    expect(r.made.length).toBeGreaterThan(3); // random ids would match by chance otherwise
    expect(new Set(r.all.map((c) => c.changedAt)).size).toBe(1);
    expect(r.all.map((c) => c.classSessionId)).toEqual(r.made);
    expect(r.newest.map((c) => c.classSessionId)).toEqual(r.made.slice(-2));
  });
});
