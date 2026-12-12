// QA gap tests for #118: grace-period boundary, age-bucket boundaries, a voided payment re-opening
// a new task, the daily job across two real tenants, and branch / tenant isolation of the readers.
// Same approach as overdue-follow-ups.test.ts: APP role, every test rolled back.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { syncOverdueTenant, syncOverdueTenants } from "@/jobs/overdue-sync";
import { todayIn } from "@/lib/format/date";
import type { PermissionContext } from "@/lib/permissions/map";
import { listFollowUpTasks, listOverdue } from "@/modules/records";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, t = A): PermissionContext & { branchIds: string[] } => ({
  tenantId: t.id,
  userId: user(role, t).id,
  role,
  branchIds: role === "owner" ? t.branches.map((b) => b.id) : user(role, t).branchIds,
});
const PAY1 = A.records.payments.find((p) => p.branchId === B1)!;
const E1 = A.records.enrolments.find((e) => e.id === PAY1.enrolmentId)!;
const SECOND1 = PAY1.instalments[1].amountVnd;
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
async function inRollback<T>(c: PermissionContext & { branchIds: string[] }, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(c, async (tx) => { out = await fn(tx); throw new Rollback(); }, app.db).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
const rows = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
const as = (tx: Tx, role: StaffRole, t = A) => setRequestContext(tx, ctx(role, t));
async function dueOn(tx: Tx, enrolmentId: string, due: string) {
  await as(tx, "owner");
  const items = await rows<{ id: string; amount_vnd: string; due_date: string }>(tx, sql`select id, amount_vnd, due_date::text from payment_schedule where enrolment_id = ${enrolmentId} and status = 'due' order by sequence`);
  const { s } = (await rows<{ s: string }>(tx, sql`select app_payment_schedule_stamp(${enrolmentId}::uuid) as s`))[0];
  const body = items.map((x, i) => ({ id: x.id, dueDate: i === items.length - 1 ? due : x.due_date, amountVnd: Number(x.amount_vnd) }));
  await tx.execute(sql`select * from app_replace_payment_schedule(${enrolmentId}::uuid, ${s}, ${JSON.stringify(body)}::jsonb)`);
}
const setGrace = (tx: Tx, days: number) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'payments.overdue_grace_days', ${JSON.stringify(days)}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);
const all = [B1, B2];
const mine = async (tx: Tx, bucket: "0-7" | "8-30" | "30+" | null = null, branchIds = all) =>
  (await listOverdue(tx, { branchIds, bucket })).items.find((i) => i.enrolmentId === E1.id);

describe("grace period setting (#118 AC1)", () => {
  it("default 3 days: due 3 days ago is not overdue, 4 days ago is overdue with 4 days", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await dueOn(tx, E1.id, daysAgo(3));
      await as(tx, "owner");
      const at3 = await mine(tx);
      await dueOn(tx, E1.id, daysAgo(4));
      await as(tx, "owner");
      return { at3, at4: await mine(tx) };
    });
    expect(r.at3).toBeUndefined();
    expect(r.at4).toMatchObject({ daysOverdue: 4, overdueVnd: SECOND1 });
  });

  it("changing payments.overdue_grace_days flips the boundary day", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await dueOn(tx, E1.id, daysAgo(5));
      await as(tx, "owner");
      const base = await mine(tx);
      await setGrace(tx, 5);
      const g5 = await mine(tx);
      await setGrace(tx, 4);
      const g4 = await mine(tx);
      await setGrace(tx, 0);
      await dueOn(tx, E1.id, daysAgo(1));
      await as(tx, "owner");
      const g0 = await mine(tx);
      // The job honours it too: grace 5 and 5 days late -> no task; grace 4 -> task.
      await dueOn(tx, E1.id, daysAgo(5));
      await setGrace(tx, 5);
      const noTask = await syncOverdueTenant(A.id, { db: tx as unknown as Db });
      const t0 = await rows(tx, sql`select 1 from follow_up_task where enrolment_id = ${E1.id} and kind = 'overdue'`);
      await setGrace(tx, 4);
      await syncOverdueTenant(A.id, { db: tx as unknown as Db });
      await as(tx, "owner");
      const t1 = await rows(tx, sql`select 1 from follow_up_task where enrolment_id = ${E1.id} and kind = 'overdue' and status = 'open'`);
      return { base, g5, g4, g0, noTask, t0: t0.length, t1: t1.length };
    });
    expect(r.base).toMatchObject({ daysOverdue: 5 });
    expect(r.g5).toBeUndefined();
    expect(r.g4).toMatchObject({ daysOverdue: 5 });
    expect(r.g0).toMatchObject({ daysOverdue: 1 });
    expect(r.t0).toBe(0);
    expect(r.t1).toBe(1);
  });
});

describe("age buckets at the boundaries (#118 AC3)", () => {
  it.each([
    [7, "0-7", true], [7, "8-30", false], [8, "0-7", false], [8, "8-30", true],
    [30, "8-30", true], [30, "30+", false], [31, "8-30", false], [31, "30+", true],
  ] as const)("%i days overdue in bucket %s: %s", async (days, bucket, expected) => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await dueOn(tx, E1.id, daysAgo(days));
      await as(tx, "owner");
      return mine(tx, bucket);
    });
    expect(Boolean(r)).toBe(expected);
    if (r) expect(r.daysOverdue).toBe(days);
  });
});

describe("void re-opens as a new task; one task per episode (#118 AC2, AC5)", () => {
  it("pay -> closed, void -> new task; a second sync adds no duplicate", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await dueOn(tx, E1.id, daysAgo(10));
      await syncOverdueTenant(A.id, { db: tx as unknown as Db });
      await as(tx, "owner");
      const [p] = await rows<{ payment_id: string }>(tx, sql`select * from app_record_payment(${E1.id}::uuid, ${SECOND1}::bigint, 'cash', ${new Date(Date.now() - 3600_000).toISOString()}::timestamptz, null::text, false, ${randomUUID()}::uuid)`);
      const closedRun = await syncOverdueTenant(A.id, { db: tx as unknown as Db });
      await as(tx, "owner");
      const afterPay = await mine(tx);
      await tx.execute(sql`select * from app_void_payment(${p.payment_id}::uuid, 'Ghi nhầm khoản thu (mẫu)')`);
      const reopenedRun = await syncOverdueTenant(A.id, { db: tx as unknown as Db });
      const again = await syncOverdueTenant(A.id, { db: tx as unknown as Db });
      await as(tx, "owner");
      const tasks = await rows<{ id: string; status: string }>(tx, sql`select id, status from follow_up_task where enrolment_id = ${E1.id} and kind = 'overdue'`);
      return { closedRun, afterPay, reopenedRun, again, tasks };
    });
    expect(r.closedRun.closed).toBe(1);
    expect(r.afterPay).toBeUndefined();
    expect(r.reopenedRun.created).toBeGreaterThanOrEqual(1);
    expect(r.again).toEqual({ created: 0, closed: 0, escalated: 0 });
    expect(r.tasks.map((t) => t.status).sort()).toEqual(["closed", "open"]);
  });
});

describe("daily job across two real tenants (#118 AC2)", () => {
  it("syncs A and B; a failing tenant between them does not stop B; each tenant's tasks stay its own", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await dueOn(tx, E1.id, daysAgo(10));
      const errors: string[] = [];
      const seen: string[] = [];
      const total = await syncOverdueTenants([A.id, "bad-tenant", B.id], (id, n) => errors.push(`${id}:${n}`), async (id) => {
        seen.push(id);
        if (id === "bad-tenant") throw new Error("boom");
        return syncOverdueTenant(id, { db: tx as unknown as Db });
      });
      await as(tx, "owner");
      const aTasks = await rows<{ tenant_id: string }>(tx, sql`select tenant_id from follow_up_task where kind = 'overdue'`);
      await as(tx, "owner", B);
      const bTasks = await rows<{ tenant_id: string; enrolment_id: string }>(tx, sql`select tenant_id, enrolment_id from follow_up_task where kind = 'overdue'`);
      return { errors, seen, total, aTasks, bTasks };
    });
    expect(r.seen).toEqual([A.id, "bad-tenant", B.id]);
    expect(r.errors).toEqual(["bad-tenant:Error"]);
    expect(r.total.created).toBeGreaterThanOrEqual(1);
    expect(r.aTasks.length).toBeGreaterThan(0);
    expect(r.aTasks.every((t) => t.tenant_id === A.id)).toBe(true);
    expect(r.bTasks.every((t) => t.tenant_id === B.id)).toBe(true);
    expect(r.bTasks.map((t) => t.enrolment_id)).not.toContain(E1.id);
  });
});

describe("branch and tenant isolation of the overdue readers (#118 AC7)", () => {
  it("a branch-1 manager asking for branch 2 gets nothing of it; tenant B cannot read or update A's tasks by id", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await dueOn(tx, E1.id, daysAgo(10));
      await syncOverdueTenant(A.id, { db: tx as unknown as Db });
      await as(tx, "owner");
      const t = (await rows<{ id: string }>(tx, sql`select id from follow_up_task where enrolment_id = ${E1.id} and kind = 'overdue'`))[0];
      await as(tx, "branch_manager");
      const bmBranch = ctx("branch_manager").branchIds;
      const bmOverdue = (await listOverdue(tx, { branchIds: [B1, B2], bucket: null })).items;
      const bmTasks = (await listFollowUpTasks(tx, { branchIds: [B1, B2], scope: "branch", status: "open" })).items;
      await as(tx, "owner", B);
      const bRead = await rows(tx, sql`select 1 from follow_up_task where id = ${t.id}`);
      const bUpd = await rows(tx, sql`update follow_up_task set outcome = 'x' where id = ${t.id} returning id`);
      const bOverdue = (await listOverdue(tx, { branchIds: B.branches.map((b) => b.id), bucket: null })).items;
      return { bmBranch, bmOverdue, bmTasks, bRead: bRead.length, bUpd: bUpd.length, bOverdue };
    });
    expect(r.bmOverdue.every((i) => r.bmBranch.includes(i.branchId))).toBe(true);
    expect(r.bmTasks.every((i) => r.bmBranch.includes(i.branchId))).toBe(true);
    expect(r.bRead).toBe(0);
    expect(r.bUpd).toBe(0);
    expect(r.bOverdue.every((i) => i.enrolmentId !== E1.id)).toBe(true);
  });
});
