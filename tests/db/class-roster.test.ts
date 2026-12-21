// Class roster service (issue #39) as the APP role under row-level security: the add dialog's
// candidates (AC1), placing students with a joined date that app_session_roster honours (AC2),
// capacity for sales, the owner/branch-manager override with a reason and the room capacity
// as a hard limit (AC3, defaults row 24), concurrent adds that cannot pass the limit, removing
// with a left date that keeps attendance (AC4), the roster without tuition (AC5), 403/422/404
// (AC6), the teacher's names-only view of their own class (AC7) and the audit entries. Fixtures
// are written as the owner inside rolled-back transactions (the concurrency case commits its
// own fixture and deletes it afterwards).
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { addStudentsToClass, getClassRoster, listRosterCandidates, removeStudentFromClass } from "@/features/classes/roster";
import { getClassDetail } from "@/features/classes/service";
import type { StaffContext } from "@/lib/auth/session";
import { todayIn } from "@/lib/format/date";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { keepClassSessionsAhead } from "./session-time";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const sc = A.records.schedule;
const [starters, b1Course] = A.records.courses;
const [T1] = sc.teachers;
const C1 = sc.classes.find((c) => c.code === "TN1-A")!; // branch 1, teacher 1 (the teacher login), starters
const C2 = sc.classes.find((c) => c.code === "GT-B1")!; // branch 1, teacher 2 (teacher 1 substitutes one session)
const C3 = sc.classes.find((c) => c.code === "LT-T")!; // branch 2, teacher 3
const TODAY = todayIn("Asia/Ho_Chi_Minh");
const plusDays = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
// A planned end that follows today, whatever the date of the run (the seed's own planned ends are fixed in 2027).
const PLANNED_END = plusDays(TODAY, 60);
const DAY_AFTER_END = plusDays(PLANNED_END, 1);
/** As the owner: the seeded class takes students from any day (its planned end is a fixed date in the seed). */
const openEnded = (tx: Tx, classId: string) => tx.execute(sql`update class set planned_end_date = null where id = ${classId}`);

function ctx(role: StaffRole, t = A, over: Partial<StaffContext> = {}): StaffContext {
  const u = t.users.find((x) => x.role === role)!;
  return {
    actorType: "user",
    tenantId: t.id,
    userId: u.id,
    role,
    branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds,
    ...over,
  };
}
const owner = () => ctx("owner");
const manager = () => ctx("branch_manager"); // branch 1
const manager2 = () => ctx("branch_manager", A, { branchIds: [B2] });
const sales = () => ctx("sales"); // branch 2

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
/** Runs `fn` in a transaction that starts as `first` and is rolled back. */
async function rolledBack<T>(first: StaffContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    first,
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

type Enr = { id: string; studentId: string };
let seq = 0;
/** As the owner: `n` fake students with an active enrolment (branch, course). */
async function enrolled(tx: Tx, n: number, opts: { branchId?: string; courseId?: string; name?: string } = {}): Promise<Enr[]> {
  const out: Enr[] = [];
  for (let i = 0; i < n; i++) {
    seq += 1;
    const code = `KT39-${Date.now().toString(36)}-${seq}`;
    const [s] = await rows<{ id: string }>(
      tx,
      sql`insert into student (tenant_id, branch_id, student_code, full_name)
          values (${A.id}, ${opts.branchId ?? B1}, ${code}, ${`${opts.name ?? "Học Viên Xếp Lớp"} ${seq} (Mẫu)`}) returning id`,
    );
    const [e] = await rows<{ id: string }>(
      tx,
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased)
          values (${A.id}, ${opts.branchId ?? B1}, ${s.id}, ${opts.courseId ?? starters.id}, '2026-11-01', 24) returning id`,
    );
    out.push({ id: e.id, studentId: s.id });
  }
  return out;
}
/** As the owner: a class of the starters course (branch 1 by default) with its own room (no sessions). */
async function newClass(tx: Tx, opts: { max: number; room: number; start?: string; code?: string; branchId?: string }): Promise<string> {
  seq += 1;
  const b = opts.branchId ?? B1;
  const [r] = await rows<{ id: string }>(
    tx,
    sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${b}, ${`Phòng KT39 ${seq}`}, ${opts.room}) returning id`,
  );
  const [c] = await rows<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, room_id, start_date, max_students)
        values (${A.id}, ${b}, ${starters.id}, ${opts.code ?? `KT39-${seq}`}, 'Lớp Kiểm Thử Xếp Lớp (Mẫu)', ${T1.id}, ${r.id},
                ${opts.start ?? "2026-11-02"}, ${opts.max}) returning id`,
  );
  return c.id;
}
const place = (tx: Tx, classId: string, e: Enr, joined = "2026-11-02") =>
  tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
    values (${A.id}, (select branch_id from class where id = ${classId}), ${classId}, ${e.id}, ${e.studentId}, ${joined})`);
type AuditRow = { action: string; entity_type: string; entity_id: string; branch_id: string; data: Record<string, unknown> };
const auditsOf = (tx: Tx, action: string, classId: string) =>
  rows<AuditRow>(tx, sql`select action, entity_type, entity_id::text, branch_id::text, data from audit_log
    where action = ${action} and data->>'classId' = ${classId} order by id`);
const sessionRoster = (tx: Tx, sessionId: string) =>
  rows<{ student_id: string }>(tx, sql`select student_id::text from app_session_roster(${sessionId}::uuid)`);

describe("candidates (AC1)", () => {
  it("students of the class's branch with an active enrolment in its course, not in another active class; search by name or code", async () => {
    const out = await rolledBack(owner(), async (tx) => {
      const classId = await newClass(tx, { max: 10, room: 12 });
      const [free, inOther, leftOther, cancelled] = await enrolled(tx, 4, { name: "Nguyễn Thị Ánh" });
      const [otherCourse] = await enrolled(tx, 1, { courseId: b1Course.id });
      const [otherBranch] = await enrolled(tx, 1, { branchId: B2 });
      await place(tx, C1.id, inOther); // open row in another class
      await place(tx, C1.id, leftOther, "2026-11-02");
      await tx.execute(sql`update class_enrolment set left_on = '2026-11-20' where enrolment_id = ${leftOther.id}`);
      await tx.execute(sql`update enrolment set status = 'cancelled' where id = ${cancelled.id}`);
      await as(tx, manager());
      const all = await listRosterCandidates(tx, manager(), { classId });
      const folded = await listRosterCandidates(tx, manager(), { classId, q: "nguyen thi anh" });
      const [code] = await rows<{ student_code: string }>(tx, sql`select student_code from student where id = ${free.studentId}`);
      const byCode = await listRosterCandidates(tx, manager(), { classId, q: code.student_code.toLowerCase() });
      await as(tx, owner());
      const ownerAll = await listRosterCandidates(tx, owner(), { classId });
      return { all, folded, byCode, ownerAll, free, inOther, leftOther, cancelled, otherCourse, otherBranch };
    });
    if (!out.all.ok || !out.folded.ok || !out.byCode.ok || !out.ownerAll.ok) throw new Error("expected candidates");
    const ids = out.all.data.candidates.map((c) => c.enrolmentId);
    expect(ids).toContain(out.free.id);
    expect(ids).toContain(out.leftOther.id); // left another class before today: free again
    for (const e of [out.inOther, out.cancelled, out.otherCourse, out.otherBranch]) expect(ids).not.toContain(e.id);
    // The owner holds both branches: still only the class's branch.
    expect(out.ownerAll.data.candidates.map((c) => c.enrolmentId)).not.toContain(out.otherBranch.id);
    expect(out.folded.data.candidates.map((c) => c.enrolmentId).sort()).toEqual([out.free.id, out.leftOther.id].sort());
    expect(out.byCode.data.candidates.map((c) => c.enrolmentId)).toEqual([out.free.id]);
    // Names and codes only.
    expect(Object.keys(out.all.data.candidates[0]).sort()).toEqual(["enrolmentId", "fullName", "studentCode"]);
  });
});

describe("add (AC2)", () => {
  it("a branch manager places students from the joined date: on every session from that day, not before; audited", async () => {
    // C1 (TN1-A) has sessions every Monday and Wednesday from 2 November.
    const sessions = sc.sessions.filter((s) => s.classId === C1.id).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
    const before = sessions.find((s) => s.startsAt >= "2027-01-01")!;
    const idx = sessions.indexOf(before);
    const joinDay = sessions[idx + 1].startsAt.slice(0, 10); // a later session's local day (18:00 +07 is the same UTC day)
    const out = await rolledBack(owner(), async (tx) => {
      const es = await enrolled(tx, 2);
      await as(tx, manager());
      const added = await addStudentsToClass({ tx }, manager(), { classId: C1.id, enrolmentIds: es.map((e) => e.id), joinedOn: joinDay });
      const placed = await rows<{ enrolment_id: string; joined_on: string; left_on: string | null; tag: string }>(
        tx,
        sql`select enrolment_id::text, joined_on::text, left_on::text, tag from class_enrolment where class_id = ${C1.id} and enrolment_id in (${sql.join(es.map((e) => sql`${e.id}::uuid`), sql`, `)})`,
      );
      const onBefore = await sessionRoster(tx, before.id);
      const onJoin = await sessionRoster(tx, sessions[idx + 1].id);
      const onLast = await sessionRoster(tx, sessions[sessions.length - 1].id);
      const audit = await auditsOf(tx, "class.student_added", C1.id);
      return { es, added, placed, onBefore, onJoin, onLast, audit };
    });
    expect(out.added).toEqual({ ok: true, data: { added: 2, overMaximum: false } });
    expect(out.placed).toHaveLength(2);
    for (const p of out.placed) expect(p).toMatchObject({ joined_on: joinDay, left_on: null, tag: "regular" });
    const students = out.es.map((e) => e.studentId);
    for (const s of students) {
      expect(out.onBefore.map((r) => r.student_id)).not.toContain(s);
      expect(out.onJoin.map((r) => r.student_id)).toContain(s);
      expect(out.onLast.map((r) => r.student_id)).toContain(s);
    }
    expect(out.audit).toHaveLength(2);
    expect(out.audit[0]).toMatchObject({ entity_type: "class_enrolment", branch_id: B1 });
    expect(out.audit[0].data).toMatchObject({ classId: C1.id, joinedOn: joinDay, overMaximum: false });
    expect(out.audit[0].data).not.toHaveProperty("reasonCode");
  });

  it("refuses a joined date before the class start, a closed class, and an enrolment already in a class", async () => {
    const out = await rolledBack(owner(), async (tx) => {
      const classId = await newClass(tx, { max: 10, room: 12, start: "2027-01-04" });
      const [e, busy] = await enrolled(tx, 2);
      await place(tx, C1.id, busy);
      await as(tx, manager());
      const early = await addStudentsToClass({ tx }, manager(), { classId, enrolmentIds: [e.id], joinedOn: "2027-01-03" });
      const taken = await addStudentsToClass({ tx }, manager(), { classId, enrolmentIds: [busy.id], joinedOn: "2027-01-04" });
      await as(tx, owner());
      await tx.execute(sql`update class set status = 'cancelled' where id = ${classId}`);
      const closed = await addStudentsToClass({ tx }, owner(), { classId, enrolmentIds: [e.id], joinedOn: "2027-01-04" });
      return { early, taken, closed };
    });
    expect(out.early).toMatchObject({ ok: false, error: { code: "classes.joined_before_start", fields: { joinedOn: "classes.joined_before_start" } } });
    expect(out.taken).toMatchObject({ ok: false, error: { code: "classes.student_in_class" } });
    expect(out.closed).toMatchObject({ ok: false, error: { code: "classes.class_closed" } });
  });

  it("joined date bounds (defaults row 89): sales from today, a manager back to the class start, never after the planned end", async () => {
    const out = await rolledBack(owner(), async (tx) => {
      const classId = await newClass(tx, { max: 10, room: 12, start: "2026-11-02", branchId: B2 });
      await tx.execute(sql`update class set planned_end_date = ${PLANNED_END}::date where id = ${classId}`);
      const es = await enrolled(tx, 3, { branchId: B2 });
      await as(tx, sales());
      const salesPast = await addStudentsToClass({ tx }, sales(), { classId, enrolmentIds: [es[0].id], joinedOn: "2026-11-02" });
      const salesLate = await addStudentsToClass({ tx }, sales(), { classId, enrolmentIds: [es[0].id], joinedOn: DAY_AFTER_END });
      const salesToday = await addStudentsToClass({ tx }, sales(), { classId, enrolmentIds: [es[0].id], joinedOn: TODAY });
      await as(tx, manager2());
      const managerBack = await addStudentsToClass({ tx }, manager2(), { classId, enrolmentIds: [es[1].id], joinedOn: "2026-11-02" });
      await tx.execute(sql`update class set planned_end_date = null where id = ${classId}`);
      const farAhead = await addStudentsToClass({ tx }, manager2(), { classId, enrolmentIds: [es[2].id], joinedOn: "2099-01-01" });
      return { salesPast, salesLate, salesToday, managerBack, farAhead };
    });
    expect(out.salesPast).toMatchObject({ ok: false, error: { code: "classes.joined_in_past", fields: { joinedOn: "classes.joined_in_past" }, meta: { date: TODAY } } });
    expect(out.salesLate).toMatchObject({ ok: false, error: { code: "classes.joined_too_late", meta: { date: PLANNED_END } } });
    expect(out.salesToday).toMatchObject({ ok: true });
    expect(out.managerBack).toMatchObject({ ok: true });
    expect(out.farAhead).toMatchObject({ ok: false, error: { code: "classes.joined_too_late" } });
  });
});

describe("capacity (AC3, defaults row 24)", () => {
  it("sales is blocked at the class maximum; a manager passes it only with a reason; nobody passes the room capacity", async () => {
    const out = await rolledBack(owner(), async (tx) => {
      const classId = await newClass(tx, { max: 2, room: 3, branchId: B2 });
      const es = await enrolled(tx, 5, { branchId: B2 });
      await place(tx, classId, es[0]);
      await place(tx, classId, es[1]);
      // A student who left before the new joined date does not count.
      await place(tx, classId, es[4]);
      await tx.execute(sql`update class_enrolment set left_on = '2026-11-10' where enrolment_id = ${es[4].id}`);
      const add = (c: StaffContext, e: Enr, reasonCode?: string) =>
        as(tx, c).then(() => addStudentsToClass({ tx }, c, { classId, enrolmentIds: [e.id], joinedOn: TODAY, reasonCode }));
      const salesBlocked = await add(sales(), es[2]);
      const salesWithReason = await add(sales(), es[2], "manager_decision");
      const managerNoReason = await add(manager2(), es[2]);
      const managerOk = await add(manager2(), es[2], "family_request");
      const roomFullManager = await add(manager2(), es[3], "manager_decision");
      const roomFullOwner = await add(owner(), es[3], "other");
      const audit = await auditsOf(tx, "class.student_added", classId);
      return { salesBlocked, salesWithReason, managerNoReason, managerOk, roomFullManager, roomFullOwner, audit };
    });
    expect(out.salesBlocked).toMatchObject({ ok: false, error: { code: "classes.class_full", meta: { count: 2, max: 2, limit: 2 } } });
    expect(out.salesWithReason).toMatchObject({ ok: false, error: { code: "classes.class_full" } });
    expect(out.managerNoReason).toMatchObject({ ok: false, error: { code: "classes.override_reason_required" } });
    expect(out.managerOk).toEqual({ ok: true, data: { added: 1, overMaximum: true } });
    expect(out.roomFullManager).toMatchObject({ ok: false, error: { code: "classes.room_full", meta: { count: 3, room: 3 } } });
    expect(out.roomFullOwner).toMatchObject({ ok: false, error: { code: "classes.room_full" } });
    expect(out.audit).toHaveLength(1);
    expect(out.audit[0].data).toMatchObject({ overMaximum: true, reasonCode: "family_request" });
  });

  it("a batch counts as a whole: all or none", async () => {
    const out = await rolledBack(owner(), async (tx) => {
      const classId = await newClass(tx, { max: 2, room: 12, branchId: B2 });
      const es = await enrolled(tx, 3, { branchId: B2 });
      await as(tx, sales());
      const r = await addStudentsToClass({ tx }, sales(), { classId, enrolmentIds: es.map((e) => e.id), joinedOn: TODAY });
      const [n] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from class_enrolment where class_id = ${classId}`);
      return { r, n: n.n };
    });
    expect(out.r).toMatchObject({ ok: false, error: { code: "classes.class_full" } });
    expect(out.n).toBe(0);
  });

  it("concurrent adds to the last place: one wins, the other is refused (class row locked)", async () => {
    const pool = createDb(process.env.DATABASE_URL!, { max: 3 });
    const code = `KT39-RACE-${Date.now().toString(36)}`.slice(0, 30);
    let fixture: { classId: string; es: Enr[]; roomId: string } | null = null;
    try {
      fixture = await withTenant(
        owner(),
        async (tx) => {
          const classId = await newClass(tx, { max: 1, room: 12, code, branchId: B2 });
          const [r] = await rows<{ room_id: string }>(tx, sql`select room_id::text from class where id = ${classId}`);
          return { classId, es: await enrolled(tx, 2, { branchId: B2 }), roomId: r.room_id };
        },
        pool.db,
      );
      const { classId, es } = fixture;
      const first = withTenant(
        sales(),
        async (tx) => {
          const r = await addStudentsToClass({ tx }, sales(), { classId, enrolmentIds: [es[0].id], joinedOn: TODAY });
          await tx.execute(sql`select pg_sleep(0.4)`); // hold the class lock
          return r;
        },
        pool.db,
      );
      await new Promise((r) => setTimeout(r, 100));
      const second = withTenant(sales(), (tx) => addStudentsToClass({ tx }, sales(), { classId, enrolmentIds: [es[1].id], joinedOn: TODAY }), pool.db);
      const results = await Promise.all([first, second]);
      // Exactly one wins and one is refused, whichever took the lock first.
      const wins = results.filter((r) => r.ok);
      const refused = results.filter((r) => !r.ok);
      expect(wins).toEqual([{ ok: true, data: { added: 1, overMaximum: false } }]);
      expect(refused).toHaveLength(1);
      expect(refused[0]).toMatchObject({ ok: false, error: { code: "classes.class_full" } });
      const [n] = await withTenant(owner(), (tx) => rows<{ n: number }>(tx, sql`select count(*)::int as n from class_enrolment where class_id = ${classId}`), pool.db);
      expect(n.n).toBe(1);
    } finally {
      if (fixture) {
        const f = fixture;
        await withTenant(
          owner(),
          async (tx) => {
            await tx.execute(sql`delete from class_enrolment where class_id = ${f.classId}`);
            await tx.execute(sql`delete from class where id = ${f.classId}`);
            await tx.execute(sql`delete from room where id = ${f.roomId}`);
            for (const e of f.es) {
              await tx.execute(sql`delete from enrolment where id = ${e.id}`);
              await tx.execute(sql`delete from student where id = ${e.studentId}`);
            }
          },
          pool.db,
        );
        // Committed class.* audit entries would block the migration rollback tests: removed as
        // the database owner (FORCE RLS lifted for this delete only, as session-generation does).
        const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
        try {
          await s.begin(async (tx) => {
            await tx`alter table audit_log no force row level security`;
            await tx`delete from audit_log where tenant_id = ${A.id} and action like 'class.%' and data->>'classId' = ${f.classId}`;
            await tx`alter table audit_log force row level security`;
          });
        } finally {
          await s.end();
        }
      }
      await pool.close();
    }
  });
});

describe("remove (AC4)", () => {
  // The seeded student of C1 joined on its start date and has attendance on taught sessions.
  const member = sc.classEnrolments.find((ce) => ce.classId === C1.id && ce.leftOn === null)!;
  const sessions = sc.sessions.filter((s) => s.classId === C1.id).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const lastTaught = [...sessions].reverse().find((s) => s.status === "taught")!;

  it("sets the left date: past attendance kept, gone from sessions after that day; audited", async () => {
    const out = await rolledBack(manager(), async (tx) => {
      const [att] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from attendance where class_enrolment_id = ${member.id}`);
      const r = await removeStudentFromClass({ tx }, manager(), { classId: C1.id, classEnrolmentId: member.id, leftOn: TODAY });
      const [after] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from attendance where class_enrolment_id = ${member.id}`);
      const [row] = await rows<{ left_on: string }>(tx, sql`select left_on::text from class_enrolment where id = ${member.id}`);
      const onTaught = await sessionRoster(tx, lastTaught.id);
      // A session after today: the seeded ones run out, so the class's scheduled sessions are moved ahead (rolled back).
      await keepClassSessionsAhead(tx, C1.id, 2);
      const [future] = await rows<{ id: string }>(tx, sql`select id::text from class_session where class_id = ${C1.id} and status = 'scheduled' and starts_at > now() + interval '1 day' order by starts_at limit 1`);
      const onFuture = await sessionRoster(tx, future.id);
      const audit = await auditsOf(tx, "class.student_removed", C1.id);
      return { before: att.n, r, after: after.n, row, onTaught, onFuture, audit };
    });
    expect(out.r).toEqual({ ok: true, data: { leftOn: TODAY } });
    expect(out.before).toBeGreaterThan(0);
    expect(out.after).toBe(out.before);
    expect(out.row.left_on).toBe(TODAY);
    expect(out.onTaught.map((r) => r.student_id)).toContain(member.studentId);
    expect(out.onFuture.map((r) => r.student_id)).not.toContain(member.studentId);
    expect(out.audit).toHaveLength(1);
    expect(out.audit[0]).toMatchObject({ entity_type: "class_enrolment", entity_id: member.id, branch_id: B1 });
    expect(out.audit[0].data).toEqual({ classId: C1.id, enrolmentId: member.enrolmentId, studentId: member.studentId, leftOn: TODAY });
  });

  it("refuses a left date before the joined date or before the last attended session, and a student who already left", async () => {
    const leftRow = sc.classEnrolments.find((ce) => ce.leftOn !== null)!; // branch 2 (LT-T), left 16/11
    const out = await rolledBack(owner(), async (tx) => {
      const beforeJoin = await removeStudentFromClass({ tx }, owner(), { classId: C1.id, classEnrolmentId: member.id, leftOn: "2026-11-01" });
      const beforeAttendance = await removeStudentFromClass({ tx }, owner(), { classId: C1.id, classEnrolmentId: member.id, leftOn: "2026-11-03" });
      const already = await removeStudentFromClass({ tx }, owner(), { classId: leftRow.classId, classEnrolmentId: leftRow.id, leftOn: TODAY });
      const wrongClass = await removeStudentFromClass({ tx }, owner(), { classId: C2.id, classEnrolmentId: member.id, leftOn: TODAY });
      return { beforeJoin, beforeAttendance, already, wrongClass };
    });
    expect(out.beforeJoin).toMatchObject({ ok: false, error: { code: "classes.left_before_joined", fields: { leftOn: "classes.left_before_joined" }, meta: { date: C1.startDate } } });
    expect(out.beforeAttendance).toMatchObject({ ok: false, error: { code: "classes.left_before_attendance" } });
    expect(out.already).toMatchObject({ ok: false, error: { code: "classes.student_already_left" } });
    expect(out.wrongClass).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("a left date already set cannot be pushed later: no way past the room capacity (review blocker)", async () => {
    const tomorrow = new Date(`${TODAY}T00:00:00Z`);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    const TOMORROW = tomorrow.toISOString().slice(0, 10);
    const out = await rolledBack(owner(), async (tx) => {
      const classId = await newClass(tx, { max: 1, room: 1, branchId: B2 });
      const [x, y] = await enrolled(tx, 2, { branchId: B2 });
      await place(tx, classId, x);
      const [xRow] = await rows<{ id: string }>(tx, sql`select id::text from class_enrolment where enrolment_id = ${x.id}`);
      await as(tx, manager2());
      const leaveToday = await removeStudentFromClass({ tx }, manager2(), { classId, classEnrolmentId: xRow.id, leftOn: TODAY });
      const addY = await addStudentsToClass({ tx }, manager2(), { classId, enrolmentIds: [y.id], joinedOn: TOMORROW });
      const extend = await removeStudentFromClass({ tx }, manager2(), { classId, classEnrolmentId: xRow.id, leftOn: "2099-01-01" });
      const extendOwner = await as(tx, owner()).then(() =>
        removeStudentFromClass({ tx }, owner(), { classId, classEnrolmentId: xRow.id, leftOn: TOMORROW }),
      );
      const same = await removeStudentFromClass({ tx }, owner(), { classId, classEnrolmentId: xRow.id, leftOn: TODAY });
      const [row] = await rows<{ left_on: string }>(tx, sql`select left_on::text from class_enrolment where id = ${xRow.id}`);
      const [onTomorrow] = await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from class_enrolment where class_id = ${classId} and joined_on <= ${TOMORROW}::date and (left_on is null or left_on >= ${TOMORROW}::date)`,
      );
      return { leaveToday, addY, extend, extendOwner, same, leftOn: row.left_on, onTomorrow: onTomorrow.n };
    });
    expect(out.leaveToday).toEqual({ ok: true, data: { leftOn: TODAY } });
    expect(out.addY).toEqual({ ok: true, data: { added: 1, overMaximum: false } });
    expect(out.extend).toMatchObject({ ok: false, error: { code: "classes.left_after_current", fields: { leftOn: "classes.left_after_current" }, meta: { date: TODAY } } });
    expect(out.extendOwner).toMatchObject({ ok: false, error: { code: "classes.left_after_current" } });
    expect(out.same).toEqual({ ok: true, data: { leftOn: TODAY } });
    expect(out.leftOn).toBe(TODAY);
    expect(out.onTomorrow).toBe(1); // the room's one place
  });
});

describe("permissions (AC6)", () => {
  const member = sc.classEnrolments.find((ce) => ce.classId === C1.id && ce.leftOn === null)!;
  it.each(["accountant", "hr", "teacher"] as const)("%s: 403 on candidates, add and remove", async (role) => {
    const c = ctx(role);
    const out = await rolledBack(owner(), async (tx) => {
      const [e] = await enrolled(tx, 1);
      await as(tx, c);
      return Promise.all([
        refusal(listRosterCandidates(tx, c, { classId: C1.id })),
        refusal(addStudentsToClass({ tx }, c, { classId: C1.id, enrolmentIds: [e.id], joinedOn: TODAY })),
        refusal(removeStudentFromClass({ tx }, c, { classId: C1.id, classEnrolmentId: member.id, leftOn: TODAY })),
      ]);
    });
    for (const e of out) expect(e).toMatchObject({ code: "auth.forbidden", permission: "classes.write" });
  });

  it("a student of another branch: 422 when the user sees it, 404 when they do not", async () => {
    const out = await rolledBack(owner(), async (tx) => {
      const [other] = await enrolled(tx, 1, { branchId: B2 });
      await openEnded(tx, C1.id);
      const ownerTry = await addStudentsToClass({ tx }, owner(), { classId: C1.id, enrolmentIds: [other.id], joinedOn: TODAY });
      await as(tx, manager());
      const managerTry = await addStudentsToClass({ tx }, manager(), { classId: C1.id, enrolmentIds: [other.id], joinedOn: TODAY });
      return { ownerTry, managerTry };
    });
    expect(out.ownerTry).toMatchObject({ ok: false, error: { code: "classes.student_other_branch" } });
    expect(out.managerTry).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("an enrolment of another course or not active: 422", async () => {
    const out = await rolledBack(owner(), async (tx) => {
      const [otherCourse, finished] = [...(await enrolled(tx, 1, { courseId: b1Course.id })), ...(await enrolled(tx, 1))];
      await tx.execute(sql`update enrolment set status = 'finished' where id = ${finished.id}`);
      await openEnded(tx, C1.id);
      return Promise.all([
        addStudentsToClass({ tx }, owner(), { classId: C1.id, enrolmentIds: [otherCourse.id], joinedOn: TODAY }),
        addStudentsToClass({ tx }, owner(), { classId: C1.id, enrolmentIds: [finished.id], joinedOn: TODAY }),
      ]);
    });
    for (const r of out) expect(r).toMatchObject({ ok: false, error: { code: "classes.student_not_eligible" } });
  });

  it("another center's class or enrolment, or a class of a branch the user lacks: 404", async () => {
    const bEnrolment = B.records.enrolments[0];
    const out = await rolledBack(ctx("owner", B), async (tx) => {
      // The seeded classes' planned ends are fixed dates: open them so no join date is "too late" before the 404 is decided.
      await as(tx, owner());
      await openEnded(tx, C1.id);
      await openEnded(tx, C3.id);
      await as(tx, ctx("owner", B));
      const otherCenterClass = await addStudentsToClass({ tx }, ctx("owner", B), { classId: C1.id, enrolmentIds: [bEnrolment.id], joinedOn: TODAY });
      const otherCenterCandidates = await listRosterCandidates(tx, ctx("owner", B), { classId: C1.id });
      const otherCenterRemove = await removeStudentFromClass({ tx }, ctx("owner", B), { classId: C1.id, classEnrolmentId: sc.classEnrolments[0].id, leftOn: TODAY });
      await as(tx, owner());
      const otherCenterEnrolment = await addStudentsToClass({ tx }, owner(), { classId: C1.id, enrolmentIds: [bEnrolment.id], joinedOn: TODAY });
      await as(tx, manager());
      const otherBranchClass = await addStudentsToClass({ tx }, manager(), { classId: C3.id, enrolmentIds: [bEnrolment.id], joinedOn: TODAY });
      return { otherCenterClass, otherCenterCandidates, otherCenterRemove, otherCenterEnrolment, otherBranchClass };
    });
    for (const r of Object.values(out)) expect(r).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});

describe("roster view (AC5, AC7)", () => {
  const seeded = sc.classEnrolments.filter((ce) => ce.classId === C1.id && (ce.leftOn === null || ce.leftOn >= TODAY));

  it("office roles: names, codes and dates, no tuition; planners may edit, the accountant reads", async () => {
    const out = await rolledBack(manager(), async (tx) => {
      const m = await getClassRoster(tx, manager(), C1);
      await as(tx, ctx("accountant"));
      const acc = await getClassRoster(tx, ctx("accountant"), C1);
      await as(tx, ctx("hr"));
      const hr = await getClassRoster(tx, ctx("hr"), C1);
      return { m, acc, hr };
    });
    expect(out.m!.current.map((r) => r.studentId).sort()).toEqual(seeded.map((r) => r.studentId).sort());
    expect(out.m!.current[0].joinedOn).toBe(C1.startDate);
    expect(Object.keys(out.m!.current[0]).sort()).toEqual(["fullName", "id", "joinedOn", "leftOn", "movedFrom", "movedTo", "studentCode", "studentId", "tag"]);
    expect(out.m).toMatchObject({ canEdit: true, namesOnly: false, canOverride: true });
    expect(out.acc).toMatchObject({ canEdit: false, namesOnly: false });
    expect(out.acc!.current).toHaveLength(seeded.length);
    expect(out.hr).toBeNull();
  });

  it("a left student moves to the past list", async () => {
    const left = sc.classEnrolments.find((ce) => ce.leftOn !== null)!;
    const cls = sc.classes.find((c) => c.id === left.classId)!;
    const out = await rolledBack(owner(), (tx) => getClassRoster(tx, owner(), cls));
    expect(out!.past.map((r) => r.id)).toContain(left.id);
    expect(out!.current.map((r) => r.id)).not.toContain(left.id);
  });

  it("the teacher of the class: names and codes only; another teacher's class is not found (404)", async () => {
    const teacher = ctx("teacher");
    const out = await rolledBack(teacher, async (tx) => {
      const own = await getClassRoster(tx, teacher, C1);
      const otherDetail = await getClassDetail(tx, teacher, C2.id);
      const branch2Other = await rows(tx, sql`select * from app_class_roster(${C3.id}::uuid, null)`);
      const direct = await rows(tx, sql`select * from class_enrolment where class_id = ${C1.id}`);
      return { own, otherDetail, branch2Other, direct };
    });
    expect(out.own).toMatchObject({ canEdit: false, namesOnly: true, past: [] });
    expect(out.own!.current.map((r) => r.studentId).sort()).toEqual(seeded.map((r) => r.studentId).sort());
    for (const r of out.own!.current) expect(r).toMatchObject({ joinedOn: null, leftOn: null });
    expect(out.otherDetail).toBeNull();
    expect(out.branch2Other).toEqual([]);
    expect(out.direct).toEqual([]);
  });
});
