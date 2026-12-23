// Closure re-plan service (issue #102) as the APP role under row-level security: the preview lists
// only the sessions on the closed days at the scope (a branch closure leaves the other branch alone),
// the confirm cancels and adds replacements (log rows, entries, summary, lessons, planned end), a
// clashing replacement is created and flagged, a double confirm writes nothing, batches of 200,
// the restore (move back, add, skips), clearing a flag (override rule), and who may call it.
// Every case rolls back. Classes are made in 2030, far from the seed's sessions.
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { createClass, getClassDetail, listClasses } from "@/features/classes/service";
import { addSession, cancelSession, moveSession } from "@/features/classes/session-changes";
import { confirmClosureReplan, confirmClosureRestore, clearSessionFlag, flaggedSessionProblems, previewClosureReplan, previewClosureRestore } from "@/features/holidays/replan";
import { createHoliday, deleteHoliday, listHolidays } from "@/features/holidays/service";
import type { ClosureReplanPreview, ClosureReplanResult, ClosureRestorePreview, ClosureRestoreResult } from "@/features/holidays/replan-types";
import type { StaffContext } from "@/lib/auth/session";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const { rooms, teachers } = A.records.schedule;
const [starters, , monthly] = A.records.courses;
const [T1, T2, T3] = teachers;
const roomB1 = rooms.find((r) => r.branchId === B1 && r.capacity === 12)!;
const roomB1Big = rooms.find((r) => r.branchId === B1 && r.capacity === 16)!;
const roomB2 = rooms.find((r) => r.branchId === B2)!;

const NOW = new Date("2030-02-01T00:00:00Z");
const deps = (tx: Tx, now: Date = NOW) => ({ tx, now: () => now });
const at = (date: string, time: string) => new Date(new Date(`${date}T${time}:00Z`).getTime() - 7 * 3600_000).toISOString();
const iso = (v: Date | string) => new Date(v).toISOString();

function ctx(role: StaffRole, tenant = A): StaffContext {
  const u = tenant.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: tenant.id, userId: u.id, role, branchIds: role === "owner" ? tenant.branches.map((b) => b.id) : u.branchIds };
}
const owner = ctx("owner");
const bm = ctx("branch_manager"); // branch 1
const sales = ctx("sales"); // branch 2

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
const as = (tx: Tx, c: StaffContext) => setRequestContext(tx, c);
const rowsOf = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
type Answer = { ok: true; data: unknown } | { ok: false; error: { code: string; details?: unknown } };
const okData = <T,>(r: Answer): T => {
  if (!r.ok) throw new Error(JSON.stringify(r));
  return r.data as T;
};
const code = (r: Answer) => (r.ok ? "ok" : r.error.code);
const forbidden = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e instanceof ForbiddenError;
  }
  return false;
};

const before = { branchId: B1, startDate: "2030-03-04", endDate: "2030-03-06" };

const newClass = (over: Record<string, unknown> = {}) => ({
  branchId: B1,
  courseId: starters.id,
  code: `CR-${Math.random().toString(36).slice(2, 8)}`,
  name: "Lớp Nghỉ Lễ (mẫu)",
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
/** The seed gives teachers weekly availability; most of these tests want none, so a problem is a real clash. */
const clearAvailability = (tx: Tx) => tx.execute(sql`delete from teacher_availability`);
async function makeClass(tx: Tx, c: StaffContext, over: Record<string, unknown> = {}) {
  await clearAvailability(tx);
  const made = await createClass({ tx }, c, newClass(over));
  if (!made.ok) throw new Error(JSON.stringify(made));
  return made.data.id;
}
async function makeClosure(tx: Tx, c: StaffContext, over: Record<string, unknown> = {}) {
  const made = await createHoliday({ tx }, c, { name: "Nghỉ thử (mẫu)", startDate: "2030-03-04", endDate: "2030-03-06", branchId: B1, ...over });
  if (!made.ok) throw new Error(JSON.stringify(made));
  return made.data.id;
}
type S = { id: string; sequence_no: number; status: string; starts_at: Date | string; room_id: string | null; teacher_id: string | null; flagged: boolean; syllabus_lesson_id: string | null; version: number };
const sessionsOf = (tx: Tx, classId: string) =>
  rowsOf<S>(tx, sql`select id, sequence_no, status, starts_at, room_id, teacher_id, (clash_flagged_at is not null) as flagged, syllabus_lesson_id, version from class_session where class_id = ${classId} order by starts_at, sequence_no`);
const auditsOf = (tx: Tx, action: string) =>
  rowsOf<{ entity_id: string; branch_id: string | null; data: Record<string, unknown> }>(tx, sql`select entity_id::text as entity_id, branch_id::text as branch_id, data from audit_log where action = ${action} order by id`);
const preview = async (tx: Tx, c: StaffContext, holidayId: string, now = NOW) => okData<ClosureReplanPreview>(await previewClosureReplan(tx, c, { holidayId }, now));
const confirm = async (tx: Tx, c: StaffContext, p: ClosureReplanPreview, now = NOW) =>
  confirmClosureReplan(deps(tx, now), c, { holidayId: p.holidayId, version: p.holidayVersion, sessionIds: p.classes.flatMap((k) => k.sessions.map((s) => s.id)) });

describe("preview (AC1)", () => {
  it("lists only the sessions on the closed days at the scope: a branch closure leaves the other branch alone, a center-wide one covers both", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const c1 = await makeClass(tx, owner);
      const c2 = await makeClass(tx, owner, { branchId: B2, courseId: monthly.id, teacherId: T3.id, roomId: roomB2.id, startDate: "2030-03-05", slots: [{ weekday: 2, startTime: "18:00", endTime: "19:30" }] });
      const branchClosure = await makeClosure(tx, owner);
      const center = await makeClosure(tx, owner, { branchId: null, startDate: "2030-03-04", endDate: "2030-03-05" });
      return { c1, c2, branch: await preview(tx, owner, branchClosure), center: await preview(tx, owner, center) };
    });
    // Monday 4 and Wednesday 6 of the B1 class.
    expect(seen.branch.classes.map((k) => k.classId)).toEqual([seen.c1]);
    expect(seen.branch.total).toBe(2);
    expect(seen.branch.classes[0].sessions.map((s) => s.startsAt)).toEqual([at("2030-03-04", "18:00"), at("2030-03-06", "18:00")]);
    expect(seen.branch.classes[0].sessions.every((s) => s.replacement && !s.inPast)).toBe(true);
    // Center-wide, 4 and 5 March: Monday of the B1 class and Tuesday of the B2 class.
    expect(seen.center.classes.map((k) => k.classId).sort()).toEqual([seen.c1, seen.c2].sort());
    expect(seen.center.total).toBe(2);
  });

  it("replacements follow the class's last session, skipping the closure itself; planned end moves", async () => {
    const seen = await rolledBack(bm, async (tx) => {
      const c1 = await makeClass(tx, bm);
      const before = await sessionsOf(tx, c1);
      const closure = await makeClosure(tx, bm);
      return { before, p: await preview(tx, bm, closure) };
    });
    const [first, second] = seen.p.classes[0].sessions;
    const last = new Date(seen.before.at(-1)!.starts_at).getTime();
    expect(new Date(first.replacement!.startsAt).getTime()).toBeGreaterThan(last);
    expect(new Date(second.replacement!.startsAt).getTime()).toBeGreaterThan(new Date(first.replacement!.startsAt).getTime());
    expect(seen.p.classes[0].plannedEndDate.to).toBeTruthy();
    expect(seen.p.classes[0].plannedEndDate.to! > seen.p.classes[0].plannedEndDate.from!).toBe(true);
  });

  it("past sessions are included (inPast); a class that is not planned or open is left out", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const c1 = await makeClass(tx, owner);
      const c2 = await makeClass(tx, owner, { roomId: roomB1Big.id, teacherId: T2.id });
      await tx.execute(sql`update class set status = 'finished' where id = ${c2}`);
      const closure = await makeClosure(tx, owner);
      return { c1, past: await preview(tx, owner, closure, new Date("2030-03-05T00:00:00Z")) };
    });
    expect(seen.past.classes.map((k) => k.classId)).toEqual([seen.c1]);
    expect(seen.past.classes[0].sessions.map((s) => s.inPast)).toEqual([true, false]);
  });
});

describe("confirm (AC2, AC5)", () => {
  it("cancels each session with reason center_closed and adds a replacement: log rows, entries, summary, lessons, planned end, busy slot", async () => {
    const seen = await rolledBack(bm, async (tx) => {
      const c1 = await makeClass(tx, bm);
      const before = await sessionsOf(tx, c1);
      const closure = await makeClosure(tx, bm);
      const p = await preview(tx, bm, closure);
      const result = await confirm(tx, bm, p);
      return {
        c1,
        closure,
        before,
        p,
        result,
        after: await sessionsOf(tx, c1),
        changes: await rowsOf<{ kind: string; reason_code: string | null; replaces_change_id: string | null; id: string }>(tx, sql`select kind, reason_code, replaces_change_id, id from schedule_change where class_id = ${c1} order by changed_at, (replaces_change_id is not null), id`),
        cancelledAudits: await auditsOf(tx, "class_session.cancelled"),
        addedAudits: await auditsOf(tx, "class_session.added"),
        summary: await auditsOf(tx, "holiday.sessions_replanned"),
        planned: (await rowsOf<{ d: string }>(tx, sql`select planned_end_date::text as d from class where id = ${c1}`))[0].d,
        busy: (await rowsOf<{ n: number }>(tx, sql`select count(*)::int as n from teacher_busy_slot where teacher_id = ${T1.id} and starts_at = ${at("2030-03-04", "18:00")}::timestamptz`))[0].n,
      };
    });
    const r = okData<ClosureReplanResult>(seen.result);
    expect(r).toMatchObject({ cancelled: 2, replaced: 2, flagged: 0, noSlot: 0, remaining: 0, skipped: [] });
    const cancelled = seen.after.filter((s) => s.status === "cancelled");
    expect(cancelled.map((s) => iso(s.starts_at))).toEqual([at("2030-03-04", "18:00"), at("2030-03-06", "18:00")]);
    expect(cancelled.every((s) => s.syllabus_lesson_id === null)).toBe(true);
    expect(seen.after.filter((s) => s.status === "scheduled")).toHaveLength(seen.before.length);
    expect(seen.changes.map((c) => c.kind)).toEqual(["cancelled", "cancelled", "replacement", "replacement"]);
    expect(seen.changes.filter((c) => c.kind === "cancelled").every((c) => c.reason_code === "center_closed")).toBe(true);
    expect(seen.cancelledAudits).toHaveLength(2);
    expect(seen.cancelledAudits[0].data).toMatchObject({ holidayId: seen.closure, reasonCode: "center_closed" });
    expect(seen.addedAudits).toHaveLength(2);
    expect(seen.addedAudits[0].data).toMatchObject({ kind: "replacement", holidayId: seen.closure, flagged: false, problems: [] });
    expect(seen.summary).toHaveLength(1);
    expect(seen.summary[0]).toMatchObject({ entity_id: seen.closure, branch_id: B1, data: { scope: "branch", classCount: 1, cancelledCount: 2, replacementCount: 2, flaggedCount: 0, noSlotCount: 0, skippedCount: 0 } });
    expect(JSON.stringify(seen.summary[0].data)).not.toContain("Nghỉ thử");
    expect(seen.planned).toBe(r.classes[0].plannedEndDate);
    expect(seen.busy).toBe(0);
  });

  it("a double confirm writes nothing; a stale version is refused", async () => {
    const seen = await rolledBack(bm, async (tx) => {
      const c1 = await makeClass(tx, bm);
      const closure = await makeClosure(tx, bm);
      const p = await preview(tx, bm, closure);
      const first = await confirm(tx, bm, p);
      const sessionsAfterFirst = (await sessionsOf(tx, c1)).length;
      const second = await confirm(tx, bm, p);
      return {
        first,
        second,
        grew: (await sessionsOf(tx, c1)).length - sessionsAfterFirst,
        summaries: (await auditsOf(tx, "holiday.sessions_replanned")).length,
        stale: await confirmClosureReplan(deps(tx), bm, { holidayId: closure, version: p.holidayVersion + 1, sessionIds: [p.classes[0].sessions[0].id] }),
      };
    });
    expect(code(seen.first)).toBe("ok");
    const second = okData<ClosureReplanResult>(seen.second);
    expect(second).toMatchObject({ cancelled: 0, replaced: 0, remaining: 0 });
    expect(second.skipped.map((s) => s.reason)).toEqual(["cancelled", "cancelled"]);
    expect(seen.grew).toBe(0);
    expect(seen.summaries).toBe(1);
    expect(code(seen.stale)).toBe("conflict.stale");
  });

  it("a taught session on the closed days stays (listed as kept) and is skipped when sent anyway", async () => {
    // The seed's class TN1-A has a taught session in the past (and scheduled ones after it).
    const seed = A.records.schedule.sessions.find((x) => x.status === "taught")!;
    const seen = await rolledBack(owner, async (tx) => {
      const [t] = await rowsOf<{ d: string; class_id: string }>(tx, sql`select (starts_at at time zone 'Asia/Ho_Chi_Minh')::date::text as d, class_id::text from class_session where id = ${seed.id}`);
      const [branchRow] = await rowsOf<{ branch_id: string }>(tx, sql`select branch_id::text from class where id = ${t.class_id}`);
      const end = new Date(new Date(`${t.d}T00:00:00Z`).getTime() + 200 * 86_400_000).toISOString().slice(0, 10);
      const closure = await makeClosure(tx, owner, { branchId: branchRow.branch_id, startDate: t.d, endDate: end });
      const p = await preview(tx, owner, closure, new Date());
      const forced = await confirmClosureReplan(deps(tx, new Date()), owner, { holidayId: closure, version: p.holidayVersion, sessionIds: [seed.id] });
      return { classId: t.class_id, p, forced };
    });
    const mine = seen.p.classes.find((k) => k.classId === seen.classId)!;
    expect(mine.kept.map((k) => [k.id, k.reason])).toContainEqual([seed.id, "taught"]);
    expect(mine.sessions.some((x) => x.id === seed.id)).toBe(false);
    expect(okData<ClosureReplanResult>(seen.forced)).toMatchObject({ cancelled: 0, skipped: [{ id: seed.id, reason: "taught" }] });
  });

  it("a replacement that clashes is still created and flagged; the flag shows in the class list and detail, then clears (override rule)", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const c1 = await makeClass(tx, owner);
      const other = await makeClass(tx, owner, { roomId: roomB1Big.id, teacherId: T2.id, startDate: "2030-06-03" });
      const closure = await makeClosure(tx, owner);
      const p0 = await preview(tx, owner, closure);
      const slot = p0.classes[0].sessions[0].replacement!;
      // The teacher is busy then, in another class's one-off session in another room.
      const [os] = await rowsOf<{ id: string; version: number }>(tx, sql`select id, version from class_session where class_id = ${other} order by starts_at limit 1`);
      void os;
      const busy = await addSession(deps(tx), owner, { classId: other, startsAt: slot.startsAt, endsAt: slot.endsAt, roomId: roomB1Big.id, teacherId: T1.id, clashOverride: { reasonCode: "manager_decision" } });
      const p = await preview(tx, owner, closure);
      const result = await confirm(tx, owner, p);
      const flagged = (await sessionsOf(tx, c1)).filter((s) => s.flagged);
      const detail = await getClassDetail(tx, owner, c1, NOW);
      const list = await listClasses(tx, owner, [B1]);
      const problems = await flaggedSessionProblems(tx, owner, c1);
      const target = flagged[0];
      const noOverride = await clearSessionFlag(deps(tx), bm, { id: target.id, version: target.version });
      const salesTry = await forbidden(clearSessionFlag(deps(tx), sales, { id: target.id, version: target.version, clashOverride: { reasonCode: "manager_decision" } }));
      const stale = await clearSessionFlag(deps(tx), owner, { id: target.id, version: target.version + 5 });
      const cleared = await clearSessionFlag(deps(tx), bm, { id: target.id, version: target.version, clashOverride: { reasonCode: "manager_decision" } });
      const again = await clearSessionFlag(deps(tx), bm, { id: target.id, version: target.version + 1 });
      return {
        c1,
        busy,
        p,
        result,
        flagged,
        detail,
        list,
        problems,
        noOverride,
        salesTry,
        stale,
        cleared,
        again,
        added: await auditsOf(tx, "class_session.added"),
        clearedAudit: await auditsOf(tx, "class_session.flag_cleared"),
        overrides: await auditsOf(tx, "class.clash_overridden"),
        stillFlagged: (await sessionsOf(tx, c1)).filter((s) => s.flagged).length,
      };
    });
    expect(code(seen.busy)).toBe("ok");
    expect(seen.p.classes[0].sessions[0].replacement!.problems).toContain("teacher");
    const r = okData<ClosureReplanResult>(seen.result);
    expect(r).toMatchObject({ cancelled: 2, replaced: 2, flagged: 1 });
    expect(seen.flagged).toHaveLength(1);
    expect(r.classes[0].flaggedSessionIds).toEqual([seen.flagged[0].id]);
    expect(seen.added.find((a) => a.entity_id === seen.flagged[0].id)!.data).toMatchObject({ flagged: true, problems: ["teacher"] });
    expect(seen.detail!.sessions.filter((s) => s.clashFlagged).map((s) => s.id)).toEqual([seen.flagged[0].id]);
    expect(seen.list.find((c) => c.id === seen.c1)!.flaggedSessionCount).toBe(1);
    expect(seen.problems.get(seen.flagged[0].id)).toEqual(["teacher"]);
    // A teacher clash needs an override from an allowed role.
    expect(code(seen.noOverride)).toBe("classes.clashes");
    // Sales plan classes of their own branch (row 41): another branch's session is refused.
    expect(seen.salesTry).toBe(true);
    expect(code(seen.stale)).toBe("conflict.stale");
    expect(code(seen.cleared)).toBe("ok");
    expect(seen.stillFlagged).toBe(0);
    expect(seen.clearedAudit).toHaveLength(1);
    expect(seen.clearedAudit[0].data).toMatchObject({ classId: seen.c1, problems: ["teacher"] });
    expect(seen.overrides.some((o) => o.data.via === "session_flag_cleared")).toBe(true);
    // Not flagged any more: nothing is written.
    expect(code(seen.again)).toBe("ok");
    expect(seen.clearedAudit).toHaveLength(1);
  });

  it("sales at their own branch (2) cannot clear a teacher clash, with or without an override (not an override role), but can once the clash is gone", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      // A branch 2 class taught by teacher 1, who also teaches at branch 1 (a one-off session there will clash).
      const c1 = await makeClass(tx, owner, { branchId: B2, courseId: monthly.id, roomId: roomB2.id, teacherId: T1.id });
      // Starts the week after the replacement's date: one session per start instant.
      const other = await makeClass(tx, owner, { roomId: roomB1Big.id, teacherId: T2.id, startDate: "2030-06-10" });
      const closure = await makeClosure(tx, owner, { branchId: B2 });
      const slot = (await preview(tx, owner, closure)).classes[0].sessions[0].replacement!;
      const busy = await addSession(deps(tx), owner, { classId: other, startsAt: slot.startsAt, endsAt: slot.endsAt, roomId: roomB1Big.id, teacherId: T1.id, clashOverride: { reasonCode: "manager_decision" } });
      const result = await confirm(tx, owner, await preview(tx, owner, closure));
      const target = (await sessionsOf(tx, c1)).find((s) => s.flagged)!;
      const noOverride = await clearSessionFlag(deps(tx), sales, { id: target.id, version: target.version });
      const withOverride = await clearSessionFlag(deps(tx), sales, { id: target.id, version: target.version, clashOverride: { reasonCode: "manager_decision" } });
      const stillFlagged = (await sessionsOf(tx, c1)).find((s) => s.id === target.id)!.flagged;
      // The busy session goes away: nothing left to override.
      const busyId = okData<{ id: string }>(busy).id;
      await tx.execute(sql`delete from class_session where id = ${busyId}`);
      const gone = await clearSessionFlag(deps(tx), sales, { id: target.id, version: target.version });
      return { busy, result, noOverride, withOverride, stillFlagged, gone, flaggedAfter: (await sessionsOf(tx, c1)).filter((s) => s.flagged).length, overrides: await auditsOf(tx, "class.clash_overridden") };
    });
    expect(code(seen.busy)).toBe("ok");
    expect(okData<ClosureReplanResult>(seen.result)).toMatchObject({ flagged: 1 });
    expect(code(seen.noOverride)).toBe("classes.clashes");
    expect(code(seen.withOverride)).toBe("classes.clash_override_not_allowed");
    expect(seen.stillFlagged).toBe(true);
    expect(code(seen.gone)).toBe("ok");
    expect(seen.flaggedAfter).toBe(0);
    expect(seen.overrides.filter((o) => o.data.via === "session_flag_cleared")).toHaveLength(0);
  });

  it("a room taken by another class at that time: the replacement is created without the room and flagged room + no_room", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const c1 = await makeClass(tx, owner);
      const other = await makeClass(tx, owner, { teacherId: T2.id, startDate: "2030-06-03", slots: [{ weekday: 1, startTime: "07:00", endTime: "08:00" }] });
      const closure = await makeClosure(tx, owner);
      const slot = (await preview(tx, owner, closure)).classes[0].sessions[0].replacement!;
      // Another class's one-off in the same room at that time (the preview found it free).
      const taken = await addSession(deps(tx), owner, { classId: other, startsAt: slot.startsAt, endsAt: slot.endsAt, roomId: roomB1.id, teacherId: T2.id });
      const p = await preview(tx, owner, closure);
      return {
        c1,
        taken,
        p,
        result: await confirm(tx, owner, p),
        after: await sessionsOf(tx, c1),
        added: await auditsOf(tx, "class_session.added"),
        cancelledAudits: await auditsOf(tx, "class_session.cancelled"),
        changes: await rowsOf<{ kind: string }>(tx, sql`select kind from schedule_change where class_id = ${c1} order by kind`),
      };
    });
    expect(code(seen.taken)).toBe("ok");
    // No double write on the fallback path: 2 cancels and 2 replacements, one audit entry per session.
    expect(seen.changes.map((x) => x.kind)).toEqual(["cancelled", "cancelled", "replacement", "replacement"]);
    expect(seen.cancelledAudits.filter((a) => seen.after.some((s) => s.id === a.entity_id))).toHaveLength(2);
    expect(seen.added.filter((a) => seen.after.some((s) => s.id === a.entity_id))).toHaveLength(2);
    expect(new Set(seen.added.map((a) => a.entity_id)).size).toBe(seen.added.length);
    expect(seen.p.classes[0].sessions[0].replacement!.problems).toEqual(["room"]);
    expect(okData<ClosureReplanResult>(seen.result)).toMatchObject({ replaced: 2, flagged: 1 });
    const flagged = seen.after.find((x) => x.flagged)!;
    expect(flagged.room_id).toBeNull();
    expect(seen.added.find((a) => a.entity_id === flagged.id)!.data).toMatchObject({ roomId: null, flagged: true });
  });

  it("a class with no room is created flagged no_room (and no teacher no_teacher)", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const c1 = await makeClass(tx, owner);
      const closure = await makeClosure(tx, owner);
      await tx.execute(sql`update class set room_id = null, teacher_id = null where id = ${c1}`);
      const p = await preview(tx, owner, closure);
      return { p, result: await confirm(tx, owner, p), added: await auditsOf(tx, "class_session.added") };
    });
    expect(seen.p.classes[0].sessions[0].replacement!.problems).toEqual(["no_room", "no_teacher"]);
    expect(okData<ClosureReplanResult>(seen.result)).toMatchObject({ replaced: 2, flagged: 2 });
    expect(seen.added[0].data).toMatchObject({ flagged: true, problems: ["no_room", "no_teacher"] });
  });
});

describe("confirm: classes are checked in order (#454)", () => {
  it("replacements of two classes of one teacher that land at the same time: the class before is not flagged, the one after is (it sees the first one's replacement)", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const a = await makeClass(tx, owner, { code: "ORD-A", slots: [{ weekday: 1, startTime: "18:00", endTime: "19:30" }], roomId: roomB1.id });
      const b = await makeClass(tx, owner, { code: "ORD-B", slots: [{ weekday: 3, startTime: "18:00", endTime: "19:30" }], roomId: roomB1Big.id });
      // B now meets on Monday as well (its sessions stay as they are): the next free Monday is the same for both.
      await tx.execute(sql`update class_pattern set weekday = 1 where class_id = ${b}`);
      const closure = await makeClosure(tx, owner);
      const p = await preview(tx, owner, closure);
      const result = okData<ClosureReplanResult>(await confirm(tx, owner, p));
      return { a, b, p, result, sa: await sessionsOf(tx, a), sb: await sessionsOf(tx, b) };
    });
    const replacement = (rows: S[]) => rows.filter((r) => r.status === "scheduled").sort((x, y) => iso(y.starts_at).localeCompare(iso(x.starts_at)))[0];
    expect(iso(replacement(seen.sa).starts_at)).toBe(iso(replacement(seen.sb).starts_at));
    // The preview checks each class alone: nothing is flagged there.
    expect(seen.p.classes.flatMap((k) => k.sessions.flatMap((x) => x.replacement!.problems))).toEqual([]);
    expect(seen.result).toMatchObject({ cancelled: 2, replaced: 2, flagged: 1 });
    const [first, second] = seen.result.classes;
    expect(first.classId < second.classId).toBe(true);
    expect(first.flaggedSessionIds).toEqual([]);
    expect(second.flaggedSessionIds).toHaveLength(1);
  });
});

describe("batches", () => {
  it("lists and confirms at most 200 sessions; `remaining` says how many are left, and the second batch finishes", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      // 8 classes of a month-based course meeting every day of the week at their own hour.
      for (let i = 0; i < 8; i++) {
        await makeClass(tx, owner, {
          code: `BT-${i}`,
          branchId: B2,
          roomId: roomB2.id,
          teacherId: T3.id,
          courseId: monthly.id,
          startDate: "2030-03-04",
          slots: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, startTime: `${String(6 + i).padStart(2, "0")}:00`, endTime: `${String(6 + i).padStart(2, "0")}:45` })),
        });
      }
      const closure = await makeClosure(tx, owner, { branchId: B2, startDate: "2030-03-04", endDate: "2030-04-02" });
      const p1 = await preview(tx, owner, closure);
      const t0 = Date.now();
      const r1 = okData<ClosureReplanResult>(await confirm(tx, owner, p1));
      const ms = Date.now() - t0;
      const p2 = await preview(tx, owner, closure);
      const r2 = okData<ClosureReplanResult>(await confirm(tx, owner, p2));
      return { p1, r1, ms, p2, r2, tooMany: await confirmClosureReplan(deps(tx), owner, { holidayId: closure, version: p1.holidayVersion, sessionIds: Array.from({ length: 201 }, () => crypto.randomUUID()) }) };
    });
    expect(seen.p1.total).toBeGreaterThan(200);
    expect(seen.p1.classes.reduce((n, k) => n + k.sessions.length, 0)).toBe(200);
    expect(seen.r1.cancelled).toBe(200);
    expect(seen.r1.remaining).toBe(seen.p1.total - 200);
    expect(seen.r2.remaining).toBe(0);
    expect(seen.r2.cancelled).toBe(seen.p1.total - 200);
    expect(seen.ms).toBeLessThan(15_000);
    expect(code(seen.tooMany)).toBe("validation.invalid");
  });
});

/** Runs `fn` in a rolled-back request transaction on a connection that counts every statement it sends. */
async function counting<T>(c: StaffContext, fn: (tx: Tx, mark: () => void, since: () => number) => Promise<T>): Promise<T> {
  let n = 0;
  const client = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {}, debug: () => void n++ });
  try {
    const db = drizzle(client) as unknown as Db;
    let at = 0;
    let out: T | undefined;
    await withTenant(
      c,
      async (tx) => {
        out = await fn(tx, () => (at = n), () => n - at);
        throw new Rollback();
      },
      db,
    ).catch((e) => {
      if (!(e instanceof Rollback)) throw e;
    });
    return out as T;
  } finally {
    await client.end({ timeout: 5 });
  }
}

describe("statement count (contract: the same for 3 and 30 classes)", () => {
  /** `classes` classes meeting on Monday to Wednesday at their own hour, all hit by one closure; returns the statements the confirm took. */
  const confirmStatements = (classes: number) =>
    counting(owner, async (tx, mark, since) => {
      for (let i = 0; i < classes; i++) {
        const hour = String(6 + Math.floor(i / 3)).padStart(2, "0");
        await makeClass(tx, owner, { code: `SC-${i}`, slots: [{ weekday: (i % 3) + 1, startTime: `${hour}:00`, endTime: `${hour}:45` }] });
      }
      const closure = await makeClosure(tx, owner);
      mark();
      const p = await preview(tx, owner, closure);
      const previewStatements = since();
      mark();
      const result = okData<ClosureReplanResult>(await confirm(tx, owner, p));
      return { affected: p.classes.length, cancelled: result.cancelled, previewStatements, confirmStatements: since() };
    });

  // The counts are taken once; the setup is checked in a normal test, so a broken setup cannot hide behind a count that is 0.
  let counted: { few: Awaited<ReturnType<typeof confirmStatements>>; many: Awaited<ReturnType<typeof confirmStatements>> };
  const counts = async () => (counted ??= { few: await confirmStatements(3), many: await confirmStatements(30) });
  it("the statement-count setup affects and cancels every class (3 and 30), with statements counted", async () => {
    const { few, many } = await counts();
    expect(few.affected).toBe(3);
    expect(many.affected).toBe(30);
    expect(few.cancelled).toBe(3);
    expect(many.cancelled).toBe(30);
    expect(few.confirmStatements).toBeGreaterThan(0);
    expect(few.previewStatements).toBeGreaterThan(0);
  }, 120_000);
  it("confirming a closure's re-plan sends as many statements for 30 affected classes as for 3", async () => {
    const { few, many } = await counts();
    expect(many.confirmStatements).toBe(few.confirmStatements);
    expect(many.previewStatements).toBe(few.previewStatements);
  }, 120_000);
});

describe("restore (AC4)", () => {
  async function replanned(tx: Tx, c: StaffContext) {
    const c1 = await makeClass(tx, c);
    const closure = await makeClosure(tx, c);
    const p = await preview(tx, c, closure);
    await confirm(tx, c, p);
    return { c1, closure, p, replacements: p.classes[0].sessions.map((s) => s.replacement!.startsAt) };
  }
  it("removing the closure changes nothing; the preview offers to move the replacements back, and the confirm does", async () => {
    const seen = await rolledBack(bm, async (tx) => {
      const { c1, closure, p } = await replanned(tx, bm);
      const standing = await sessionsOf(tx, c1);
      await deleteHoliday({ tx }, bm, { id: closure, version: p.holidayVersion });
      const unchanged = (await sessionsOf(tx, c1)).length === standing.length;
      const offer = okData<ClosureRestorePreview>(await previewClosureRestore(tx, bm, before, NOW));
      const result = await confirmClosureRestore(deps(tx), bm, { holidayId: closure, ...before, cancelledSessionIds: offer.classes.flatMap((k) => k.sessions.map((s) => s.cancelledId)) });
      const again = await confirmClosureRestore(deps(tx), bm, { holidayId: closure, ...before, cancelledSessionIds: offer.classes.flatMap((k) => k.sessions.map((s) => s.cancelledId)) });
      return {
        c1,
        closure,
        unchanged,
        offer,
        result,
        again,
        after: await sessionsOf(tx, c1),
        changes: await rowsOf<{ kind: string; reason_code: string | null }>(tx, sql`select kind, reason_code from schedule_change where class_id = ${c1} and reason_code = 'closure_removed'`),
        summary: await auditsOf(tx, "holiday.sessions_restored"),
      };
    });
    expect(seen.unchanged).toBe(true);
    expect(seen.offer.total).toBe(2);
    expect(seen.offer.classes[0].sessions.map((s) => s.how)).toEqual(["move_back", "move_back"]);
    expect(okData<ClosureRestoreResult>(seen.result)).toMatchObject({ movedBack: 2, added: 0, flagged: 0 });
    const live = seen.after.filter((s) => s.status !== "cancelled").map((s) => iso(s.starts_at));
    expect(live).toContain(at("2030-03-04", "18:00"));
    expect(live).toContain(at("2030-03-06", "18:00"));
    expect(seen.after.filter((s) => s.status === "moved")).toHaveLength(2);
    expect(seen.changes).toEqual([
      { kind: "moved", reason_code: "closure_removed" },
      { kind: "moved", reason_code: "closure_removed" },
    ]);
    expect(seen.summary[0]).toMatchObject({ entity_id: seen.closure, data: { scope: "branch", movedBackCount: 2, addedCount: 0, classCount: 1 } });
    // Double restore: everything is back already.
    const again = okData<ClosureRestoreResult>(seen.again);
    expect(again).toMatchObject({ movedBack: 0, added: 0 });
    expect(again.skipped.map((s) => s.reason)).toEqual(["already_back", "already_back"]);
    expect(seen.summary).toHaveLength(1);
  });

  it("adds a one-off session when the replacement is gone; skips a day another closure still covers and a day in the past", async () => {
    const seen = await rolledBack(bm, async (tx) => {
      const { c1, closure, p } = await replanned(tx, bm);
      // The first replacement is cancelled again by hand: only an added session can restore Monday.
      const [rep] = (await sessionsOf(tx, c1)).filter((s) => iso(s.starts_at) === p.classes[0].sessions[0].replacement!.startsAt);
      await cancelSession(deps(tx), bm, { id: rep.id, version: rep.version, reasonCode: "other", addReplacement: false });
      // Another closure still covers Wednesday 6 March.
      await makeClosure(tx, bm, { name: "Nghỉ khác (mẫu)", startDate: "2030-03-06", endDate: "2030-03-06" });
      await deleteHoliday({ tx }, bm, { id: closure, version: p.holidayVersion });
      const offer = okData<ClosureRestorePreview>(await previewClosureRestore(tx, bm, before, NOW));
      const result = okData<ClosureRestoreResult>(
        await confirmClosureRestore(deps(tx), bm, { holidayId: closure, ...before, cancelledSessionIds: p.classes[0].sessions.map((s) => s.id) }),
      );
      const late = await confirmClosureRestore(deps(tx, new Date("2030-03-05T00:00:00Z")), bm, { holidayId: closure, ...before, cancelledSessionIds: p.classes[0].sessions.map((s) => s.id) });
      return { offer, result, late, added: await rowsOf<{ kind: string; reason_code: string | null }>(tx, sql`select kind, reason_code from schedule_change where class_id = ${c1} and kind = 'added'`) };
    });
    expect(seen.offer.classes[0].sessions.map((s) => [s.startsAt, s.how])).toEqual([[at("2030-03-04", "18:00"), "add"]]);
    expect(seen.result).toMatchObject({ added: 1, movedBack: 0 });
    expect(seen.result.skipped.map((s) => s.reason)).toEqual(["still_closed"]);
    expect(seen.added).toEqual([{ kind: "added", reason_code: "closure_removed" }]);
    expect(okData<ClosureRestoreResult>(seen.late).skipped.map((s) => s.reason).sort()).toEqual(["in_past", "still_closed"]);
  });

  it("closing the same day twice offers each class and start time once, and the second restore succeeds (#559)", async () => {
    const seen = await rolledBack(bm, async (tx) => {
      const { c1, closure, p } = await replanned(tx, bm);
      await deleteHoliday({ tx }, bm, { id: closure, version: p.holidayVersion });
      const idsOf = (o: ClosureRestorePreview) => o.classes.flatMap((k) => k.sessions.map((x) => x.cancelledId));
      const first = okData<ClosureRestorePreview>(await previewClosureRestore(tx, bm, before, NOW));
      await confirmClosureRestore(deps(tx), bm, { holidayId: closure, ...before, cancelledSessionIds: idsOf(first) });
      // Second cycle, same day.
      const closure2 = await makeClosure(tx, bm);
      const p2 = await preview(tx, bm, closure2);
      await confirm(tx, bm, p2);
      await deleteHoliday({ tx }, bm, { id: closure2, version: p2.holidayVersion });
      const offer = okData<ClosureRestorePreview>(await previewClosureRestore(tx, bm, before, NOW));
      const olderIds = (await rowsOf<{ id: string }>(tx, sql`select id from class_session where class_id = ${c1} and status = 'cancelled'`)).map((r) => r.id).filter((id) => !idsOf(offer).includes(id));
      const result = await confirmClosureRestore(deps(tx), bm, { holidayId: closure2, ...before, cancelledSessionIds: [...idsOf(offer), ...olderIds] });
      return { offer, olderIds, result, after: await sessionsOf(tx, c1) };
    });
    expect(seen.offer.total).toBe(2);
    expect(seen.olderIds.length).toBeGreaterThan(0);
    const r = okData<ClosureRestoreResult>(seen.result);
    expect(r.movedBack + r.added).toBe(2);
    expect(r.skipped.map((s) => s.reason)).toEqual(seen.olderIds.map(() => "already_back"));
    const live = seen.after.filter((s) => s.status !== "cancelled").map((s) => iso(s.starts_at));
    expect(live).toContain(at("2030-03-04", "18:00"));
    expect(live).toContain(at("2030-03-06", "18:00"));
  });

  /** Close, re-plan, delete, restore; then close, re-plan and delete again. Older ids are the first cycle's cancels. */
  async function closedTwice(tx: Tx) {
    const { c1, closure, p } = await replanned(tx, bm);
    // A re-plan adds one replacement per cancelled lesson, so the live count is the one before the first closure.
    const planned = (await sessionsOf(tx, c1)).filter((s) => s.status !== "cancelled").length;
    await deleteHoliday({ tx }, bm, { id: closure, version: p.holidayVersion });
    const idsOf = (o: ClosureRestorePreview) => o.classes.flatMap((k) => k.sessions.map((x) => x.cancelledId));
    const first = okData<ClosureRestorePreview>(await previewClosureRestore(tx, bm, before, NOW));
    await confirmClosureRestore(deps(tx), bm, { holidayId: closure, ...before, cancelledSessionIds: idsOf(first) });
    const closure2 = await makeClosure(tx, bm);
    const p2 = await preview(tx, bm, closure2);
    await confirm(tx, bm, p2);
    await deleteHoliday({ tx }, bm, { id: closure2, version: p2.holidayVersion });
    const offer = okData<ClosureRestorePreview>(await previewClosureRestore(tx, bm, before, NOW));
    const newestIds = idsOf(offer);
    const olderIds = (await rowsOf<{ id: string }>(tx, sql`select id from class_session where class_id = ${c1} and status = 'cancelled'`)).map((r) => r.id).filter((id) => !newestIds.includes(id));
    const live = async () => (await sessionsOf(tx, c1)).filter((s) => s.status !== "cancelled").length;
    return { c1, closure2, newestIds, olderIds, planned, live };
  }

  it("an older cancel sent alone restores nothing and is skipped as not_affected (#369)", async () => {
    const seen = await rolledBack(bm, async (tx) => {
      const k = await closedTwice(tx);
      const result = await confirmClosureRestore(deps(tx), bm, { holidayId: k.closure2, ...before, cancelledSessionIds: k.olderIds });
      return { k: { olderIds: k.olderIds, planned: k.planned }, result, live: await k.live() };
    });
    expect(seen.k.olderIds.length).toBeGreaterThan(0);
    const r = okData<ClosureRestoreResult>(seen.result);
    expect(r).toMatchObject({ movedBack: 0, added: 0 });
    expect(r.skipped.map((s) => s.id).sort()).toEqual([...seen.k.olderIds].sort());
    expect(r.skipped.every((s) => s.reason === "not_affected")).toBe(true);
    expect(seen.live).toBe(seen.k.planned);
  });

  it("an older and the latest cancel sent together are both in_past when the day has passed (#369)", async () => {
    const seen = await rolledBack(bm, async (tx) => {
      const k = await closedTwice(tx);
      const result = await confirmClosureRestore(deps(tx, new Date("2030-03-20T00:00:00Z")), bm, { holidayId: k.closure2, ...before, cancelledSessionIds: [...k.olderIds, ...k.newestIds] });
      return { k, result };
    });
    const r = okData<ClosureRestoreResult>(seen.result);
    expect(r).toMatchObject({ movedBack: 0, added: 0 });
    expect(r.skipped.map((s) => s.id).sort()).toEqual([...seen.k.olderIds, ...seen.k.newestIds].sort());
    expect(r.skipped.every((s) => s.reason === "in_past")).toBe(true);
  });

  it("an older and the latest cancel sent together are both still_closed while another closure covers the day (#369)", async () => {
    const seen = await rolledBack(bm, async (tx) => {
      const k = await closedTwice(tx);
      await makeClosure(tx, bm, { name: "Nghỉ khác (mẫu)" });
      const result = await confirmClosureRestore(deps(tx), bm, { holidayId: k.closure2, ...before, cancelledSessionIds: [...k.olderIds, ...k.newestIds] });
      return { k, result };
    });
    const r = okData<ClosureRestoreResult>(seen.result);
    expect(r).toMatchObject({ movedBack: 0, added: 0 });
    expect(r.skipped.map((s) => s.id).sort()).toEqual([...seen.k.olderIds, ...seen.k.newestIds].sort());
    expect(r.skipped.every((s) => s.reason === "still_closed")).toBe(true);
  });

  it("ignoreHolidayId treats the closure as gone (the delete dialog)", async () => {
    const seen = await rolledBack(bm, async (tx) => {
      const { closure } = await replanned(tx, bm);
      return {
        withIt: okData<ClosureRestorePreview>(await previewClosureRestore(tx, bm, before, NOW)),
        ignoring: okData<ClosureRestorePreview>(await previewClosureRestore(tx, bm, { ...before, ignoreHolidayId: closure }, NOW)),
      };
    });
    expect(seen.withIt.total).toBe(0);
    expect(seen.ignoring.total).toBe(2);
  });

  // "Last departure" rule (#563): a start is offered only when the last time a session of the class left it was the closure cancel.
  const monday = at("2030-03-04", "18:00");
  const idsOfOffer = (o: ClosureRestorePreview) => o.classes.flatMap((k) => k.sessions.map((x) => x.cancelledId));
  /** Replan, delete the closure, restore only Monday 4 March (Wednesday stays unrestored as the control). */
  async function restoredMonday(tx: Tx) {
    const { c1, closure, p } = await replanned(tx, bm);
    await deleteHoliday({ tx }, bm, { id: closure, version: p.holidayVersion });
    const offer = okData<ClosureRestorePreview>(await previewClosureRestore(tx, bm, before, NOW));
    const mondayId = offer.classes[0].sessions.find((s) => s.startsAt === monday)!.cancelledId;
    const wednesdayId = offer.classes[0].sessions.find((s) => s.startsAt !== monday)!.cancelledId;
    okData<ClosureRestoreResult>(await confirmClosureRestore(deps(tx), bm, { holidayId: closure, ...before, cancelledSessionIds: [mondayId] }));
    const liveMonday = (await sessionsOf(tx, c1)).find((s) => s.status !== "cancelled" && iso(s.starts_at) === monday)!;
    return { c1, closure, mondayId, wednesdayId, liveMonday };
  }
  /** The same closure again without a re-plan, then removed: the restore preview for it. */
  async function closureAgain(tx: Tx) {
    const closure = await makeClosure(tx, bm);
    const p = await preview(tx, bm, closure);
    await deleteHoliday({ tx }, bm, { id: closure, version: p.holidayVersion });
    return closure;
  }
  async function handChangedAfterRestore(tx: Tx, how: "cancel" | "move") {
    const k = await restoredMonday(tx);
    const done =
      how === "cancel"
        ? await cancelSession(deps(tx), bm, { id: k.liveMonday.id, version: k.liveMonday.version, reasonCode: "teacher_unavailable", addReplacement: false })
        : await moveSession(deps(tx), bm, { id: k.liveMonday.id, version: k.liveMonday.version, startsAt: at("2030-03-05", "18:00"), endsAt: at("2030-03-05", "19:30"), roomId: roomB1.id, teacherId: T1.id });
    okData(done);
    const handVersion = (await sessionsOf(tx, k.c1)).find((s) => s.id === k.liveMonday.id)!.version;
    const closure2 = await closureAgain(tx);
    const offer = okData<ClosureRestorePreview>(await previewClosureRestore(tx, bm, before, NOW));
    const result = okData<ClosureRestoreResult>(await confirmClosureRestore(deps(tx), bm, { holidayId: closure2, ...before, cancelledSessionIds: [k.mondayId, k.wednesdayId] }));
    return { k, offer, result, handVersion, after: await sessionsOf(tx, k.c1) };
  }

  it("a session cancelled by hand after a restore is not offered again by a later closure, and its id is skipped as not_affected (#563)", async () => {
    const seen = await rolledBack(bm, (tx) => handChangedAfterRestore(tx, "cancel"));
    expect(idsOfOffer(seen.offer)).toEqual([seen.k.wednesdayId]);
    expect(seen.result.movedBack + seen.result.added).toBe(1);
    expect(seen.result.skipped).toEqual([{ id: seen.k.mondayId, reason: "not_affected" }]);
    expect(seen.after.filter((s) => s.status !== "cancelled").map((s) => iso(s.starts_at))).not.toContain(monday);
  });

  it("a session moved by hand after a restore is not offered again, and the moved session stays where it is (#563)", async () => {
    const seen = await rolledBack(bm, (tx) => handChangedAfterRestore(tx, "move"));
    expect(idsOfOffer(seen.offer)).toEqual([seen.k.wednesdayId]);
    expect(seen.result.movedBack + seen.result.added).toBe(1);
    expect(seen.result.skipped).toEqual([{ id: seen.k.mondayId, reason: "not_affected" }]);
    const live = seen.after.find((s) => s.id === seen.k.liveMonday.id)!;
    expect(iso(live.starts_at)).toBe(at("2030-03-05", "18:00"));
    expect(live.version).toBe(seen.handVersion);
    expect(seen.after.filter((s) => s.status !== "cancelled").map((s) => iso(s.starts_at))).not.toContain(monday);
  });

  it("the confirm applies the rule itself: an offer taken before a hand cancel writes nothing for that start (#563)", async () => {
    const seen = await rolledBack(bm, async (tx) => {
      const { c1, closure, p } = await replanned(tx, bm);
      await deleteHoliday({ tx }, bm, { id: closure, version: p.holidayVersion });
      const closure2 = await closureAgain(tx);
      const old = okData<ClosureRestorePreview>(await previewClosureRestore(tx, bm, before, NOW));
      const mondayId = old.classes[0].sessions.find((s) => s.startsAt === monday)!.cancelledId;
      const wed = old.classes[0].sessions.find((s) => s.startsAt !== monday)!.cancelledId;
      okData<ClosureRestoreResult>(await confirmClosureRestore(deps(tx), bm, { holidayId: closure2, ...before, cancelledSessionIds: [mondayId] }));
      const live = (await sessionsOf(tx, c1)).find((s) => s.status !== "cancelled" && iso(s.starts_at) === monday)!;
      okData(await cancelSession(deps(tx), bm, { id: live.id, version: live.version, reasonCode: "other", addReplacement: false }));
      const audits = (await auditsOf(tx, "holiday.sessions_restored")).length;
      const before2 = await sessionsOf(tx, c1);
      const result = okData<ClosureRestoreResult>(await confirmClosureRestore(deps(tx), bm, { holidayId: closure2, ...before, cancelledSessionIds: [mondayId] }));
      return { mondayId, wed, audits, result, before2, after: await sessionsOf(tx, c1), auditsAfter: (await auditsOf(tx, "holiday.sessions_restored")).length };
    });
    expect(seen.result).toMatchObject({ movedBack: 0, added: 0 });
    expect(seen.result.skipped).toEqual([{ id: seen.mondayId, reason: "not_affected" }]);
    expect(seen.after).toEqual(seen.before2);
    expect(seen.auditsAfter).toBe(seen.audits);
  });

  it("closed again after the hand change, the start is offered again with the newest cancel (#563)", async () => {
    const seen = await rolledBack(bm, async (tx) => {
      const k = await restoredMonday(tx);
      okData(await cancelSession(deps(tx), bm, { id: k.liveMonday.id, version: k.liveMonday.version, reasonCode: "teacher_unavailable", addReplacement: false }));
      okData(await addSession(deps(tx), bm, { classId: k.c1, startsAt: monday, endsAt: at("2030-03-04", "19:30"), roomId: roomB1.id, teacherId: T1.id }));
      const closure2 = await makeClosure(tx, bm);
      const p2 = await preview(tx, bm, closure2);
      await confirm(tx, bm, p2);
      await deleteHoliday({ tx }, bm, { id: closure2, version: p2.holidayVersion });
      const offer = okData<ClosureRestorePreview>(await previewClosureRestore(tx, bm, before, NOW));
      const newest = await rowsOf<{ id: string }>(
        tx,
        sql`select cs.id from schedule_change sc join class_session cs on cs.id = sc.class_session_id where sc.class_id = ${k.c1} and sc.kind = 'cancelled' and sc.reason_code = 'center_closed' and cs.starts_at = ${monday} order by sc.seq desc limit 1`,
      );
      return { offer, newestId: newest[0].id };
    });
    const atMonday = seen.offer.classes[0].sessions.filter((s) => s.startsAt === monday);
    expect(atMonday.map((s) => s.cancelledId)).toEqual([seen.newestId]);
  });

  it("moving a never-restored replacement leaves the original closure cancel the last departure: Monday is offered and comes back by moving (#563)", async () => {
    const seen = await rolledBack(bm, async (tx) => {
      const { c1, closure, p } = await replanned(tx, bm);
      const repStart = p.classes[0].sessions.find((s) => s.startsAt === monday)!.replacement!.startsAt;
      const rep = (await sessionsOf(tx, c1)).find((s) => s.status !== "cancelled" && iso(s.starts_at) === repStart)!;
      const lastLive = (await sessionsOf(tx, c1)).filter((s) => s.status !== "cancelled").map((s) => new Date(s.starts_at).getTime()).sort((a, b) => b - a)[0];
      // A free day after the class's last session (a Tuesday is outside the weekly pattern).
      const day = new Date(lastLive + 8 * 86400_000).toISOString().slice(0, 10);
      okData(await moveSession(deps(tx), bm, { id: rep.id, version: rep.version, startsAt: at(day, "10:00"), endsAt: at(day, "11:30"), roomId: roomB1.id, teacherId: T1.id }));
      await deleteHoliday({ tx }, bm, { id: closure, version: p.holidayVersion });
      const offer = okData<ClosureRestorePreview>(await previewClosureRestore(tx, bm, before, NOW));
      const mondayId = offer.classes[0].sessions.find((s) => s.startsAt === monday)?.cancelledId;
      const result = okData<ClosureRestoreResult>(await confirmClosureRestore(deps(tx), bm, { holidayId: closure, ...before, cancelledSessionIds: mondayId ? [mondayId] : [] }));
      return { offer, result, after: await sessionsOf(tx, c1) };
    });
    expect(seen.offer.classes[0].sessions.filter((s) => s.startsAt === monday).map((s) => s.how)).toEqual(["move_back"]);
    expect(seen.result).toMatchObject({ movedBack: 1, added: 0 });
    expect(seen.after.filter((s) => s.status !== "cancelled").map((s) => iso(s.starts_at))).toContain(monday);
  });
});

describe("restore preview: problems per class and statement count (#462)", () => {
  /** Classes at both branches hit by one center-wide closure, re-planned, then the closure is deleted. */
  async function replannedBoth(tx: Tx) {
    const one = await makeClass(tx, owner, { code: "RP-1", branchId: B1, teacherId: T2.id, roomId: roomB1.id });
    const two = await makeClass(tx, owner, { code: "RP-2", branchId: B2, teacherId: T3.id, roomId: roomB2.id });
    const closure = await makeClosure(tx, owner, { branchId: null });
    const p = await preview(tx, owner, closure);
    await confirm(tx, owner, p);
    await deleteHoliday({ tx }, owner, { id: closure, version: p.holidayVersion });
    return { one, two };
  }
  const range = { branchId: null, startDate: "2030-03-04", endDate: "2030-03-06" };

  it("with classes at two branches where only one clashes, the problems land on that class only", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const { one, two } = await replannedBoth(tx);
      // After the closure is gone, another class of the first class's teacher takes the original Monday and Wednesday hour.
      const other = await makeClass(tx, owner, { code: "RP-3", branchId: B1, teacherId: T2.id, roomId: roomB1Big.id, clashOverride: { reasonCode: "manager_decision" } });
      const offer = okData<ClosureRestorePreview>(await previewClosureRestore(tx, owner, range, NOW));
      return { one, two, other, offer };
    });
    const by = new Map(seen.offer.classes.map((k) => [k.classId, k]));
    expect(by.get(seen.one)?.branchId).toBe(B1);
    expect(by.get(seen.two)?.branchId).toBe(B2);
    expect(by.get(seen.other)).toBeUndefined();
    const clashing = by.get(seen.one)!.sessions;
    const clear = by.get(seen.two)!.sessions;
    expect(clashing.length).toBeGreaterThan(0);
    expect(clear.length).toBeGreaterThan(0);
    expect(clashing.every((s) => s.problems.includes("teacher"))).toBe(true);
    expect(clear.every((s) => s.problems.length === 0)).toBe(true);
  });

  const restoreStatements = (classes: number) =>
    counting(owner, async (tx, mark, since) => {
      for (let i = 0; i < classes; i++) {
        const hour = String(6 + Math.floor(i / 3)).padStart(2, "0");
        await makeClass(tx, owner, { code: `RS-${i}`, branchId: i % 2 === 0 ? B1 : B2, teacherId: i % 2 === 0 ? T2.id : T3.id, roomId: i % 2 === 0 ? roomB1.id : roomB2.id, slots: [{ weekday: (i % 3) + 1, startTime: `${hour}:00`, endTime: `${hour}:45` }] });
      }
      const closure = await makeClosure(tx, owner, { branchId: null });
      const p = await preview(tx, owner, closure);
      await confirm(tx, owner, p);
      await deleteHoliday({ tx }, owner, { id: closure, version: p.holidayVersion });
      mark();
      const offer = okData<ClosureRestorePreview>(await previewClosureRestore(tx, owner, range, NOW));
      return { classes: offer.classes.length, statements: since() };
    });

  it("the restore preview sends as many statements for 30 classes as for 3", async () => {
    const few = await restoreStatements(3);
    const many = await restoreStatements(30);
    expect(few.classes).toBe(3);
    expect(many.classes).toBe(30);
    expect(few.statements).toBeGreaterThan(0);
    expect(many.statements).toBe(few.statements);
  }, 120_000);
});

describe("restore: the closure id is checked before it is audited (#369 item 4)", () => {
  const ownerB = ctx("owner", B);
  /** Every refusal writes nothing: no summary entry, no schedule change, sessions as they were. */
  async function refused(tx: Tx, c: StaffContext, holidayId: string, c1: string, over: Record<string, unknown> = {}) {
    const standing = await sessionsOf(tx, c1);
    const offer = okData<ClosureRestorePreview>(await previewClosureRestore(tx, c, { ...before, ignoreHolidayId: holidayId }, NOW));
    const r = await confirmClosureRestore(deps(tx), c, {
      holidayId,
      ...before,
      ...over,
      cancelledSessionIds: offer.classes.flatMap((k) => k.sessions.map((s) => s.cancelledId)),
    });
    return {
      code: code(r),
      sessionsSame: JSON.stringify(await sessionsOf(tx, c1)) === JSON.stringify(standing),
      summary: await auditsOf(tx, "holiday.sessions_restored"),
      restored: await rowsOf(tx, sql`select 1 from schedule_change where class_id = ${c1} and reason_code = 'closure_removed'`),
    };
  }
  async function replannedDeleted(tx: Tx, c: StaffContext, over: Record<string, unknown> = {}) {
    const c1 = await makeClass(tx, c);
    const closure = await makeClosure(tx, c, over);
    const p = await preview(tx, c, closure);
    await confirm(tx, c, p);
    await deleteHoliday({ tx }, c, { id: closure, version: p.holidayVersion });
    return { c1, closure };
  }

  it("a made-up id is refused", async () => {
    const seen = await rolledBack(bm, async (tx) => {
      const { c1 } = await replannedDeleted(tx, bm);
      return refused(tx, bm, "11111111-1111-4111-8111-111111111111", c1);
    });
    expect(seen).toMatchObject({ code: "validation.invalid", sessionsSame: true, summary: [], restored: [] });
  });

  it("the id of another branch's closure is refused for a branch manager (readable, but another branch)", async () => {
    const seen = await rolledBack(bm, async (tx) => {
      const { c1 } = await replannedDeleted(tx, bm);
      await as(tx, owner);
      const other = await makeClosure(tx, owner, { name: "Nghỉ chi nhánh 2 (mẫu)", branchId: B2 });
      await as(tx, bm);
      return refused(tx, bm, other, c1);
    });
    expect(seen).toMatchObject({ code: "validation.invalid", sessionsSame: true, summary: [], restored: [] });
  });

  it("the id of a deleted closure whose range does not cover the input is refused; a deleted one for another branch too", async () => {
    const seen = await rolledBack(bm, async (tx) => {
      // The closure covered only 4 and 5 March; the restore asks for 4 to 6 March.
      const { c1, closure } = await replannedDeleted(tx, bm, { endDate: "2030-03-05" });
      const narrow = await refused(tx, bm, closure, c1);
      // Same id, another branch scope in the input.
      const wrongBranch = await refused(tx, owner, closure, c1, { branchId: B2 });
      return { narrow, wrongBranch };
    });
    expect(seen.narrow).toMatchObject({ code: "validation.invalid", sessionsSame: true, summary: [], restored: [] });
    expect(seen.wrongBranch.code).toBe("validation.invalid");
    expect(seen.wrongBranch.summary).toEqual([]);
  });

  it("another center's deleted closure is refused", async () => {
    const seen = await rolledBack(bm, async (tx) => {
      const { c1 } = await replannedDeleted(tx, bm);
      await as(tx, ownerB);
      const made = await createHoliday({ tx }, ownerB, { name: "Nghỉ trung tâm khác (mẫu)", startDate: "2030-03-04", endDate: "2030-03-06", branchId: B.branches[0].id });
      if (!made.ok) throw new Error(JSON.stringify(made));
      const gone = await deleteHoliday({ tx }, ownerB, { id: made.data.id, version: 1 });
      if (!gone.ok) throw new Error(JSON.stringify(gone));
      await as(tx, bm);
      return refused(tx, bm, made.data.id, c1);
    });
    expect(seen).toMatchObject({ code: "validation.invalid", sessionsSame: true, summary: [], restored: [] });
  });

  it("the real flows still pass: a deleted closure, and a shortened one", async () => {
    const seen = await rolledBack(bm, async (tx) => {
      const { c1, closure } = await replannedDeleted(tx, bm);
      const offer = okData<ClosureRestorePreview>(await previewClosureRestore(tx, bm, before, NOW));
      const deleted = await confirmClosureRestore(deps(tx), bm, { holidayId: closure, ...before, cancelledSessionIds: offer.classes.flatMap((k) => k.sessions.map((s) => s.cancelledId)) });
      return { c1, deleted };
    });
    expect(okData<ClosureRestoreResult>(seen.deleted)).toMatchObject({ movedBack: 2 });
    const kept = await rolledBack(bm, async (tx) => {
      const c1 = await makeClass(tx, bm);
      const closure = await makeClosure(tx, bm);
      const p = await preview(tx, bm, closure);
      await confirm(tx, bm, p);
      // Shortened to 4 March only: the row still exists.
      await tx.execute(sql`update holiday set end_date = '2030-03-04' where id = ${closure}`);
      const range = { branchId: B1, startDate: "2030-03-06", endDate: "2030-03-06" };
      const offer = okData<ClosureRestorePreview>(await previewClosureRestore(tx, bm, range, NOW));
      return { c1, r: await confirmClosureRestore(deps(tx), bm, { holidayId: closure, ...range, cancelledSessionIds: offer.classes.flatMap((k) => k.sessions.map((s) => s.cancelledId)) }) };
    });
    expect(okData<ClosureRestoreResult>(kept.r)).toMatchObject({ movedBack: 1 });
  });
});

describe("holiday and class lists", () => {
  it("pendingCount counts affected sessions still on each closure (null without the right to edit), 0 after the confirm", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      await makeClass(tx, owner);
      const closure = await makeClosure(tx, owner);
      const list = () => listHolidays(tx, owner, { year: 2030, branchIds: [B1, B2] });
      const pending = (await list()).find((h) => h.id === closure)!.pendingCount;
      const p = await preview(tx, owner, closure);
      await confirm(tx, owner, p);
      return { pending, after: (await list()).find((h) => h.id === closure)!.pendingCount, hr: (await listHolidays(tx, bm, { year: 2030, branchIds: [B1, B2] })).find((h) => h.id === closure) };
    });
    expect(seen.pending).toBe(2);
    expect(seen.after).toBe(0);
    // A branch manager cannot edit a branch-1 closure here? They can: it is theirs.
    expect(seen.hr?.pendingCount).toBe(0);
  });
});

describe("permissions", () => {
  it("owner center-wide and a branch manager for their branch are allowed; others get 403, another tenant 404", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      await makeClass(tx, owner);
      const mine = await makeClosure(tx, owner);
      const center = await makeClosure(tx, owner, { branchId: null });
      const theirs = await makeClosure(tx, owner, { branchId: B2 });
      const sid = (await preview(tx, owner, mine)).classes[0].sessions[0].id;
      const out: Record<string, unknown> = {};
      for (const role of ["accountant", "hr", "sales", "teacher"] as const) {
        const c = ctx(role);
        out[role] = [
          await forbidden(previewClosureReplan(tx, c, { holidayId: mine })),
          await forbidden(confirmClosureReplan(deps(tx), c, { holidayId: mine, version: 1, sessionIds: [sid] })),
          await forbidden(previewClosureRestore(tx, c, before)),
          await forbidden(confirmClosureRestore(deps(tx), c, { holidayId: mine, ...before, cancelledSessionIds: [sid] })),
        ];
      }
      out.bmMine = code(await previewClosureReplan(tx, bm, { holidayId: mine }));
      out.bmCenter = await forbidden(previewClosureReplan(tx, bm, { holidayId: center }));
      out.bmOther = await forbidden(previewClosureReplan(tx, bm, { holidayId: theirs }));
      out.bmRestoreCenter = await forbidden(previewClosureRestore(tx, bm, { ...before, branchId: null }));
      out.ownerCenter = code(await previewClosureReplan(tx, owner, { holidayId: center }));
      out.hrClear = await forbidden(clearSessionFlag(deps(tx), ctx("hr"), { id: sid, version: 1 }));
      return out;
    });
    for (const role of ["accountant", "hr", "sales", "teacher"]) expect(seen[role], role).toEqual([true, true, true, true]);
    expect(seen.bmMine).toBe("ok");
    expect(seen.bmCenter).toBe(true);
    expect(seen.bmOther).toBe(true);
    expect(seen.bmRestoreCenter).toBe(true);
    expect(seen.ownerCenter).toBe("ok");
    expect(seen.hrClear).toBe(true);
    // Another tenant's closure does not exist for this owner.
    const hidden = await rolledBack(owner, async (tx) => makeClosure(tx, owner));
    const missing = await rolledBack(ctx("owner", B), async (tx) => previewClosureReplan(tx, ctx("owner", B), { holidayId: hidden }));
    expect(code(missing)).toBe("not_found");
  });
});
