// Next-level class proposal (issue #146) as the APP role under row-level security: the state of a class
// (none, not yet, due, confirmed), the proposal (start date on the next pattern day, teacher and room only
// when free, code), who may (owner and branch manager confirm; sales read; accountant, HR and teacher 403
// on every function; another branch or center 404), confirming (class with sessions or scheduled later,
// students waiting and offered, renewals and tasks opened early, audit entries, never an enrolment), the
// refusals (not due, already confirmed, student not in the class), confirming more students, placing an
// enrolled student through the roster add, a cancelled successor allowing a new proposal, and a fixed
// number of statements. Fixtures are written as the owner inside rolled-back transactions; nothing is
// committed. Dates are relative to today in the tenant's zone.
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import * as schema from "@/db/schema";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { addDays } from "@/features/classes/plan";
import { addStudentsToClass } from "@/features/classes/roster";
import { markRenewalLost } from "@/features/renewals/service";
import { confirmMoreNextLevelStudents, confirmNextLevel, getNextLevelProposal, listNextLevelDue, previewNextLevel } from "@/features/next-level/service";
import type { StaffContext } from "@/lib/auth/session";
import { todayIn } from "@/lib/format/date";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const [starters, b1Course, monthly] = A.records.courses;
const NEXT = { [B1]: b1Course, [B2]: monthly };
const [T1] = A.records.schedule.teachers; // teaches at both branches
const TODAY = todayIn("Asia/Ho_Chi_Minh");
const d = (n: number) => addDays(TODAY, n);
const isoWeekday = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay() || 7;
/**
 * The last lesson of a due class: the first Sunday at least ten days away (inside the 28 days of the
 * setting). The seeded teachers have no lessons on Sundays, so the clashes of a case are its own.
 */
const sundayFrom = (day: string) => addDays(day, (7 - isoWeekday(day)) % 7);
const LAST = sundayFrom(d(10));

function ctx(role: StaffRole, t = A): StaffContext {
  const u = t.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
}
const owner = () => ctx("owner");
const manager = () => ctx("branch_manager"); // branch 1
const sales = () => ctx("sales"); // branch 2

let app: { db: Db; close: () => Promise<void> };
let counting: { db: Db; reset: () => void; count: () => number; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  let n = 0;
  const client = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  counting = { db: drizzle(client, { schema, logger: { logQuery: () => void n++ } }), reset: () => void (n = 0), count: () => n, close: () => client.end({ timeout: 5 }) };
});
afterAll(async () => {
  await app?.close();
  await counting?.close();
});

class Rollback extends Error {}
async function rolledBack<T>(first: StaffContext, fn: (tx: Tx) => Promise<T>, db: Db = app.db): Promise<T> {
  let out: T | undefined;
  await withTenant(
    first,
    async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    },
    db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
const as = (tx: Tx, c: StaffContext) => setRequestContext(tx, c);
async function refusal(p: Promise<unknown>): Promise<ForbiddenError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ForbiddenError) return e;
    throw e;
  }
  throw new Error("expected a ForbiddenError");
}
const rows = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "ok" : r.error!.code);
const okData = <T,>(r: { ok: boolean; data?: T; error?: { code: string; details?: unknown } }): T => {
  if (!r.ok) throw new Error(`expected ok, got ${r.error?.code} ${JSON.stringify(r.error?.details ?? "").slice(0, 600)}`);
  return r.data as T;
};

let seq = 0;
const tag = () => `${Date.now().toString(36)}-${++seq}`;
/** Local time on a local date as a timestamptz in SQL. */
const at = (day: string, time: string) => sql`((${day}::date + ${time}::time) at time zone 'Asia/Ho_Chi_Minh')`;

type World = { classId: string; roomId: string; branchId: string; code: string; nextCourseId: string; students: { studentId: string; enrolmentId: string }[] };

/**
 * As the owner: an open class of the starters course at `branchId` with teacher 1 and a room, weekly
 * lessons ending on `last`, a renewal rule naming the branch's next course, and `n` students on the roster
 * (each with an active enrolment in the course).
 */
async function world(tx: Tx, o: { branchId?: string; last?: string; n?: number; status?: string; rule?: boolean } = {}): Promise<World> {
  const branchId = o.branchId ?? B1;
  const last = o.last ?? LAST;
  const next = NEXT[branchId as keyof typeof NEXT];
  const code = `KT146-${tag()}`.slice(0, 28);
  const [r] = await rows<{ id: string }>(tx, sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${branchId}, ${`Phòng ${code}`}, 12) returning id`);
  const [c] = await rows<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, room_id, start_date, max_students, min_students, status)
        values (${A.id}, ${branchId}, ${starters.id}, ${code}, 'Lớp Kiểm Thử Lên Trình Độ (Mẫu)', ${T1.id}, ${r.id}, ${addDays(last, -14)}, 10, 3, ${o.status ?? "open"}) returning id`,
  );
  const weekday = isoWeekday(last);
  await tx.execute(sql`insert into class_pattern (tenant_id, branch_id, class_id, weekday, start_time, end_time, time_zone)
    values (${A.id}, ${branchId}, ${c.id}, ${weekday}, '18:00', '19:30', 'Asia/Ho_Chi_Minh')`);
  for (const [i, day] of [addDays(last, -14), addDays(last, -7), last].entries()) {
    await tx.execute(sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id)
      values (${A.id}, ${branchId}, ${c.id}, ${i + 1}, ${at(day, "18:00")}, ${at(day, "19:30")}, ${r.id}, ${T1.id})`);
  }
  if (o.rule !== false) {
    await tx.execute(sql`update renewal_rule set next_course_id = ${next.id} where tenant_id = ${A.id} and branch_id = ${branchId} and course_id = ${starters.id}`);
  }
  const students: World["students"] = [];
  for (let i = 0; i < (o.n ?? 3); i++) {
    const [s] = await rows<{ id: string }>(tx, sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${branchId}, ${`${code}-${i}`}, ${`Học Viên Lên Lớp ${i + 1} (Mẫu)`}) returning id`);
    const [e] = await rows<{ id: string }>(
      tx,
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased) values (${A.id}, ${branchId}, ${s.id}, ${starters.id}, ${addDays(last, -14)}, 24) returning id`,
    );
    await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on) values (${A.id}, ${branchId}, ${c.id}, ${e.id}, ${s.id}, ${addDays(last, -14)})`);
    students.push({ studentId: s.id, enrolmentId: e.id });
  }
  return { classId: c.id, roomId: r.id, branchId, code, nextCourseId: next.id, students };
}

const SYSTEM: StaffContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] } as unknown as StaffContext;
/** The daily sync (as the system actor) opens renewals for a class's students, naming no next course (the rule is set after). */
async function syncRenewals(tx: Tx, w: World) {
  await tx.execute(sql`update renewal_rule set sessions_left_threshold = 100, days_before_end = null, next_course_id = null where tenant_id = ${A.id} and branch_id = ${w.branchId} and course_id = ${starters.id}`);
  await as(tx, SYSTEM);
  await tx.execute(sql`select * from app_renewal_sync(null)`);
  await as(tx, owner());
  await tx.execute(sql`update renewal_rule set next_course_id = ${w.nextCourseId} where tenant_id = ${A.id} and branch_id = ${w.branchId} and course_id = ${starters.id}`);
}

const view = async (tx: Tx, c: StaffContext, classId: string) => okData(await getNextLevelProposal(tx, c, { classId }));
/** The confirm input made from the proposal. */
function input(v: Awaited<ReturnType<typeof view>>, studentIds: string[], over: Record<string, unknown> = {}) {
  const p = v.proposal!;
  return { classId: v.class.id, code: p.code, name: p.name, startDate: p.startDate, slots: p.slots, teacherId: p.teacherId, roomId: p.roomId, maxStudents: p.maxStudents, minStudents: p.minStudents, studentIds, ...over };
}
const confirm = (tx: Tx, c: StaffContext, raw: unknown) => confirmNextLevel({ tx }, c, raw);
type AuditRow = { action: string; entity_type: string; entity_id: string; data: Record<string, unknown> };
const auditsOf = (tx: Tx, action: string, entityId: string) =>
  rows<AuditRow>(tx, sql`select action, entity_type, entity_id::text, data from audit_log where action = ${action} and entity_id = ${entityId} order by id`);

describe("state and proposal", () => {
  it("is due inside the lead days with the next pattern day, the class's teacher and room, a -2 code and the students", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { n: 3 });
      return { w, v: await view(tx, owner(), w.classId) };
    });
    expect(r.v).toMatchObject({
      state: "due",
      leadDays: 28,
      availableFrom: addDays(LAST, -28),
      nextCourse: { id: r.w.nextCourseId },
      class: { code: r.w.code, lastSessionDate: LAST, courseId: starters.id },
      canConfirm: true,
      successor: null,
    });
    const p = r.v.proposal!;
    expect(p).toMatchObject({ courseId: r.w.nextCourseId, startDate: addDays(LAST, 7), teacherId: T1.id, roomId: r.w.roomId, teacherBusy: false, roomBusy: false, maxStudents: 10, minStudents: 3, code: `${r.w.code}-2` });
    expect(p.slots).toEqual([{ weekday: isoWeekday(LAST), startTime: "18:00", endTime: "19:30" }]);
    expect(p.name.startsWith(`${b1Course.name} – `)).toBe(true);
    expect(p.preview).toMatchObject({ blocked: false, needsOverride: false });
    expect(p.preview!.sessionCount).toBeGreaterThan(0);
    expect(r.v.students).toHaveLength(3);
    expect(r.v.students.every((s) => s.defaultTicked && s.renewal === null && s.nextEnrolmentId === null && s.waiting === null && !s.placed)).toBe(true);
    expect(r.v.students.map((s) => s.fullName)).toEqual([...r.v.students.map((s) => s.fullName)].sort());
  });

  it("a finished class with a next-level class still shows that class (and nothing else) for the link (#406)", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const finished = await world(tx, { status: "finished", n: 1 });
      const plain = await world(tx, { status: "finished", n: 1 });
      const [succ] = await rows<{ id: string; code: string }>(
        tx,
        sql`insert into class (tenant_id, branch_id, course_id, code, name, start_date, max_students, status, preceding_class_id)
            values (${A.id}, ${B1}, ${NEXT[B1 as keyof typeof NEXT].id}, ${`KT406-${tag()}`.slice(0, 28)}, 'Lớp Kế Tiếp (Mẫu)', ${addDays(LAST, 7)}, 10, 'planned', ${finished.classId}) returning id, code`,
      );
      return { succ, withLink: await view(tx, owner(), finished.classId), without: await view(tx, owner(), plain.classId) };
    });
    expect(r.withLink.state).toBe("none");
    expect(r.withLink.successor).toMatchObject({ id: r.succ.id, code: r.succ.code, status: "planned" });
    expect(r.withLink.students).toEqual([]);
    expect(r.withLink.canConfirm).toBe(false);
    expect(r.without.successor).toBeNull();
  });

  it("is not yet before the lead days (with the day it appears), and none without a rule naming a next course or when finished", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const far = await world(tx, { last: sundayFrom(d(60)), n: 1 });
      const finished = await world(tx, { status: "finished", n: 1 });
      const noRule = await world(tx, { branchId: B2, rule: false, n: 1 });
      await tx.execute(sql`update renewal_rule set next_course_id = null where tenant_id = ${A.id} and branch_id = ${B2} and course_id = ${starters.id}`);
      return { far: await view(tx, owner(), far.classId), finished: await view(tx, owner(), finished.classId), noRule: await view(tx, owner(), noRule.classId) };
    });
    expect(r.far).toMatchObject({ state: "not_yet", availableFrom: addDays(sundayFrom(d(60)), -28), proposal: null, students: [], canConfirm: false });
    expect(r.finished.state).toBe("none");
    expect(r.noRule.state).toBe("none");
  });

  it("offers a teacher or room only when free: a clashing teacher or room is left out with its flag", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { n: 1 });
      const startDate = addDays(LAST, 7);
      // Another class with teacher 1 at the proposed first lesson, and another in the class's room.
      const other = await rows<{ id: string }>(
        tx,
        sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, start_date, max_students, status)
            values (${A.id}, ${B1}, ${starters.id}, ${`KT146X-${tag()}`.slice(0, 28)}, 'Lớp Khác (Mẫu)', ${T1.id}, ${startDate}, 10, 'open') returning id`,
      );
      await tx.execute(sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, teacher_id)
        values (${A.id}, ${B1}, ${other[0].id}, 1, ${at(startDate, "18:00")}, ${at(startDate, "19:30")}, ${T1.id})`);
      const teacherBusy = await view(tx, owner(), w.classId);
      return { teacherBusy };
    });
    expect(r.teacherBusy.proposal).toMatchObject({ teacherId: null, teacherBusy: true, roomId: expect.any(String), roomBusy: false });
    expect(r.teacherBusy.proposal!.preview!.clashes.some((c) => c.kind === "teacher")).toBe(false);

    const rr = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { n: 1 });
      const startDate = addDays(LAST, 7);
      const [t2] = A.records.schedule.teachers.filter((t) => t.branchIds.includes(B1) && t.id !== T1.id);
      const other = await rows<{ id: string }>(
        tx,
        sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, room_id, start_date, max_students, status)
            values (${A.id}, ${B1}, ${starters.id}, ${`KT146Y-${tag()}`.slice(0, 28)}, 'Lớp Khác (Mẫu)', ${t2.id}, ${w.roomId}, ${startDate}, 10, 'open') returning id`,
      );
      await tx.execute(sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id)
        values (${A.id}, ${B1}, ${other[0].id}, 1, ${at(startDate, "18:00")}, ${at(startDate, "19:30")}, ${w.roomId}, ${t2.id})`);
      return view(tx, owner(), w.classId);
    });
    expect(rr.proposal).toMatchObject({ roomId: null, roomBusy: true, teacherId: T1.id, teacherBusy: false });
  });

  it("a student with a lost renewal is not ticked first; one already enrolled in the next course is shown as ready", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { n: 2 });
      const [lost, ready] = w.students;
      await syncRenewals(tx, w);
      const [rn] = await rows<{ id: string; version: number }>(tx, sql`select id::text, version from renewal where enrolment_id = ${lost.enrolmentId}`);
      okData(await markRenewalLost({ tx }, owner(), { renewalId: rn.id, version: rn.version, reason: "price" }));
      await tx.execute(sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased) values (${A.id}, ${B1}, ${ready.studentId}, ${w.nextCourseId}, ${addDays(LAST, 7)}, 24)`);
      const v = await view(tx, owner(), w.classId);
      return { v, w, lost, ready };
    });
    const by = (id: string) => r.v.students.find((s) => s.studentId === id)!;
    expect(by(r.lost.studentId)).toMatchObject({ defaultTicked: false, renewal: { status: "lost", dueReason: "sessions_left" } });
    expect(by(r.ready.studentId)).toMatchObject({ defaultTicked: true, nextEnrolmentId: expect.any(String), renewal: { status: expect.stringMatching(/due|renewed/) } });
  });
});

describe("who may", () => {
  it("owner and branch manager confirm; sales read but get 403 on confirm; accountant, HR and teacher get 403 everywhere", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w1 = await world(tx, { branchId: B1, n: 1 });
      const w2 = await world(tx, { branchId: B2, n: 1 });
      await as(tx, manager());
      const bm = await view(tx, manager(), w1.classId);
      await as(tx, sales());
      const sv = await view(tx, sales(), w2.classId);
      const sl = okData(await listNextLevelDue(tx, sales(), {}));
      const sp = await previewNextLevel(tx, sales(), { classId: w2.classId, startDate: addDays(LAST, 7), slots: sv.proposal!.slots, teacherId: null, roomId: null, maxStudents: 10, studentIds: [] });
      const salesConfirm = await refusal(confirm(tx, sales(), input(sv, [w2.students[0].studentId])));
      const denied: Record<string, ForbiddenError> = {};
      for (const role of ["accountant", "hr", "teacher"] as const) {
        await as(tx, ctx(role));
        const c = ctx(role);
        denied[`${role}.get`] = await refusal(getNextLevelProposal(tx, c, { classId: w1.classId }));
        denied[`${role}.list`] = await refusal(listNextLevelDue(tx, c, {}));
        denied[`${role}.preview`] = await refusal(previewNextLevel(tx, c, { classId: w1.classId }));
        denied[`${role}.confirm`] = await refusal(confirm(tx, c, {}));
        denied[`${role}.more`] = await refusal(confirmMoreNextLevelStudents({ tx }, c, {}));
      }
      return { bm, sv, sl, sp, salesConfirm, denied, w1, w2 };
    });
    expect(r.bm).toMatchObject({ state: "due", canConfirm: true });
    expect(r.sv).toMatchObject({ state: "due", canConfirm: false });
    // Of this test's two classes (seeded classes ending soon are due too, depending on the date), sales see branch 2's.
    expect(r.sl.items.map((i) => i.classId).filter((id) => [r.w1.classId, r.w2.classId].includes(id))).toEqual([r.w2.classId]);
    expect(r.sp.ok).toBe(true);
    expect(r.salesConfirm).toBeInstanceOf(ForbiddenError);
    expect(Object.keys(r.denied)).toHaveLength(15);
  });

  it("another branch's manager and another center get not found", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w2 = await world(tx, { branchId: B2, n: 1 });
      const w1 = await world(tx, { branchId: B1, n: 1 });
      const v1 = await view(tx, owner(), w1.classId);
      await as(tx, manager());
      const otherBranch = await getNextLevelProposal(tx, manager(), { classId: w2.classId });
      const confirmOther = await confirm(tx, manager(), { ...input(v1, [w1.students[0].studentId]), classId: w2.classId });
      const missing = await getNextLevelProposal(tx, manager(), { classId: crypto.randomUUID() });
      await as(tx, ctx("owner", B));
      const otherTenant = await getNextLevelProposal(tx, ctx("owner", B), { classId: w1.classId });
      return { otherBranch, confirmOther, missing, otherTenant };
    });
    expect(code(r.otherBranch)).toBe("not_found");
    expect(code(r.confirmOther)).toBe("not_found");
    expect(code(r.missing)).toBe("not_found");
    expect(code(r.otherTenant)).toBe("not_found");
  });
});

describe("confirming", () => {
  it("creates the class with sessions, offers the students on its list, opens their renewals with tasks, audits, and inserts no enrolment", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { n: 3 });
      const enrolmentsBefore = (await rows<{ n: number }>(tx, sql`select count(*)::int as n from enrolment where tenant_id = ${A.id} and student_id = any(${`{${w.students.map((x) => x.studentId).join(",")}}`}::uuid[])`))[0].n;
      const v = await view(tx, owner(), w.classId);
      await as(tx, manager());
      const ids = w.students.slice(0, 2).map((s) => s.studentId);
      const res = await confirm(tx, manager(), input(v, ids));
      const done = okData(res);
      const klass = (await rows<{ preceding_class_id: string; status: string; teacher_id: string; room_id: string; course_id: string; code: string; min_students: number }>(tx, sql`select preceding_class_id::text, status, teacher_id::text, room_id::text, course_id::text, code, min_students from class where id = ${done.classId}`))[0];
      const entries = await rows<{ student_id: string; status: string; offered_at: Date | null }>(tx, sql`select student_id::text, status, offered_at from waiting_list_entry where class_id = ${done.classId}`);
      const renewals = await rows<{ enrolment_id: string; status: string; due_reason: string; next_course_id: string; due_on: string }>(
        tx,
        sql`select enrolment_id::text, status, due_reason, next_course_id::text, due_on::text from renewal where enrolment_id in (${w.students[0].enrolmentId}, ${w.students[1].enrolmentId}, ${w.students[2].enrolmentId})`,
      );
      const tasks = await rows<{ n: number }>(tx, sql`select count(*)::int as n from follow_up_task where renewal_id in (select id from renewal where enrolment_id = ${w.students[0].enrolmentId})`);
      const confirmedAudit = await auditsOf(tx, "class.next_level_confirmed", done.classId);
      const offeredAudit = await rows<{ data: Record<string, unknown> }>(tx, sql`select data from audit_log where action = 'waiting_list.offered' and data->>'classId' = ${done.classId}`);
      const enrolmentsAfter = (await rows<{ n: number }>(tx, sql`select count(*)::int as n from enrolment where tenant_id = ${A.id} and student_id = any(${`{${w.students.map((x) => x.studentId).join(",")}}`}::uuid[])`))[0].n;
      const after = await view(tx, manager(), w.classId);
      return { w, v, done, klass, entries, renewals, tasks, confirmedAudit, offeredAudit, enrolmentsBefore, enrolmentsAfter, after, ids };
    });
    expect(r.done).toMatchObject({ scheduled: true, confirmed: 2, renewalsOpened: 2, tasksCreated: 2, clashWarnings: expect.any(Array) });
    expect(r.done.sessions).toBeGreaterThan(0);
    expect(r.klass).toMatchObject({ preceding_class_id: r.w.classId, status: "planned", teacher_id: T1.id, room_id: r.w.roomId, course_id: r.w.nextCourseId, code: `${r.w.code}-2`, min_students: 3 });
    expect(r.entries.map((e) => e.student_id).sort()).toEqual([...r.ids].sort());
    expect(r.entries.every((e) => e.status === "waiting" && e.offered_at !== null)).toBe(true);
    expect(r.renewals.map((x) => x.enrolment_id).sort()).toEqual([r.w.students[0].enrolmentId, r.w.students[1].enrolmentId].sort());
    expect(r.renewals.every((x) => x.status === "due" && x.due_reason === "next_level" && x.next_course_id === r.w.nextCourseId && x.due_on === TODAY)).toBe(true);
    expect(r.tasks[0].n).toBe(1);
    expect(r.confirmedAudit).toHaveLength(1);
    expect(r.confirmedAudit[0].data).toMatchObject({ precedingClassId: r.w.classId, courseId: r.w.nextCourseId, created: true, scheduleLater: false, confirmed: 2, renewalsOpened: 2, tasksCreated: 2 });
    expect(r.offeredAudit).toHaveLength(2);
    expect(r.offeredAudit.every((a) => a.data.via === "next_level")).toBe(true);
    expect(r.enrolmentsAfter).toBe(r.enrolmentsBefore);
    // The view now shows the confirmed class and each student's status.
    expect(r.after).toMatchObject({ state: "confirmed", proposal: null, successor: { id: r.done.classId, status: "planned", unscheduled: false, waitingCount: 2 } });
    const by = (id: string) => r.after.students.find((s) => s.studentId === id)!;
    expect(by(r.ids[0])).toMatchObject({ waiting: { status: "waiting" }, renewal: { status: "due", dueReason: "next_level" }, defaultTicked: false });
    expect(by(r.w.students[2].studentId)).toMatchObject({ waiting: null, renewal: null, defaultTicked: true });
  });

  it("confirming that fills the new class's list to its minimum keeps the minimum-reached alert: once, to the branch manager, not to the owner who confirmed (#406)", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { n: 3 });
      const v = await view(tx, owner(), w.classId);
      const done = okData(await confirm(tx, owner(), input(v, w.students.map((x) => x.studentId))));
      const count = async (c: StaffContext) => {
        await as(tx, c);
        const [row] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from notification where entity_type = 'class' and entity_id = ${done.classId} and kind = 'waiting_list.minimum_reached'`);
        return row.n;
      };
      return { manager: await count(manager()), owner: await count(owner()) };
    });
    expect(r).toEqual({ manager: 1, owner: 0 });
  });

  it("without a free teacher and room the class is created scheduled later; an existing renewal is left as it was", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { n: 2 });
      // The daily sync opened a renewal for the first student, naming no next course.
      await tx.execute(sql`update renewal_rule set sessions_left_threshold = 100, days_before_end = null, next_course_id = null where tenant_id = ${A.id} and branch_id = ${B1} and course_id = ${starters.id}`);
      await as(tx, SYSTEM);
      await tx.execute(sql`select * from app_renewal_sync(null)`);
      await as(tx, owner());
      await tx.execute(sql`update renewal_rule set next_course_id = ${w.nextCourseId} where tenant_id = ${A.id} and branch_id = ${B1} and course_id = ${starters.id}`);
      const rn = (await rows<{ id: string }>(tx, sql`select id from renewal where enrolment_id = ${w.students[0].enrolmentId}`))[0];
      const v = await view(tx, owner(), w.classId);
      const res = okData(await confirm(tx, owner(), input(v, w.students.map((s) => s.studentId), { teacherId: null, roomId: null })));
      const sessions = (await rows<{ n: number }>(tx, sql`select count(*)::int as n from class_session where class_id = ${res.classId}`))[0].n;
      const renewal = (await rows<{ status: string; due_reason: string; next_course_id: string | null }>(tx, sql`select status, due_reason, next_course_id::text from renewal where id = ${rn.id}`))[0];
      const audit = await auditsOf(tx, "class.next_level_confirmed", res.classId);
      const after = await view(tx, owner(), w.classId);
      return { res, sessions, renewal, audit, after };
    });
    expect(r.res).toMatchObject({ scheduled: false, sessions: 0, plannedEndDate: null, confirmed: 2, renewalsOpened: 0 });
    expect(r.sessions).toBe(0);
    expect(r.renewal).toEqual({ status: "due", due_reason: "sessions_left", next_course_id: null });
    expect(r.audit[0].data).toMatchObject({ scheduleLater: true });
    expect(r.after.successor).toMatchObject({ unscheduled: true, waitingCount: 2 });
  });

  it("a teacher clash needs an override; the owner confirms with a reason", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { n: 1 });
      const v = await view(tx, owner(), w.classId);
      // The class's own teacher, forced onto the proposal, clashes with a lesson of another class.
      const startDate = addDays(LAST, 7);
      const other = await rows<{ id: string }>(
        tx,
        sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, start_date, max_students, status)
            values (${A.id}, ${B1}, ${starters.id}, ${`KT146Z-${tag()}`.slice(0, 28)}, 'Lớp Khác (Mẫu)', ${T1.id}, ${startDate}, 10, 'open') returning id`,
      );
      await tx.execute(sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, teacher_id)
        values (${A.id}, ${B1}, ${other[0].id}, 1, ${at(startDate, "18:00")}, ${at(startDate, "19:30")}, ${T1.id})`);
      const forced = input(v, [w.students[0].studentId], { teacherId: T1.id, roomId: w.roomId });
      const refused = await confirm(tx, owner(), forced);
      const none = (await rows<{ n: number }>(tx, sql`select count(*)::int as n from class where preceding_class_id = ${w.classId}`))[0].n;
      const forcedPreview = await previewNextLevel(tx, owner(), { classId: w.classId, startDate: forced.startDate, slots: forced.slots, teacherId: T1.id, roomId: w.roomId, maxStudents: 10, studentIds: [w.students[0].studentId] });
      const accepted = await confirm(tx, owner(), { ...forced, clashOverride: { reasonCode: (await import("@/lib/audit")).CLASH_OVERRIDE_REASON_CODES[0] } });
      return { refused, none, forcedPreview, accepted };
    });
    expect(code(r.refused)).toBe("classes.clashes");
    expect(r.none).toBe(0);
    expect(okData(r.forcedPreview).clashes.some((c) => c.kind === "teacher")).toBe(true);
    expect(code(r.accepted)).toBe("ok");
  });

  it("refuses: not yet 409, already confirmed 409, a student not in the class 422, bad input 400; nothing is left behind", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const far = await world(tx, { last: sundayFrom(d(60)), n: 1 });
      const w = await world(tx, { n: 2 });
      const other = await world(tx, { n: 1 });
      const v = await view(tx, owner(), w.classId);
      const farInput = { ...input(v, [far.students[0].studentId]), classId: far.classId };
      const notYet = await confirm(tx, owner(), farInput);
      const stranger = await confirm(tx, owner(), input(v, [other.students[0].studentId]));
      const none = await confirm(tx, owner(), input(v, []));
      const extra = await confirm(tx, owner(), { ...input(v, [w.students[0].studentId]), status: "open" });
      const countAfterRefusals = (await rows<{ n: number }>(tx, sql`select count(*)::int as n from class where preceding_class_id in (${far.classId}, ${w.classId})`))[0].n;
      const first = await confirm(tx, owner(), input(v, [w.students[0].studentId]));
      const again = await confirm(tx, owner(), input(v, [w.students[1].studentId]));
      const entries = (await rows<{ n: number }>(tx, sql`select count(*)::int as n from waiting_list_entry where student_id = ${w.students[1].studentId}`))[0].n;
      return { notYet, stranger, none, extra, countAfterRefusals, first, again, entries };
    });
    expect({ notYet: code(r.notYet), stranger: code(r.stranger), none: code(r.none), extra: code(r.extra) }).toEqual({
      notYet: "next_level.not_due",
      stranger: "next_level.student_not_in_class",
      none: "validation.invalid",
      extra: "validation.invalid",
    });
    expect(r.countAfterRefusals).toBe(0);
    expect(code(r.first)).toBe("ok");
    expect(code(r.again)).toBe("next_level.already_confirmed");
    expect(r.entries).toBe(0);
  });

  it("a failure after the class was created (a student who left) leaves no class, entry or renewal behind", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { n: 2 });
      const v = await view(tx, owner(), w.classId);
      await tx.execute(sql`update student set status = 'left', leaving_reason = 'other' where id = ${w.students[1].studentId}`);
      const res = await confirm(tx, owner(), input(v, w.students.map((s) => s.studentId)));
      const classes = (await rows<{ n: number }>(tx, sql`select count(*)::int as n from class where preceding_class_id = ${w.classId}`))[0].n;
      const entries = (await rows<{ n: number }>(tx, sql`select count(*)::int as n from waiting_list_entry where student_id = any(${`{${w.students.map((s) => s.studentId).join(",")}}`}::uuid[])`))[0].n;
      const renewals = (await rows<{ n: number }>(tx, sql`select count(*)::int as n from renewal where enrolment_id = any(${`{${w.students.map((s) => s.enrolmentId).join(",")}}`}::uuid[])`))[0].n;
      const audits = (await rows<{ n: number }>(tx, sql`select count(*)::int as n from audit_log where action in ('class.created', 'class.next_level_confirmed') and data->>'courseId' = ${w.nextCourseId}`))[0].n;
      return { res, classes, entries, renewals, audits };
    });
    expect(code(r.res)).toBe("waiting_list.student_left");
    expect({ classes: r.classes, entries: r.entries, renewals: r.renewals, audits: r.audits }).toEqual({ classes: 0, entries: 0, renewals: 0, audits: 0 });
  });

  it("confirms more students later; a cancelled successor allows a new proposal", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { n: 3 });
      const v = await view(tx, owner(), w.classId);
      const first = okData(await confirm(tx, owner(), input(v, [w.students[0].studentId])));
      const early = await confirmMoreNextLevelStudents({ tx }, owner(), { classId: w.classId, studentIds: [w.students[0].studentId] });
      const more = okData(await confirmMoreNextLevelStudents({ tx }, owner(), { classId: w.classId, studentIds: [w.students[1].studentId, w.students[2].studentId] }));
      const list = await rows<{ n: number }>(tx, sql`select count(*)::int as n from waiting_list_entry where class_id = ${first.classId}`);
      const audits = await auditsOf(tx, "class.next_level_confirmed", first.classId);
      const notConfirmed = await confirmMoreNextLevelStudents({ tx }, owner(), { classId: crypto.randomUUID(), studentIds: [w.students[0].studentId] });
      // Cancelling the successor makes the class due again.
      await tx.execute(sql`update class set status = 'cancelled' where id = ${first.classId}`);
      const again = await view(tx, owner(), w.classId);
      const dueList = okData(await listNextLevelDue(tx, owner(), {}));
      return { first, early, more, list, audits, notConfirmed, again, dueList, w };
    });
    expect(code(r.early)).toBe("waiting_list.already_waiting");
    expect(r.more).toMatchObject({ confirmed: 2, renewalsOpened: 2 });
    expect(r.list[0].n).toBe(3);
    expect(r.audits.map((a) => a.data.created)).toEqual([true, false]);
    expect(code(r.notConfirmed)).toBe("not_found");
    expect(r.again.state).toBe("due");
    expect(r.again.students.find((s) => s.studentId === r.w.students[0].studentId)!.waiting).toBeNull();
    expect(r.dueList.items.map((i) => i.classId)).toContain(r.w.classId);
  });

  it("an enrolled student is placed through the roster add: the waiting entry becomes placed", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { n: 1 });
      const s = w.students[0];
      const [next] = await rows<{ id: string }>(
        tx,
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased) values (${A.id}, ${B1}, ${s.studentId}, ${w.nextCourseId}, ${addDays(LAST, 7)}, 24) returning id`,
      );
      const v = await view(tx, owner(), w.classId);
      const done = okData(await confirm(tx, owner(), input(v, [s.studentId])));
      const afterConfirm = await view(tx, owner(), w.classId);
      const startDate = v.proposal!.startDate;
      const placed = await addStudentsToClass({ tx }, owner(), { classId: done.classId, enrolmentIds: [next.id], joinedOn: startDate });
      const after = await view(tx, owner(), w.classId);
      const entry = (await rows<{ status: string }>(tx, sql`select status from waiting_list_entry where class_id = ${done.classId}`))[0];
      return { afterConfirm, placed, after, entry, nextId: next.id };
    });
    expect(r.afterConfirm.students[0]).toMatchObject({ nextEnrolmentId: r.nextId, placed: false, waiting: { status: "waiting" } });
    expect(code(r.placed)).toBe("ok");
    expect(r.entry.status).toBe("placed");
    expect(r.after.students[0]).toMatchObject({ placed: true, waiting: { status: "placed" } });
  });
});

describe("list and statements", () => {
  it("lists due classes with their last lesson and next course, not the confirmed or not-yet ones; at most the caller's branches", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const due = await world(tx, { n: 1 });
      const far = await world(tx, { last: sundayFrom(d(60)), n: 1 });
      const confirmed = await world(tx, { n: 1 });
      okData(await confirm(tx, owner(), input(await view(tx, owner(), confirmed.classId), [confirmed.students[0].studentId])));
      const all = okData(await listNextLevelDue(tx, owner(), {}));
      const b2 = okData(await listNextLevelDue(tx, owner(), { branchId: B2 }));
      await as(tx, manager());
      const mine = okData(await listNextLevelDue(tx, manager(), {}));
      const bad = await listNextLevelDue(tx, manager(), { branchId: "nope" });
      return { due, far, confirmed, all, b2, mine, bad };
    });
    const ids = (l: { items: { classId: string }[] }) => l.items.map((i) => i.classId);
    expect(ids(r.all)).toContain(r.due.classId);
    expect(ids(r.all)).not.toContain(r.far.classId);
    expect(ids(r.all)).not.toContain(r.confirmed.classId);
    expect(r.all.items.find((i) => i.classId === r.due.classId)).toMatchObject({ code: r.due.code, branchId: B1, lastSessionDate: LAST, nextCourseName: b1Course.name });
    expect(r.all.count).toBe(r.all.items.length);
    expect(ids(r.b2)).not.toContain(r.due.classId);
    expect(ids(r.mine)).toContain(r.due.classId);
    expect(code(r.bad)).toBe("validation.invalid");
  });

  it("answers the view and the list with a fixed number of statements, however many students", async () => {
    const count = async (n: number) =>
      rolledBack(
        owner(),
        async (tx) => {
          const w = await world(tx, { n });
          counting.reset();
          await view(tx, owner(), w.classId);
          const get = counting.count();
          counting.reset();
          await listNextLevelDue(tx, owner(), {});
          return { get, list: counting.count() };
        },
        counting.db,
      );
    const few = await count(1);
    const many = await count(8);
    expect(many.get).toBe(few.get);
    expect(many.list).toBe(few.list);
    expect(many.list).toBeLessThanOrEqual(4);
  });
});

// A class of another center never leaks through the lists.
it("the other center's lists hold none of this center's classes", async () => {
  const r = await rolledBack(owner(), async (tx) => {
    const w = await world(tx, { n: 1 });
    await as(tx, ctx("owner", B));
    return { w, list: okData(await listNextLevelDue(tx, ctx("owner", B), {})) };
  });
  expect(r.list.items.map((i) => i.classId)).not.toContain(r.w.classId);
});

