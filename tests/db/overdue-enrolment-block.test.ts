// Overdue tuition blocks new enrolments (issue #120, migration 0056), against the seeded database
// as the APP role (iem_app). Every test runs in a rolled-back transaction; nothing is committed.
// * app_student_overdue: the one overdue rule (app_tuition_overdue_rows) summed per student, read
//   with the caller's rights (tuition roles of the branch; HR, teachers, other branches and other
//   centers get no row).
// * enrolment_overdue_guard: a hand-made enrolment of an overdue student is refused for sales and
//   for an owner or branch manager without an enrolment.overdue_override audit entry of the same
//   transaction, user, student, course and branch, with a reason code; accepted with one. Off when
//   payments.overdue_blocks_enrolment is false. Imports: a salesperson's import of an overdue
//   student is refused; the owner's and a branch manager's go through without an override entry.
//   Transfers (definer, iem_owner) are not checked; the bypass is iem_owner only (fails closed).
//   Accountant, HR and teachers keep the row-security refusal; class places are untouched (AC3).
// * Rollback of 0056: down and up again inside one transaction; the down refuses while an
//   override entry exists.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { writeAudit } from "@/lib/audit";
import { AUDIT_RESTRICTED_ACTIONS } from "@/lib/audit/actions";
import { todayIn } from "@/lib/format/date";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";
import { ROLLBACK_0057 } from "./rollback-0057";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const rec = A.records;
const seeded = (role: StaffRole, t = A): RequestContext => {
  const u = t.users.find((x) => x.role === role)!;
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
};
// E1 at branch 1 (branch manager's), E2 at branch 2 (sales'); both have an unpaid second instalment.
const PAY1 = rec.payments.find((p) => p.branchId === B1)!;
const PAY2 = rec.payments.find((p) => p.branchId === B2)!;
const E1 = rec.enrolments.find((e) => e.id === PAY1.enrolmentId)!;
const E2 = rec.enrolments.find((e) => e.id === PAY2.enrolmentId)!;
const COURSE_B1 = rec.courses.find((c) => c.branchIds.includes(B1))!;
const COURSE_B2 = rec.courses.find((c) => c.branchIds.includes(B2) && c.id !== COURSE_B1.id) ?? rec.courses.find((c) => c.branchIds.includes(B2))!;
const OTHER_B1 = rec.courses.find((c) => c.branchIds.includes(B1) && c.id !== COURSE_B1.id)!;
const TODAY = todayIn("Asia/Ho_Chi_Minh");
const daysAgo = (n: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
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
type Q = ReturnType<typeof sql>;
async function rows<T>(tx: Tx, q: Q): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
const as = (tx: Tx, role: StaffRole, t = A) => setRequestContext(tx, seeded(role, t));

type PgFailure = { code?: string; constraint?: string; message: string };
/** Runs `q` in a savepoint: null when it succeeds, the error otherwise. */
async function attempt(tx: Tx, q: Q): Promise<PgFailure | null> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
    return null;
  } catch (e) {
    const err = e as { message: string; cause?: { message: string; code?: string; constraint_name?: string } };
    const c = (err.cause ?? err) as { message: string; code?: string; constraint_name?: string };
    return { code: c.code, constraint: c.constraint_name, message: c.message };
  }
}

/** Moves the last unpaid instalment of an enrolment to `due` (as the owner), keeping the sum. */
async function dueOn(tx: Tx, enrolmentId: string, due: string) {
  await as(tx, "owner");
  const items = await rows<{ id: string; amount_vnd: string; due_date: string }>(
    tx,
    sql`select id, amount_vnd, due_date::text from payment_schedule where enrolment_id = ${enrolmentId} and status = 'due' order by sequence`,
  );
  const { s } = (await rows<{ s: string }>(tx, sql`select app_payment_schedule_stamp(${enrolmentId}::uuid) as s`))[0];
  const body = items.map((x, i) => ({ id: x.id, dueDate: i === items.length - 1 ? due : x.due_date, amountVnd: Number(x.amount_vnd) }));
  await tx.execute(sql`select * from app_replace_payment_schedule(${enrolmentId}::uuid, ${s}, ${JSON.stringify(body)}::jsonb)`);
}
async function makeOverdue(tx: Tx) {
  await dueOn(tx, E1.id, daysAgo(10));
  await dueOn(tx, E2.id, daysAgo(40));
}
/** Pays everything overdue of a student (as the owner), so nothing is overdue any more. */
async function payOverdue(tx: Tx, studentId: string) {
  await as(tx, "owner");
  const od = await rows<{ enrolment_id: string; overdue_vnd: string }>(
    tx,
    sql`select o.enrolment_id, o.overdue_vnd from app_tuition_overdue(
          array(select id from enrolment where student_id = ${studentId}::uuid and status = 'active'), null::date) o`,
  );
  for (const o of od) {
    await tx.execute(
      sql`select * from app_record_payment(${o.enrolment_id}::uuid, ${o.overdue_vnd}::bigint, 'cash',
            ${new Date(Date.now() - 3600_000).toISOString()}::timestamptz, null::text, false, ${randomUUID()}::uuid)`,
    );
  }
}
const setBlock = (tx: Tx, value: unknown) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'payments.overdue_blocks_enrolment', ${JSON.stringify(value)}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);
const studentOverdue = async (tx: Tx, studentId: string) =>
  (await rows<{ overdue_vnd: string; overdue_since: string; overdue_count: number }>(
    tx,
    sql`select overdue_vnd, overdue_since::text, overdue_count from app_student_overdue(${studentId}::uuid)`,
  ))[0] ?? null;
const enrol = (e: { studentId: string; branchId: string }, courseId: string, source: "manual" | "import" = "manual") =>
  sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, source)
      values (${A.id}, ${e.branchId}, ${e.studentId}, ${courseId}, ${TODAY}, ${source})`;
/**
 * An enrolment written by an enrolments import job of this transaction (architecture.md §4,
 * "Migrated: enrolment import"): job validated -> committed, then the enrolment with source
 * 'import' at the job's branch, as `role`. The statement returned is the enrolment insert.
 */
async function importEnrolment(tx: Tx, role: StaffRole, e: { studentId: string; branchId: string }, courseId: string): Promise<Q> {
  await as(tx, role);
  const [job] = await rows<{ id: string }>(
    tx,
    sql`insert into import_job (tenant_id, branch_id, created_by, kind, file_key, file_name, headers, total_rows, status)
        values (${A.id}, ${e.branchId}, ${seeded(role).userId}, 'enrolments', 'imports/enrolments.xlsx', 'enrolments.xlsx', '{a}', 1, 'validated')
        returning id`,
  );
  await tx.execute(sql`update import_job set status = 'committed' where id = ${job.id}`);
  return sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, status, source, import_job_id)
             values (${A.id}, ${e.branchId}, ${e.studentId}, ${courseId}, '2025-01-06', 'finished', 'import', ${job.id})`;
}
/** The override entry the enrol service writes before the insert (contract, architecture.md). */
const override = (tx: Tx, e: { studentId: string; branchId: string }, courseId: string, extra: Record<string, unknown> = {}) =>
  writeAudit(tx, {
    action: "enrolment.overdue_override",
    entityType: "student",
    entityId: e.studentId,
    branchId: e.branchId,
    metadata: { courseId, overdueVnd: 1, overdueSince: daysAgo(10), overdueCount: 1, reasonCode: "payment_promised", ...extra },
  });

describe("app_student_overdue (the one overdue rule, per student)", () => {
  it("sums the student's overdue enrolments for the tuition roles of the branch only", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      await makeOverdue(tx);
      await as(tx, "owner");
      const rule = await rows<{ overdue_vnd: string; overdue_since: string }>(
        tx,
        sql`select sum(o.overdue_vnd)::text as overdue_vnd, min(o.overdue_since)::text as overdue_since
              from app_tuition_overdue(array(select id from enrolment where student_id = ${E2.studentId}::uuid and status = 'active'), null::date) o`,
      );
      const seen: Record<string, unknown> = {};
      for (const role of ["owner", "accountant", "sales", "hr", "teacher"] as StaffRole[]) {
        await as(tx, role);
        seen[role] = await studentOverdue(tx, E2.studentId);
      }
      await as(tx, "branch_manager"); // branch 1 only; E2's student is at branch 2
      seen.otherBranchManager = await studentOverdue(tx, E2.studentId);
      seen.ownBranchManager = await studentOverdue(tx, E1.studentId);
      await as(tx, "owner", B);
      seen.otherCenter = await studentOverdue(tx, E2.studentId);
      await payOverdue(tx, E2.studentId);
      await as(tx, "sales");
      seen.afterPayment = await studentOverdue(tx, E2.studentId);
      return { rule: rule[0], seen };
    });
    const expected = { overdue_vnd: r.rule.overdue_vnd, overdue_since: r.rule.overdue_since };
    expect(Number(r.rule.overdue_vnd)).toBeGreaterThan(0);
    expect(r.rule.overdue_since <= daysAgo(40)).toBe(true);
    for (const role of ["owner", "accountant", "sales"]) expect(r.seen[role], role).toMatchObject(expected);
    expect(r.seen.ownBranchManager).not.toBeNull();
    for (const k of ["hr", "teacher", "otherBranchManager", "otherCenter", "afterPayment"]) expect(r.seen[k], k).toBeNull();
  });
});

describe("enrolment_overdue_guard (#120 AC1, AC2, AC4)", () => {
  it("refuses sales, even with an override entry they wrote themselves; accepts sales once nothing is overdue", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      await makeOverdue(tx);
      await as(tx, "sales");
      const plain = await attempt(tx, enrol(E2, COURSE_B2.id));
      await override(tx, E2, COURSE_B2.id);
      const forged = await attempt(tx, enrol(E2, COURSE_B2.id));
      await payOverdue(tx, E2.studentId);
      await as(tx, "sales");
      const paid = await attempt(tx, enrol(E2, COURSE_B2.id));
      return { plain, forged, paid };
    });
    expect(r.plain).toMatchObject({ code: "23514", constraint: "enrolment_overdue_block" });
    expect(r.forged).toMatchObject({ code: "23514", constraint: "enrolment_overdue_block" });
    expect(r.paid).toBeNull();
  });

  it("a branch manager needs an override entry of this transaction for this student, course and branch, with a reason", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      await makeOverdue(tx);
      await as(tx, "branch_manager");
      const out: Record<string, PgFailure | null> = {};
      out.none = await attempt(tx, enrol(E1, COURSE_B1.id));
      await override(tx, E1, OTHER_B1.id);
      out.otherCourse = await attempt(tx, enrol(E1, COURSE_B1.id));
      // An entry without a reason code (raw insert; the TypeScript allowlist would refuse it).
      await tx.execute(sql`insert into audit_log (tenant_id, branch_id, actor_type, actor_user_id, action, entity_type, entity_id, data)
                           values (${A.id}, ${B1}, 'user', ${seeded("branch_manager").userId}, 'enrolment.overdue_override', 'student',
                                   ${E1.studentId}, ${JSON.stringify({ courseId: COURSE_B1.id })}::jsonb)`);
      out.noReason = await attempt(tx, enrol(E1, COURSE_B1.id));
      // Written by someone else (the owner) in this transaction: not the branch manager's override.
      await as(tx, "owner");
      await override(tx, E1, COURSE_B1.id);
      await as(tx, "branch_manager");
      out.otherUser = await attempt(tx, enrol(E1, COURSE_B1.id));
      // From an earlier transaction (occurred_at before this transaction began).
      await tx.execute(sql`insert into audit_log (tenant_id, branch_id, actor_type, actor_user_id, action, entity_type, entity_id, data, occurred_at)
                           values (${A.id}, ${B1}, 'user', ${seeded("branch_manager").userId}, 'enrolment.overdue_override', 'student',
                                   ${E1.studentId}, ${JSON.stringify({ courseId: COURSE_B1.id, reasonCode: "other" })}::jsonb, now() - interval '1 minute')`);
      out.earlier = await attempt(tx, enrol(E1, COURSE_B1.id));
      await override(tx, E1, COURSE_B1.id);
      out.ok = await attempt(tx, enrol(E1, COURSE_B1.id));
      const entries = await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from audit_log where action = 'enrolment.overdue_override' and entity_id = ${E1.studentId}
              and actor_user_id = ${seeded("branch_manager").userId} and occurred_at = transaction_timestamp()`,
      );
      return { out, entries: entries[0].n };
    });
    for (const k of ["none", "otherCourse", "noReason", "otherUser", "earlier"])
      expect(r.out[k], k).toMatchObject({ code: "23514", constraint: "enrolment_overdue_block" });
    expect(r.out.ok).toBeNull();
    expect(r.entries).toBeGreaterThanOrEqual(2);
  });

  it("the owner is blocked too until they override; the override is audited as a tuition entry", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      await makeOverdue(tx);
      await as(tx, "owner");
      const none = await attempt(tx, enrol(E2, COURSE_B2.id));
      await override(tx, E2, COURSE_B2.id);
      const ok = await attempt(tx, enrol(E2, COURSE_B2.id));
      const category = (await rows<{ c: string | null }>(tx, sql`select app_audit_action_category('enrolment.overdue_override') as c`))[0].c;
      const seen: Record<string, number> = {};
      for (const role of ["owner", "accountant", "sales", "hr", "teacher"] as StaffRole[]) {
        await as(tx, role);
        seen[role] = (await rows<{ n: number }>(tx, sql`select count(*)::int as n from audit_log where action = 'enrolment.overdue_override'`))[0].n;
      }
      return { none, ok, category, seen };
    });
    expect(r.none).toMatchObject({ code: "23514", constraint: "enrolment_overdue_block" });
    expect(r.ok).toBeNull();
    expect(r.category).toBe("tuition");
    expect(AUDIT_RESTRICTED_ACTIONS["enrolment.overdue_override"]).toBe("tuition");
    expect(r.seen).toMatchObject({ owner: 1, accountant: 1, sales: 1, hr: 0, teacher: 0 });
  });

  it("accountant, HR and teachers keep the row-security refusal; a branch manager of another branch and another center cannot enrol", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      await makeOverdue(tx);
      const out: Record<string, PgFailure | null> = {};
      for (const role of ["accountant", "hr", "teacher"] as StaffRole[]) {
        await as(tx, role);
        out[role] = await attempt(tx, enrol(E2, COURSE_B2.id));
      }
      await as(tx, "branch_manager"); // branch 1 only
      await override(tx, E2, COURSE_B2.id);
      out.otherBranchManager = await attempt(tx, enrol(E2, COURSE_B2.id));
      await as(tx, "owner", B);
      out.otherCenter = await attempt(tx, enrol(E2, COURSE_B2.id));
      return out;
    });
    for (const k of ["accountant", "hr", "teacher", "otherBranchManager", "otherCenter"]) {
      expect(r[k], k).not.toBeNull();
      expect(r[k]!.constraint, k).not.toBe("enrolment_overdue_block");
    }
    for (const k of ["accountant", "hr", "teacher", "otherBranchManager"]) expect(r[k]!.code, k).toBe("42501");
  });

  it("no block when the setting is off; a malformed setting fails closed (22023)", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      await makeOverdue(tx);
      await as(tx, "owner");
      await setBlock(tx, "no");
      await as(tx, "sales");
      const malformed = await attempt(tx, enrol(E2, COURSE_B2.id));
      await as(tx, "owner");
      await setBlock(tx, false);
      await as(tx, "sales");
      const off = await attempt(tx, enrol(E2, COURSE_B2.id));
      const reader = (await rows<{ b: boolean }>(tx, sql`select app_overdue_blocks_enrolment() as b`))[0].b;
      await as(tx, "owner");
      await setBlock(tx, true);
      await as(tx, "sales");
      const on = await attempt(tx, enrol(E2, COURSE_B2.id));
      return { malformed, off, reader, on };
    });
    expect(r.malformed).toMatchObject({ code: "22023" });
    expect(r.off).toBeNull();
    expect(r.reader).toBe(false);
    expect(r.on).toMatchObject({ code: "23514", constraint: "enrolment_overdue_block" });
  });

  it("imports: a salesperson's import of an overdue student is refused; the owner's and a branch manager's go through without an override entry (defaults row 143)", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      await makeOverdue(tx);
      const out: Record<string, PgFailure | null> = {};
      out.sales = await attempt(tx, await importEnrolment(tx, "sales", E2, COURSE_B2.id));
      out.owner = await attempt(tx, await importEnrolment(tx, "owner", E2, COURSE_B2.id));
      out.branchManager = await attempt(tx, await importEnrolment(tx, "branch_manager", E1, COURSE_B1.id));
      // Without a job of this transaction the overdue guard (BEFORE) lets the owner through and the
      // import's own AFTER guard (0004) refuses: the owner's import never needed an override.
      await as(tx, "owner");
      out.ownerNoJob = await attempt(tx, enrol(E2, COURSE_B2.id, "import"));
      await payOverdue(tx, E2.studentId);
      out.salesPaid = await attempt(tx, await importEnrolment(tx, "sales", E2, COURSE_B2.id));
      const overrides = (await rows<{ n: number }>(tx, sql`select count(*)::int as n from audit_log where action = 'enrolment.overdue_override'`))[0].n;
      return { out, overrides };
    });
    expect(r.out.sales).toMatchObject({ code: "23514", constraint: "enrolment_overdue_block" });
    expect(r.out.owner).toBeNull();
    expect(r.out.branchManager).toBeNull();
    expect(r.out.ownerNoJob).toMatchObject({ message: expect.stringMatching(/imported enrolment must be written by its import job/) });
    expect(r.out.salesPaid).toBeNull();
    expect(r.overrides).toBe(0);
  });

  it("transfers (app_transfer_enrolment, SECURITY DEFINER as iem_owner) are not checked (defaults row 143)", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      await makeOverdue(tx);
      await as(tx, "owner");
      const toCourse = rec.courses.find((c) => c.branchIds.includes(B1) && c.id !== E1.courseId && c.billingUnit === "sessions")!;
      const overdueBefore = await studentOverdue(tx, E1.studentId);
      const transferred = await attempt(
        tx,
        sql`select * from app_transfer_enrolment(${E1.id}::uuid, ${toCourse.id}::uuid, null::uuid, ${TODAY}::date, ${TODAY}::date,
              null::integer, null::bigint, null::uuid, 0::bigint, 0::bigint, null::integer, 'Chuyển theo nguyện vọng (mẫu)', ${randomUUID()}::uuid)`,
      );
      return { overdueBefore, transferred };
    });
    expect(r.overdueBefore).not.toBeNull();
    expect(r.transferred).toBeNull();
  });

  it("the bypass is the owner role only: the guard does not test for 'not iem_app' (fails closed for other roles)", async () => {
    const def = await inRollback(seeded("owner"), async (tx) =>
      (await rows<{ d: string }>(tx, sql`select prosrc as d from pg_proc where proname = 'enrolment_overdue_guard'`))[0].d,
    );
    expect(def).toMatch(/current_user = 'iem_owner' THEN\s+RETURN NEW;/);
    expect(def).not.toMatch(/current_user <> 'iem_app'/);
    expect(def).toMatch(/current_user = 'iem_app' AND NOT public\.app_can_write_student_records\(\)/);
  });
});

describe("AC3: attendance and class membership are never affected", () => {
  it("the guard sits on enrolment INSERT only and nothing else reads it", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const triggers = await rows<{ t: string }>(
        tx,
        sql`select tgrelid::regclass::text || ':' || tgname as t from pg_trigger
             where tgfoid in ('enrolment_overdue_guard'::regproc)`,
      );
      const readers = await rows<{ p: string }>(
        tx,
        sql`select proname as p from pg_proc
             where (prosrc like '%enrolment_overdue_guard%' or prosrc like '%app_student_overdue%' or prosrc like '%app_overdue_blocks_enrolment%')
               and proname not in ('enrolment_overdue_guard', 'app_student_overdue', 'app_overdue_blocks_enrolment')`,
      );
      const def = (await rows<{ d: string }>(tx, sql`select pg_get_triggerdef(oid) as d from pg_trigger where tgname = 'enrolment_overdue_guard'`))[0].d;
      return { triggers: triggers.map((x) => x.t), readers: readers.map((x) => x.p), def };
    });
    expect(r.triggers).toEqual(["enrolment:enrolment_overdue_guard"]);
    expect(r.def).toMatch(/BEFORE INSERT ON public\.enrolment/);
    expect(r.readers).toEqual([]);
  });

  it("an overdue student keeps their class place on the roster", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      await makeOverdue(tx);
      await as(tx, "owner");
      const [place] = await rows<{ class_id: string; student_id: string }>(
        tx,
        sql`select ce.class_id, ce.student_id from class_enrolment ce
             where ce.left_on is null and exists (select 1 from app_student_overdue(ce.student_id))
             order by ce.id limit 1`,
      );
      const roster = place
        ? await rows<{ student_id: string }>(tx, sql`select student_id from app_class_roster(${place.class_id}::uuid, null::date)`)
        : [];
      return { place, onRoster: !!place && roster.some((x) => x.student_id === place.student_id) };
    });
    expect(r.place).toBeTruthy();
    expect(r.onRoster).toBe(true);
  });
});

// ===== Rollback of 0056 ==========================================================================
describe("rollback of 0056 (owner role, rolled back)", () => {
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  const upSql = readFileSync(path.join(DIR, "0056_overdue_enrolment_block.sql"), "utf8");
  const downSql = readFileSync(path.join(DIR, "down", "0056_overdue_enrolment_block.sql"), "utf8");
  let pg: postgres.Sql;
  beforeAll(() => {
    pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    await pg?.end({ timeout: 5 });
  });
  class Done extends Error {}
  async function rolledBack<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T | Error> {
    let out: T | Error = new Error("not run");
    try {
      await pg.begin(async (tx) => {
        try {
          out = await fn(tx);
        } catch (e) {
          out = e as Error;
        }
        throw new Done();
      });
    } catch (e) {
      if (!(e instanceof Done)) throw e;
    }
    return out;
  }
  const state = async (tx: postgres.TransactionSql) =>
    (
      await tx`select (select count(*)::int from pg_proc where proname in ('enrolment_overdue_guard', 'app_student_overdue', 'app_overdue_blocks_enrolment')) as fns,
                      (select count(*)::int from pg_trigger where tgname = 'enrolment_overdue_guard') as triggers,
                      (select pg_get_constraintdef(oid) from pg_constraint where conname = 'audit_log_action_check') as audit,
                      (select md5(prosrc) from pg_proc where proname = 'app_audit_action_category') as category,
                      (select relforcerowsecurity from pg_class where oid = 'audit_log'::regclass) as forced`
    )[0] as { fns: number; triggers: number; audit: string; category: string; forced: boolean };

  it("refuses while audit_log holds an override entry", async () => {
    const r = await rolledBack(async (tx) => {
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`);
      await tx`insert into audit_log (tenant_id, actor_type, action, entity_type, entity_id, branch_id, data)
               values (${A.id}, 'system', 'enrolment.overdue_override', 'student', ${E1.studentId}, ${B1}, '{}'::jsonb)`;
      await tx.unsafe(ROLLBACK_0057);
      await tx.unsafe(downSql);
      return "ran";
    });
    expect(r).toBeInstanceOf(Error);
    expect((r as Error).message).toMatch(/enrolment.overdue_override entries/);
  });

  it("runs down and up again", async () => {
    const r = await rolledBack(async (tx) => {
      await dropAuditRowsOutside(tx, downSql);
      await tx.unsafe(ROLLBACK_0057); // newest first, as `pnpm db:rollback` would: 0077, 0075, 0073, 0072, 0070, 0068, 0067, 0064, 0063, 0061, 0060, 0059, 0057, then 0056
      const before = await state(tx);
      await tx.unsafe(downSql);
      const down = await state(tx);
      await tx.unsafe(upSql);
      return { before, down, up: await state(tx) };
    });
    if (r instanceof Error) throw r;
    expect(r.before).toMatchObject({ fns: 3, triggers: 1, forced: true });
    expect(r.before.audit).toContain("enrolment.overdue_override");
    expect(r.down).toMatchObject({ fns: 0, triggers: 0, forced: true });
    expect(r.down.audit).not.toContain("enrolment.overdue_override");
    expect(r.down.audit).toContain("follow_up_task.closed");
    expect(r.down.category).not.toBe(r.before.category);
    expect(r.up).toEqual(r.before);
  });
});
