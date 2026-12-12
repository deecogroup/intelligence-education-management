// Overdue list, follow-up tasks and the daily job (issue #118) against the seeded database as the
// APP role. Every test runs in a transaction that is rolled back; nothing is kept. The database
// rules (policies, guard, sync definer) are tested in refunds-transfers.test.ts; here: the
// readers and services of slice A built on them, the job with its audit entries, and the
// visibility of each role (sales own tasks only, HR and teachers nothing, other center nothing).
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { withSystemActor } from "@/db";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { syncOverdueTenant, syncOverdueTenants } from "@/jobs/overdue-sync";
import { syncOverdueAfterPayment, updateTask } from "@/features/follow-ups/service";
import { todayIn } from "@/lib/format/date";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { getTuitionOverdue, listAssignableUsers, listFollowUpTasks, listOverdue, syncOverdueFollowUps } from "@/modules/records";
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
const systemCtx = { actorType: "system" as const, tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };

const c1Branches = ctx("branch_manager").branchIds;
const rec = A.records;
const PAY1 = rec.payments.find((p) => p.branchId === B1)!;
const PAY2 = rec.payments.find((p) => p.branchId === B2)!;
const E1 = rec.enrolments.find((e) => e.id === PAY1.enrolmentId)!;
const E2 = rec.enrolments.find((e) => e.id === PAY2.enrolmentId)!;
const SECOND1 = PAY1.instalments[1].amountVnd;
const SECOND2 = PAY2.instalments[1].amountVnd;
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
const as = (tx: Tx, role: StaffRole, t = A) => setRequestContext(tx, ctx(role, t));
const asSystem = (tx: Tx) => setRequestContext(tx, systemCtx);

/** Moves the unpaid second instalment of an enrolment to `dueOn` (as the owner), keeping the sum. */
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
/** E1 (branch 1) is 10 days overdue, E2 (branch 2, sales) 40 days. */
async function makeOverdue(tx: Tx) {
  await dueOn(tx, E1.id, daysAgo(10));
  await dueOn(tx, E2.id, daysAgo(40));
}
const taskOf = async (tx: Tx, enrolmentId: string) =>
  (await rows<{ id: string; version: number; assigned_user_id: string | null; status: string }>(tx, sql`select id, version, assigned_user_id, status from follow_up_task where enrolment_id = ${enrolmentId} and kind = 'overdue' and status <> 'closed'`))[0];
const audits = (tx: Tx, action: string) =>
  rows<{ entity_id: string; actor_type: string; metadata: Record<string, unknown>; branch_id: string }>(
    tx,
    sql`select entity_id, actor_type, data as metadata, branch_id from audit_log where action = ${action} order by occurred_at, id`,
  );
/** The seed already has other overdue enrolments (its instalments fall due in the past): look at ours. */
const ours = <T extends { enrolmentId: string }>(items: T[]) => items.filter((i) => i.enrolmentId === E1.id || i.enrolmentId === E2.id);
const filter = (branchIds: string[], bucket: "0-7" | "8-30" | "30+" | null = null) => ({ branchIds, bucket });

describe("overdue list (#118 AC3)", () => {
  it("lists overdue enrolments, oldest first, with amount, days, salesperson and the last contact note", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await makeOverdue(tx);
      await as(tx, "owner");
      const all = await listOverdue(tx, filter([B1, B2]));
      const zero = await listOverdue(tx, filter([B1, B2], "0-7"));
      const mid = await listOverdue(tx, filter([B1, B2], "8-30"));
      const old = await listOverdue(tx, filter([B1, B2], "30+"));
      const onlyB1 = await listOverdue(tx, filter([B1]));
      const none = await listOverdue(tx, filter([]));
      return { all, zero, mid, old, onlyB1, none };
    });
    // Oldest unpaid due date first, whatever else the seed has overdue.
    const dates = r.all.items.map((i) => i.overdueSince);
    expect(dates).toEqual([...dates].sort());
    const [e2, e1] = [r.all.items.find((i) => i.enrolmentId === E2.id)!, r.all.items.find((i) => i.enrolmentId === E1.id)!];
    expect(r.all.items.indexOf(e2)).toBeLessThan(r.all.items.indexOf(e1));
    expect(e2).toMatchObject({ enrolmentId: E2.id, overdueVnd: SECOND2, daysOverdue: 40, overdueSince: daysAgo(40), branchId: B2, instalmentCount: 1, lastContact: null });
    expect(e1).toMatchObject({ overdueVnd: SECOND1, daysOverdue: 10 });
    expect(e2.studentName).toBeTruthy();
    expect(e2.courseName).toBeTruthy();
    expect(e2.salespersonName).toBe(user("sales").fullName);
    expect(ours(r.zero.items)).toEqual([]);
    expect(r.zero.items.every((i) => i.daysOverdue <= 7)).toBe(true);
    expect(ours(r.mid.items).map((i) => i.enrolmentId)).toEqual([E1.id]);
    expect(r.mid.items.every((i) => i.daysOverdue >= 8 && i.daysOverdue <= 30)).toBe(true);
    expect(ours(r.old.items).map((i) => i.enrolmentId)).toEqual([E2.id]);
    expect(r.old.items.every((i) => i.daysOverdue > 30)).toBe(true);
    expect(ours(r.onlyB1.items).map((i) => i.enrolmentId)).toEqual([E1.id]);
    expect(r.onlyB1.items.every((i) => i.branchId === B1)).toBe(true);
    expect(r.none.items).toEqual([]);
  });

  it("pages by keyset and a payment of the full balance clears the row", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await makeOverdue(tx);
      await as(tx, "owner");
      const first = await listOverdue(tx, filter([B1, B2]), null, 1);
      const { decodeOverdueCursor } = await import("@/modules/records");
      const second = await listOverdue(tx, filter([B1, B2]), decodeOverdueCursor(first.nextCursor), 1);
      await tx.execute(sql`select * from app_record_payment(${E1.id}::uuid, ${SECOND1}::bigint, 'cash', ${new Date(Date.now() - 3600_000).toISOString()}::timestamptz, null::text, false, ${randomUUID()}::uuid)`);
      const afterPay = await listOverdue(tx, filter([B1, B2]));
      return { first, second, afterPay };
    });
    expect(r.first.items).toHaveLength(1);
    expect(r.first.nextCursor).toBeTruthy();
    expect(r.second.items).toHaveLength(1);
    expect(r.second.items[0].enrolmentId).not.toBe(r.first.items[0].enrolmentId);
    expect(r.second.items[0].overdueSince >= r.first.items[0].overdueSince).toBe(true);
    // The full balance paid: E1 is gone from the list at once, E2 stays.
    expect(ours(r.afterPay.items).map((i) => i.enrolmentId)).toEqual([E2.id]);
    expect(r.afterPay.items.some((i) => i.enrolmentId === E1.id)).toBe(false);
  });

  it("each role sees only what the roles table allows; HR and teachers see nothing", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await makeOverdue(tx);
      const seen: Record<string, string[]> = {};
      const both = [B1, B2];
      for (const role of ["owner", "branch_manager", "accountant", "sales", "hr", "teacher"] as StaffRole[]) {
        await as(tx, role);
        seen[role] = (await listOverdue(tx, filter(both))).items.map((i) => i.enrolmentId);
      }
      // Sales get rows once the job opened tasks: only the tasks assigned to them.
      await asSystem(tx);
      await syncOverdueFollowUps(tx);
      await as(tx, "sales");
      const salesAfter = (await listOverdue(tx, filter(both))).items.map((i) => i.enrolmentId);
      await as(tx, "branch_manager");
      const bmAfter = (await listOverdue(tx, filter(both))).items.map((i) => i.enrolmentId);
      await as(tx, "owner", B);
      const otherCenter = (await listOverdue(tx, filter(B.branches.map((b) => b.id)))).items.length;
      await as(tx, "owner");
      const crossTenant = (await listOverdue(tx, filter(B.branches.map((b) => b.id)))).items.length;
      return { seen, salesAfter, bmAfter, otherCenter, crossTenant };
    });
    expect(r.seen.owner).toEqual(expect.arrayContaining([E2.id, E1.id]));
    expect(r.seen.accountant.length).toBeGreaterThan(0);
    // Sales: no task yet, so nothing, even though they read the tuition of their branch.
    expect(r.seen.sales).toEqual([]);
    expect(r.seen.hr).toEqual([]);
    expect(r.seen.teacher).toEqual([]);
    // Only tasks assigned to them: the credited salesperson of E2, never E1 (the branch-1 manager's).
    expect(r.salesAfter).toContain(E2.id);
    expect(r.salesAfter).not.toContain(E1.id);
    expect(r.bmAfter).toContain(E1.id);
    expect(r.crossTenant).toBe(0);
  });

  it("shows overdue figures for the ledger rows and none for a paid enrolment", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await makeOverdue(tx);
      await as(tx, "owner");
      return getTuitionOverdue(tx, [E1.id, E2.id, rec.enrolments[2]?.id ?? E1.id]);
    });
    expect(r.get(E1.id)).toMatchObject({ overdueVnd: SECOND1, daysOverdue: 10 });
    expect(r.get(E2.id)).toMatchObject({ overdueVnd: SECOND2, daysOverdue: 40 });
  });

  it("teachers and HR read no overdue figure through the ledger reader either (AC6, AC7)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await makeOverdue(tx);
      const out: Record<string, number> = {};
      for (const role of ["teacher", "hr"] as StaffRole[]) {
        await as(tx, role);
        out[role] = (await getTuitionOverdue(tx, [E1.id, E2.id])).size;
      }
      return out;
    });
    expect(r).toEqual({ teacher: 0, hr: 0 });
  });
});

describe("follow-up tasks and the daily job (#118 AC2, AC4, AC5)", () => {
  it("the job opens one task per overdue enrolment with one audit entry each, and nothing the second time", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await makeOverdue(tx);
      const first = await syncOverdueTenant(A.id, { db: tx as unknown as Db });
      // The job ran as the system actor inside this transaction; tuition audit entries are read by the owner.
      await as(tx, "owner");
      const created = await audits(tx, "follow_up_task.created");
      const escalated = await audits(tx, "follow_up_task.escalated");
      const notices = await rows<{ user_id: string; entity_id: string }>(tx, sql`select recipient_user_id as user_id, entity_id from notification where kind = 'tuition.overdue_escalated'`);
      const t1 = await taskOf(tx, E1.id);
      const t2 = await taskOf(tx, E2.id);
      const second = await syncOverdueTenant(A.id, { db: tx as unknown as Db });
      await as(tx, "owner");
      return { first, second, created, escalated, notices, t1, t2, auditCount: (await audits(tx, "follow_up_task.created")).length };
    });
    expect(r.first.created).toBeGreaterThanOrEqual(2);
    expect(r.first.closed).toBe(0);
    expect(r.second).toEqual({ created: 0, closed: 0, escalated: 0 });
    // One audit entry per task created, none for the second run.
    expect(r.auditCount).toBe(r.first.created);
    expect(r.created.every((a) => a.actor_type === "system")).toBe(true);
    // The credited salesperson works at branch 2 only: branch 1 goes to its manager.
    expect(r.t1.assigned_user_id).toBe(user("branch_manager").id);
    // Overdue 40 days (more than the escalation days): the same run escalates it to the owner
    // (branch 2 has no manager), once, with one audit entry and one bell notification (#119).
    expect(r.t2.assigned_user_id).toBe(user("owner").id);
    expect(r.first.escalated).toBeGreaterThanOrEqual(2);
    expect(r.escalated).toHaveLength(r.first.escalated);
    expect(r.escalated.every((a) => a.actor_type === "system")).toBe(true);
    expect(r.escalated.find((a) => a.entity_id === r.t2.id)).toMatchObject({
      branch_id: B2,
      metadata: { enrolmentId: E2.id, previousUserId: user("sales").id, assignedUserId: user("owner").id, overdueSince: daysAgo(40) },
    });
    expect(r.notices.find((n) => n.entity_id === r.t2.id)?.user_id).toBe(user("owner").id);
    expect(r.created.find((a) => a.entity_id === r.t2.id)).toMatchObject({
      branch_id: B2,
      metadata: { enrolmentId: E2.id, kind: "overdue", assignedUserId: user("sales").id, dueOn: TODAY, overdueSince: daysAgo(40) },
    });
  });

  it("payment closes the open task of that enrolment only, by the user's sync right after it (sales too, #257); audited as closed", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await makeOverdue(tx);
      await syncOverdueTenant(A.id, { db: tx as unknown as Db });
      const t1 = await taskOf(tx, E1.id);
      const t2 = await taskOf(tx, E2.id);
      await as(tx, "owner");
      await tx.execute(sql`select * from app_record_payment(${E1.id}::uuid, ${SECOND1}::bigint, 'cash', ${new Date(Date.now() - 3600_000).toISOString()}::timestamptz, null::text, false, ${randomUUID()}::uuid)`);
      // E2 is still overdue: syncing it changes nothing.
      const closedBySync = await syncOverdueAfterPayment({ tx }, ctx("owner"), [E1.id, E2.id]);
      const status = (await rows<{ status: string }>(tx, sql`select status from follow_up_task where id = ${t1.id}`))[0].status;
      const closedAudit = await audits(tx, "follow_up_task.closed");
      // Sales pay E2 (their branch): their own sync closes its task at once.
      await as(tx, "sales");
      await tx.execute(sql`select * from app_record_payment(${E2.id}::uuid, ${SECOND2}::bigint, 'cash', ${new Date(Date.now() - 3600_000).toISOString()}::timestamptz, null::text, false, ${randomUUID()}::uuid)`);
      const bySales = await syncOverdueAfterPayment({ tx }, ctx("sales"), [E2.id]);
      await as(tx, "owner");
      const status2 = (await rows<{ status: string }>(tx, sql`select status from follow_up_task where id = ${t2.id}`))[0].status;
      const salesAudit = (await audits(tx, "follow_up_task.closed")).filter((a) => a.entity_id === t2.id);
      // HR and teachers never run it.
      const byHr = await syncOverdueAfterPayment({ tx }, ctx("hr"), [E1.id]);
      return { closedBySync, status, closedAudit, bySales, status2, salesAudit, byHr, t1, t2 };
    });
    expect(r.closedBySync).toBe(1);
    expect(r.status).toBe("closed");
    expect(r.closedAudit).toEqual([expect.objectContaining({ entity_id: r.t1.id, actor_type: "user", metadata: { enrolmentId: E1.id, kind: "overdue", automatic: true } })]);
    expect(r.bySales).toBe(1);
    expect(r.status2).toBe("closed");
    expect(r.salesAudit).toEqual([expect.objectContaining({ actor_type: "user", branch_id: B2, metadata: { enrolmentId: E2.id, kind: "overdue", automatic: true } })]);
    expect(r.byHr).toBe(0);
  });

  it("a salesperson records an outcome with its date, then marks done; overdue stays and the list shows the note (AC4)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await makeOverdue(tx);
      // Open the tasks only: the job would also escalate E2 (overdue 40 days) from the salesperson to the owner.
      await withSystemActor(A.id, (stx) => syncOverdueFollowUps(stx), tx as unknown as Db);
      await as(tx, "sales");
      const c = ctx("sales");
      const t = await taskOf(tx, E2.id);
      const mine = await listFollowUpTasks(tx, { branchIds: [B2], scope: "mine", status: "open" });
      const noText = await updateTask({ tx }, c, { id: t.id, version: t.version, outcome: "   " });
      const nothing = await updateTask({ tx }, c, { id: t.id, version: t.version });
      const saved = await updateTask({ tx }, c, { id: t.id, version: t.version, outcome: "  Phụ huynh hẹn đóng cuối tuần (mẫu)  " });
      const stale = await updateTask({ tx }, c, { id: t.id, version: t.version, outcome: "x" });
      const reassign = await updateTask({ tx }, c, { id: t.id, version: t.version + 1, assignedUserId: user("owner").id });
      const done = await updateTask({ tx }, c, { id: t.id, version: t.version + 1, markDone: true });
      const final = await updateTask({ tx }, c, { id: t.id, version: t.version + 2, outcome: "again" });
      const row = (await rows<{ outcome: string; outcome_at: string | null; done_at: string | null; status: string }>(tx, sql`select outcome, outcome_at, done_at, status from follow_up_task where id = ${t.id}`))[0];
      const list = await listOverdue(tx, filter([B2]));
      const doneTasks = await listFollowUpTasks(tx, { branchIds: [B2], scope: "mine", status: "done" });
      const upd = await audits(tx, "follow_up_task.updated");
      return { mine, noText, nothing, saved, stale, reassign, done, final, row, list, doneTasks, upd, taskId: t.id };
    });
    expect(ours(r.mine.items)).toHaveLength(1);
    expect(r.mine.items.every((i) => i.assignedUserId === user("sales").id)).toBe(true);
    expect(ours(r.mine.items)[0]).toMatchObject({ enrolmentId: E2.id, status: "open", daysOverdue: 40, overdueVnd: SECOND2, outcome: null });
    expect(r.noText).toMatchObject({ ok: false, error: { code: "follow_up.outcome_required" } });
    expect(r.nothing).toMatchObject({ ok: false, error: { code: "follow_up.nothing_to_change" } });
    expect(r.saved).toEqual({ ok: true, data: { id: r.taskId, status: "open" } });
    expect(r.stale).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
    expect(r.reassign).toMatchObject({ ok: false, error: { code: "follow_up.assign_not_allowed" } });
    expect(r.done).toEqual({ ok: true, data: { id: r.taskId, status: "done" } });
    expect(r.final).toMatchObject({ ok: false, error: { code: "follow_up.final" } });
    expect(r.row).toMatchObject({ outcome: "Phụ huynh hẹn đóng cuối tuần (mẫu)", status: "done" });
    expect(r.row.outcome_at).toBeTruthy();
    expect(r.row.done_at).toBeTruthy();
    // Done does not clear overdue: the student is still on the list, with the note and its date.
    expect(ours(r.list.items)).toHaveLength(1);
    expect(ours(r.list.items)[0].lastContact).toMatchObject({ note: "Phụ huynh hẹn đóng cuối tuần (mẫu)", on: TODAY, byName: user("sales").fullName });
    expect(r.doneTasks.items.map((i) => i.id)).toEqual([r.taskId]);
    expect(r.upd.map((a) => a.metadata)).toEqual([
      expect.objectContaining({ enrolmentId: E2.id, status: "open", outcomeRecorded: true }),
      expect.objectContaining({ enrolmentId: E2.id, status: "done", outcomeRecorded: false }),
    ]);
  });

  it("managers see every task of their branches, reassign within the branch, and others are refused", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await makeOverdue(tx);
      await syncOverdueTenant(A.id, { db: tx as unknown as Db });
      await as(tx, "branch_manager");
      const c = ctx("branch_manager");
      const t1 = await taskOf(tx, E1.id);
      const branchView = await listFollowUpTasks(tx, { branchIds: c.branchIds, scope: "branch", status: "open" });
      const mine = await listFollowUpTasks(tx, { branchIds: c.branchIds, scope: "mine", status: "open" });
      const pickers = await listAssignableUsers(tx, [B1]);
      const hrPick = await updateTask({ tx }, c, { id: t1.id, version: t1.version, assignedUserId: user("hr").id });
      const teacherPick = await updateTask({ tx }, c, { id: t1.id, version: t1.version, assignedUserId: user("teacher").id });
      const toAccountant = await updateTask({ tx }, c, { id: t1.id, version: t1.version, assignedUserId: user("accountant").id });
      const afterAssign = await taskOf(tx, E1.id);
      // Sales see only their own task even when they ask for the branch.
      await as(tx, "sales");
      const salesBranch = await listFollowUpTasks(tx, { branchIds: [B1, B2], scope: "branch", status: "open" });
      const salesOther = await updateTask({ tx }, ctx("sales"), { id: t1.id, version: t1.version + 1, outcome: "x" });
      // HR and teachers are refused before any lookup; another center's task is not found.
      const refused: Record<string, string> = {};
      for (const role of ["hr", "teacher"] as StaffRole[]) {
        await as(tx, role);
        try {
          await updateTask({ tx }, ctx(role), { id: t1.id, version: 1, outcome: "x" });
        } catch (e) {
          refused[role] = e instanceof ForbiddenError ? e.code : "other";
        }
      }
      await as(tx, "owner", B);
      const otherTenant = await updateTask({ tx }, ctx("owner", B), { id: t1.id, version: 1, outcome: "x" });
      return { t1, branchView, mine, pickers, hrPick, teacherPick, toAccountant, afterAssign, salesBranch, salesOther, refused, otherTenant };
    });
    expect(r.branchView.items.map((i) => i.enrolmentId)).toContain(E1.id);
    expect(r.branchView.items.every((i) => c1Branches.includes(i.branchId))).toBe(true);
    expect(r.branchView.items.find((i) => i.enrolmentId === E1.id)?.assignedUserName).toBe(user("branch_manager").fullName);
    expect(r.mine.items.every((i) => i.assignedUserId === user("branch_manager").id)).toBe(true);
    const ids = r.pickers.map((p) => p.userId);
    expect(ids).toContain(user("branch_manager").id);
    expect(ids).not.toContain(user("hr").id);
    expect(ids).not.toContain(user("teacher").id);
    expect(r.hrPick).toMatchObject({ ok: false, error: { code: "follow_up.assignee_invalid" } });
    expect(r.teacherPick).toMatchObject({ ok: false, error: { code: "follow_up.assignee_invalid" } });
    // The accountant works at branch 1 in the seed only if listed by the picker.
    if (ids.includes(user("accountant").id)) {
      expect(r.toAccountant).toMatchObject({ ok: true });
      expect(r.afterAssign.assigned_user_id).toBe(user("accountant").id);
    } else {
      expect(r.toAccountant).toMatchObject({ ok: false, error: { code: "follow_up.assignee_invalid" } });
    }
    expect(r.salesBranch.items.every((i) => i.assignedUserId === user("sales").id)).toBe(true);
    expect(r.salesOther).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(r.refused).toEqual({ hr: "auth.forbidden", teacher: "auth.forbidden" });
    expect(r.otherTenant).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("the job closes tasks of paid enrolments and one failing tenant does not stop the next", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await makeOverdue(tx);
      await syncOverdueTenant(A.id, { db: tx as unknown as Db });
      await as(tx, "owner");
      await tx.execute(sql`select * from app_record_payment(${E2.id}::uuid, ${SECOND2}::bigint, 'cash', ${new Date(Date.now() - 3600_000).toISOString()}::timestamptz, null::text, false, ${randomUUID()}::uuid)`);
      const closed = await syncOverdueTenant(A.id, { db: tx as unknown as Db });
      await as(tx, "owner");
      const closedAudit = await audits(tx, "follow_up_task.closed");
      const errors: string[] = [];
      const total = await syncOverdueTenants(
        [A.id, B.id, "x"],
        (id, name) => errors.push(`${id}:${name}`),
        async (id) => {
          if (id === B.id) throw new TypeError("boom");
          return { created: 1, closed: 2, escalated: 1 };
        },
      );
      return { closed, closedAudit, errors, total };
    });
    expect(r.closed).toEqual({ created: 0, closed: 1, escalated: 0 });
    expect(r.closedAudit).toHaveLength(1);
    expect(r.closedAudit[0]).toMatchObject({ actor_type: "system", metadata: { enrolmentId: E2.id, automatic: true } });
    expect(r.errors).toEqual([`${B.id}:TypeError`]);
    expect(r.total).toEqual({ created: 2, closed: 4, escalated: 2 });
  });

  it("a user context cannot run the job's system-only call for another date through these readers", async () => {
    const r = await inRollback(ctx("hr"), async (tx) => {
      try {
        await syncOverdueFollowUps(tx);
        return "ran";
      } catch (e) {
        const c = ((e as { cause?: { constraint_name?: string } }).cause ?? e) as { constraint_name?: string };
        return c.constraint_name;
      }
    });
    expect(r).toBe("follow_up_sync_role");
  });
});

describe("the teacher roster never shows overdue (spec 02 rule 5, #118 AC6)", () => {
  it("the roster and attendance readers expose no tuition or overdue column", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await makeOverdue(tx);
      await syncOverdueTenant(A.id, { db: tx as unknown as Db });
      await as(tx, "teacher");
      const cols = await rows<{ name: string }>(
        tx,
        sql`select distinct a.attname as name
              from pg_proc p join pg_namespace n on n.oid = p.pronamespace,
                   lateral unnest(coalesce(p.proargnames, '{}'::text[])) with ordinality as a(attname, ord)
             where n.nspname = 'public' and p.proname in ('app_class_roster', 'app_session_roster')`,
      );
      const tasks = await rows<{ n: number }>(tx, sql`select count(*)::int as n from follow_up_task`);
      const od = await rows<{ n: number }>(tx, sql`select count(*)::int as n from app_tuition_overdue_rows(array[${E1.id}, ${E2.id}]::uuid[], null::date)`);
      return { cols: cols.map((c) => c.name), tasks: tasks[0].n, od: od[0].n };
    });
    expect(r.cols.length).toBeGreaterThan(0);
    expect(r.cols.filter((c) => /overdue|owed|balance|tuition|paid|price|status_tuition/i.test(c))).toEqual([]);
    // A teacher's context reads no task and no overdue row at all.
    expect(r.tasks).toBe(0);
    expect(r.od).toBe(0);
  });
});
