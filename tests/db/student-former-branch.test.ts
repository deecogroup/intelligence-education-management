// Students who left a branch (issue #167 QA, drizzle/0060_student_former_branch.sql; defaults row
// 152). Runs as the APP role (iem_app) against the seed (scripts/db/seed-data.mts): tenant A, the
// branch manager works at branch 1, sales at branch 2, accountant, HR and teacher at both. Every
// case rolls back; nothing is committed.
// * A branch transfer keeps the student's code and name at the branch left; the old branch's
//   manager lists the transfer out, the refund and the pause of the enrolment that stayed there
//   (cash report drill-downs), the new branch lists the transfer in from the live row.
// * Who reads the copy: owner, branch managers and accountants of that branch; sales, HR,
//   teachers, another branch and the other tenant read nothing; nobody writes it from the app.
// * Coming back removes the copy; a deleted student takes it along; the down migration and the
//   backfill.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { getCashReport } from "@/features/finance-reports/cash-service";
import type { StaffContext } from "@/lib/auth/session";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { DOWN_0060, UP_0060 } from "./rollback-0060";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, branchIds?: string[], t = A): StaffContext => ({
  actorType: "user",
  tenantId: t.id,
  userId: user(role, t).id,
  role,
  branchIds: branchIds ?? (role === "owner" ? t.branches.map((b) => b.id) : user(role, t).branchIds),
});
const STARTERS = A.records.courses.find((c) => c.billingUnit === "sessions" && c.branchIds.includes(B1) && c.branchIds.includes(B2))!;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: StaffContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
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
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
/** The SQLSTATE of a statement run in a savepoint (so the transaction goes on), or "ok". */
const code = (tx: Tx, q: ReturnType<typeof sql>) =>
  tx
    .transaction(async (sp) => {
      await sp.execute(q);
    })
    .then(() => "ok")
    .catch((e: { cause?: { code?: string }; code?: string }) => e.cause?.code ?? e.code ?? String(e));

let seq = 0;
async function enrol(tx: Tx, branchId: string) {
  const c = `SFB-${++seq}-${Date.now().toString(36)}`;
  const name = `Học Viên Rời Cơ Sở ${c} (Mẫu)`;
  const [s] = await rows<{ id: string }>(tx, sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${branchId}, ${c}, ${name}) returning id`);
  const [e] = await rows<{ id: string }>(tx, sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased) values (${A.id}, ${branchId}, ${s.id}, ${STARTERS.id}, '2026-01-05'::date, 10) returning id`);
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, list_price_vnd, agreed_price_vnd, created_by)
                       values (${A.id}, ${branchId}, ${e.id}, (select f.fee_vnd from course_fee f where f.course_id = ${STARTERS.id} and f.branch_id = ${branchId}), 20000000, ${user("owner").id})`);
  return { enrolmentId: e.id, studentId: s.id, code: c, name };
}
const transfer = async (tx: Tx, enrolmentId: string, to: string, on: string) =>
  (
    await rows<{ to_enrolment_id: string }>(
      tx,
      sql`select * from app_transfer_enrolment(${enrolmentId}::uuid, ${STARTERS.id}::uuid, ${to}::uuid, ${on}::date,
            ${on}::date, null::integer, null::bigint, null::uuid, 2000000::bigint, 0::bigint, null::integer, 'Chuyển theo nguyện vọng (mẫu)', ${randomUUID()}::uuid)`,
    )
  )[0].to_enrolment_id;
const copies = (tx: Tx, studentId: string) =>
  rows<{ branch_id: string; student_code: string; full_name: string }>(tx, sql`select branch_id, student_code, full_name from student_former_branch where student_id = ${studentId}::uuid order by branch_id`);

/**
 * A student of branch 1 with a payment, an approved refund and a pause, then moved to branch 2 by
 * a branch transfer dated 2026-02-05. Runs `fn` in the same (rolled-back) transaction.
 */
async function movedStudent<T>(fn: (tx: Tx, s: Awaited<ReturnType<typeof enrol>> & { newEnrolmentId: string }) => Promise<T>): Promise<T> {
  return inRollback(ctx("owner"), async (tx) => {
    const s = await enrol(tx, B1);
    await tx.execute(sql`select * from app_record_payment(${s.enrolmentId}::uuid, 6000000::bigint, 'cash', '2026-01-12T09:00:00+07:00'::timestamptz, 'Nhập bù phiếu thu cũ (mẫu)', false, ${randomUUID()}::uuid)`);
    await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'refunds.approval_required', 'false'::jsonb)
                         on conflict (tenant_id, key) do update set value = excluded.value`);
    await tx.execute(sql`select * from app_request_refund(${s.enrolmentId}::uuid, 500001::bigint, 0::bigint, null::integer, false, '2026-01-20'::date, 'Gia đình đổi lịch (mẫu)', 'cash', '2026-01-20T09:00:00+07:00'::timestamptz, ${randomUUID()}::uuid)`);
    await tx.execute(sql`insert into pause (tenant_id, branch_id, enrolment_id, starts_on, ends_on, reason) values (${A.id}, ${B1}, ${s.enrolmentId}, '2026-01-25'::date, '2026-01-28'::date, 'Gia đình đi xa (mẫu)')`);
    const newEnrolmentId = await transfer(tx, s.enrolmentId, B2, "2026-02-05");
    return fn(tx, { ...s, newEnrolmentId });
  });
}

describe("student_former_branch: who the old branch's money was for (#167 QA, 0060)", () => {
  it("a branch transfer keeps code and name at the branch left, nothing at the new branch", async () => {
    await movedStudent(async (tx, s) => {
      expect(await copies(tx, s.studentId)).toEqual([{ branch_id: B1, student_code: s.code, full_name: s.name }]);
    });
  });

  it("the old branch's manager lists the transfer out, the refund and the pause; the new branch lists the transfer in", async () => {
    await movedStudent(async (tx, s) => {
      const bm = ctx("branch_manager"); // branch 1 only
      await setRequestContext(tx, bm);
      // The live row is out of reach: the copy is the only way the name gets there.
      expect(await rows(tx, sql`select 1 from student where id = ${s.studentId}::uuid`)).toEqual([]);
      const r = await getCashReport(tx, bm, { branchIds: [B1], from: "2026-01", to: "2026-03" });
      const mine = <D extends { studentCode: string }>(d: D[]) => d.filter((x) => x.studentCode === s.code);
      expect(mine(r.details.transfers).map((t) => [t.direction, t.branchId, t.studentName, t.studentId, t.movedAway, t.amountVnd])).toEqual([["out", B1, s.name, s.studentId, true, 2_000_000]]);
      expect(mine(r.details.refunds).map((x) => [x.amountVnd, x.studentName, x.movedAway])).toEqual([[500_001, s.name, true]]);
      expect(mine(r.details.pauses).map((x) => [x.startsOn, x.studentName, x.movedAway])).toEqual([["2026-01-25", s.name, true]]);
      // An accountant holding the new branch only: the transfer in, from the live row.
      const acc = ctx("accountant", [B2]);
      await setRequestContext(tx, acc);
      const r2 = await getCashReport(tx, acc, { branchIds: [B2], from: "2026-01", to: "2026-03" });
      expect(mine(r2.details.transfers).map((t) => [t.direction, t.branchId, t.studentName, t.movedAway])).toEqual([["in", B2, s.name, false]]);
      expect(mine(r2.details.refunds)).toEqual([]);
      // The owner (both branches): both sides from the live row, never marked as moved.
      await setRequestContext(tx, ctx("owner"));
      const r3 = await getCashReport(tx, ctx("owner"), { branchIds: [B1, B2], from: "2026-01", to: "2026-03" });
      expect(mine(r3.details.transfers).map((t) => `${t.direction}/${t.movedAway}`).sort()).toEqual(["in/false", "out/false"]);
    });
  });

  it("seeded rows: one per branch in each center, read by role and branch", async () => {
    const seen = (c: StaffContext) => inRollback(c, async (tx) => (await rows<{ n: number }>(tx, sql`select count(*)::int as n from student_former_branch`))[0].n);
    expect(await seen(ctx("owner"))).toBe(2);
    expect(await seen(ctx("owner", undefined, B))).toBe(2);
    expect(await seen(ctx("branch_manager"))).toBe(1);
    expect(await seen(ctx("accountant"))).toBe(2);
    for (const role of ["sales", "hr", "teacher"] as const) expect(await seen(ctx(role)), role).toBe(0);
  });

  it("only the owner, branch managers and accountants of the branch read the copy", async () => {
    await movedStudent(async (tx, s) => {
      const seen = async (c: StaffContext) => {
        await setRequestContext(tx, c);
        return (await copies(tx, s.studentId)).length;
      };
      expect(await seen(ctx("owner"))).toBe(1);
      expect(await seen(ctx("branch_manager"))).toBe(1);
      expect(await seen(ctx("accountant"))).toBe(1);
      // The role is the only reason: each holds branch 1 here.
      for (const role of ["sales", "hr", "teacher"] as const) expect(await seen(ctx(role, [B1, B2])), role).toBe(0);
      // A finance role of the other branch only, and the other center's owner.
      expect(await seen(ctx("accountant", [B2]))).toBe(0);
      expect(await seen(ctx("branch_manager", [B2]))).toBe(0);
      expect(await seen(ctx("owner", undefined, B))).toBe(0);
      await setRequestContext(tx, ctx("owner", undefined, B));
      expect(await rows(tx, sql`select 1 from student_former_branch where tenant_id = ${A.id}::uuid`)).toEqual([]);
    });
  });

  it("the app writes nothing: insert, update, delete and the trigger function are refused, even for the owner", async () => {
    await movedStudent(async (tx, s) => {
      expect(await code(tx, sql`insert into student_former_branch (tenant_id, branch_id, student_id, student_code, full_name) values (${A.id}, ${B2}, ${s.studentId}, 'X', 'Tên Giả (Mẫu)')`)).toBe("42501");
      expect(await code(tx, sql`update student_former_branch set full_name = 'Tên Giả (Mẫu)' where student_id = ${s.studentId}::uuid`)).toBe("42501");
      expect(await code(tx, sql`delete from student_former_branch where student_id = ${s.studentId}::uuid`)).toBe("42501");
      expect(await code(tx, sql`select app_student_former_branch_track()`)).toBe("42501");
      expect(await copies(tx, s.studentId)).toHaveLength(1);
    });
  });

  it("a copy is as on leaving; coming back removes it and keeps one at the branch left again", async () => {
    await movedStudent(async (tx, s) => {
      await tx.execute(sql`update student set full_name = ${`${s.name} Đã Sửa`} where id = ${s.studentId}::uuid`);
      expect((await copies(tx, s.studentId))[0].full_name).toBe(s.name);
      await transfer(tx, s.newEnrolmentId, B1, "2026-02-06");
      expect(await copies(tx, s.studentId)).toEqual([{ branch_id: B2, student_code: s.code, full_name: `${s.name} Đã Sửa` }]);
    });
  });

  it("a deleted student would take the copy along; a moved student keeps enrolments, so the app cannot delete them", async () => {
    await movedStudent(async (tx, s) => {
      // Since 0062 a copy exists only after a branch transfer, which leaves enrolments behind.
      expect(await code(tx, sql`delete from student where id = ${s.studentId}::uuid`)).not.toBe("ok");
      expect(await copies(tx, s.studentId)).toHaveLength(1);
    });
    const fk = await inRollback(ctx("owner"), (tx) =>
      rows<{ d: string }>(tx, sql`select confdeltype::text as d from pg_constraint where conname = 'student_former_branch_student_fk'`),
    );
    expect(fk).toEqual([{ d: "c" }]); // ON DELETE CASCADE (referential actions run without row security)
  });
});

describe("rollback of 0060 (drizzle/down/0060_student_former_branch.sql)", () => {
  const DOWN = DOWN_0060;
  const UP = UP_0060;
  async function ownerRolledBack<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T | Error> {
    const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    let out: T | Error = new Error("not run");
    try {
      await s.begin(async (tx) => {
        try {
          out = await fn(tx);
        } catch (e) {
          out = e as Error;
        }
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    } finally {
      await s.end({ timeout: 5 });
    }
    return out;
  }
  const state = async (tx: postgres.TransactionSql) =>
    (
      await tx<{ tbl: boolean; fn: number; trg: number }[]>`
        select to_regclass('public.student_former_branch') is not null as tbl,
               (select count(*)::int from pg_proc where proname = 'app_student_former_branch_track') as fn,
               (select count(*)::int from pg_trigger where tgname = 'student_former_branch_track') as trg`
    )[0];

  it("drops the table, function and trigger; the up file restores them and backfills students already moved", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      await tx.unsafe(DOWN);
      const down = await state(tx);
      // A student moved while 0060 was not there: enrolled at branch 1, now at branch 2.
      await tx.unsafe(`ALTER TABLE student NO FORCE ROW LEVEL SECURITY; ALTER TABLE enrolment NO FORCE ROW LEVEL SECURITY;`);
      const [e] = await tx<{ student_id: string; code: string }[]>`
        select e.student_id, s.student_code as code from enrolment e join student s on s.tenant_id = e.tenant_id and s.id = e.student_id
         where e.tenant_id = ${A.id} and e.branch_id = ${B1} and s.branch_id = ${B1} order by e.id limit 1`;
      await tx`update student set branch_id = ${B2} where id = ${e.student_id}`;
      await tx.unsafe(UP);
      const up = await state(tx);
      await tx.unsafe(`ALTER TABLE student_former_branch NO FORCE ROW LEVEL SECURITY`);
      const backfilled = await tx<{ branch_id: string; student_code: string }[]>`select branch_id, student_code from student_former_branch where student_id = ${e.student_id}`;
      const forced = await tx<{ relname: string; f: boolean }[]>`select relname, relforcerowsecurity as f from pg_class where relname in ('student', 'enrolment') order by 1`;
      return { before, down, up, backfilled, code: e.code, forced };
    });
    if (out instanceof Error) throw out;
    expect(out.before).toEqual({ tbl: true, fn: 1, trg: 1 });
    expect(out.down).toEqual({ tbl: false, fn: 0, trg: 0 });
    expect(out.up).toEqual(out.before);
    expect(out.backfilled).toEqual([{ branch_id: B1, student_code: out.code }]);
    expect(out.forced).toEqual([
      { relname: "enrolment", f: true },
      { relname: "student", f: true },
    ]);
  });
});
