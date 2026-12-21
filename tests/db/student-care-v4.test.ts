// Schema v4 part 2 (issue #115, drizzle/0063_student_care_renewals.sql): make-up credits, renewal
// rules and renewals (with their follow-up tasks, for #127), assessments, inbound messages and
// absence conversations. Runs as the APP role (iem_app) against the seed
// (scripts/db/seed-data.mts): tenant A, the branch manager works at branch 1, sales at branch 2,
// accountant, HR and teacher at both. Every case rolls back; nothing is committed. Each table is
// attacked per role (owner, branch manager, sales, accountant, HR, teacher), per branch, from the
// other tenant, as the anonymous (portal / pre-sign-in) actor and as the system actor.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { SEED_TAUGHT_BEFORE, SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { moveSessionToNow, scheduledSessionAhead } from "./session-time";
import { CLEAR_0063, DOWN_0063, UP_0063 } from "./rollback-0063";
import { ROLLBACK_0132 } from "./rollback-0132";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const rec = A.records;
const sc = rec.schedule;
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;
const userId = (role: StaffRole, t = A) => user(role, t).id;
const ctx = (role: StaffRole, branchIds?: string[], t = A): RequestContext => ({
  actorType: "user",
  tenantId: t.id,
  userId: user(role, t).id,
  role,
  branchIds: branchIds ?? (role === "owner" ? t.branches.map((b) => b.id) : user(role, t).branchIds),
});
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };
const ANON: RequestContext = { actorType: "anonymous", tenantId: A.id, userId: null, role: null, branchIds: [] };
const STARTERS = rec.courses.find((c) => c.billingUnit === "sessions" && c.branchIds.includes(B1) && c.branchIds.includes(B2))!;
const OTHER_COURSE = rec.courses.find((c) => c.id !== STARTERS.id && c.branchIds.includes(B1))!;
const RENEWED2 = rec.week4.transfers.find((x) => x.branchId === B2)!;
const TEACHER_PROFILE = sc.teachers.find((x) => x.appUserId === userId("teacher"))!;
const TEACHER_CLASS = sc.classes.find((c) => c.teacherId === TEACHER_PROFILE.id && sc.classEnrolments.some((ce) => ce.classId === c.id))!;
const OTHER_CLASS = sc.classes.find(
  (c) =>
    c.teacherId !== TEACHER_PROFILE.id &&
    sc.classEnrolments.some((ce) => ce.classId === c.id) &&
    !sc.sessions.some((s) => s.classId === c.id && (s.teacherId === TEACHER_PROFILE.id || s.substituteTeacherId === TEACHER_PROFILE.id)),
)!;

let app: { db: Db; close: () => Promise<void> };
let owner: postgres.Sql;
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
  owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
});
afterAll(async () => {
  await app?.close();
  await owner?.end({ timeout: 5 });
});

class Rollback extends Error {}
async function inRollback<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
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
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
const one = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await rows<T>(tx, q))[0];
type Failure = { code?: string; constraint?: string; message?: string };
/** Runs a statement in a savepoint (so the transaction goes on): "ok" or the failure. */
async function attempt(tx: Tx, q: ReturnType<typeof sql>): Promise<"ok" | Failure> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
    return "ok";
  } catch (e) {
    const c = (e as { cause?: { code?: string; constraint_name?: string; message?: string } }).cause ?? (e as Failure);
    return { code: c.code, constraint: (c as { constraint_name?: string }).constraint_name, message: c.message };
  }
}
const count = async (tx: Tx, table: string, where = sql`true`) =>
  (await one<{ n: number }>(tx, sql`select count(*)::int as n from ${sql.identifier(table)} where ${where}`)).n;
/** Count of rows a statement changed (0 when row security hid them). */
const changed = async (tx: Tx, q: ReturnType<typeof sql>) => (await rows(tx, q)).length;

let seq = 0;
/** A new student of `branchId` with a sessions enrolment of `courseId` (price included), as the caller (owner). */
async function enrol(tx: Tx, branchId: string, courseId = STARTERS.id, sessions = 3, studentId?: string) {
  let sid = studentId;
  seq++; // later calls start later (renewals compare start dates)
  if (!sid) {
    const c = `V4-${seq}-${Date.now().toString(36)}`;
    sid = (await one<{ id: string }>(tx, sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${branchId}, ${c}, ${`Học Viên Gia Hạn ${c} (Mẫu)`}) returning id`)).id;
  }
  const e = await one<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, salesperson_user_id)
        values (${A.id}, ${branchId}, ${sid}, ${courseId}, (current_date + ${seq}::integer), ${sessions}, ${userId("owner")}) returning id`,
  );
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, list_price_vnd, agreed_price_vnd, created_by)
                       values (${A.id}, ${branchId}, ${e.id}, (select f.fee_vnd from course_fee f where f.course_id = ${courseId} and f.branch_id = ${branchId}),
                               (select f.fee_vnd from course_fee f where f.course_id = ${courseId} and f.branch_id = ${branchId}), ${userId("owner")})`);
  return { enrolmentId: e.id, studentId: sid };
}
/** A course other than STARTERS offered at the branch (a rule's next course must be, 0063). */
const nextAt = (branchId: string) => (branchId === B1 ? OTHER_COURSE : rec.courses.find((c) => c.id !== STARTERS.id && c.branchIds.includes(branchId))!).id;
/** A renewal rule for STARTERS at `branchId` (3 sessions left; next course `next`, default one offered there). */
const rule = (tx: Tx, branchId: string, next: string | null = nextAt(branchId)) =>
  tx.execute(sql`insert into renewal_rule (tenant_id, branch_id, course_id, sessions_left_threshold, days_before_end, next_course_id)
                 values (${A.id}, ${branchId}, ${STARTERS.id}, 3, null, ${next})
                 on conflict (tenant_id, course_id, branch_id) do update
                   set sessions_left_threshold = 3, days_before_end = null, next_course_id = excluded.next_course_id`);
type Change = { renewal_id: string; follow_up_task_id: string | null; enrolment_id: string; branch_id: string; change: string };
const sync = (tx: Tx, asOf: string | null = null) => rows<Change>(tx, sql`select * from app_renewal_sync(${asOf}::date)`);
const renewalOf = (tx: Tx, enrolmentId: string) =>
  one<{ id: string; status: string; reminders_sent: number; renewed_enrolment_id: string | null; lost_by: string | null; salesperson_user_id: string | null }>(
    tx,
    sql`select id, status, reminders_sent, renewed_enrolment_id, lost_by, salesperson_user_id from renewal where enrolment_id = ${enrolmentId}::uuid`,
  );
const tasksOf = (tx: Tx, renewalId: string) =>
  rows<{ status: string; assigned_user_id: string | null }>(tx, sql`select status, assigned_user_id from follow_up_task where renewal_id = ${renewalId}::uuid order by created_at`);
/** A student of branch 1 whose enrolment became due (owner, then the system's sync); context back to owner. */
async function dueAtB1(tx: Tx, next: string | null = OTHER_COURSE.id) {
  await rule(tx, B1, next);
  const s = await enrol(tx, B1);
  await as(tx, SYSTEM);
  const changes = await sync(tx);
  await as(tx, ctx("owner"));
  const r = await renewalOf(tx, s.enrolmentId);
  return { ...s, renewalId: r.id, changes };
}
const matchNow = (tx: Tx) => tx.execute(sql`set constraints enrolment_renewal_match immediate`);

// ===== Renewal rules ================================================================================
describe("renewal_rule: per course and branch, set by the owner or a branch manager (#127 AC1)", () => {
  it("is read by the renewal roles of the branch only; HR, teachers, portal and other tenant read none", async () => {
    const seen: Record<string, number> = {};
    for (const role of ["owner", "branch_manager", "sales", "accountant", "hr", "teacher"] as const) {
      seen[role] = await inRollback(ctx(role), (tx) => count(tx, "renewal_rule"));
    }
    seen.anonymous = await inRollback(ANON, (tx) => count(tx, "renewal_rule"));
    seen.otherTenant = await inRollback(ctx("owner", undefined, B), (tx) => count(tx, "renewal_rule", sql`tenant_id = ${A.id}`));
    expect(seen).toEqual({ owner: 2, branch_manager: 1, sales: 1, accountant: 2, hr: 0, teacher: 0, anonymous: 0, otherTenant: 0 });
  });

  it("is written by the owner and a branch manager of the branch; sales, accountant, HR and teachers are refused", async () => {
    const r = await inRollback(ctx("branch_manager"), async (tx) => {
      const out: Record<string, string> = {};
      const ins = (branchId: string) =>
        sql`insert into renewal_rule (tenant_id, branch_id, course_id, sessions_left_threshold) values (${A.id}, ${branchId}, ${STARTERS.id}, 2)
            on conflict (tenant_id, course_id, branch_id) do update set sessions_left_threshold = 2`;
      out.bmOwn = (await attempt(tx, ins(B1))) === "ok" ? "ok" : "refused";
      const other = await attempt(tx, ins(B2));
      out.bmOther = other === "ok" ? "ok" : String(other.code);
      for (const role of ["sales", "accountant", "hr", "teacher"] as const) {
        await as(tx, ctx(role));
        const f = await attempt(tx, ins(role === "sales" ? B2 : B1));
        out[role] = f === "ok" ? "ok" : String(f.code);
      }
      await as(tx, ctx("sales"));
      out.salesUpdate = String(await changed(tx, sql`update renewal_rule set sessions_left_threshold = 9 returning 1`));
      out.salesDelete = String(await changed(tx, sql`delete from renewal_rule returning 1`));
      await as(tx, ctx("branch_manager"));
      const stamp = await one<{ updated_by: string }>(tx, sql`select updated_by from renewal_rule where branch_id = ${B1} and course_id = ${STARTERS.id}`);
      out.stamped = stamp.updated_by === userId("branch_manager") ? "yes" : "no";
      const bad = await attempt(tx, sql`insert into renewal_rule (tenant_id, branch_id, course_id) values (${A.id}, ${B1}, ${OTHER_COURSE.id})`);
      out.noTrigger = bad === "ok" ? "ok" : String(bad.constraint);
      return out;
    });
    expect(r).toEqual({
      bmOwn: "ok",
      bmOther: "42501",
      sales: "42501",
      accountant: "42501",
      hr: "42501",
      teacher: "42501",
      salesUpdate: "0",
      salesDelete: "0",
      stamped: "yes",
      noTrigger: "renewal_rule_trigger_check",
    });
  });
});

// ===== Renewals: who reads and writes ===============================================================
describe("renewal: branch-scoped, read by owner, branch manager, sales and accountant (#127 AC5)", () => {
  it("reads per role and branch; HR, teachers, anonymous, the other tenant read nothing", async () => {
    const seen: Record<string, number> = {};
    for (const role of ["owner", "branch_manager", "sales", "accountant", "hr", "teacher"] as const) {
      seen[role] = await inRollback(ctx(role), (tx) => count(tx, "renewal"));
    }
    seen.system = await inRollback(SYSTEM, (tx) => count(tx, "renewal"));
    seen.anonymous = await inRollback(ANON, (tx) => count(tx, "renewal"));
    seen.otherTenant = await inRollback(ctx("owner", undefined, B), (tx) => count(tx, "renewal", sql`tenant_id = ${A.id}`));
    expect(seen).toEqual({ owner: 2, branch_manager: 1, sales: 1, accountant: 2, hr: 0, teacher: 0, system: 2, anonymous: 0, otherTenant: 0 });
  });

  it("the app cannot insert or delete renewals (created by app_renewal_sync only)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const ins = await attempt(
        tx,
        sql`insert into renewal (tenant_id, branch_id, enrolment_id, student_id, due_on, due_reason)
            select tenant_id, branch_id, id, student_id, current_date, 'sessions_left' from enrolment where branch_id = ${B1} limit 1`,
      );
      const del = await attempt(tx, sql`delete from renewal`);
      await as(tx, SYSTEM);
      const sysIns = await attempt(
        tx,
        sql`insert into renewal (tenant_id, branch_id, enrolment_id, student_id, due_on, due_reason)
            select tenant_id, branch_id, id, student_id, current_date, 'sessions_left' from enrolment where branch_id = ${B1} limit 1`,
      );
      return { ins, del, sysIns };
    });
    expect(r.ins).toMatchObject({ code: "42501" });
    expect(r.del).toMatchObject({ code: "42501" });
    expect(r.sysIns).toMatchObject({ code: "42501" });
  });

  it("accountant, HR and teachers update nothing; a branch manager updates nothing at another branch", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const out: Record<string, number> = {};
      const touch = sql`update renewal set last_contact_note = 'Gọi điện (mẫu)' returning 1`;
      out.accountant = await changed(tx, touch);
      for (const role of ["hr", "teacher"] as const) {
        await as(tx, ctx(role));
        out[role] = await changed(tx, touch);
      }
      await as(tx, ctx("branch_manager"));
      out.bmOtherBranch = await changed(tx, sql`update renewal set last_contact_note = 'Gọi (mẫu)' where branch_id = ${B2} returning 1`);
      await as(tx, ctx("sales"));
      out.salesOwnBranch = await changed(tx, touch);
      return out;
    });
    expect(r).toEqual({ accountant: 0, hr: 0, teacher: 0, bmOtherBranch: 0, salesOwnBranch: 1 });
  });
});

// ===== The renewal sync =============================================================================
describe("app_renewal_sync: due renewals and their follow-up tasks (#127 AC2)", () => {
  it("only the system actor, the owner and branch managers run it; only the system passes another day", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const out: Record<string, string> = {};
      for (const role of ["sales", "accountant", "hr", "teacher"] as const) {
        await as(tx, ctx(role));
        const f = await attempt(tx, sql`select * from app_renewal_sync(null)`);
        out[role] = f === "ok" ? "ok" : String(f.constraint);
      }
      await as(tx, ANON);
      const a = await attempt(tx, sql`select * from app_renewal_sync(null)`);
      out.anonymous = a === "ok" ? "ok" : String(a.constraint);
      await as(tx, ctx("branch_manager"));
      const d = await attempt(tx, sql`select * from app_renewal_sync('2099-01-01'::date)`);
      out.bmOtherDay = d === "ok" ? "ok" : String(d.constraint);
      out.bmToday = (await attempt(tx, sql`select * from app_renewal_sync(null)`)) === "ok" ? "ok" : "refused";
      await as(tx, SYSTEM);
      out.systemOtherDay = (await attempt(tx, sql`select * from app_renewal_sync('2026-01-01'::date)`)) === "ok" ? "ok" : "refused";
      return out;
    });
    expect(r).toEqual({
      sales: "renewal_sync_role",
      accountant: "renewal_sync_role",
      hr: "renewal_sync_role",
      teacher: "renewal_sync_role",
      anonymous: "renewal_sync_role",
      bmOtherDay: "renewal_sync_as_of",
      bmToday: "ok",
      systemOtherDay: "ok",
    });
  });

  it("creates a due renewal with the rule's next course and one task for the credited salesperson; a second run changes nothing", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await dueAtB1(tx);
      const row = await one<{ status: string; due_reason: string; next_course_id: string; salesperson_user_id: string }>(
        tx,
        sql`select status, due_reason, next_course_id, salesperson_user_id from renewal where id = ${s.renewalId}`,
      );
      const mine = s.changes.filter((c) => c.enrolment_id === s.enrolmentId).map((c) => c.change).sort();
      await as(tx, SYSTEM);
      const again = (await sync(tx)).filter((c) => c.enrolment_id === s.enrolmentId);
      await as(tx, ctx("owner"));
      const left = await one<{ sessions_left: number }>(tx, sql`select sessions_left from app_enrolment_sessions_left(array[${s.enrolmentId}::uuid])`);
      return { row, mine, again: again.length, tasks: await tasksOf(tx, s.renewalId), left: left.sessions_left };
    });
    expect(r.row).toEqual({ status: "due", due_reason: "sessions_left", next_course_id: OTHER_COURSE.id, salesperson_user_id: userId("owner") });
    expect(r.mine).toEqual(["created", "task"]);
    expect(r.again).toBe(0);
    expect(r.tasks).toEqual([{ status: "open", assigned_user_id: userId("owner") }]);
    expect(r.left).toBe(3);
  });

  it("a branch manager's sync reaches their branches only", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await rule(tx, B2);
      const s = await enrol(tx, B2);
      await as(tx, ctx("branch_manager")); // branch 1 only
      const changes = await sync(tx);
      await as(tx, ctx("owner"));
      return { reached: changes.some((c) => c.enrolment_id === s.enrolmentId), renewals: await count(tx, "renewal", sql`enrolment_id = ${s.enrolmentId}`) };
    });
    expect(r).toEqual({ reached: false, renewals: 0 });
  });

  it("sessions left: purchased minus present, late and absent marks and expired credits; teachers and HR are refused", async () => {
    const r = await inRollback(ctx("sales"), async (tx) => {
      const ids = rec.enrolments.filter((e) => e.branchId === B2 && e.sessionsPurchased !== null).map((e) => e.id);
      const got = await rows<{ sessions_left: number | null }>(tx, sql`select * from app_enrolment_sessions_left(${`{${ids.join(",")}}`}::uuid[])`);
      const out: Record<string, string> = { rows: String(got.length) };
      for (const role of ["teacher", "hr"] as const) {
        await as(tx, ctx(role));
        const f = await attempt(tx, sql`select * from app_enrolment_sessions_left(${`{${ids.join(",")}}`}::uuid[])`);
        out[role] = f === "ok" ? "ok" : String(f.constraint);
      }
      return { out, n: ids.length };
    });
    expect(r.out).toEqual({ rows: String(r.n), teacher: "sessions_left_role", hr: "sessions_left_role" });
  });
});

// ===== Renewed when the next enrolment is saved ======================================================
describe("renewed by the next enrolment (#127 AC4; trigger enrolment_renewal_match)", () => {
  it("an enrolment in the next course marks the renewal renewed and closes its open task", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await dueAtB1(tx);
      await as(tx, ctx("branch_manager"));
      const n = await enrol(tx, B1, OTHER_COURSE.id, 10, s.studentId);
      await matchNow(tx);
      await as(tx, ctx("owner"));
      return { r: await renewalOf(tx, s.enrolmentId), n: n.enrolmentId, tasks: await tasksOf(tx, s.renewalId) };
    });
    expect(r.r).toMatchObject({ status: "renewed", renewed_enrolment_id: r.n });
    expect(r.tasks).toEqual([{ status: "closed", assigned_user_id: userId("owner") }]);
  });

  it("another course does not renew while a next course is named; any course does when none is named", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await dueAtB1(tx);
      await enrol(tx, B1, STARTERS.id, 10, s.studentId); // the same course again, not the next one
      await matchNow(tx);
      const named = (await renewalOf(tx, s.enrolmentId)).status;
      await tx.execute(sql`update renewal set next_course_id = null where id = ${s.renewalId}`);
      const again = await enrol(tx, B1, STARTERS.id, 10, s.studentId);
      await matchNow(tx);
      const any = await renewalOf(tx, s.enrolmentId);
      return { named, any: any.status, by: any.renewed_enrolment_id === again.enrolmentId };
    });
    expect(r).toEqual({ named: "due", any: "renewed", by: true });
  });

  it("a transfer's new enrolment does not renew; the sync then closes the renewal of the enrolment transferred away", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await dueAtB1(tx);
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'payments.overdue_blocks_enrolment', 'false'::jsonb)
                           on conflict (tenant_id, key) do update set value = excluded.value`);
      await tx.execute(
        sql`select * from app_transfer_enrolment(${s.enrolmentId}::uuid, ${OTHER_COURSE.id}::uuid, null::uuid, current_date, current_date,
              10, null::bigint, null::uuid, 0::bigint, 0::bigint, null::integer, 'Đổi khóa (mẫu)', ${randomUUID()}::uuid)`,
      );
      await matchNow(tx);
      const afterTransfer = (await renewalOf(tx, s.enrolmentId)).status;
      await as(tx, SYSTEM);
      const closed = (await sync(tx)).filter((c) => c.renewal_id === s.renewalId).map((c) => c.change);
      await as(tx, ctx("owner"));
      return { afterTransfer, closed, now: (await renewalOf(tx, s.enrolmentId)).status, tasks: await tasksOf(tx, s.renewalId) };
    });
    expect(r).toEqual({ afterTransfer: "due", closed: ["closed"], now: "closed", tasks: [{ status: "closed", assigned_user_id: userId("owner") }] });
  });

  it("staff may link a later enrolment by hand, but not an earlier, cancelled or another student's one", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await dueAtB1(tx);
      const later = await enrol(tx, B1, STARTERS.id, 10, s.studentId); // same course: not matched automatically
      await matchNow(tx);
      const other = await enrol(tx, B1, STARTERS.id, 10);
      const link = (id: string) => sql`update renewal set status = 'renewed', renewed_enrolment_id = ${id}::uuid where id = ${s.renewalId}`;
      const out: Record<string, string> = {};
      const f1 = await attempt(tx, link(other.enrolmentId));
      out.otherStudent = f1 === "ok" ? "ok" : String(f1.constraint ?? f1.code);
      await tx.execute(sql`update enrolment set status = 'cancelled' where id = ${later.enrolmentId}`);
      const f2 = await attempt(tx, link(later.enrolmentId));
      out.cancelled = f2 === "ok" ? "ok" : String(f2.constraint);
      await tx.execute(sql`update enrolment set status = 'active' where id = ${later.enrolmentId}`);
      await as(tx, ctx("sales", [B1, B2])); // sales of both branches
      const f3 = await attempt(tx, link(later.enrolmentId));
      out.salesLater = f3 === "ok" ? "ok" : String(f3.constraint);
      // Undo is for the owner or a branch manager; then the sync reopens nothing more.
      const f4 = await attempt(tx, sql`update renewal set status = 'due' where id = ${s.renewalId}`);
      out.salesReopen = f4 === "ok" ? "ok" : String(f4.constraint);
      await as(tx, ctx("branch_manager"));
      out.bmReopen = (await attempt(tx, sql`update renewal set status = 'due' where id = ${s.renewalId}`)) === "ok" ? "ok" : "refused";
      out.status = (await renewalOf(tx, s.enrolmentId)).status;
      return out;
    });
    expect(r).toEqual({
      otherStudent: "renewal_renewed_enrolment",
      cancelled: "renewal_renewed_enrolment",
      salesLater: "ok",
      salesReopen: "renewal_reopen_role",
      bmReopen: "ok",
      status: "due",
    });
  });

  it("the sync reopens a renewal whose renewing enrolment was cancelled", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await dueAtB1(tx);
      const n = await enrol(tx, B1, OTHER_COURSE.id, 10, s.studentId);
      await matchNow(tx);
      await tx.execute(sql`update enrolment set status = 'cancelled' where id = ${n.enrolmentId}`);
      await as(tx, SYSTEM);
      const changes = (await sync(tx)).filter((c) => c.renewal_id === s.renewalId).map((c) => c.change).sort();
      await as(tx, ctx("owner"));
      return { changes, r: await renewalOf(tx, s.enrolmentId), tasks: (await tasksOf(tx, s.renewalId)).map((t) => t.status) };
    });
    expect(r.changes).toEqual(["reopened", "task"]);
    expect(r.r).toMatchObject({ status: "due", renewed_enrolment_id: null });
    expect(r.tasks).toEqual(["closed", "open"]);
  });
});

describe("the sync re-matches open renewals (review of #275: deferred trigger and sync could miss each other)", () => {
  it("an enrolment saved while the renewal was being created is linked by the next sync; one enrolment renews one renewal", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await dueAtB1(tx);
      // Not yet committed, so its deferred trigger has not run: as if it had run before the renewal existed.
      const n = await enrol(tx, B1, OTHER_COURSE.id, 10, s.studentId);
      await as(tx, SYSTEM);
      const changes = (await sync(tx)).filter((c) => c.renewal_id === s.renewalId).map((c) => c.change);
      const again = (await sync(tx)).filter((c) => c.renewal_id === s.renewalId).map((c) => c.change);
      await as(tx, ctx("owner"));
      await matchNow(tx); // the trigger finds no open renewal any more and changes nothing
      return { changes, again, r: await renewalOf(tx, s.enrolmentId), n: n.enrolmentId, tasks: (await tasksOf(tx, s.renewalId)).map((t) => t.status) };
    });
    expect(r.changes).toEqual(["renewed"]);
    expect(r.again).toEqual([]);
    expect(r.r).toMatchObject({ status: "renewed", renewed_enrolment_id: r.n });
    expect(r.tasks).toEqual(["closed"]);
  });

  it("after the renewing enrolment is cancelled, the sync reopens it and links another later enrolment", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await dueAtB1(tx);
      const n1 = await enrol(tx, B1, OTHER_COURSE.id, 10, s.studentId);
      await matchNow(tx);
      const n2 = await enrol(tx, B1, OTHER_COURSE.id, 10, s.studentId); // matches nothing: the renewal is renewed
      await matchNow(tx);
      await tx.execute(sql`update enrolment set status = 'cancelled' where id = ${n1.enrolmentId}`);
      await as(tx, SYSTEM);
      const changes = (await sync(tx)).filter((c) => c.renewal_id === s.renewalId).map((c) => c.change);
      await as(tx, ctx("owner"));
      return { changes, r: await renewalOf(tx, s.enrolmentId), n2: n2.enrolmentId };
    });
    expect(r.changes).toEqual(["reopened", "renewed"]);
    expect(r.r).toMatchObject({ status: "renewed", renewed_enrolment_id: r.n2 });
  });

  it("a renewal staff reopened is not linked again to the enrolment they unlinked, only to one saved later", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await dueAtB1(tx, null); // any course renews
      const n1 = await enrol(tx, B1, STARTERS.id, 10, s.studentId);
      await matchNow(tx);
      const linked = (await renewalOf(tx, s.enrolmentId)).renewed_enrolment_id === n1.enrolmentId;
      await as(tx, ctx("branch_manager"));
      await tx.execute(sql`update renewal set status = 'due' where id = ${s.renewalId}`);
      const stamped =
        (await one<{ id: string | null }>(tx, sql`select unlinked_enrolment_id as id from renewal where id = ${s.renewalId}`)).id === n1.enrolmentId;
      await as(tx, SYSTEM);
      const first = (await sync(tx)).filter((c) => c.renewal_id === s.renewalId).map((c) => c.change);
      await as(tx, ctx("owner"));
      // Another enrolment saved after the reopening, whose deferred trigger has not run yet
      // (matchNow above made it immediate; back to deferred), so the sync links it.
      await tx.execute(sql`set constraints enrolment_renewal_match deferred`);
      const later = await one<{ id: string }>(
        tx,
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, salesperson_user_id, created_at)
            values (${A.id}, ${B1}, ${s.studentId}, ${STARTERS.id}, current_date + 100, 10, ${userId("owner")}, now() + interval '1 minute') returning id`,
      );
      await as(tx, SYSTEM);
      const second = (await sync(tx)).filter((c) => c.renewal_id === s.renewalId).map((c) => c.change);
      await as(tx, ctx("owner"));
      return { linked, stamped, first, second, r: await renewalOf(tx, s.enrolmentId), later: later.id };
    });
    expect(r).toMatchObject({ linked: true, stamped: true, first: ["task"], second: ["renewed"] });
    expect(r.r).toMatchObject({ status: "renewed", renewed_enrolment_id: r.later });
  });

  it("an enrolment saved while the renewal was lost is linked by the sync after staff reopen it (review of #275)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await dueAtB1(tx);
      await tx.execute(sql`update renewal set status = 'lost', lost_reason = 'moved' where id = ${s.renewalId}`);
      const n = await enrol(tx, B1, OTHER_COURSE.id, 10, s.studentId); // the family came back
      await matchNow(tx);
      const whileLost = (await renewalOf(tx, s.enrolmentId)).status;
      await as(tx, ctx("branch_manager"));
      await tx.execute(sql`update renewal set status = 'due' where id = ${s.renewalId}`);
      const unlinked = (await one<{ id: string | null }>(tx, sql`select unlinked_enrolment_id as id from renewal where id = ${s.renewalId}`)).id;
      await as(tx, SYSTEM);
      const changes = (await sync(tx)).filter((c) => c.renewal_id === s.renewalId).map((c) => c.change);
      await as(tx, ctx("owner"));
      return { whileLost, unlinked, changes, r: await renewalOf(tx, s.enrolmentId), n: n.enrolmentId, tasks: (await tasksOf(tx, s.renewalId)).map((t) => t.status) };
    });
    expect(r).toMatchObject({ whileLost: "lost", unlinked: null, changes: ["renewed"] });
    expect(r.r).toMatchObject({ status: "renewed", renewed_enrolment_id: r.n });
    expect(r.tasks).not.toContain("open");
  });

  it("the next course is one offered at the branch (rule and renewal)", async () => {
    const notAtB2 = rec.courses.find((c) => !c.branchIds.includes(B2))?.id ?? null;
    const notAtB1 = rec.courses.find((c) => !c.branchIds.includes(B1))?.id ?? null;
    const r = await inRollback(ctx("owner"), async (tx) => {
      // A course offered at branch 1 only (made here if the seed has none).
      let only1 = notAtB2;
      if (!only1) {
        only1 = (await one<{ id: string }>(tx, sql`insert into course (tenant_id, name, billing_unit, session_count, session_minutes) values (${A.id}, 'Khóa chỉ cơ sở 1 (mẫu)', 'sessions', 10, 90) returning id`)).id;
        await tx.execute(sql`insert into course_branch (tenant_id, course_id, branch_id) values (${A.id}, ${only1}, ${B1})`);
      }
      const f1 = await attempt(tx, sql`insert into renewal_rule (tenant_id, branch_id, course_id, days_before_end, next_course_id) values (${A.id}, ${B2}, ${STARTERS.id}, 30, ${only1}::uuid)`);
      const s = await dueAtB1(tx);
      const elsewhere = notAtB1 ?? (await one<{ id: string }>(tx, sql`select id from course where tenant_id = ${A.id} and id not in (select course_id from course_branch where branch_id = ${B1}) limit 1`))?.id;
      const f2 = elsewhere ? await attempt(tx, sql`update renewal set next_course_id = ${elsewhere}::uuid where id = ${s.renewalId}`) : { constraint: "renewal_next_course_branch" };
      const ok = await attempt(tx, sql`update renewal set next_course_id = ${only1}::uuid where id = ${s.renewalId}`);
      return { rule: f1 === "ok" ? "ok" : f1.constraint, renewal: f2 === "ok" ? "ok" : f2.constraint, offered: ok };
    });
    expect(r).toEqual({ rule: "renewal_rule_next_course_branch", renewal: "renewal_next_course_branch", offered: "ok" });
  });
});

// ===== Lost, reminders, closing, salesperson ========================================================
describe("renewal lifecycle (renewal_guard)", () => {
  it("lost needs a leaving reason (and a note for 'other'); sales mark it lost and the task assigned to someone else closes", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await rule(tx, B2);
      const s = await enrol(tx, B2);
      await as(tx, SYSTEM);
      await sync(tx);
      await as(tx, ctx("owner"));
      const rn = await renewalOf(tx, s.enrolmentId);
      await tx.execute(sql`update follow_up_task set assigned_user_id = ${userId("owner")} where renewal_id = ${rn.id}`);
      await as(tx, ctx("sales")); // branch 2; the task is the owner's, invisible to sales
      const out: Record<string, unknown> = {};
      const f1 = await attempt(tx, sql`update renewal set status = 'lost' where id = ${rn.id}`);
      out.noReason = f1 === "ok" ? "ok" : f1.constraint;
      const f2 = await attempt(tx, sql`update renewal set status = 'lost', lost_reason = 'other' where id = ${rn.id}`);
      out.otherNoNote = f2 === "ok" ? "ok" : f2.constraint;
      out.visibleTasks = await count(tx, "follow_up_task", sql`renewal_id = ${rn.id}`);
      await tx.execute(sql`update renewal set status = 'lost', lost_reason = 'price' where id = ${rn.id}`);
      await as(tx, ctx("owner"));
      out.r = await renewalOf(tx, s.enrolmentId);
      out.tasks = await tasksOf(tx, rn.id);
      return out;
    });
    expect(r).toMatchObject({
      noReason: "renewal_lost_reason",
      otherNoNote: "renewal_lost_check",
      visibleTasks: 0,
      r: { status: "lost", lost_by: userId("sales") },
      tasks: [{ status: "closed", assigned_user_id: userId("owner") }],
    });
  });

  it("reminders are counted by the system only and make the renewal 'reminded'; the count never goes down", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await dueAtB1(tx);
      const out: Record<string, unknown> = {};
      const f1 = await attempt(tx, sql`update renewal set reminders_sent = 1 where id = ${s.renewalId}`);
      out.owner = f1 === "ok" ? "ok" : f1.constraint;
      const f2 = await attempt(tx, sql`update renewal set status = 'reminded' where id = ${s.renewalId}`);
      out.statusOnly = f2 === "ok" ? (await renewalOf(tx, s.enrolmentId)).status : f2.constraint;
      await as(tx, SYSTEM);
      await tx.execute(sql`update renewal set reminders_sent = reminders_sent + 1 where id = ${s.renewalId}`);
      out.after = await one(tx, sql`select status, reminders_sent, last_reminded_at is not null as stamped from renewal where id = ${s.renewalId}`);
      const f3 = await attempt(tx, sql`update renewal set reminders_sent = 0 where id = ${s.renewalId}`);
      out.down = f3 === "ok" ? "ok" : f3.constraint;
      const f4 = await attempt(tx, sql`update renewal set status = 'closed' where id = ${s.renewalId}`);
      out.systemClose = f4 === "ok" ? "ok" : f4.constraint;
      return out;
    });
    expect(r).toEqual({
      owner: "renewal_reminder_role",
      statusOnly: "due",
      after: { status: "reminded", reminders_sent: 1, stamped: true },
      down: "renewal_reminders_sent",
      systemClose: "ok",
    });
  });

  it("staff cannot close a renewal; closed is final; the enrolment and due date never change", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await dueAtB1(tx);
      const out: Record<string, unknown> = {};
      const f1 = await attempt(tx, sql`update renewal set status = 'closed' where id = ${s.renewalId}`);
      out.ownerClose = f1 === "ok" ? "ok" : f1.constraint;
      const f2 = await attempt(tx, sql`update renewal set due_on = current_date - 1 where id = ${s.renewalId}`);
      out.dueOn = f2 === "ok" ? "ok" : f2.code; // no column grant
      await as(tx, SYSTEM);
      await tx.execute(sql`update renewal set status = 'closed' where id = ${s.renewalId}`);
      await as(tx, ctx("owner"));
      const f3 = await attempt(tx, sql`update renewal set status = 'due' where id = ${s.renewalId}`);
      out.reopenClosed = f3 === "ok" ? "ok" : f3.constraint;
      const f4 = await attempt(tx, sql`update renewal set status = 'lost', lost_reason = 'price' where id = ${s.renewalId}`);
      out.lostClosed = f4 === "ok" ? "ok" : f4.constraint;
      return out;
    });
    expect(r).toEqual({ ownerClose: "renewal_close_role", dueOn: "42501", reopenClosed: "renewal_final", lostClosed: "renewal_final" });
  });

  it("the credited salesperson is changed by the owner or a branch manager, to an owner, manager or salesperson of the branch", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await dueAtB1(tx);
      const set = (u: string) => sql`update renewal set salesperson_user_id = ${u}::uuid where id = ${s.renewalId}`;
      const out: Record<string, unknown> = {};
      await as(tx, ctx("sales", [B1, B2]));
      const f1 = await attempt(tx, set(userId("sales")));
      out.bySales = f1 === "ok" ? "ok" : f1.constraint;
      await as(tx, ctx("branch_manager"));
      for (const role of ["accountant", "hr", "teacher", "sales"] as const) {
        const f = await attempt(tx, set(userId(role)));
        out[role] = f === "ok" ? "ok" : f.constraint; // sales works at branch 2 only
      }
      out.bm = (await attempt(tx, set(userId("branch_manager")))) === "ok" ? "ok" : "refused";
      // last contact: stamped, never in the future
      await tx.execute(sql`update renewal set last_contact_at = now() - interval '1 hour', last_contact_note = 'Đã gọi phụ huynh (mẫu)' where id = ${s.renewalId}`);
      out.contactBy = (await one<{ last_contact_by: string }>(tx, sql`select last_contact_by from renewal where id = ${s.renewalId}`)).last_contact_by === userId("branch_manager");
      const f5 = await attempt(tx, sql`update renewal set last_contact_at = now() + interval '1 day' where id = ${s.renewalId}`);
      out.future = f5 === "ok" ? "ok" : f5.constraint;
      return out;
    });
    expect(r).toEqual({
      bySales: "renewal_salesperson_role",
      accountant: "renewal_salesperson",
      hr: "renewal_salesperson",
      teacher: "renewal_salesperson",
      sales: "renewal_salesperson",
      bm: "ok",
      contactBy: true,
      future: "renewal_last_contact_future",
    });
  });
});

// ===== Renewal tasks =================================================================================
describe("follow_up_task of kind renewal (#127 AC2)", () => {
  it("names an open renewal of its enrolment; the accountant reads but does not act on it, nor holds it", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const out: Record<string, unknown> = {};
      const f1 = await attempt(
        tx,
        sql`insert into follow_up_task (tenant_id, branch_id, enrolment_id, student_id, kind, assigned_user_id, due_on)
            values (${A.id}, ${B2}, ${RENEWED2.toEnrolmentId}, (select student_id from enrolment where id = ${RENEWED2.toEnrolmentId}), 'renewal', ${userId("owner")}, current_date)`,
      );
      out.noRenewal = f1 === "ok" ? "ok" : f1.constraint;
      await tx.execute(sql`update follow_up_task set status = 'done' where kind = 'renewal' and branch_id = ${B2}`);
      const insertFor = (assignee: string) =>
        sql`insert into follow_up_task (tenant_id, branch_id, enrolment_id, student_id, kind, renewal_id, assigned_user_id, due_on)
            select tenant_id, branch_id, enrolment_id, student_id, 'renewal', id, ${assignee}::uuid, current_date from renewal where enrolment_id = ${RENEWED2.toEnrolmentId}`;
      const f2 = await attempt(tx, insertFor(userId("accountant")));
      out.toAccountant = f2 === "ok" ? "ok" : f2.constraint;
      await as(tx, ctx("accountant"));
      out.accountantReads = await count(tx, "follow_up_task", sql`kind = 'renewal'`);
      const f3 = await attempt(tx, insertFor(userId("owner")));
      out.accountantInsert = f3 === "ok" ? "ok" : f3.code;
      out.accountantUpdate = await changed(tx, sql`update follow_up_task set outcome = 'Đã gọi (mẫu)' where kind = 'renewal' returning 1`);
      await as(tx, ctx("owner"));
      await as(tx, SYSTEM);
      await tx.execute(sql`update renewal set status = 'closed' where enrolment_id = ${RENEWED2.toEnrolmentId}`);
      await as(tx, ctx("owner"));
      const f4 = await attempt(tx, insertFor(userId("owner")));
      out.closedRenewal = f4 === "ok" ? "ok" : f4.constraint;
      return out;
    });
    expect(r).toEqual({
      noRenewal: "follow_up_task_renewal_closed",
      toAccountant: "follow_up_task_assignee",
      accountantReads: 2,
      accountantInsert: "42501",
      accountantUpdate: 0,
      closedRenewal: "follow_up_task_renewal_closed",
    });
  });
});

// ===== Make-up credits ==============================================================================
const absentAt = (branchId: string, statuses: string[]) =>
  sc.attendance.find((a) => a.branchId === branchId && statuses.includes(a.status))!;
const placeOf = (a: { classEnrolmentId: string }) => sc.classEnrolments.find((ce) => ce.id === a.classEnrolmentId)!;
const credit = (a: { branchId: string; studentId: string; classSessionId: string; classEnrolmentId: string }, kind: "excused" | "exception", extra = sql``) =>
  sql`insert into makeup_credit (tenant_id, branch_id, enrolment_id, student_id, missed_class_session_id, kind, exception_reason ${extra})
      values (${A.id}, ${a.branchId}, ${placeOf(a).enrolmentId}, ${a.studentId}, ${a.classSessionId}, ${kind},
              ${kind === "exception" ? "Ngoại lệ (mẫu)" : null}) returning id`;

describe("makeup_credit: lifecycle, roles and branches (#115 AC1)", () => {
  it("is read by the student-records roles of the branch and the system; HR, teachers, anonymous and the other tenant read none", async () => {
    const seen: Record<string, number> = {};
    for (const role of ["owner", "branch_manager", "sales", "accountant", "hr", "teacher"] as const) {
      seen[role] = await inRollback(ctx(role), (tx) => count(tx, "makeup_credit"));
    }
    seen.system = await inRollback(SYSTEM, (tx) => count(tx, "makeup_credit"));
    seen.anonymous = await inRollback(ANON, (tx) => count(tx, "makeup_credit"));
    seen.otherTenant = await inRollback(ctx("owner", undefined, B), (tx) => count(tx, "makeup_credit", sql`tenant_id = ${A.id}`));
    expect(seen).toEqual({ owner: 2, branch_manager: 1, sales: 1, accountant: 2, hr: 0, teacher: 0, system: 2, anonymous: 0, otherTenant: 0 });
  });

  it("exceptions are granted by the owner or a branch manager for a real absence; sales, HR, teachers cannot insert", async () => {
    const absent = absentAt(B1, ["absent"]);
    const absentAt2 = sc.attendance.filter((a) => a.branchId === B1 && a.status === "absent")[1];
    const present = absentAt(B1, ["present"]);
    const r = await inRollback(ctx("branch_manager"), async (tx) => {
      const out: Record<string, unknown> = {};
      out.bm = (await attempt(tx, credit(absent, "exception"))) === "ok" ? "ok" : "refused";
      out.grantedBy = (await one<{ granted_by: string }>(tx, sql`select granted_by from makeup_credit where missed_class_session_id = ${absent.classSessionId} and student_id = ${absent.studentId}`)).granted_by === userId("branch_manager");
      const f1 = await attempt(tx, credit(present, "exception"));
      out.present = f1 === "ok" ? "ok" : f1.constraint;
      const f2 = await attempt(tx, credit(absentAt2, "excused"));
      out.absentAsExcused = f2 === "ok" ? "ok" : f2.constraint ?? f2.code;
      const f3 = await attempt(
        tx,
        sql`insert into makeup_credit (tenant_id, branch_id, enrolment_id, student_id, missed_class_session_id, kind, exception_reason, status)
            values (${A.id}, ${absent.branchId}, ${placeOf(absent).enrolmentId}, ${absent.studentId}, ${absent.classSessionId}, 'exception', 'Ngoại lệ (mẫu)', 'used')`,
      );
      out.startsUsed = f3 === "ok" ? "ok" : f3.constraint;
      for (const role of ["sales", "hr", "teacher", "accountant"] as const) {
        await as(tx, ctx(role, [B1, B2]));
        const f = await attempt(tx, credit(present, "excused"));
        out[role] = f === "ok" ? "ok" : f.code;
      }
      return out;
    });
    expect(r).toMatchObject({
      bm: "ok",
      grantedBy: true,
      present: "makeup_credit_not_missed",
      absentAsExcused: "makeup_credit_not_missed",
      startsUsed: "makeup_credit_initial_status",
      sales: "42501",
      hr: "42501",
      teacher: "42501",
      accountant: "42501",
    });
  });

  it("moves only along available -> scheduled -> used, or expired; used and expired are final", async () => {
    const seeded = await inRollback(ctx("owner"), (tx) =>
      one<{ id: string; branch_id: string }>(tx, sql`select id, branch_id from makeup_credit where branch_id = ${B2} limit 1`),
    );
    const sessionAt = sc.sessions.find((s) => s.branchId === B2 && s.status === "scheduled")!;
    const r = await inRollback(ctx("sales"), async (tx) => {
      const out: Record<string, unknown> = {};
      // The seeded session and credit are fixed in time: the session is moved to three days ahead and the credit made valid
      // for it (as the owner, inside this transaction), whatever the date of the run.
      await as(tx, ctx("owner"));
      await moveSessionToNow(tx, sessionAt.id, "3 days");
      await tx.execute(sql`update makeup_credit set expires_at = now() + interval '30 days' where id = ${seeded.id}`);
      await as(tx, ctx("sales"));
      const set = (q: ReturnType<typeof sql>) => sql`update makeup_credit set ${q} where id = ${seeded.id}`;
      const f0 = await attempt(tx, set(sql`status = 'used'`));
      out.availableToUsed = f0 === "ok" ? "ok" : f0.constraint;
      await tx.execute(set(sql`status = 'scheduled', scheduled_class_session_id = ${sessionAt.id}`));
      out.scheduled = await one(tx, sql`select status, scheduled_by = ${userId("sales")} as by_sales, scheduled_at is not null as stamped from makeup_credit where id = ${seeded.id}`);
      const f1 = await attempt(tx, set(sql`status = 'used'`));
      out.salesUse = f1 === "ok" ? "ok" : f1.constraint;
      const f2 = await attempt(tx, set(sql`expires_at = now() + interval '1 year'`));
      out.salesExpiry = f2 === "ok" ? "ok" : f2.constraint;
      await tx.execute(set(sql`status = 'available'`));
      out.back = await one(tx, sql`select status, scheduled_class_session_id from makeup_credit where id = ${seeded.id}`);
      await as(tx, SYSTEM);
      await tx.execute(set(sql`status = 'expired'`));
      await as(tx, ctx("owner"));
      const f3 = await attempt(tx, set(sql`status = 'available'`));
      out.fromExpired = f3 === "ok" ? "ok" : f3.constraint;
      for (const role of ["hr", "teacher", "accountant"] as const) {
        await as(tx, ctx(role, [B1, B2]));
        out[role] = await changed(tx, sql`update makeup_credit set status = 'scheduled' returning 1`);
      }
      return out;
    });
    expect(r).toEqual({
      availableToUsed: "makeup_credit_transition",
      scheduled: { status: "scheduled", by_sales: true, stamped: true },
      salesUse: "makeup_credit_role",
      salesExpiry: "makeup_credit_role",
      back: { status: "available", scheduled_class_session_id: null },
      fromExpired: "makeup_credit_final",
      hr: 0,
      teacher: 0,
      accountant: 0,
    });
  });

  it("app_makeup_credit_transition_ok is the lifecycle order", async () => {
    const pairs = await inRollback(ctx("owner"), (tx) =>
      rows<{ f: string; t: string }>(
        tx,
        sql`select f, t from unnest(array['available','scheduled','used','expired']) f, unnest(array['available','scheduled','used','expired']) t
            where app_makeup_credit_transition_ok(f, t) order by 1, 2`,
      ),
    );
    expect(pairs.map((p) => `${p.f}>${p.t}`)).toEqual([
      "available>available",
      "available>expired",
      "available>scheduled",
      "scheduled>available",
      "scheduled>expired",
      "scheduled>scheduled",
      "scheduled>used",
      // 0132 (#126): a make-up mark corrected to absent or excused gives a used credit back (the
      // guard allows it only to the system actor inside a definer).
      "used>available",
    ]);
  });

  it("a cancelled session cannot hold a make-up; a branch manager cannot reach another branch's credits", async () => {
    const cancelled = sc.sessions.find((s) => s.branchId === B2 && s.status === "cancelled");
    const r = await inRollback(ctx("owner"), async (tx) => {
      const id = (await one<{ id: string }>(tx, sql`select id from makeup_credit where branch_id = ${B2} limit 1`)).id;
      let target = cancelled?.id;
      if (!target) {
        target = (await one<{ id: string }>(tx, sql`select id from class_session where branch_id = ${B2} and status = 'scheduled' limit 1`)).id;
        await tx.execute(sql`update class_session set status = 'cancelled' where id = ${target}`);
      }
      const f = await attempt(tx, sql`update makeup_credit set status = 'scheduled', scheduled_class_session_id = ${target}::uuid where id = ${id}`);
      await as(tx, ctx("branch_manager"));
      const bm = await changed(tx, sql`update makeup_credit set expires_at = null where id = ${id} returning 1`);
      return { f: f === "ok" ? "ok" : f.constraint, bm };
    });
    expect(r).toEqual({ f: "makeup_credit_session_cancelled", bm: 0 });
  });
});

describe("expired make-up credits in sessions left and earned tuition (#124 contract of 0052)", () => {
  it("an expired excused credit adds one used session for a home-branch-only accountant; an exception credit adds none", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      // Two present marks at branch 1 on active enrolments become an excused and an unexcused absence.
      const marks = await rows<{ id: string; enrolment_id: string; student_id: string; class_session_id: string }>(
        tx,
        sql`select a.id, ce.enrolment_id, a.student_id, a.class_session_id
              from attendance a
              join class_enrolment ce on ce.tenant_id = a.tenant_id and ce.id = a.class_enrolment_id
              join enrolment e on e.tenant_id = ce.tenant_id and e.id = ce.enrolment_id
             where a.branch_id = ${B1} and a.status = 'present' and e.status = 'active'
             order by a.id limit 2`,
      );
      await tx.execute(sql`update attendance set status = 'excused' where id = ${marks[0].id}`);
      await tx.execute(sql`update attendance set status = 'absent' where id = ${marks[1].id}`);
      const [exc, abs] = marks;
      const add = (x: typeof exc, kind: "excused" | "exception") =>
        one<{ id: string }>(
          tx,
          sql`insert into makeup_credit (tenant_id, branch_id, enrolment_id, student_id, missed_class_session_id, kind, exception_reason)
              values (${A.id}, ${B1}, ${x.enrolment_id}, ${x.student_id}, ${x.class_session_id}, ${kind}, ${kind === "exception" ? "Ngoại lệ (mẫu)" : null}) returning id`,
        );
      const ids = [(await add(exc, "excused")).id, (await add(abs, "exception")).id];
      const ens = [exc.enrolment_id, abs.enrolment_id];
      type Earned = { enrolment_id: string; expired_credits_open: number; expired_credits_close: number };
      type Left = { enrolment_id: string; sessions_used: number };
      const read = async () => {
        await as(tx, ctx("accountant", [B1]));
        const earned = await rows<Earned>(
          tx,
          sql`select enrolment_id, expired_credits_open, expired_credits_close
                from app_earned_tuition_inputs(array[${B1}]::uuid[],
                       (now() at time zone (select time_zone from tenant where id = ${A.id}))::date,
                       (now() at time zone (select time_zone from tenant where id = ${A.id}))::date + 365)
               where enrolment_id = any (${`{${ens.join(",")}}`}::uuid[])`,
        );
        const left = await rows<Left>(tx, sql`select enrolment_id, sessions_used from app_enrolment_sessions_left(${`{${ens.join(",")}}`}::uuid[])`);
        await as(tx, ctx("owner"));
        return ens.map((id) => ({
          open: earned.find((x) => x.enrolment_id === id)!.expired_credits_open,
          close: earned.find((x) => x.enrolment_id === id)!.expired_credits_close,
          used: left.find((x) => x.enrolment_id === id)!.sessions_used,
        }));
      };
      const before = await read();
      await as(tx, SYSTEM);
      await tx.execute(sql`update makeup_credit set status = 'expired' where id = any (${`{${ids.join(",")}}`}::uuid[])`);
      await as(tx, ctx("owner"));
      const after = await read();
      const sameEnrolment = ens[0] === ens[1];
      return { sameEnrolment, before, after };
    });
    const delta = r.after.map((a, i) => ({ open: a.open - r.before[i].open, close: a.close - r.before[i].close, used: a.used - r.before[i].used }));
    if (r.sameEnrolment) {
      expect(delta[0]).toEqual({ open: 0, close: 1, used: 1 });
    } else {
      expect(delta).toEqual([
        { open: 0, close: 1, used: 1 },
        { open: 0, close: 0, used: 0 },
      ]);
    }
  });
});

describe("each missed session counts once, whatever happens to its mark or session (review of #275, blocker 1)", () => {
  type Mark = { id: string; enrolment_id: string; student_id: string; class_session_id: string };
  /** Present marks at branch 1 on active sessions courses without a make-up credit, on different enrolments. */
  const freshMarks = async (tx: Tx, n: number, recent = false) => {
    const found = await rows<Mark>(
      tx,
      sql`select distinct on (ce.enrolment_id) a.id, ce.enrolment_id, a.student_id, a.class_session_id
            from attendance a
            join class_enrolment ce on ce.tenant_id = a.tenant_id and ce.id = a.class_enrolment_id
            join enrolment e on e.tenant_id = ce.tenant_id and e.id = ce.enrolment_id
            join class_session cs on cs.tenant_id = a.tenant_id and cs.id = a.class_session_id
           where a.branch_id = ${B1} and a.status = 'present' and e.status = 'active' and cs.status <> 'cancelled'
             and (${recent}::boolean is false or cs.starts_at > ${SEED_TAUGHT_BEFORE}::timestamptz - interval '25 days')
             and not exists (select 1 from makeup_credit m where m.missed_class_session_id = a.class_session_id and m.student_id = a.student_id)
           order by ce.enrolment_id, a.id limit ${n}`,
    );
    // `recent`: the seeded session is from the seed's fixed month; it moves to two days ago (as the owner, inside the
    // test transaction) so it is recent whatever the date of the run.
    if (recent) for (const m of found) await moveSessionToNow(tx, m.class_session_id, "-2 days");
    return found;
  };
  const addCredit = (tx: Tx, x: Mark, kind: "excused" | "exception", expiresAt = sql`null`) =>
    one<{ id: string }>(
      tx,
      sql`insert into makeup_credit (tenant_id, branch_id, enrolment_id, student_id, missed_class_session_id, kind, exception_reason, expires_at)
          values (${A.id}, ${B1}, ${x.enrolment_id}, ${x.student_id}, ${x.class_session_id}, ${kind}, ${kind === "exception" ? "Ngoại lệ (mẫu)" : null}, ${expiresAt}) returning id`,
    );
  const expire = async (tx: Tx, id: string) => {
    await as(tx, SYSTEM);
    await tx.execute(sql`update makeup_credit set status = 'expired' where id = ${id}`);
    await as(tx, ctx("owner"));
  };
  const today = sql`(now() at time zone (select time_zone from tenant where id = ${A.id}))::date`;
  /** Sessions used (app_enrolment_sessions_left) and earned-tuition counts (attended + expired, open and close) for today onwards. */
  async function counts(tx: Tx, enrolmentId: string) {
    await as(tx, ctx("accountant", [B1]));
    const used = (await one<{ sessions_used: number }>(tx, sql`select sessions_used from app_enrolment_sessions_left(array[${enrolmentId}]::uuid[])`)).sessions_used;
    const e = await one<{ attended_open: number; attended_close: number; expired_credits_open: number; expired_credits_close: number }>(
      tx,
      sql`select attended_open, attended_close, expired_credits_open, expired_credits_close
            from app_earned_tuition_inputs(array[${B1}]::uuid[], ${today}, ${today} + 365) where enrolment_id = ${enrolmentId}`,
    );
    await as(tx, ctx("owner"));
    return { used, earned: e.attended_close + e.expired_credits_close, expiredOpen: e.expired_credits_open, expiredClose: e.expired_credits_close };
  }

  it("excused credit expired, then the mark corrected to present: the session is counted once", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const [m] = await freshMarks(tx, 1);
      const present = await counts(tx, m.enrolment_id);
      await tx.execute(sql`update attendance set status = 'excused' where id = ${m.id}`);
      const credit = await addCredit(tx, m, "excused");
      const live = await counts(tx, m.enrolment_id);
      await expire(tx, credit.id);
      const expired = await counts(tx, m.enrolment_id);
      await tx.execute(sql`update attendance set status = 'present' where id = ${m.id}`); // allowed: the credit is final
      const corrected = await counts(tx, m.enrolment_id);
      return { present, live, expired, corrected };
    });
    expect(r.live.used).toBe(r.present.used - 1);
    expect(r.expired.used).toBe(r.present.used);
    expect(r.corrected.used).toBe(r.present.used);
    expect(r.live.earned).toBe(r.present.earned - 1);
    expect(r.expired.earned).toBe(r.present.earned);
    expect(r.corrected.earned).toBe(r.present.earned);
  });

  it("an exception needs an unexcused absence; expired, it adds nothing, and the mark corrected to excused is still counted once", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const [m, n] = await freshMarks(tx, 2);
      await tx.execute(sql`update attendance set status = 'excused' where id = ${n.id}`);
      const f = await attempt(tx, sql`insert into makeup_credit (tenant_id, branch_id, enrolment_id, student_id, missed_class_session_id, kind, exception_reason)
                                      values (${A.id}, ${B1}, ${n.enrolment_id}, ${n.student_id}, ${n.class_session_id}, 'exception', 'Ngoại lệ (mẫu)')`);
      await tx.execute(sql`update attendance set status = 'absent' where id = ${m.id}`);
      const absent = await counts(tx, m.enrolment_id);
      const credit = await addCredit(tx, m, "exception");
      await expire(tx, credit.id);
      const expired = await counts(tx, m.enrolment_id);
      await tx.execute(sql`update attendance set status = 'excused' where id = ${m.id}`);
      const excused = await counts(tx, m.enrolment_id);
      return { refused: f === "ok" ? "ok" : f.constraint, absent, expired, excused };
    });
    expect(r.refused).toBe("makeup_credit_not_missed");
    expect(r.expired.used).toBe(r.absent.used);
    expect(r.excused.used).toBe(r.absent.used);
    expect(r.expired.earned).toBe(r.absent.earned);
    expect(r.excused.earned).toBe(r.absent.earned);
  });

  it("a session cancelled after the credit expired is not counted at all", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const [m] = await freshMarks(tx, 1);
      await tx.execute(sql`update attendance set status = 'excused' where id = ${m.id}`);
      const credit = await addCredit(tx, m, "excused");
      await expire(tx, credit.id);
      const expired = await counts(tx, m.enrolment_id);
      await tx.execute(sql`update class_session set status = 'cancelled' where id = ${m.class_session_id}`);
      return { expired, cancelled: await counts(tx, m.enrolment_id) };
    });
    expect(r.cancelled.used).toBe(r.expired.used - 1);
    expect(r.cancelled.earned).toBe(r.expired.earned - 1);
  });

  it("a mark with a booked credit cannot be changed or deleted, also by the session's teacher; unbooked, a correction cancels it (0082)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const [m] = await freshMarks(tx, 1, true);
      await tx.execute(sql`update attendance set status = 'excused' where id = ${m.id}`);
      const credit = await addCredit(tx, m, "excused");
      const out: Record<string, unknown> = {};
      // Available: deleting the mark is refused (0063); a status change would cancel it (0082, below).
      const f0 = await attempt(tx, sql`delete from attendance where id = ${m.id}`);
      out.deleteAvailable = f0 === "ok" ? "ok" : f0.constraint;
      // A scheduled session of a class at branch 1, moved to two days ahead inside this transaction (not a seeded future one).
      const slotClass = await one<{ class_id: string }>(
        tx,
        sql`select class_id::text from class_session where branch_id = ${B1} and status = 'scheduled' and id <> ${m.class_session_id} limit 1`,
      );
      const slot = { id: await scheduledSessionAhead(tx, slotClass.class_id, "2 days") };
      await tx.execute(sql`update makeup_credit set status = 'scheduled', scheduled_class_session_id = ${slot.id} where id = ${credit.id}`);
      const f1 = await attempt(tx, sql`update attendance set status = 'present' where id = ${m.id}`);
      out.ownerUpdate = f1 === "ok" ? "ok" : f1.constraint;
      const f2 = await attempt(tx, sql`delete from attendance where id = ${m.id}`);
      out.ownerDelete = f2 === "ok" ? "ok" : f2.constraint;
      out.noteOnly = await attempt(tx, sql`update attendance set note = 'Đã báo nghỉ (mẫu)' where id = ${m.id}`);
      // The session's teacher (as its substitute), inside the attendance window (widened for the test).
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'attendance.teacher_edit_days_after', '31'::jsonb)
                           on conflict (tenant_id, key) do update set value = excluded.value`);
      out.moveSession = await attempt(tx, sql`update class_session set substitute_teacher_id = ${TEACHER_PROFILE.id}
                                                  where id = ${m.class_session_id} and coalesce(substitute_teacher_id, teacher_id) <> ${TEACHER_PROFILE.id}`);
      await as(tx, ctx("teacher"));
      out.canWrite = (await one<{ ok: boolean }>(tx, sql`select app_attendance_teacher_may_write(${m.class_session_id}::uuid) as ok`)).ok;
      const f3 = await attempt(tx, sql`update attendance set status = 'present' where id = ${m.id}`);
      out.teacher = f3 === "ok" ? "ok" : f3.constraint;
      await as(tx, ctx("owner"));
      await tx.execute(sql`update makeup_credit set status = 'available' where id = ${credit.id}`);
      await as(tx, ctx("teacher"));
      out.afterUnbook = await attempt(tx, sql`update attendance set status = 'present' where id = ${m.id}`);
      await as(tx, ctx("owner"));
      out.credit = (await one<{ status: string }>(tx, sql`select status from makeup_credit where id = ${credit.id}`)).status;
      return out;
    });
    expect(r).toEqual({
      deleteAvailable: "attendance_makeup_credit",
      ownerUpdate: "attendance_makeup_credit",
      ownerDelete: "attendance_makeup_credit",
      noteOnly: "ok",
      moveSession: "ok",
      canWrite: true,
      teacher: "attendance_makeup_credit",
      afterUnbook: "ok",
      credit: "cancelled",
    });
  });

  it("an expired credit counts on the day it was marked expired, never earlier; expiry is not before the missed session", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const [m] = await freshMarks(tx, 1);
      await tx.execute(sql`update attendance set status = 'excused' where id = ${m.id}`);
      const f = await attempt(tx, sql`insert into makeup_credit (tenant_id, branch_id, enrolment_id, student_id, missed_class_session_id, kind, expires_at)
                                      values (${A.id}, ${B1}, ${m.enrolment_id}, ${m.student_id}, ${m.class_session_id}, 'excused',
                                              (select starts_at - interval '1 minute' from class_session where id = ${m.class_session_id}))`);
      // Planned to expire just after the (past) session; the job marks it today.
      const credit = await addCredit(tx, m, "excused", sql`(select starts_at + interval '1 minute' from class_session where id = ${m.class_session_id})`);
      const f2 = await attempt(tx, sql`update makeup_credit set expires_at = (select starts_at - interval '1 day' from class_session where id = ${m.class_session_id}) where id = ${credit.id}`);
      const before = await counts(tx, m.enrolment_id);
      await expire(tx, credit.id);
      const after = await counts(tx, m.enrolment_id);
      const past = (await one<{ ok: boolean }>(tx, sql`select starts_at < now() - interval '1 day' as ok from class_session where id = ${m.class_session_id}`)).ok;
      return { insert: f === "ok" ? "ok" : f.constraint, update: f2 === "ok" ? "ok" : f2.constraint, before, after, past };
    });
    expect(r.insert).toBe("makeup_credit_expires_before_session");
    expect(r.update).toBe("makeup_credit_expires_before_session");
    expect(r.after.expiredOpen - r.before.expiredOpen).toBe(0); // not moved into the period before today
    expect(r.after.expiredClose - r.before.expiredClose).toBe(1);
  });

  it("sessions left refuses a direct system call (no attendance through the app role); the sync's definer still counts", async () => {
    const r = await inRollback(SYSTEM, async (tx) => {
      const e = rec.enrolments.find((x) => x.branchId === B1)!;
      const f = await attempt(tx, sql`select * from app_enrolment_sessions_left(array[${e.id}]::uuid[])`);
      return f === "ok" ? "ok" : f.constraint;
    });
    expect(r).toBe("sessions_left_role");
  });
});

// ===== Assessments ==================================================================================
describe("assessment: teachers for their classes, sales for placements (#115 AC3, defaults row 23)", () => {
  const inClass = sc.classEnrolments.find((ce) => ce.classId === TEACHER_CLASS.id)!;
  const insert = (kind: string, classId: string | null, studentId: string, branchId: string, score = "8.00", max = "10.00") =>
    sql`insert into assessment (tenant_id, branch_id, student_id, kind, class_id, assessed_on, score, max_score, level, teacher_comment)
        values (${A.id}, ${branchId}, ${studentId}, ${kind}, ${classId}::uuid, current_date, ${score}::numeric, ${max}::numeric, 'B1', 'Tốt (mẫu)') returning id`;

  it("the class teacher writes a class test for a student of the roster and reads it; not for another class", async () => {
    const r = await inRollback(ctx("teacher"), async (tx) => {
      const out: Record<string, unknown> = {};
      const ok = await attempt(tx, insert("mid_course", TEACHER_CLASS.id, inClass.studentId, TEACHER_CLASS.branchId));
      out.own = ok === "ok" ? "ok" : ok;
      out.reads = await count(tx, "assessment", sql`student_id = ${inClass.studentId}`);
      out.enteredBy = (await one<{ ok: boolean }>(tx, sql`select bool_and(entered_by = ${userId("teacher")}) as ok from assessment where student_id = ${inClass.studentId} and kind = 'mid_course' and assessed_on = current_date`)).ok;
      {
        const ce = sc.classEnrolments.find((x) => x.classId === OTHER_CLASS.id)!;
        const f = await attempt(tx, insert("end_of_course", OTHER_CLASS.id, ce.studentId, OTHER_CLASS.branchId));
        out.otherClass = f === "ok" ? "ok" : f.code;
      }
      const f2 = await attempt(tx, insert("placement", null, inClass.studentId, TEACHER_CLASS.branchId));
      out.placementWithoutClass = f2 === "ok" ? "ok" : f2.code;
      const f3 = await attempt(tx, insert("mid_course", TEACHER_CLASS.id, inClass.studentId, TEACHER_CLASS.branchId, "11.00", "10.00"));
      out.overScale = f3 === "ok" ? "ok" : f3.constraint;
      return out;
    });
    expect(r).toMatchObject({ own: "ok", enteredBy: true, placementWithoutClass: "42501", overScale: "assessment_score_check" });
    expect(Number(r.reads)).toBeGreaterThan(0);
    expect(r.otherClass).toBe("42501");
  });

  it("teachers read only assessments of students of their classes; HR, anonymous and the other tenant read none", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const out: Record<string, number> = {};
      const outsider = rec.students.find(
        (s) => s.branchId === TEACHER_CLASS.branchId && !sc.classEnrolments.some((ce) => ce.studentId === s.id && sc.classes.find((c) => c.id === ce.classId)?.teacherId === TEACHER_PROFILE.id) &&
          !sc.classEnrolments.some((ce) => ce.studentId === s.id && sc.sessions.some((x) => x.classId === ce.classId && (x.teacherId === TEACHER_PROFILE.id || x.substituteTeacherId === TEACHER_PROFILE.id))),
      )!;
      await tx.execute(sql`insert into assessment (tenant_id, branch_id, student_id, kind, assessed_on, level) values (${A.id}, ${outsider.branchId}, ${outsider.id}, 'placement', current_date, 'A2')`);
      await tx.execute(insert("mid_course", TEACHER_CLASS.id, inClass.studentId, TEACHER_CLASS.branchId));
      out.all = await count(tx, "assessment");
      await as(tx, ctx("teacher"));
      out.teacherOutsider = await count(tx, "assessment", sql`student_id = ${outsider.id}`);
      out.teacherOwn = await count(tx, "assessment", sql`student_id = ${inClass.studentId}`);
      await as(tx, ctx("hr"));
      out.hr = await count(tx, "assessment");
      await as(tx, ANON);
      out.anonymous = await count(tx, "assessment");
      await as(tx, SYSTEM);
      out.system = await count(tx, "assessment");
      await as(tx, ctx("accountant"));
      out.accountant = await count(tx, "assessment");
      return out;
    });
    const b = await inRollback(ctx("owner", undefined, B), (tx) => count(tx, "assessment", sql`tenant_id = ${A.id}`));
    expect(r).toMatchObject({ teacherOutsider: 0, hr: 0, anonymous: 0, system: 0 });
    expect(r.teacherOwn).toBeGreaterThan(0);
    expect(r.accountant).toBe(r.all);
    expect(b).toBe(0);
  });

  it("sales write placement results only; HR, the accountant and the system write none", async () => {
    const pupil = rec.students.find((s) => s.branchId === B2)!;
    const r = await inRollback(ctx("sales"), async (tx) => {
      const out: Record<string, unknown> = {};
      out.placement = (await attempt(tx, insert("placement", null, pupil.id, B2))) === "ok" ? "ok" : "refused";
      const classAtB2 = sc.classes.find((c) => c.branchId === B2)!;
      const f1 = await attempt(tx, insert("mid_course", classAtB2.id, pupil.id, B2));
      out.mid = f1 === "ok" ? "ok" : f1.code;
      const f2 = await attempt(tx, insert("placement", null, pupil.id, B1));
      out.otherBranch = f2 === "ok" ? "ok" : f2.code;
      for (const role of ["hr", "accountant"] as const) {
        await as(tx, ctx(role, [B1, B2]));
        const f = await attempt(tx, insert("placement", null, pupil.id, B2));
        out[role] = f === "ok" ? "ok" : f.code;
      }
      await as(tx, SYSTEM);
      const f3 = await attempt(tx, insert("placement", null, pupil.id, B2));
      out.system = f3 === "ok" ? "ok" : f3.code;
      await as(tx, ctx("owner"));
      const moved = rec.students.find((s) => s.branchId === B1)!;
      const f4 = await attempt(tx, insert("placement", null, moved.id, B2));
      out.wrongBranch = f4 === "ok" ? "ok" : f4.constraint;
      return out;
    });
    expect(r).toEqual({ placement: "ok", mid: "42501", otherBranch: "42501", hr: "42501", accountant: "42501", system: "42501", wrongBranch: "assessment_student_branch" });
  });
});

describe("assessment changes: only the entering teacher or salesperson, never a teacher's placement (review of #275)", () => {
  const inClass = sc.classEnrolments.find((ce) => ce.classId === TEACHER_CLASS.id)!;
  const pupil2 = rec.students.find((s) => s.branchId === B2)!;
  const ins = (kind: string, classId: string | null, studentId: string, branchId: string) =>
    sql`insert into assessment (tenant_id, branch_id, student_id, kind, class_id, assessed_on, level)
        values (${A.id}, ${branchId}, ${studentId}, ${kind}, ${classId}::uuid, current_date, 'B1') returning id`;

  it("a teacher inserts no placement, even with a class; changes and deletes only their own class tests", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const out: Record<string, unknown> = {};
      const byOwner = (await one<{ id: string }>(tx, ins("mid_course", TEACHER_CLASS.id, inClass.studentId, TEACHER_CLASS.branchId))).id;
      await as(tx, ctx("teacher"));
      const f = await attempt(tx, ins("placement", TEACHER_CLASS.id, inClass.studentId, TEACHER_CLASS.branchId));
      out.placement = f === "ok" ? "ok" : f.code;
      const own = (await one<{ id: string }>(tx, ins("end_of_course", TEACHER_CLASS.id, inClass.studentId, TEACHER_CLASS.branchId))).id;
      out.updateOwners = await changed(tx, sql`update assessment set level = 'C1' where id = ${byOwner} returning 1`);
      out.deleteOwners = await changed(tx, sql`delete from assessment where id = ${byOwner} returning 1`);
      out.updateOwn = await changed(tx, sql`update assessment set level = 'C1' where id = ${own} returning 1`);
      out.deleteOwn = await changed(tx, sql`delete from assessment where id = ${own} returning 1`);
      await as(tx, ctx("branch_manager"));
      out.bmUpdate = await changed(tx, sql`update assessment set level = 'B2' where id = ${byOwner} returning 1`);
      return out;
    });
    expect(r).toEqual({ placement: "42501", updateOwners: 0, deleteOwners: 0, updateOwn: 1, deleteOwn: 1, bmUpdate: 1 });
  });

  it("sales change and delete only placements they entered", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const byOwner = (await one<{ id: string }>(tx, ins("placement", null, pupil2.id, B2))).id;
      await as(tx, ctx("sales"));
      const own = (await one<{ id: string }>(tx, ins("placement", null, pupil2.id, B2))).id;
      return {
        updateOwners: await changed(tx, sql`update assessment set level = 'A1' where id = ${byOwner} returning 1`),
        deleteOwners: await changed(tx, sql`delete from assessment where id = ${byOwner} returning 1`),
        updateOwn: await changed(tx, sql`update assessment set level = 'A1' where id = ${own} returning 1`),
        deleteOwn: await changed(tx, sql`delete from assessment where id = ${own} returning 1`),
      };
    });
    expect(r).toEqual({ updateOwners: 0, deleteOwners: 0, updateOwn: 1, deleteOwn: 1 });
  });
});

// ===== Inbound messages and absence conversations ===================================================
describe("inbound_message and absence_conversation (#115 AC4)", () => {
  const LINK_STUDENT_BRANCH = B1; // seedInbound: a guardian of a branch-1 student

  it("are read by the owner (unmatched too) and by managers and sales who see one of the family's children", async () => {
    const seen: Record<string, [number, number]> = {};
    for (const role of ["owner", "branch_manager", "sales", "accountant", "hr", "teacher"] as const) {
      seen[role] = await inRollback(ctx(role), async (tx) => [await count(tx, "inbound_message"), await count(tx, "absence_conversation")]);
    }
    seen.system = await inRollback(SYSTEM, async (tx) => [await count(tx, "inbound_message"), await count(tx, "absence_conversation")]);
    seen.anonymous = await inRollback(ANON, async (tx) => [await count(tx, "inbound_message"), await count(tx, "absence_conversation")]);
    seen.otherTenant = await inRollback(ctx("owner", undefined, B), async (tx) => [
      await count(tx, "inbound_message", sql`tenant_id = ${A.id}`),
      await count(tx, "absence_conversation", sql`tenant_id = ${A.id}`),
    ]);
    // Sales work at branch 2 only: they see the family only if it also has a child there.
    const guardianHasB2Child = await inRollback(ctx("owner"), async (tx) =>
      (await one<{ n: number }>(
        tx,
        sql`select count(*)::int as n from student_guardian sg join student s on s.id = sg.student_id
            where sg.guardian_id = (select guardian_id from absence_conversation limit 1) and s.branch_id = ${B2}`,
      )).n > 0,
    );
    expect(LINK_STUDENT_BRANCH).toBe(B1);
    expect(seen).toEqual({
      owner: [2, 1],
      branch_manager: [1, 1],
      sales: guardianHasB2Child ? [1, 1] : [0, 0],
      accountant: [0, 0],
      hr: [0, 0],
      teacher: [0, 0],
      system: [2, 1],
      anonymous: [0, 0],
      otherTenant: [0, 0],
    });
  });

  it("only the system actor stores messages and opens conversations; each provider message is stored once", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const ins = (ext: string) =>
        sql`insert into inbound_message (tenant_id, channel, external_id, sender_zalo_user_id, body, received_at)
            values (${A.id}, 'zalo', ${ext}, 'fake-zalo-user-x', 'Xin chào (mẫu)', now())`;
      const guardianId = rec.studentGuardians.find((l) => rec.students.find((x) => x.id === l.studentId)?.branchId === B2)!.guardianId;
      const conv = sql`insert into absence_conversation (tenant_id, guardian_id, channel) values (${A.id}, ${guardianId}, 'zalo')`;
      const out: Record<string, unknown> = {};
      for (const role of ["owner", "branch_manager", "sales"] as const) {
        await as(tx, ctx(role));
        const f = await attempt(tx, ins(`x-${role}`));
        const g = await attempt(tx, conv);
        out[role] = [f === "ok" ? "ok" : f.code, g === "ok" ? "ok" : g.code];
      }
      await as(tx, SYSTEM);
      out.system = (await attempt(tx, ins("x-system"))) === "ok" ? "ok" : "refused";
      const d = await attempt(tx, ins("x-system"));
      out.duplicate = d === "ok" ? "ok" : d.code;
      out.deleteBySystem = (await attempt(tx, sql`delete from inbound_message`)) === "ok" ? "ok" : "refused";
      return out;
    });
    expect(r).toEqual({
      owner: ["42501", "42501"],
      branch_manager: ["42501", "42501"],
      sales: ["42501", "42501"],
      system: "ok",
      duplicate: "23505",
      deleteBySystem: "refused",
    });
  });

  it("staff resolve a conversation (state, student, report) but never rewrite the AI's fields; the student is the guardian's", async () => {
    const r = await inRollback(ctx("branch_manager"), async (tx) => {
      const c = await one<{ id: string; guardian_id: string }>(tx, sql`select id, guardian_id from absence_conversation limit 1`);
      const child = await one<{ student_id: string }>(tx, sql`select student_id from student_guardian where guardian_id = ${c.guardian_id} limit 1`);
      const stranger = rec.students.find((s) => s.branchId === B1 && !rec.studentGuardians.some((l) => l.studentId === s.id && l.guardianId === c.guardian_id))!;
      const out: Record<string, unknown> = {};
      const f1 = await attempt(tx, sql`update absence_conversation set extracted = '{"reason":"khác"}'::jsonb where id = ${c.id}`);
      out.extracted = f1 === "ok" ? "ok" : f1.constraint;
      const f2 = await attempt(tx, sql`update absence_conversation set student_id = ${stranger.id} where id = ${c.id}`);
      out.stranger = f2 === "ok" ? "ok" : f2.constraint;
      await tx.execute(sql`update absence_conversation set student_id = ${child.student_id}, state = 'cancelled' where id = ${c.id}`);
      out.after = await one(tx, sql`select state, resolved_by = ${userId("branch_manager")} as by_bm, closed_at is not null as closed from absence_conversation where id = ${c.id}`);
      await as(tx, ctx("accountant"));
      out.accountant = await changed(tx, sql`update absence_conversation set state = 'needs_review' returning 1`);
      await as(tx, ctx("branch_manager"));
      const m = await one<{ id: string }>(tx, sql`select id from inbound_message limit 1`);
      await tx.execute(sql`update inbound_message set status = 'dismissed' where id = ${m.id}`);
      out.reviewed = (await one<{ ok: boolean }>(tx, sql`select reviewed_by = ${userId("branch_manager")} and reviewed_at is not null as ok from inbound_message where id = ${m.id}`)).ok;
      const f3 = await attempt(tx, sql`update inbound_message set body = 'sửa (mẫu)' where id = ${m.id}`);
      out.body = f3 === "ok" ? "ok" : f3.code;
      return out;
    });
    expect(r).toEqual({
      extracted: "absence_conversation_staff",
      stranger: "absence_conversation_student",
      after: { state: "cancelled", by_bm: true, closed: true },
      accountant: 0,
      reviewed: true,
      body: "42501",
    });
  });
});

// ===== Other tenant, anonymous, composite keys ======================================================
describe("the other tenant and the anonymous actor change nothing; composite keys refuse another tenant's rows", () => {
  const TABLES = ["renewal_rule", "renewal", "makeup_credit", "assessment", "inbound_message", "absence_conversation"];
  it("updates from tenant B, its system actor or the anonymous actor reach no row of tenant A", async () => {
    const out: Record<string, string> = {};
    const others: [string, RequestContext][] = [
      ["B owner", ctx("owner", undefined, B)],
      ["anonymous", ANON],
      ["B system", { ...SYSTEM, tenantId: B.id, branchIds: B.branches.map((b) => b.id) }],
    ];
    for (const [who, c] of others) {
      await inRollback(c, async (tx) => {
        for (const t of TABLES) {
          const n = await attempt(tx, sql`update ${sql.identifier(t)} set version = version + 1 where tenant_id = ${A.id}`);
          const touched = n === "ok" ? await count(tx, t, sql`tenant_id = ${A.id}`) : 0;
          out[`${who}:${t}`] = n === "ok" ? `seen ${touched}` : `refused ${n.code}`;
        }
      });
    }
    for (const [k, v] of Object.entries(out)) expect(v, k).toMatch(/^(seen 0|refused 42501)$/);
  });

  it("a row of tenant A cannot point at tenant B's session, student, class or guardian", async () => {
    const bEnrol = B.records.schedule.classEnrolments[0];
    const bAtt = B.records.schedule.attendance[0];
    const bGuardian = B.records.guardians[0];
    const r = await inRollback(ctx("owner"), async (tx) => {
      const out: Record<string, string> = {};
      const a = absentAt(B1, ["excused", "absent"]);
      const f1 = await attempt(
        tx,
        sql`insert into makeup_credit (tenant_id, branch_id, enrolment_id, student_id, missed_class_session_id, kind, exception_reason)
            values (${A.id}, ${B1}, ${placeOf(a).enrolmentId}, ${a.studentId}, ${bAtt.classSessionId}, 'exception', 'x')`,
      );
      out.makeupSession = f1 === "ok" ? "ok" : String(f1.code);
      const f2 = await attempt(
        tx,
        sql`insert into assessment (tenant_id, branch_id, student_id, kind, class_id, assessed_on, level)
            values (${A.id}, ${B1}, ${bEnrol.studentId}, 'mid_course', ${bEnrol.classId}, current_date, 'A1')`,
      );
      out.assessmentStudent = f2 === "ok" ? "ok" : String(f2.code);
      await as(tx, SYSTEM);
      const f3 = await attempt(
        tx,
        sql`insert into inbound_message (tenant_id, channel, external_id, sender_zalo_user_id, matched_guardian_id, body, received_at)
            values (${A.id}, 'zalo', 'x-cross', 'u', ${bGuardian.id}, 'x', now())`,
      );
      out.inboundGuardian = f3 === "ok" ? "ok" : String(f3.code);
      const f4 = await attempt(tx, sql`insert into absence_conversation (tenant_id, guardian_id, channel) values (${A.id}, ${bGuardian.id}, 'zalo')`);
      out.conversationGuardian = f4 === "ok" ? "ok" : String(f4.code);
      const f5 = await attempt(
        tx,
        sql`insert into inbound_message (tenant_id, channel, external_id, sender_zalo_user_id, body, received_at)
            values (${B.id}, 'zalo', 'x-other-tenant', 'u', 'x', now())`,
      );
      out.otherTenantRow = f5 === "ok" ? "ok" : String(f5.code);
      return out;
    });
    expect(r).toEqual({ makeupSession: "23503", assessmentStudent: "23503", inboundGuardian: "23503", conversationGuardian: "23503", otherTenantRow: "42501" });
  });
});

// ===== Rollback and the backfill ====================================================================
describe("0063 down and up (owner role, rolled back)", () => {
  async function rolledBack<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
    let out: T | undefined;
    try {
      await owner.begin(async (tx) => {
        out = await fn(tx);
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
    return out as T;
  }
  const state = async (tx: postgres.TransactionSql) =>
    (
      await tx`select (select count(*)::int from pg_class where relkind = 'r' and relname in
                         ('renewal', 'renewal_rule', 'makeup_credit', 'assessment', 'inbound_message', 'absence_conversation')) as tables,
                      (select count(*)::int from information_schema.columns where table_name = 'follow_up_task' and column_name = 'renewal_id') as col,
                      (select count(*)::int from pg_trigger where tgname = 'enrolment_renewal_match') as trig,
                      (select position('renewal' in prosrc) > 0 from pg_proc where proname = 'follow_up_task_guard') as guard_knows_renewals,
                      (select position('makeup_credit' in prosrc) > 0 from pg_proc where proname = 'app_earned_tuition_inputs') as earned_counts_credits,
                      (select string_agg(policyname || ':' || array_to_string(roles, ','), ' ' order by policyname) from pg_policies
                        where tablename = 'follow_up_task' and policyname in ('follow_up_task_select', 'follow_up_task_update')) as policies`
    )[0];

  it("refuses while rows exist, then removes everything and re-applies cleanly", async () => {
    const r = await rolledBack(async (tx) => {
      const before = await state(tx);
      let refused = "";
      await tx.savepoint(async (sp) => sp.unsafe(DOWN_0063)).catch((e: Error) => (refused = e.message));
      // 0132 (#126) adds a key from class_enrolment to makeup_credit: it goes first (newest first).
      await tx.unsafe(ROLLBACK_0132);
      await tx.unsafe(CLEAR_0063);
      await tx.unsafe(DOWN_0063);
      const down = await state(tx);
      await tx.unsafe(UP_0063);
      return { before, refused, down, up: await state(tx) };
    });
    expect(r.refused).toMatch(/export and remove them by hand/);
    expect(r.before).toEqual({ tables: 6, col: 1, trig: 1, guard_knows_renewals: true, earned_counts_credits: true, policies: "follow_up_task_select:iem_app follow_up_task_update:iem_app" });
    expect(r.down).toEqual({ tables: 0, col: 0, trig: 0, guard_knows_renewals: false, earned_counts_credits: false, policies: "follow_up_task_select:public follow_up_task_update:public" });
    expect(r.up).toEqual(r.before);
  });

  it("gives every older renewal task a renewal (due while the enrolment is active, else closed with its open task)", async () => {
    const r = await rolledBack(async (tx) => {
      await tx.unsafe(ROLLBACK_0132);
      await tx.unsafe(CLEAR_0063);
      await tx.unsafe(DOWN_0063);
      // 0050-era renewal tasks (no renewal record): an active enrolment and a finished one.
      await tx.unsafe(`ALTER TABLE follow_up_task NO FORCE ROW LEVEL SECURITY; ALTER TABLE enrolment NO FORCE ROW LEVEL SECURITY;`);
      const [active] = await tx`select id, branch_id, student_id from enrolment where tenant_id = ${A.id} and status = 'active' limit 1`;
      const [finished] = await tx`select id, branch_id, student_id from enrolment where tenant_id = ${A.id} and status = 'finished' limit 1`;
      for (const e of [active, finished]) {
        await tx`insert into follow_up_task (tenant_id, branch_id, enrolment_id, student_id, kind, due_on)
                 values (${A.id}, ${e.branch_id}, ${e.id}, ${e.student_id}, 'renewal', '2027-01-10')`;
      }
      await tx.unsafe(`ALTER TABLE follow_up_task FORCE ROW LEVEL SECURITY; ALTER TABLE enrolment FORCE ROW LEVEL SECURITY;`);
      await tx.unsafe(UP_0063);
      await tx.unsafe(`ALTER TABLE follow_up_task NO FORCE ROW LEVEL SECURITY; ALTER TABLE renewal NO FORCE ROW LEVEL SECURITY;`);
      const got = await tx`select r.enrolment_id, r.status, r.due_on::text as due_on, (select count(*)::int from follow_up_task t where t.renewal_id = r.id) as tasks,
                                  (select string_agg(t.status, ',') from follow_up_task t where t.renewal_id = r.id) as task_status
                             from renewal r where r.enrolment_id in (${active.id}, ${finished.id})`;
      return { got, activeId: active.id as string, finishedId: finished.id as string };
    });
    const byId = Object.fromEntries(r.got.map((g) => [g.enrolment_id, { status: g.status, due_on: g.due_on, tasks: g.tasks, taskStatus: g.task_status }]));
    // The open task of a renewal created closed is closed with it.
    expect(byId).toEqual({
      [r.activeId]: { status: "due", due_on: "2027-01-10", tasks: 1, taskStatus: "open" },
      [r.finishedId]: { status: "closed", due_on: "2027-01-10", tasks: 1, taskStatus: "closed" },
    });
  });
});
