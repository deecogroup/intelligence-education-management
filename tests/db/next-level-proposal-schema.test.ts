// Next-level proposal (issue #146, migration 0125; defaults rows 70, 290-295): the schema the #146
// service writes through. Runs as the APP role (rollback as the owner role), every case in a
// rolled-back transaction. Tenant A: the branch manager works at branch 1, sales at branch 2.
// - class.preceding_class_id: same branch (composite key), not itself, one live next-level class
//   per class, never changed after insert (class_preceding_guard).
// - app_renewal_open_next_level: owner and branch managers only; opens a renewal (due reason
//   next_level) for an enrolment without one, with a renewal task, leaves an existing renewal
//   alone, refuses an enrolment the caller cannot write renewals for and a next course not offered
//   at the branch; idempotent.
// - class.next_level_confirmed is an audit action; the rollback refuses, then removes and restores.
// The proposal itself (computed on read), the confirm flow and the permission map are TypeScript and
// are tested with the #146 service (builder).
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";
import { REAPPLY_0120, ROLLBACK_0120 } from "./rollback-0120";
import { REAPPLY_0122, ROLLBACK_0122 } from "./rollback-0122";
import { DOWN_0124, REAPPLY_0124, ROLLBACK_0124, UP_0124 } from "./rollback-0124";
import { CLEAR_0125, DOWN_0125, REAPPLY_0125, ROLLBACK_0125, UP_0125 } from "./rollback-0125";
import { REAPPLY_0129, ROLLBACK_0129 } from "./rollback-0129";
import { endEnrolment } from "./end-enrolment";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const rec = A.records;
const STARTERS = rec.courses.find((c) => c.billingUnit === "sessions" && c.branchIds.includes(B1) && c.branchIds.includes(B2))!;
const NEXT_B1 = rec.courses.find((c) => c.id !== STARTERS.id && c.branchIds.includes(B1) && !c.branchIds.includes(B2))!;
const [T1] = rec.schedule.teachers;
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctxOf = (role: StaffRole): RequestContext => ({
  actorType: "user",
  tenantId: A.id,
  userId: user(role).id,
  role,
  branchIds: role === "owner" ? A.branches.map((b) => b.id) : user(role).branchIds,
});
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    ctxOf("owner"),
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
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
const one = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await rows<T>(tx, q))[0];
type PgErr = { code?: string; constraint?: string };
async function failure(tx: Tx, q: ReturnType<typeof sql>): Promise<PgErr> {
  try {
    await tx.transaction((sp) => sp.execute(q));
  } catch (e) {
    const err = e as { cause?: { code?: string; constraint_name?: string }; code?: string; constraint_name?: string };
    const c = err.cause ?? err;
    return { code: c.code, constraint: c.constraint_name };
  }
  throw new Error("expected the statement to fail");
}

let seq = 0;
const tag = () => `KT146-${Date.now().toString(36)}-${++seq}`;
async function newClass(tx: Tx, branch: string, preceding: string | null = null, course = STARTERS.id): Promise<string> {
  const c = await one<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, start_date, max_students, preceding_class_id)
        values (${A.id}, ${branch}, ${course}, ${tag()}, 'Lớp Kiểm Thử Lên Lớp (Mẫu)', ${T1.id}, '2027-01-04', 12, ${preceding}::uuid) returning id`,
  );
  return c.id;
}
/** A new fake student of `branchId` with an active manual enrolment of `courseId` (price included), as the owner. */
async function enrol(tx: Tx, branchId: string, courseId = STARTERS.id, studentId?: string, startOffset = 0) {
  let sid = studentId;
  if (!sid) {
    const c = tag();
    sid = (await one<{ id: string }>(tx, sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${branchId}, ${c}, ${`Học Viên Mẫu ${c}`}) returning id`)).id;
  }
  const e = await one<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, salesperson_user_id)
        values (${A.id}, ${branchId}, ${sid}, ${courseId}, (current_date + ${startOffset}::integer), 24, ${user("sales").id}) returning id`,
  );
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, list_price_vnd, agreed_price_vnd, created_by)
                       values (${A.id}, ${branchId}, ${e.id}, (select f.fee_vnd from course_fee f where f.course_id = ${courseId} and f.branch_id = ${branchId}),
                               (select f.fee_vnd from course_fee f where f.course_id = ${courseId} and f.branch_id = ${branchId}), ${user("owner").id})`);
  return { enrolmentId: e.id, studentId: sid };
}
const open = (ids: string[], next: string | null = NEXT_B1.id) =>
  sql`select renewal_id::text, follow_up_task_id::text, enrolment_id::text, change
        from app_renewal_open_next_level(${`{${ids.join(",")}}`}::uuid[], ${next}::uuid) order by change, enrolment_id`;

describe("class.preceding_class_id", () => {
  it("links a class at the same branch, once per live class, never itself, and never changes", async () => {
    const out = await inRollback(async (tx) => {
      await setRequestContext(tx, ctxOf("branch_manager"));
      const prev = await newClass(tx, B1);
      const next = await newClass(tx, B1, prev, NEXT_B1.id);
      const second = await failure(tx, sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, start_date, max_students, preceding_class_id)
        values (${A.id}, ${B1}, ${NEXT_B1.id}, ${tag()}, 'Lớp Kiểm Thử (Mẫu)', ${T1.id}, '2027-01-04', 12, ${prev})`);
      await tx.execute(sql`update class set status = 'cancelled' where id = ${next}`);
      const again = await newClass(tx, B1, prev, NEXT_B1.id);
      const changed = await failure(tx, sql`update class set preceding_class_id = null where id = ${again}`);
      const self = await failure(tx, sql`update class set preceding_class_id = id where id = ${prev}`);
      await setRequestContext(tx, ctxOf("owner"));
      const fresh = await newClass(tx, B1);
      const otherBranch = await failure(tx, sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, start_date, max_students, preceding_class_id)
        values (${A.id}, ${B2}, ${STARTERS.id}, ${tag()}, 'Lớp Kiểm Thử (Mẫu)', ${T1.id}, '2027-01-04', 12, ${fresh})`);
      const selfInsert = await failure(tx, sql`insert into class (id, tenant_id, branch_id, course_id, code, name, teacher_id, start_date, max_students, preceding_class_id)
        values ('00000000-0000-4000-8000-000000000146', ${A.id}, ${B1}, ${STARTERS.id}, ${tag()}, 'Lớp Kiểm Thử (Mẫu)', ${T1.id}, '2027-01-04', 12, '00000000-0000-4000-8000-000000000146')`);
      // Other columns still update (the guard fires on preceding_class_id only).
      await tx.execute(sql`update class set name = 'Lớp Kiểm Thử Đổi Tên (Mẫu)' where id = ${again}`);
      const [{ links }] = await rows<{ links: number }>(tx, sql`select count(*)::int as links from class where preceding_class_id = ${prev}`);
      return { second, changed, self, otherBranch, selfInsert, links };
    });
    expect(out.second).toEqual({ code: "23505", constraint: "class_tenant_preceding_class_key" });
    expect(out.changed).toEqual({ code: "23514", constraint: "class_preceding_immutable" });
    expect(out.self).toEqual({ code: "23514", constraint: "class_preceding_immutable" });
    expect(out.otherBranch).toEqual({ code: "23503", constraint: "class_preceding_class_fk" });
    expect(out.selfInsert.code).toMatch(/^(23514|23503)$/);
    expect(out.links).toBe(2); // the cancelled one and the live one
  });
});

describe("app_renewal_open_next_level", () => {
  it("opens a next_level renewal with a task for the credited salesperson's branch rule, once", async () => {
    const out = await inRollback(async (tx) => {
      const a = await enrol(tx, B1);
      const b = await enrol(tx, B1);
      await setRequestContext(tx, ctxOf("branch_manager"));
      const first = await rows<{ change: string; enrolment_id: string; follow_up_task_id: string | null }>(tx, open([a.enrolmentId, b.enrolmentId, a.enrolmentId]));
      const r = await rows<{ due_reason: string; status: string; next_course_id: string; due_on: string; today: string; salesperson_user_id: string }>(
        tx,
        sql`select r.due_reason, r.status, r.next_course_id::text, r.due_on::text, (now() at time zone 'Asia/Ho_Chi_Minh')::date::text as today,
                   r.salesperson_user_id::text
              from renewal r where r.enrolment_id in (${a.enrolmentId}, ${b.enrolmentId})`,
      );
      const t = await rows<{ assigned_user_id: string | null; kind: string; status: string }>(
        tx,
        sql`select t.assigned_user_id::text, t.kind, t.status from follow_up_task t
              join renewal r on r.id = t.renewal_id where r.enrolment_id in (${a.enrolmentId}, ${b.enrolmentId})`,
      );
      const second = await rows(tx, open([a.enrolmentId, b.enrolmentId]));
      return { first, r, t, second };
    });
    expect(out.first.map((x) => x.change).sort()).toEqual(["created", "created", "task", "task"]);
    expect(out.r).toHaveLength(2);
    for (const r of out.r) {
      expect(r).toMatchObject({ due_reason: "next_level", status: "due", next_course_id: NEXT_B1.id, salesperson_user_id: user("sales").id });
      expect(r.due_on).toBe(r.today);
    }
    // Sales works at branch 2 only, so the task goes to the branch-1 manager (app_renewal_sync's rule).
    expect(out.t).toEqual([
      { assigned_user_id: user("branch_manager").id, kind: "renewal", status: "open" },
      { assigned_user_id: user("branch_manager").id, kind: "renewal", status: "open" },
    ]);
    expect(out.second).toEqual([]);
  });

  it("leaves an existing renewal as it is; a student already enrolled in the next course is renewed at once", async () => {
    const out = await inRollback(async (tx) => {
      // An existing renewal from the daily sync (rule reached), naming no next course.
      await tx.execute(sql`insert into renewal_rule (tenant_id, branch_id, course_id, sessions_left_threshold)
                           values (${A.id}, ${B1}, ${STARTERS.id}, 100)
                           on conflict (tenant_id, course_id, branch_id) do update set sessions_left_threshold = 100, days_before_end = null, next_course_id = null`);
      const a = await enrol(tx, B1);
      await setRequestContext(tx, SYSTEM);
      await tx.execute(sql`select * from app_renewal_sync(null)`);
      await setRequestContext(tx, ctxOf("owner"));
      const before = await one<{ id: string; version: number; next_course_id: string | null; due_reason: string }>(
        tx,
        sql`select id, version, next_course_id::text, due_reason from renewal where enrolment_id = ${a.enrolmentId}`,
      );
      // Already enrolled in the next course, later than the current enrolment.
      const b = await enrol(tx, B1);
      await enrol(tx, B1, NEXT_B1.id, b.studentId, 30);
      await tx.execute(sql`set constraints enrolment_renewal_match immediate`);
      await setRequestContext(tx, ctxOf("branch_manager"));
      const changes = await rows<{ change: string; enrolment_id: string }>(tx, open([a.enrolmentId, b.enrolmentId]));
      const after = await one<{ id: string; version: number; next_course_id: string | null; due_reason: string }>(
        tx,
        sql`select id, version, next_course_id::text, due_reason from renewal where enrolment_id = ${a.enrolmentId}`,
      );
      const rb = await one<{ status: string; due_reason: string }>(tx, sql`select status, due_reason from renewal where enrolment_id = ${b.enrolmentId}`);
      return { before, after, changes, rb, b: b.enrolmentId };
    });
    expect(out.before.due_reason).toBe("sessions_left");
    expect(out.after).toEqual(out.before);
    expect(out.changes).toEqual([{ change: "renewed", enrolment_id: out.b, renewal_id: expect.any(String), follow_up_task_id: null }]);
    expect(out.rb).toEqual({ status: "renewed", due_reason: "next_level" });
  });

  it("refuses every role but the owner and branch managers, and the system actor", async () => {
    const out = await inRollback(async (tx) => {
      const a = await enrol(tx, B1);
      const res: Record<string, PgErr> = {};
      for (const role of ["sales", "accountant", "hr", "teacher"] as StaffRole[]) {
        await setRequestContext(tx, ctxOf(role));
        res[role] = await failure(tx, open([a.enrolmentId]));
      }
      await setRequestContext(tx, SYSTEM);
      res.system = await failure(tx, open([a.enrolmentId]));
      await setRequestContext(tx, ctxOf("owner"));
      const [{ n }] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from renewal where enrolment_id = ${a.enrolmentId}`);
      return { res, n };
    });
    for (const k of ["sales", "accountant", "hr", "teacher", "system"]) {
      expect(out.res[k], k).toEqual({ code: "42501", constraint: "renewal_next_level_role" });
    }
    expect(out.n).toBe(0);
  });

  it("refuses another branch's or tenant's enrolment, a cancelled one, a next course not offered there, and bad input", async () => {
    const out = await inRollback(async (tx) => {
      const atB2 = await enrol(tx, B2);
      const cancelled = await enrol(tx, B1);
      await tx.execute(endEnrolment(cancelled.enrolmentId, "cancelled"));
      const ok = await enrol(tx, B1);
      await setRequestContext(tx, ctxOf("branch_manager")); // branch 1 only
      const otherBranch = await failure(tx, open([ok.enrolmentId, atB2.enrolmentId]));
      const cancelledErr = await failure(tx, open([cancelled.enrolmentId]));
      const otherTenant = await failure(tx, open([B.records.enrolments[0].id]));
      const unknown = await failure(tx, open(["00000000-0000-4000-8000-000000000000"]));
      await setRequestContext(tx, ctxOf("owner"));
      const notOffered = await failure(tx, open([atB2.enrolmentId])); // NEXT_B1 is not offered at branch 2
      const empty = await failure(tx, open([]));
      const noCourse = await failure(tx, open([ok.enrolmentId], null));
      const tooMany = await failure(
        tx,
        sql`select * from app_renewal_open_next_level(array(select gen_random_uuid() from generate_series(1, 101)), ${NEXT_B1.id}::uuid)`,
      );
      const [{ n }] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from renewal where enrolment_id = ${ok.enrolmentId}`);
      return { otherBranch, cancelledErr, otherTenant, unknown, notOffered, empty, noCourse, tooMany, n };
    });
    const enrolmentErr = { code: "23514", constraint: "renewal_next_level_enrolment" };
    expect(out.otherBranch).toEqual(enrolmentErr);
    expect(out.cancelledErr).toEqual(enrolmentErr);
    expect(out.otherTenant).toEqual(enrolmentErr);
    expect(out.unknown).toEqual(enrolmentErr);
    expect(out.notOffered).toEqual({ code: "23514", constraint: "renewal_next_course_branch" });
    const input = { code: "22023", constraint: "renewal_next_level_input" };
    expect(out.empty).toEqual(input);
    expect(out.noCourse).toEqual(input);
    expect(out.tooMany).toEqual(input);
    expect(out.n).toBe(0); // a refused call opens nothing
  });

  it("is a definer owned by the owner role, executable by the app, with a fixed search_path", async () => {
    const [r] = await inRollback((tx) =>
      rows<{ definer: boolean; owner: string; app: boolean; path: string[] }>(
        tx,
        sql`select p.prosecdef as definer, pg_get_userbyid(p.proowner) as owner,
                   has_function_privilege('iem_app', p.oid, 'execute') as app, p.proconfig as path
              from pg_proc p where p.oid = 'public.app_renewal_open_next_level(uuid[], uuid)'::regprocedure`,
      ),
    );
    expect(r).toEqual({ definer: true, owner: "iem_owner", app: true, path: ["search_path=pg_catalog, public, pg_temp"] });
  });
});

describe("rollback of 0125", () => {
  const state = async (tx: postgres.TransactionSql) =>
    (
      await tx<{ column: boolean; fn: boolean; guard: boolean; action: boolean; reason: boolean; older: boolean }[]>`
        select exists (select 1 from information_schema.columns where table_name = 'class' and column_name = 'preceding_class_id') as column,
               exists (select 1 from pg_proc where proname = 'app_renewal_open_next_level') as fn,
               exists (select 1 from pg_trigger where tgname = 'class_preceding_guard') as guard,
               (select pg_get_constraintdef(oid) like '%''class.next_level_confirmed''%' from pg_constraint where conname = 'audit_log_action_check') as action,
               (select pg_get_constraintdef(oid) like '%''next_level''%' from pg_constraint where conname = 'renewal_due_reason_check') as reason,
               (select pg_get_constraintdef(oid) like '%''class.opening_confirmed''%' from pg_constraint where conname = 'audit_log_action_check') as older`
    )[0];

  it("refuses while #146 audit entries or next_level renewals exist, then removes everything; REAPPLY_0125 restores it", async () => {
    const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    class Done extends Error {}
    let out: Record<string, unknown> | undefined;
    try {
      await pg.begin(async (tx) => {
        const before = await state(tx);
        const o = ctxOf("owner");
        await tx`select set_config('app.tenant_id', ${A.id}, true), set_config('app.actor_type', 'user', true),
                        set_config('app.user_id', ${o.userId}, true), set_config('app.role', 'owner', true),
                        set_config('app.branch_ids', ${o.branchIds.join(",")}, true)`;
        const [s] = await tx<{ id: string }[]>`insert into student (tenant_id, branch_id, student_code, full_name)
          values (${A.id}, ${B1}, ${tag()}, 'Học Viên Kiểm Thử (Mẫu)') returning id`;
        const [e] = await tx<{ id: string }[]>`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased)
          values (${A.id}, ${B1}, ${s.id}, ${STARTERS.id}, current_date, 24) returning id`;
        await tx`select * from app_renewal_open_next_level(${`{${e.id}}`}::uuid[], ${NEXT_B1.id}::uuid)`;
        // #146 audit entries other files committed would make the down refuse for the audit reason first.
        await tx`alter table audit_log no force row level security`;
        await tx`delete from audit_log where action = 'class.next_level_confirmed'`;
        await tx`alter table audit_log force row level security`;
        const refusedRenewal = await tx
          .savepoint((sp) => sp.unsafe(DOWN_0125))
          .then(() => "ran")
          .catch((err: Error) => (/due reason next_level/.test(err.message) ? "refused" : err.message));
        await tx`alter table audit_log no force row level security`;
        await tx`insert into audit_log (tenant_id, actor_type, action, entity_type) values (${A.id}, 'system', 'class.next_level_confirmed', 'class')`;
        await tx`alter table audit_log force row level security`;
        const refusedAudit = await tx
          .savepoint((sp) => sp.unsafe(DOWN_0125))
          .then(() => "ran")
          .catch((err: Error) => (/remove them by hand before rolling back 0125/.test(err.message) ? "refused" : err.message));
        await dropAuditRowsOutside(tx, ROLLBACK_0125); // newer actions committed by other files fail the restored CHECK
        await tx.unsafe(ROLLBACK_0129);
        await tx.unsafe(CLEAR_0125);
        await tx.unsafe(DOWN_0125);
        const down = await state(tx);
        await tx.unsafe(REAPPLY_0125);
        const up = await state(tx);
        await tx.unsafe(ROLLBACK_0125);
        await tx.unsafe(REAPPLY_0125);
        out = { before, refusedRenewal, refusedAudit, down, up, last: await state(tx) };
        throw new Done();
      });
    } catch (err) {
      if (!(err instanceof Done)) throw err;
    } finally {
      await pg.end({ timeout: 5 });
    }
    const on = { column: true, fn: true, guard: true, action: true, reason: true, older: true };
    expect(out!.before).toEqual(on);
    expect(out!.refusedRenewal).toBe("refused");
    expect(out!.refusedAudit).toBe("refused");
    expect(out!.down).toEqual({ column: false, fn: false, guard: false, action: false, reason: false, older: true });
    expect(out!.up).toEqual(on);
    expect(out!.last).toEqual(on);
    // 0129 (#196) is newer: ROLLBACK_0125 runs it first and REAPPLY_0125 re-applies it last
    // (0129's own chain runs 0130, #370, first; tests/db/rollback-0129.ts).
    // ROLLBACK_0124 (#361) runs 0125 first and REAPPLY_0124 re-applies it last; older chains reach
    // it only through 0124 (no second copy).
    expect(ROLLBACK_0125).toBe(`${ROLLBACK_0129}\n${CLEAR_0125}\n${DOWN_0125}`);
    expect(REAPPLY_0125).toBe(`${UP_0125}\n${REAPPLY_0129}`);
    expect(ROLLBACK_0124).toBe(`${ROLLBACK_0125}\n${DOWN_0124}`);
    expect(REAPPLY_0124).toBe(`${UP_0124}\n${REAPPLY_0125}`);
    expect(ROLLBACK_0122.split(DOWN_0125).length).toBe(2);
    expect(REAPPLY_0122.split(REAPPLY_0125).length).toBe(2);
    expect(ROLLBACK_0120.split(DOWN_0125).length).toBe(2);
    expect(REAPPLY_0120.split(REAPPLY_0125).length).toBe(2);
  });
});
