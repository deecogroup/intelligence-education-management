// Refunds, transfers, pauses, overdue follow-up tasks and the portal tuition read (issue #114,
// migration 0050), against the seeded database as the APP role (iem_app) unless stated
// otherwise. Every test runs in a rolled-back transaction; nothing is committed.
// * Row security: HR and teachers, sales against managers, another branch, another tenant, the
//   app role writing directly, the system actor.
// * The money rule (app_enrolment_money_rows): approved refunds and money carried out reduce what
//   is paid, carried-in money adds to it, released price reduces what is owed; the allocation
//   takes released value off the latest instalments; the payment writers use the same rule.
// * Transfers (course and branch), pauses, overdue follow-up tasks.
// * Portal: family A against family B, the student-account setting (defaults row 31).
// * Rollback of 0050: refuses while rows exist; down and up again inside one transaction.
// * 0053: transfers checked as of their date (app_transfer_carry_limit), no future date; replays
//   compare every input; transfer_amount.kind; rollback.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withSystemActor, withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";
import { ROLLBACK_0055 } from "./rollback-0055";
import { ROLLBACK_0067 } from "./rollback-0067";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const rec = A.records;
const userId = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!.id;
/** Each role with the branches the seed gives it. */
const seeded = (role: StaffRole, t = A): RequestContext => {
  const u = t.users.find((x) => x.role === role)!;
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
};
const PAY1 = rec.payments.find((p) => p.branchId === B1)!;
const PAY2 = rec.payments.find((p) => p.branchId === B2)!;
const E1 = rec.enrolments.find((e) => e.id === PAY1.enrolmentId)!;
const E2 = rec.enrolments.find((e) => e.id === PAY2.enrolmentId)!;
/** The seeded transfer at branch 2: its new enrolment has a renewal and a renewal task (0063). */
const RENEWED2 = rec.week4.transfers.find((x) => x.branchId === B2)!;
const FIRST1 = PAY1.instalments[0].amountVnd; // paid by the seed
const SECOND1 = PAY1.instalments[1].amountVnd;
const PLACE1 = rec.schedule.classEnrolments.find((c) => c.enrolmentId === E1.id)!;
const STARTERS = rec.courses.find((c) => c.branchIds.length === 2)!;
const NOW = new Date(Date.now() - 3600_000).toISOString();
/** Calendar days in the seeded tenants' time zone (a transfer may not be dated later than today, 0053). */
const localDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(d);
const TODAY = localDay(new Date());
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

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
async function asSystem<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withSystemActor(
    A.id,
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
async function one<T>(tx: Tx, q: Q): Promise<T> {
  return (await rows<T>(tx, q))[0];
}
type PgFailure = { code?: string; constraint?: string; detail?: string; message: string };
async function fails(tx: Tx, q: Q): Promise<PgFailure> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
  } catch (e) {
    const err = e as { message: string; cause?: { message: string; code?: string; constraint_name?: string; detail?: string } };
    const c = (err.cause ?? err) as { message: string; code?: string; constraint_name?: string; detail?: string };
    return { code: c.code, constraint: c.constraint_name, detail: c.detail, message: c.message };
  }
  throw new Error("expected the statement to fail");
}
async function as(tx: Tx, c: RequestContext): Promise<void> {
  await setRequestContext(tx, c);
}
async function setSetting(tx: Tx, key: string, value: unknown): Promise<void> {
  await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                       on conflict (tenant_id, key) do update set value = excluded.value`);
}
const count = async (tx: Tx, table: string): Promise<number> =>
  (await one<{ n: number }>(tx, sql`select count(*)::int as n from ${sql.identifier(table)}`)).n;

type Money = { agreed_price_vnd: string | null; paid_vnd: string; released_vnd: string; due_vnd: string | null; balance_vnd: string | null };
const money = async (tx: Tx, enrolmentId: string) =>
  one<Money>(tx, sql`select * from app_enrolment_money_rows(array[${enrolmentId}]::uuid[])`);
type Requested = { refund_id: string; branch_id: string; status: string; replayed: boolean; balance_vnd: string | null };
const request = (
  enrolmentId: string,
  o: { amount?: number; released?: number; ends?: boolean; on?: string; method?: string | null; paidAt?: string | null; key?: string } = {},
) =>
  sql`select * from app_request_refund(${enrolmentId}::uuid, ${o.amount ?? 100_000}::bigint, ${o.released ?? 0}::bigint,
        null::integer, ${o.ends ?? false}, ${o.on ?? "2027-03-01"}::date, 'Gia đình chuyển nhà (mẫu)',
        ${o.method ?? null}::text, ${o.paidAt ?? null}::timestamptz, ${o.key ?? randomUUID()}::uuid)`;
const decide = (refundId: string, approve: boolean, note: string | null = null, method: string | null = "cash") =>
  sql`select * from app_decide_refund(${refundId}::uuid, ${approve}, ${method}::text, ${NOW}::timestamptz, ${note}::text)`;
type Transferred = { transfer_id: string; to_enrolment_id: string; kind: string; branch_id: string; to_branch_id: string; replayed: boolean; from_balance_vnd: string | null; to_balance_vnd: string | null };
const transfer = (
  fromId: string,
  courseId: string,
  toBranch: string | null,
  o: { carried?: number; released?: number; key?: string; on?: string; sessions?: number | null; price?: number | null; salesperson?: string | null } = {},
) =>
  sql`select * from app_transfer_enrolment(${fromId}::uuid, ${courseId}::uuid, ${toBranch}::uuid, ${o.on ?? TODAY}::date,
        ${o.on ?? TODAY}::date, ${o.sessions ?? null}::integer, ${o.price ?? null}::bigint, ${o.salesperson ?? null}::uuid,
        ${o.carried ?? 0}::bigint, ${o.released ?? 0}::bigint,
        null::integer, 'Chuyển theo nguyện vọng (mẫu)', ${o.key ?? randomUUID()}::uuid)`;
/**
 * Approves as the branch-1 manager, a second person (the owner requested it; defaults row 122),
 * then acts as `back` again.
 */
async function approveB1<T = { status: string; balance_vnd: string }>(tx: Tx, refundId: string, back: RequestContext = seeded("owner")): Promise<T[]> {
  await as(tx, seeded("branch_manager"));
  const r = await rows<T>(tx, decide(refundId, true));
  await as(tx, back);
  return r;
}
const seededRefund = async (tx: Tx, enrolmentId: string) =>
  (await one<{ id: string }>(tx, sql`select id from refund where enrolment_id = ${enrolmentId}`)).id;

// ===== Row security ===============================================================================
describe("row security of the new tables (as iem_app)", () => {
  const TABLES = ["refund", "transfer", "transfer_amount", "pause", "follow_up_task"] as const;
  const counts = (c: RequestContext) =>
    inRollback(c, async (tx) => Object.fromEntries(await Promise.all(TABLES.map(async (t) => [t, await count(tx, t)] as const))));

  // Seed: per center, two course transfers (one per branch, week4.transfers) and two branch
  // transfers (#273, week4.moves: branch 1 to 2 and 2 to 1); a branch transfer's row is at the old
  // branch, its `out` amount at the old branch and its `in` amount at the new one.
  it("the seed has rows in both branches of both tenants (isolation suite)", async () => {
    expect(await counts(seeded("owner"))).toEqual({ refund: 2, transfer: 4, transfer_amount: 8, pause: 2, follow_up_task: 2 });
    expect(await counts(seeded("owner", B))).toEqual({ refund: 2, transfer: 4, transfer_amount: 8, pause: 2, follow_up_task: 2 });
  });

  it("HR and teachers: no refunds, amounts, pauses or tasks; transfers (no money) of their branches", async () => {
    for (const role of ["hr", "teacher"] as const) {
      expect(await counts(seeded(role)), role).toEqual({ refund: 0, transfer: 4, transfer_amount: 0, pause: 0, follow_up_task: 0 });
    }
  });

  it("a branch manager sees branch 1 only; the accountant both", async () => {
    expect(await counts(seeded("branch_manager"))).toEqual({ refund: 1, transfer: 2, transfer_amount: 4, pause: 1, follow_up_task: 1 });
    expect(await counts(seeded("accountant"))).toEqual({ refund: 2, transfer: 4, transfer_amount: 8, pause: 2, follow_up_task: 2 });
  });

  it("sales see the tuition rows of their branch, and only the tasks assigned to them", async () => {
    // Pauses: none since 0054 (#123: owner, branch managers and accountants; sales get the dates
    // through app_enrolment_pause_periods, tests/db/pause-effects.test.ts).
    expect(await counts(seeded("sales"))).toEqual({ refund: 1, transfer: 2, transfer_amount: 4, pause: 0, follow_up_task: 1 });
    const r = await inRollback(seeded("owner"), async (tx) => {
      // Another task at branch 2, assigned to the owner: a second follow-up of the seeded renewal
      // there, once its first task (the salesperson's) is done (0063: a renewal task names an open
      // renewal; one open task per enrolment; no accountant holds a renewal task).
      await tx.execute(sql`update follow_up_task set status = 'done' where kind = 'renewal' and branch_id = ${B2}`);
      await tx.execute(sql`insert into follow_up_task (tenant_id, branch_id, enrolment_id, student_id, kind, renewal_id, assigned_user_id, due_on)
                           select tenant_id, branch_id, enrolment_id, student_id, 'renewal', id, ${userId("owner")}, '2027-02-01'
                             from renewal where branch_id = ${B2} and enrolment_id = ${RENEWED2.toEnrolmentId}`);
      await as(tx, seeded("sales"));
      const seen = await count(tx, "follow_up_task");
      // Sales cannot create a task for someone else either.
      const f = await fails(
        tx,
        sql`insert into follow_up_task (tenant_id, branch_id, enrolment_id, student_id, kind, assigned_user_id, due_on, overdue_since)
            values (${A.id}, ${B2}, ${E2.id}, ${E2.studentId}, 'overdue', ${userId("accountant")}, '2027-02-01', '2027-01-01')`,
      );
      await as(tx, seeded("accountant"));
      return { seen, f: f.code, accountant: await count(tx, "follow_up_task") };
    });
    expect(r).toEqual({ seen: 1, f: "42501", accountant: 3 });
  });

  it("another tenant sees nothing and cannot act on this tenant's rows", async () => {
    const r = await inRollback(seeded("owner", B), async (tx) => {
      const n: Record<string, number> = {};
      for (const t of TABLES) {
        n[t] = (await one<{ n: number }>(tx, sql`select count(*)::int as n from ${sql.identifier(t)} where tenant_id = ${A.id}`)).n;
      }
      const ownRefund = (await one<{ id: string }>(tx, sql`select id from refund limit 1`)).id;
      return { n, ownRefund };
    });
    expect(Object.values(r.n)).toEqual([0, 0, 0, 0, 0]);
    const aRefund = await inRollback(seeded("owner"), (tx) => seededRefund(tx, E1.id));
    const f = await inRollback(seeded("owner", B), async (tx) => ({
      decide: await fails(tx, decide(aRefund, true)),
      transfer: await fails(tx, transfer(E1.id, STARTERS.id, null)),
      request: await fails(tx, request(E1.id)),
      money: await rows(tx, sql`select * from app_enrolment_money_rows(array[${E1.id}]::uuid[])`),
    }));
    expect(f.decide).toMatchObject({ code: "P0002", constraint: "refund_not_found" });
    expect(f.transfer).toMatchObject({ code: "P0002", constraint: "transfer_enrolment_not_found" });
    expect(f.request).toMatchObject({ code: "23503", constraint: "refund_enrolment_fk" });
    expect(f.money).toEqual([]);
  });

  it("the app role cannot write refunds, transfers or amounts directly", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const id = await seededRefund(tx, E1.id);
      return {
        insert: (await fails(tx, sql`insert into refund (tenant_id, branch_id, enrolment_id, amount_vnd, effective_on, reason, requested_by, idempotency_key)
                                     values (${A.id}, ${B1}, ${E1.id}, 1, '2027-01-01', 'x', ${userId("owner")}, ${randomUUID()})`)).code,
        update: (await fails(tx, sql`update refund set status = 'approved' where id = ${id}`)).code,
        transfer: (await fails(tx, sql`delete from transfer`)).code,
        amount: (await fails(tx, sql`update transfer_amount set amount_vnd = 1`)).code,
      };
    });
    expect(r).toEqual({ insert: "42501", update: "42501", transfer: "42501", amount: "42501" });
  });

  it("the system actor reads no refund or amount through the app role; the overdue job reads them inside its definer", async () => {
    const r = await asSystem(async (tx) => ({
      refund: await count(tx, "refund"),
      amounts: await count(tx, "transfer_amount"),
      tasks: await count(tx, "follow_up_task"),
    }));
    expect(r).toEqual({ refund: 0, amounts: 0, tasks: 2 });
  });

  it("new audit actions are accepted and classified (tuition, except pauses)", async () => {
    const r = await inRollback(seeded("owner"), async (tx) =>
      one<Record<string, string | null>>(
        tx,
        sql`select app_audit_action_category('refund.requested') as a, app_audit_action_category('enrolment.transferred') as b,
                   app_audit_action_category('follow_up_task.closed') as c, app_audit_action_category('enrolment.paused') as d,
                   app_audit_action_category('enrolment.pause_changed') as e`,
      ),
    );
    expect(r).toEqual({ a: "tuition", b: "tuition", c: "tuition", d: null, e: null });
  });
});

// ===== Refunds ====================================================================================
describe("refunds (#121)", () => {
  it("a request changes nothing; approval reduces what is paid, queues a commission request and fills instalments again", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const before = await money(tx, E1.id);
      const id = await seededRefund(tx, E1.id); // requested by the seed, 100 000
      const [d] = await approveB1(tx, id);
      const after = await money(tx, E1.id);
      const job = await rows<{ event: string; payment_id: string | null }>(
        tx,
        sql`select event, payment_id from commission_accrual_job where refund_id = ${id}`,
      );
      const alloc = await rows<{ sequence: number; paid_vnd: string; released_vnd: string; status: string }>(
        tx,
        sql`select sequence, paid_vnd, released_vnd, status from app_payment_allocation(array[${E1.id}]::uuid[]) order by sequence`,
      );
      const again = await fails(tx, decide(id, false, "Không hợp lệ"));
      return { before, d, after, job, alloc, again };
    });
    expect(Number(r.before.paid_vnd)).toBe(FIRST1);
    expect(r.d).toMatchObject({ status: "approved", balance_vnd: String(E1.agreedPriceVnd - FIRST1 + 100_000) });
    expect(Number(r.after.paid_vnd)).toBe(FIRST1 - 100_000);
    expect(r.job).toEqual([{ event: "refund_recorded", payment_id: null }]);
    expect(r.alloc.map((a) => [a.sequence, Number(a.paid_vnd), Number(a.released_vnd), a.status])).toEqual([
      [1, FIRST1 - 100_000, 0, "partly_paid"],
      [2, 0, 0, "unpaid"],
    ]);
    expect(r.again).toMatchObject({ code: "23514", constraint: "refund_already_decided" });
  });

  it("refuses more than was paid, and releasing more than is owed (with the figure)", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => ({
      paid: await fails(tx, request(E1.id, { amount: FIRST1 + 1 })),
      due: await fails(tx, request(E1.id, { amount: 0, released: E1.agreedPriceVnd + 1 })),
      nothing: await fails(tx, request(E1.id, { amount: 0 })),
    }));
    expect(r.paid).toMatchObject({ code: "23514", constraint: "refund_amount_exceeds_paid", detail: `paid_vnd=${FIRST1}` });
    expect(r.due).toMatchObject({ code: "23514", constraint: "refund_release_exceeds_due", detail: `due_vnd=${E1.agreedPriceVnd}` });
    expect(r.nothing).toMatchObject({ code: "23514", constraint: "refund_effect_check" });
  });

  it("released price comes off the latest instalments; the overpayment check uses the new balance", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const [q] = await rows<Requested>(tx, request(E1.id, { amount: 0, released: SECOND1 }));
      await approveB1(tx, q.refund_id);
      const m = await money(tx, E1.id);
      const alloc = await rows<{ sequence: number; paid_vnd: string; released_vnd: string; status: string }>(
        tx,
        sql`select sequence, paid_vnd, released_vnd, status from app_payment_allocation(array[${E1.id}]::uuid[]) order by sequence`,
      );
      const next = await rows(tx, sql`select * from app_enrolment_next_due(array[${E1.id}]::uuid[])`);
      const status = await one<{ status: string }>(tx, sql`select status from app_tuition_status(array[${E1.id}]::uuid[])`);
      // Nothing is owed any more: a payment of 1 đồng is an overpayment.
      const over = await fails(
        tx,
        sql`select * from app_record_payment(${E1.id}::uuid, 1::bigint, 'cash', ${NOW}::timestamptz, null::text, false, ${randomUUID()}::uuid)`,
      );
      return { m, alloc, next, status: status.status, over };
    });
    expect(r.m).toMatchObject({ released_vnd: String(SECOND1), due_vnd: String(FIRST1), balance_vnd: "0" });
    expect(r.alloc.map((a) => [a.sequence, Number(a.paid_vnd), Number(a.released_vnd), a.status])).toEqual([
      [1, FIRST1, 0, "paid"],
      [2, 0, SECOND1, "paid"],
    ]);
    expect(r.next).toEqual([]);
    expect(r.status).toBe("paid");
    expect(r.over).toMatchObject({ constraint: "payment_overpayment", detail: "balance_vnd=0" });
  });

  it("an approved refund that ends the enrolment finishes it and closes its class place", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const [q] = await rows<Requested>(tx, request(E1.id, { amount: 50_000, ends: true, on: "2027-03-01" }));
      await approveB1(tx, q.refund_id);
      return {
        e: await one(tx, sql`select status, end_date::text from enrolment where id = ${E1.id}`),
        place: await one(tx, sql`select left_on::text from class_enrolment where id = ${PLACE1.id}`),
      };
    });
    expect(r.e).toEqual({ status: "finished", end_date: "2027-02-28" });
    expect(r.place).toEqual({ left_on: "2027-02-28" });
  });

  it("who requests and who decides (defaults row 115), with another branch and the settings", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const id2 = await seededRefund(tx, E2.id);
      await as(tx, seeded("sales")); // branch 2
      const [salesReq] = await rows<Requested>(tx, request(E2.id, { method: "cash", paidAt: NOW }));
      const salesDecide = await fails(tx, decide(id2, true));
      await as(tx, seeded("branch_manager")); // branch 1 only
      const otherBranch = await fails(tx, decide(id2, true));
      const otherBranchRequest = await fails(tx, request(E2.id));
      await as(tx, seeded("accountant"));
      const accountantDecide = await fails(tx, decide(id2, true));
      await as(tx, seeded("owner"));
      const noNote = await fails(tx, decide(id2, false, "  "));
      const [rej] = await rows<{ status: string }>(tx, decide(id2, false, "Đã trao đổi lại với gia đình"));
      // No approval required: the accountant records at once (method and date given); sales still only request.
      await setSetting(tx, "refunds.approval_required", false);
      await as(tx, seeded("accountant"));
      const [atOnce] = await rows<Requested>(tx, request(E2.id, { amount: 10_000, method: "bank_transfer", paidAt: NOW }));
      const [noMethod] = await rows<Requested>(tx, request(E2.id, { amount: 10_000 }));
      const [byAccountant] = await rows<{ status: string }>(tx, decide(noMethod.refund_id, true));
      await as(tx, seeded("sales"));
      const [salesStill] = await rows<Requested>(tx, request(E2.id, { amount: 10_000, method: "cash", paidAt: NOW }));
      return { salesReq: salesReq.status, salesDecide, otherBranch, otherBranchRequest, accountantDecide, noNote, rej, atOnce: atOnce.status, byAccountant, salesStill: salesStill.status };
    });
    expect(r.salesReq).toBe("requested");
    expect(r.salesDecide).toMatchObject({ code: "42501", constraint: "refund_decide_role" });
    expect(r.otherBranch).toMatchObject({ code: "P0002", constraint: "refund_not_found" });
    expect(r.otherBranchRequest).toMatchObject({ code: "23503", constraint: "refund_enrolment_fk" });
    expect(r.accountantDecide).toMatchObject({ code: "42501", constraint: "refund_decide_role" });
    expect(r.noNote).toMatchObject({ code: "23514", constraint: "refund_decision_note_check" });
    expect(r.rej).toMatchObject({ status: "rejected" });
    expect(r.atOnce).toBe("approved");
    expect(r.byAccountant).toMatchObject({ status: "approved" });
    expect(r.salesStill).toBe("requested");
  });

  it("the requester does not approve their own refund unless refunds.allow_self_approval (defaults row 122); they may withdraw it", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const [a] = await rows<Requested>(tx, request(E1.id, { amount: 10_000 }));
      const ownerOwn = await fails(tx, decide(a.refund_id, true));
      const [withdrawn] = await rows<{ status: string }>(tx, decide(a.refund_id, false, "Rút lại yêu cầu (mẫu)"));
      const [b] = await rows<Requested>(tx, request(E1.id, { amount: 10_000 }));
      const [byOther] = await approveB1(tx, b.refund_id);
      await as(tx, seeded("branch_manager"));
      const [c] = await rows<Requested>(tx, request(E1.id, { amount: 10_000 }));
      const bmOwn = await fails(tx, decide(c.refund_id, true));
      await as(tx, seeded("owner"));
      const [byOwner] = await rows<{ status: string }>(tx, decide(c.refund_id, true));
      await setSetting(tx, "refunds.allow_self_approval", true);
      const [d] = await rows<Requested>(tx, request(E1.id, { amount: 10_000 }));
      const [self] = await rows<{ status: string }>(tx, decide(d.refund_id, true));
      return { ownerOwn, withdrawn: withdrawn.status, byOther: byOther.status, bmOwn, byOwner: byOwner.status, self: self.status };
    });
    expect(r.ownerOwn).toMatchObject({ code: "42501", constraint: "refund_self_approval" });
    expect(r.bmOwn).toMatchObject({ code: "42501", constraint: "refund_self_approval" });
    expect(r).toMatchObject({ withdrawn: "rejected", byOther: "approved", byOwner: "approved", self: "approved" });
  });

  it("HR and teachers cannot request; a repeat with the same key replays, other input with it is refused", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const key = randomUUID();
      const [first] = await rows<Requested>(tx, request(E1.id, { key }));
      const [again] = await rows<Requested>(tx, request(E1.id, { key }));
      const mismatch = await fails(tx, request(E1.id, { key, amount: 1 }));
      await as(tx, seeded("hr"));
      const hr = await fails(tx, request(E1.id));
      await as(tx, seeded("teacher"));
      const teacher = await fails(tx, request(E1.id));
      return { same: again.refund_id === first.refund_id, replayed: again.replayed, mismatch, hr, teacher };
    });
    expect(r).toMatchObject({ same: true, replayed: true });
    expect(r.mismatch).toMatchObject({ code: "23505", constraint: "refund_idempotency_mismatch" });
    expect(r.hr).toMatchObject({ code: "42501", constraint: "refund_request_role" });
    expect(r.teacher).toMatchObject({ code: "42501", constraint: "refund_request_role" });
  });
});

// ===== Transfers ==================================================================================
describe("transfers (#122)", () => {
  it("a branch transfer carries the money, releases the old price, moves the student and closes the old place", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const [t] = await rows<Transferred>(tx, transfer(E1.id, STARTERS.id, B2, { carried: FIRST1, released: E1.agreedPriceVnd }));
      const amounts = await rows<{ branch_id: string; direction: string; amount_vnd: string; price_released_vnd: string }>(
        tx,
        sql`select branch_id, direction, amount_vnd, price_released_vnd from transfer_amount where transfer_id = ${t.transfer_id} order by direction`,
      );
      const newPrice = await one<{ agreed_price_vnd: string }>(tx, sql`select agreed_price_vnd from enrolment_price where enrolment_id = ${t.to_enrolment_id}`);
      const old = await money(tx, E1.id);
      const neu = await money(tx, t.to_enrolment_id);
      const student = await one(tx, sql`select branch_id from student where id = ${E1.studentId}`);
      const e = await one(tx, sql`select status, end_date::text from enrolment where id = ${E1.id}`);
      const place = await one(tx, sql`select left_on::text from class_enrolment where id = ${PLACE1.id}`);
      // The branch-1 manager keeps the old enrolment and the transfer, but no longer the student.
      await as(tx, seeded("branch_manager"));
      const bm = {
        student: (await rows(tx, sql`select 1 from student where id = ${E1.studentId}`)).length,
        oldEnrolment: (await rows(tx, sql`select 1 from enrolment where id = ${E1.id}`)).length,
        transfer: (await rows(tx, sql`select 1 from transfer where id = ${t.transfer_id}`)).length,
        newEnrolment: (await rows(tx, sql`select 1 from enrolment where id = ${t.to_enrolment_id}`)).length,
      };
      return { t, amounts, newPrice, old, neu, student, e, place, bm };
    });
    expect(r.t).toMatchObject({ kind: "branch", branch_id: B1, to_branch_id: B2, replayed: false, from_balance_vnd: "0" });
    const fee = Number(r.newPrice.agreed_price_vnd);
    expect(r.t.to_balance_vnd).toBe(String(fee - FIRST1));
    expect(r.amounts).toEqual([
      { branch_id: B2, direction: "in", amount_vnd: String(FIRST1), price_released_vnd: "0" },
      { branch_id: B1, direction: "out", amount_vnd: String(FIRST1), price_released_vnd: String(E1.agreedPriceVnd) },
    ]);
    expect(r.old).toMatchObject({ paid_vnd: "0", released_vnd: String(E1.agreedPriceVnd), due_vnd: "0", balance_vnd: "0" });
    expect(r.neu).toMatchObject({ paid_vnd: String(FIRST1), released_vnd: "0" });
    expect(r.student).toEqual({ branch_id: B2 });
    expect(r.e).toEqual({ status: "finished", end_date: addDays(TODAY, -1) });
    expect(r.place).toEqual({ left_on: addDays(TODAY, -1) });
    expect(r.bm).toEqual({ student: 0, oldEnrolment: 1, transfer: 1, newEnrolment: 0 });
  });

  it("checks rights, state, course and money", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const out: Record<string, PgFailure> = {};
      out.carried = await fails(tx, transfer(E1.id, STARTERS.id, B2, { carried: FIRST1 + 1 }));
      out.released = await fails(tx, transfer(E1.id, STARTERS.id, B2, { released: E1.agreedPriceVnd + 1 }));
      const b1Only = rec.courses.find((c) => c.branchIds.length === 1 && c.branchIds[0] === B1)!;
      out.notOffered = await fails(tx, transfer(E1.id, b1Only.id, B2));
      out.unchanged = await fails(tx, transfer(E1.id, E1.courseId, null));
      const finished = rec.week4.transfers[0].fromEnrolmentId;
      out.notActive = await fails(tx, transfer(finished, STARTERS.id, B2));
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'payments.overdue_blocks_enrolment', 'false'::jsonb)`); // seeded student is overdue; the #120 block is not tested here
      // A second active enrolment of the student at branch 1 blocks a branch transfer.
      await tx.execute(sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
                           values (${A.id}, ${B1}, ${E1.studentId}, ${STARTERS.id}, '2026-12-01')`);
      out.otherActive = await fails(tx, transfer(E1.id, STARTERS.id, B2));
      await as(tx, seeded("branch_manager")); // branch 1 only
      out.bmOtherBranch = await fails(tx, transfer(E1.id, STARTERS.id, B2));
      await as(tx, seeded("accountant"));
      out.accountant = await fails(tx, transfer(E1.id, STARTERS.id, null));
      return out;
    });
    expect(r.carried).toMatchObject({ code: "23514", constraint: "transfer_carried_exceeds_paid", detail: `paid_vnd=${FIRST1}` });
    expect(r.released).toMatchObject({ code: "23514", constraint: "transfer_release_exceeds_due" });
    expect(r.notOffered).toMatchObject({ code: "23514", constraint: "transfer_course_not_offered" });
    expect(r.unchanged).toMatchObject({ code: "23514", constraint: "transfer_unchanged" });
    expect(r.notActive).toMatchObject({ code: "23514", constraint: "transfer_enrolment_not_active" });
    expect(r.otherActive).toMatchObject({ code: "23514", constraint: "transfer_other_active_enrolments" });
    expect(r.bmOtherBranch).toMatchObject({ code: "42501", constraint: "transfer_role" });
    expect(r.accountant).toMatchObject({ code: "42501", constraint: "transfer_role" });
  });

  it("a course transfer by the branch manager stays at the branch; a repeat replays", async () => {
    const r = await inRollback(seeded("branch_manager"), async (tx) => {
      const b1Only = rec.courses.find((c) => c.branchIds.length === 1 && c.branchIds[0] === B1)!;
      const from = rec.enrolments.find((e) => e.branchId === B1 && e.courseId === STARTERS.id && e.source === "manual" && !rec.week4.transfers.some((t) => t.fromEnrolmentId === e.id))!;
      const key = randomUUID();
      const [t] = await rows<Transferred>(tx, transfer(from.id, b1Only.id, null, { key }));
      const [again] = await rows<Transferred>(tx, transfer(from.id, b1Only.id, null, { key }));
      return { t, again };
    });
    expect(r.t).toMatchObject({ kind: "course", branch_id: B1, to_branch_id: B1, replayed: false });
    expect(r.again).toMatchObject({ transfer_id: r.t.transfer_id, to_enrolment_id: r.t.to_enrolment_id, replayed: true });
  });
});

/** A fresh student at `branch` (default 1) with a 10 000 000 đ enrolment on STARTERS from 2026-03-02. */
async function fresh(tx: Tx, branch: string = B1): Promise<string> {
  const code = `TA${randomUUID().slice(0, 8)}`;
  const [s] = await rows<{ id: string }>(
    tx,
    sql`insert into student (tenant_id, branch_id, student_code, full_name)
        values (${A.id}, ${branch}, ${code}, ${`Học Viên Chuyển ${code} (Mẫu)`}) returning id`,
  );
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
        values (${A.id}, ${branch}, ${s.id}, ${STARTERS.id}, '2026-03-02') returning id`,
  );
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, list_price_vnd, agreed_price_vnd, created_by)
                       values (${A.id}, ${branch}, ${e.id},
                               (select f.fee_vnd from course_fee f where f.course_id = ${STARTERS.id} and f.branch_id = ${branch}),
                               10000000, ${userId("owner")})`);
  return e.id;
}

// ===== Transfers as of their date (0053) ==========================================================
describe("transfers as of their date (#122, 0053)", () => {
  const pay = (enrolmentId: string, amount: number, day: string) =>
    sql`select * from app_record_payment(${enrolmentId}::uuid, ${amount}::bigint, 'cash', ${`${day}T09:00:00+07:00`}::timestamptz,
          'Nhập bù phiếu thu cũ (mẫu)', false, ${randomUUID()}::uuid)`;
  const limit = async (tx: Tx, enrolmentId: string, day: string) =>
    (await one<{ v: string | null }>(tx, sql`select app_transfer_carry_limit(${enrolmentId}::uuid, ${day}::date)::text as v`)).v;

  it("a back-dated transfer cannot carry payments dated after it", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const id = await fresh(tx);
      await tx.execute(pay(id, 4_000_000, "2026-03-01"));
      await tx.execute(pay(id, 3_000_000, "2026-03-20"));
      const limits = {
        before: await limit(tx, id, "2026-02-28"),
        mid: await limit(tx, id, "2026-03-10"),
        sameDay: await limit(tx, id, "2026-03-20"),
        today: await limit(tx, id, TODAY),
      };
      const over = await fails(tx, transfer(id, STARTERS.id, B2, { on: "2026-03-10", carried: 4_000_001 }));
      const [t] = await rows<Transferred>(tx, transfer(id, STARTERS.id, B2, { on: "2026-03-10", carried: 4_000_000 }));
      return { limits, over, t, old: await money(tx, id), after: await limit(tx, id, TODAY) };
    });
    expect(r.limits).toEqual({ before: "0", mid: "4000000", sameDay: "7000000", today: "7000000" });
    expect(r.over).toMatchObject({ code: "23514", constraint: "transfer_carried_exceeds_paid", detail: "paid_vnd=4000000" });
    expect(r.t).toMatchObject({ kind: "branch", replayed: false });
    // The payment of 2026-03-20 stays with the old enrolment (a credit staff refund or leave).
    expect(r.old).toMatchObject({ paid_vnd: "3000000" });
    expect(r.after).toBe("3000000");
  });

  it("money paid back after the transfer date counts against it; never below zero", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      await setSetting(tx, "refunds.approval_required", false);
      const id = await fresh(tx);
      await tx.execute(pay(id, 4_000_000, "2026-03-01"));
      const [q] = await rows<Requested>(
        tx,
        request(id, { amount: 3_000_000, on: "2026-03-15", method: "cash", paidAt: "2026-03-15T09:00:00+07:00" }),
      );
      await tx.execute(pay(id, 5_000_000, "2026-03-25"));
      const mid = await limit(tx, id, "2026-03-10"); // 4M then, but only 1M held on 03-15
      const over = await fails(tx, transfer(id, STARTERS.id, B2, { on: "2026-03-10", carried: 1_000_001 }));
      const late = await limit(tx, id, "2026-03-25");
      const none = await limit(tx, id, "2026-02-01");
      return { status: q.status, mid, over, late, none };
    });
    expect(r).toMatchObject({ status: "approved", mid: "1000000", late: "6000000", none: "0" });
    expect(r.over).toMatchObject({ constraint: "transfer_carried_exceeds_paid", detail: "paid_vnd=1000000" });
  });

  it("refuses a date later than today or before 2000; today and earlier are accepted", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const id = await fresh(tx);
      return {
        tomorrow: await fails(tx, transfer(id, STARTERS.id, B2, { on: addDays(TODAY, 1) })),
        old: await fails(tx, transfer(id, STARTERS.id, B2, { on: "1999-12-31" })),
        today: (await rows<Transferred>(tx, transfer(id, STARTERS.id, B2, { on: TODAY })))[0].kind,
      };
    });
    expect(r.tomorrow).toMatchObject({ code: "23514", constraint: "transfer_on_check", detail: `today=${TODAY}` });
    expect(r.old).toMatchObject({ code: "23514", constraint: "transfer_on_check" });
    expect(r.today).toBe("branch");
  });

  it("the carry limit is NULL without tuition rights at the enrolment's branch, in another tenant and for a NULL date", async () => {
    const out: Record<string, string | null> = {};
    out.owner = await inRollback(seeded("owner"), (tx) => limit(tx, E2.id, TODAY));
    out.nullDate = await inRollback(seeded("owner"), async (tx) =>
      (await one<{ v: string | null }>(tx, sql`select app_transfer_carry_limit(${E2.id}::uuid, null::date)::text as v`)).v,
    );
    out.bmOtherBranch = await inRollback(seeded("branch_manager"), (tx) => limit(tx, E2.id, TODAY));
    for (const role of ["hr", "teacher"] as const) out[role] = await inRollback(seeded(role), (tx) => limit(tx, E1.id, TODAY));
    out.otherTenant = await inRollback(seeded("owner", B), (tx) => limit(tx, E1.id, TODAY));
    out.system = await asSystem((tx) => limit(tx, E1.id, TODAY));
    expect(out.owner).not.toBeNull();
    expect(out).toMatchObject({ nullDate: null, bmOtherBranch: null, hr: null, teacher: null, otherTenant: null, system: null });
  });
});

// ===== Replays and the kind on the amount rows (0053, PR #260 review) ===========================
describe("transfer replays compare every input; the kind is on the amount rows (#122, 0053)", () => {
  /** A sessions course offered at branch 2 other than STARTERS (the new course of a branch transfer). */
  const SESSIONS2 = rec.courses.find((c) => c.billingUnit === "sessions" && c.branchIds.includes(B2))!;

  it("a repeat with another agreed price, sessions purchased or salesperson is a mismatch; the same input replays", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const id = E1.id;
      const key = randomUUID();
      const base = { key, price: 9_000_000, sessions: 20, salesperson: userId("sales") };
      const [t] = await rows<Transferred>(tx, transfer(id, SESSIONS2.id, B2, base));
      return {
        t,
        same: (await rows<Transferred>(tx, transfer(id, SESSIONS2.id, B2, base)))[0],
        price: await fails(tx, transfer(id, SESSIONS2.id, B2, { ...base, price: 1 })),
        noPrice: await fails(tx, transfer(id, SESSIONS2.id, B2, { ...base, price: null })),
        sessions: await fails(tx, transfer(id, SESSIONS2.id, B2, { ...base, sessions: 21 })),
        noSessions: await fails(tx, transfer(id, SESSIONS2.id, B2, { ...base, sessions: null })),
        salesperson: await fails(tx, transfer(id, SESSIONS2.id, B2, { ...base, salesperson: userId("owner") })),
        noSalesperson: await fails(tx, transfer(id, SESSIONS2.id, B2, { ...base, salesperson: null })),
        transfers: await count(tx, "transfer"),
      };
    });
    expect(SESSIONS2.sessionCount).not.toBe(20);
    expect(SESSIONS2.feeVnd).not.toBe(9_000_000);
    expect(r.t).toMatchObject({ kind: "branch", replayed: false });
    expect(r.same).toMatchObject({ transfer_id: r.t.transfer_id, to_enrolment_id: r.t.to_enrolment_id, replayed: true });
    for (const k of ["price", "noPrice", "sessions", "noSessions", "salesperson", "noSalesperson"] as const) {
      expect(r[k], k).toMatchObject({ code: "23505", constraint: "transfer_idempotency_mismatch" });
    }
  });

  it("defaults count as given: no price means the fee then, no sessions the course's count; a later fee change still replays", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const key = randomUUID();
      const [t] = await rows<Transferred>(tx, transfer(E1.id, SESSIONS2.id, B2, { key }));
      const stored = await one<{ agreed_price_vnd: string; list_price_vnd: string; sessions_purchased: number }>(
        tx,
        sql`select p.agreed_price_vnd, p.list_price_vnd, e.sessions_purchased
              from enrolment e join enrolment_price p on p.enrolment_id = e.id and p.revision = 1
             where e.id = ${t.to_enrolment_id}`,
      );
      // The explicit values equal to the defaults are the same input.
      const explicit = (
        await rows<Transferred>(tx, transfer(E1.id, SESSIONS2.id, B2, { key, price: SESSIONS2.feeVnd, sessions: SESSIONS2.sessionCount }))
      )[0];
      await tx.execute(sql`update course_fee set fee_vnd = fee_vnd + 1000 where course_id = ${SESSIONS2.id} and branch_id = ${B2}`);
      const afterFeeChange = (await rows<Transferred>(tx, transfer(E1.id, SESSIONS2.id, B2, { key })))[0];
      return { t, stored, explicit, afterFeeChange };
    });
    expect(r.stored).toEqual({
      agreed_price_vnd: String(SESSIONS2.feeVnd),
      list_price_vnd: String(SESSIONS2.feeVnd),
      sessions_purchased: SESSIONS2.sessionCount,
    });
    expect(r.explicit).toMatchObject({ transfer_id: r.t.transfer_id, replayed: true });
    expect(r.afterFeeChange).toMatchObject({ transfer_id: r.t.transfer_id, replayed: true });
  });

  it("both amount rows carry the transfer's kind; a viewer holding only the new branch reads 'branch'", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      // From branch 2 to branch 1: the seeded branch manager holds branch 1 only.
      const id = await fresh(tx, B2);
      const [t] = await rows<Transferred>(tx, transfer(id, STARTERS.id, B1));
      const amounts = await rows<{ direction: string; kind: string }>(
        tx,
        sql`select direction, kind from transfer_amount where transfer_id = ${t.transfer_id} order by direction`,
      );
      await as(tx, seeded("branch_manager"));
      const bm = {
        transfer: (await rows(tx, sql`select 1 from transfer where id = ${t.transfer_id}`)).length,
        amounts: await rows<{ direction: string; kind: string }>(
          tx,
          sql`select direction, kind from transfer_amount where transfer_id = ${t.transfer_id}`,
        ),
      };
      return { t, amounts, bm };
    });
    expect(seeded("branch_manager").branchIds).toEqual([B1]);
    expect(r.t).toMatchObject({ kind: "branch", branch_id: B2, to_branch_id: B1 });
    expect(r.amounts).toEqual([
      { direction: "in", kind: "branch" },
      { direction: "out", kind: "branch" },
    ]);
    expect(r.bm).toEqual({ transfer: 0, amounts: [{ direction: "in", kind: "branch" }] });
  });

  it("a course transfer's rows say 'course'; the seeded rows were backfilled; the FK keeps the copy equal", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const b1Only = rec.courses.find((c) => c.branchIds.length === 1 && c.branchIds[0] === B1)!;
      const [t] = await rows<Transferred>(tx, transfer(await fresh(tx), b1Only.id, null));
      const kinds = await rows<{ kind: string }>(tx, sql`select distinct kind from transfer_amount where transfer_id = ${t.transfer_id}`);
      const differ = await one<{ n: number }>(
        tx,
        sql`select count(*)::int as n from transfer_amount ta join transfer t on t.id = ta.transfer_id where ta.kind <> t.kind`,
      );
      const seededKinds = await rows<{ kind: string }>(
        tx,
        sql`select distinct ta.kind from transfer_amount ta join transfer t on t.id = ta.transfer_id
             where t.idempotency_key in (${sql.join(rec.week4.transfers.map((x) => sql`${x.idempotencyKey}::uuid`), sql`, `)})`,
      );
      const fk = await one<{ def: string }>(
        tx,
        sql`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'transfer_amount_transfer_fk'`,
      );
      return { kinds, differ: differ.n, seededKinds, fk: fk.def };
    });
    expect(r.kinds).toEqual([{ kind: "course" }]);
    expect(r.differ).toBe(0);
    expect(r.seededKinds).toEqual([{ kind: "course" }]);
    expect(r.fk).toBe(
      "FOREIGN KEY (tenant_id, transfer_id, transfer_on, kind) REFERENCES transfer(tenant_id, id, transfer_on, kind)",
    );
  });
});

// ===== Pauses =====================================================================================
describe("pauses (#123)", () => {
  const insert = (enrolmentId: string, branchId: string, from: string, to: string) =>
    sql`insert into pause (tenant_id, branch_id, enrolment_id, starts_on, ends_on, reason)
        values (${A.id}, ${branchId}, ${enrolmentId}, ${from}, ${to}, 'Ốm dài ngày (mẫu)') returning id`;

  it("a branch manager pauses up to pauses.max_days; longer needs the owner; pauses never overlap", async () => {
    const r = await inRollback(seeded("branch_manager"), async (tx) => {
      const ok = await one<{ id: string }>(tx, insert(E1.id, B1, "2027-01-01", "2027-03-01")); // 60 days
      const long = await fails(tx, insert(E1.id, B1, "2027-04-01", "2027-05-31")); // 61 days
      const extend = await fails(tx, sql`update pause set ends_on = '2027-03-02' where id = ${ok.id}`);
      const overlap = await fails(tx, insert(E1.id, B1, "2027-03-01", "2027-03-05"));
      const paused = await one(tx, sql`select app_enrolment_paused_on(${E1.id}, '2027-02-01') as a, app_enrolment_paused_on(${E1.id}, '2027-03-02') as b`);
      await tx.execute(sql`update pause set status = 'cancelled' where id = ${ok.id}`);
      const cancelled = await one(tx, sql`select status, cancelled_by from pause where id = ${ok.id}`);
      const reopen = await fails(tx, sql`update pause set status = 'active' where id = ${ok.id}`);
      const remove = (await fails(tx, sql`delete from pause where id = ${ok.id}`)).code;
      await as(tx, seeded("owner"));
      await tx.execute(insert(E1.id, B1, "2027-04-01", "2027-05-31"));
      await setSetting(tx, "pauses.max_days", 90);
      await as(tx, seeded("branch_manager"));
      await tx.execute(insert(E1.id, B1, "2027-06-01", "2027-08-29"));
      return { long, extend, overlap, paused, cancelled, reopen, remove };
    });
    expect(r.long).toMatchObject({ code: "42501", constraint: "pause_owner_required", detail: "max_days=60" });
    expect(r.extend).toMatchObject({ code: "42501", constraint: "pause_owner_required" });
    expect(r.overlap).toMatchObject({ code: "23P01", constraint: "pause_overlap" });
    expect(r.paused).toEqual({ a: true, b: false });
    expect(r.cancelled).toEqual({ status: "cancelled", cancelled_by: userId("branch_manager") });
    expect(r.reopen).toMatchObject({ code: "23514", constraint: "pause_cancelled_final" });
    expect(r.remove).toBe("42501"); // never deleted: no DELETE grant
  });

  it("a pause lies within the enrolment; a branch manager may shorten a pause over the limit, never lengthen it", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const { d } = await one<{ d: string }>(tx, sql`select (start_date - 1)::text as d from enrolment where id = ${E1.id}`);
      const before = await fails(tx, insert(E1.id, B1, d, "2027-01-10"));
      const long = await one<{ id: string }>(tx, insert(E1.id, B1, "2027-04-01", "2027-06-29")); // 90 days, by the owner
      await as(tx, seeded("branch_manager"));
      await tx.execute(sql`update pause set ends_on = '2027-06-15' where id = ${long.id}`); // 76 days: shorter, allowed
      const longer = await fails(tx, sql`update pause set ends_on = '2027-06-20' where id = ${long.id}`);
      await tx.execute(sql`update pause set ends_on = '2027-05-01' where id = ${long.id}`);
      return { before, longer, ends: (await one<{ e: string }>(tx, sql`select ends_on::text as e from pause where id = ${long.id}`)).e };
    });
    expect(r.before).toMatchObject({ code: "23514", constraint: "pause_outside_enrolment" });
    expect(r.longer).toMatchObject({ code: "42501", constraint: "pause_owner_required" });
    expect(r.ends).toBe("2027-05-01");
  });

  it("only owners and branch managers pause, only active enrolments, only at their branches", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const finished = rec.week4.transfers[0];
      const notActive = await fails(tx, insert(finished.fromEnrolmentId, finished.branchId, "2027-01-01", "2027-01-10"));
      await as(tx, seeded("accountant"));
      const accountant = await fails(tx, insert(E1.id, B1, "2027-01-01", "2027-01-10"));
      await as(tx, seeded("sales"));
      const sales = await fails(tx, insert(E2.id, B2, "2027-01-01", "2027-01-10"));
      await as(tx, seeded("branch_manager"));
      const otherBranch = await fails(tx, insert(E2.id, B2, "2027-01-01", "2027-01-10"));
      return { notActive, accountant: accountant.code, sales: sales.code, otherBranch: otherBranch.code };
    });
    expect(r.notActive).toMatchObject({ code: "23514", constraint: "pause_enrolment_not_active" });
    expect(r).toMatchObject({ accountant: "42501", sales: "42501", otherBranch: "42501" });
  });
});

// ===== Overdue follow-up tasks ====================================================================
describe("overdue follow-up tasks (#118)", () => {
  type Change = { follow_up_task_id: string; enrolment_id: string; branch_id: string; change: string };
  const sync = (asOf: string | null = "2030-01-01") => sql`select * from app_follow_up_overdue_sync(${asOf}::date)`;
  const today = async (tx: Tx) =>
    (await one<{ d: string }>(tx, sql`select (now() at time zone time_zone)::date::text as d from tenant where id = ${A.id}`)).d;

  it("the job opens one task per overdue enrolment, assigned to the salesperson or else the branch manager, and closes it when paid", async () => {
    const r = await asSystem(async (tx) => {
      const created = await rows<Change>(tx, sync());
      const tasks = await rows<{ enrolment_id: string; assigned_user_id: string | null; due_on: string; overdue_since: string }>(
        tx,
        sql`select enrolment_id, assigned_user_id, due_on::text, overdue_since::text from follow_up_task where kind = 'overdue' order by enrolment_id`,
      );
      const again = await rows<Change>(tx, sync());
      const day = await today(tx);
      // Paid in full (as the owner, in the same transaction): the next run closes the task.
      await as(tx, seeded("owner"));
      await tx.execute(sql`select * from app_record_payment(${E1.id}::uuid, ${SECOND1}::bigint, 'cash', ${NOW}::timestamptz, null::text, false, ${randomUUID()}::uuid)`);
      await as(tx, { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] });
      const closed = await rows<Change>(tx, sync());
      return { created, tasks, again, closed, day };
    });
    expect(r.created.map((c) => [c.enrolment_id, c.change]).sort()).toEqual([[E1.id, "created"], [E2.id, "created"]].sort());
    const t1 = r.tasks.find((t) => t.enrolment_id === E1.id)!;
    const t2 = r.tasks.find((t) => t.enrolment_id === E2.id)!;
    // Sales work at branch 2 only: E1 (branch 1) goes to the branch-1 manager.
    // due_on is never later than today, even when the job runs as of a later date.
    expect(t1).toMatchObject({ assigned_user_id: userId("branch_manager"), due_on: r.day, overdue_since: PAY1.instalments[1].dueDate });
    expect(t2).toMatchObject({ assigned_user_id: userId("sales"), overdue_since: PAY2.instalments[1].dueDate });
    expect(r.again).toEqual([]);
    expect(r.closed).toEqual([expect.objectContaining({ enrolment_id: E1.id, change: "closed" })]);
  });

  it("a task marked done stays done and the same episode opens no new task; sales record the outcome only", async () => {
    const r = await asSystem(async (tx) => {
      await tx.execute(sync());
      const id = (await one<{ id: string }>(tx, sql`select id from follow_up_task where kind = 'overdue' and enrolment_id = ${E2.id}`)).id;
      await as(tx, seeded("sales"));
      const reassign = await fails(tx, sql`update follow_up_task set assigned_user_id = ${userId("owner")} where id = ${id}`);
      const close = await fails(tx, sql`update follow_up_task set status = 'closed' where id = ${id}`);
      await tx.execute(sql`update follow_up_task set outcome = 'Phụ huynh hẹn đóng cuối tuần (mẫu)', status = 'done' where id = ${id}`);
      const done = await one(tx, sql`select status, outcome_by, done_by from follow_up_task where id = ${id}`);
      const final = await fails(tx, sql`update follow_up_task set status = 'open' where id = ${id}`);
      await as(tx, { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] });
      const again = await rows<Change>(tx, sync());
      return { reassign, close, done, final, again };
    });
    expect(r.reassign).toMatchObject({ code: "42501", constraint: "follow_up_task_sales" });
    expect(r.close).toMatchObject({ code: "42501", constraint: "follow_up_task_sales" });
    expect(r.done).toEqual({ status: "done", outcome_by: userId("sales"), done_by: userId("sales") });
    expect(r.final).toMatchObject({ code: "23514", constraint: "follow_up_task_final" });
    expect(r.again).toEqual([]);
  });

  it("staff never insert overdue tasks (only the job does); renewal tasks they may", async () => {
    const overdue = (assignee: string) =>
      sql`insert into follow_up_task (tenant_id, branch_id, enrolment_id, student_id, kind, assigned_user_id, due_on, overdue_since)
          values (${A.id}, ${B1}, ${E1.id}, ${E1.studentId}, 'overdue', ${assignee}, '2027-02-01', '2027-01-01')`;
    const r = await inRollback(seeded("branch_manager"), async (tx) => {
      const bm = await fails(tx, overdue(userId("branch_manager")));
      await as(tx, seeded("owner"));
      const owner = await fails(tx, overdue(userId("owner")));
      await as(tx, seeded("sales"));
      const sales = await fails(
        tx,
        sql`insert into follow_up_task (tenant_id, branch_id, enrolment_id, student_id, kind, assigned_user_id, due_on, overdue_since)
            values (${A.id}, ${B2}, ${E2.id}, ${E2.studentId}, 'overdue', ${userId("sales")}, '2027-02-01', '2027-01-01')`,
      );
      // A second follow-up of the seeded renewal at branch 2 (0063: it names the renewal), after the
      // salesperson marks the first one done.
      await tx.execute(sql`update follow_up_task set status = 'done' where kind = 'renewal' and branch_id = ${B2}`);
      await tx.execute(sql`insert into follow_up_task (tenant_id, branch_id, enrolment_id, student_id, kind, renewal_id, assigned_user_id, due_on)
                           select tenant_id, branch_id, enrolment_id, student_id, 'renewal', id, ${userId("sales")}, '2027-02-01'
                             from renewal where branch_id = ${B2} and enrolment_id = ${RENEWED2.toEnrolmentId}`);
      // The job still opens them, after the staff attempts, with its own dates.
      await as(tx, { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] });
      const created = await rows<Change>(tx, sync());
      const policy = await rows(tx, sql`select 1 from pg_policies where tablename = 'follow_up_task' and policyname = 'follow_up_task_app_insert'
                                          and roles = '{iem_app}' and with_check = '(kind = ''renewal''::text)'`);
      return { bm, owner, sales, created: created.length, policy: policy.length };
    });
    for (const f of [r.bm, r.owner, r.sales]) expect(f).toMatchObject({ code: "42501", constraint: "follow_up_task_kind" });
    expect(r).toMatchObject({ created: 2, policy: 1 });
  });

  it("a task closed by the job opens again when the same instalment is overdue again (payment voided)", async () => {
    const r = await asSystem(async (tx) => {
      const first = await rows<Change>(tx, sync());
      await as(tx, seeded("owner"));
      const [p] = await rows<{ payment_id: string }>(
        tx,
        sql`select * from app_record_payment(${E1.id}::uuid, ${SECOND1}::bigint, 'cash', ${NOW}::timestamptz, null::text, false, ${randomUUID()}::uuid)`,
      );
      await as(tx, { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] });
      const closed = await rows<Change>(tx, sync());
      await as(tx, seeded("owner"));
      await tx.execute(sql`select * from app_void_payment(${p.payment_id}::uuid, 'Ghi nhầm khoản thu (mẫu)')`);
      await as(tx, { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] });
      const reopened = await rows<Change>(tx, sync());
      const tasks = await rows<{ status: string; overdue_since: string }>(
        tx,
        sql`select status, overdue_since::text from follow_up_task where kind = 'overdue' and enrolment_id = ${E1.id} order by created_at, status`,
      );
      return { first: first.find((c) => c.enrolment_id === E1.id), closed, reopened, tasks };
    });
    expect(r.first).toMatchObject({ change: "created" });
    expect(r.closed).toEqual([expect.objectContaining({ enrolment_id: E1.id, change: "closed" })]);
    expect(r.reopened).toEqual([expect.objectContaining({ enrolment_id: E1.id, change: "created" })]);
    expect(r.reopened[0].follow_up_task_id).not.toBe(r.first!.follow_up_task_id);
    const since = PAY1.instalments[1].dueDate;
    expect(r.tasks.map((t) => [t.status, t.overdue_since]).sort()).toEqual([["closed", since], ["open", since]]);
  });

  it("tasks go only to active tuition roles of the branch: the job's choice and every reassignment", async () => {
    const r = await asSystem(async (tx) => {
      // E2's salesperson (branch 2) becomes a teacher: the job does not give them the task, and
      // branch 2 has no branch manager, so it stays unassigned.
      await as(tx, seeded("owner"));
      await tx.execute(sql`update app_user set role = 'teacher' where id = ${userId("sales")}`);
      await as(tx, { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] });
      await tx.execute(sync());
      const t2 = await one<{ assigned_user_id: string | null }>(tx, sql`select assigned_user_id from follow_up_task where kind = 'overdue' and enrolment_id = ${E2.id}`);
      const { id } = await one<{ id: string }>(tx, sql`select id from follow_up_task where kind = 'overdue' and enrolment_id = ${E1.id}`);
      const assign = (u: string) => sql`update follow_up_task set assigned_user_id = ${u} where id = ${id}`;
      await as(tx, seeded("branch_manager"));
      const out: Record<string, string | undefined> = {};
      for (const role of ["hr", "teacher", "sales"] as const) out[role] = (await fails(tx, assign(userId(role)))).constraint;
      await tx.execute(assign(userId("accountant")));
      await as(tx, seeded("owner"));
      // A second active owner first: a center keeps at least one (0118, app_user_last_owner_guard).
      await tx.execute(sql`insert into app_user (tenant_id, email, full_name, role, status)
                           values (${A.id}, 'chu.hai@mau-a.example', 'Chủ Hai (Mẫu)', 'owner', 'active')`);
      await tx.execute(sql`update app_user set status = 'disabled' where id = ${userId("owner")}`);
      await as(tx, seeded("branch_manager"));
      out.disabled = (await fails(tx, assign(userId("owner")))).constraint;
      out.renewalToHr = (
        await fails(
          tx,
          sql`insert into follow_up_task (tenant_id, branch_id, enrolment_id, student_id, kind, assigned_user_id, due_on)
              values (${A.id}, ${B1}, ${E1.id}, ${E1.studentId}, 'renewal', ${userId("hr")}, '2027-02-01')`,
        )
      ).constraint;
      const t1 = await one<{ assigned_user_id: string }>(tx, sql`select assigned_user_id from follow_up_task where id = ${id}`);
      return { t2: t2.assigned_user_id, t1: t1.assigned_user_id, out };
    });
    expect(r.t2).toBeNull();
    expect(r.t1).toBe(userId("accountant"));
    expect(r.out).toEqual({
      hr: "follow_up_task_assignee",
      teacher: "follow_up_task_assignee",
      sales: "follow_up_task_assignee", // works at branch 2 only (and is a teacher now)
      disabled: "follow_up_task_assignee",
      renewalToHr: "follow_up_task_assignee",
    });
  });

  it("a branch manager syncs their branch only; teachers, HR and sales cannot sync", async () => {
    const r = await inRollback(seeded("branch_manager"), async (tx) => {
      const created = await rows<Change>(tx, sync(null));
      const out: Record<string, string | undefined> = {};
      for (const role of ["teacher", "hr", "sales"] as const) {
        await as(tx, seeded(role));
        out[role] = (await fails(tx, sync(null))).constraint;
      }
      return { created: created.map((c) => c.branch_id), out };
    });
    expect(r.created).toEqual([B1]);
    expect(r.out).toEqual({ teacher: "follow_up_sync_role", hr: "follow_up_sync_role", sales: "follow_up_sync_role" });
  });

  it("users sync as of today only; only the job passes another date; a task is not done before its instalment is overdue", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const day = await today(tx);
      // E1's unpaid instalment moves to the far future: nothing of E1 is overdue today.
      const due = await rows<{ id: string; amount_vnd: string }>(
        tx,
        sql`select id, amount_vnd from payment_schedule where enrolment_id = ${E1.id} and status = 'due' order by sequence`,
      );
      const { s } = await one<{ s: string }>(tx, sql`select app_payment_schedule_stamp(${E1.id}::uuid) as s`);
      const items = due.map((x, i) => ({ id: x.id, dueDate: i === due.length - 1 ? "2099-06-01" : "2026-06-01", amountVnd: Number(x.amount_vnd) }));
      await tx.execute(sql`select * from app_replace_payment_schedule(${E1.id}::uuid, ${s}, ${JSON.stringify(items)}::jsonb)`);
      await as(tx, seeded("branch_manager"));
      const future = await fails(tx, sync("2099-07-01"));
      const past = await fails(tx, sync("2026-01-01"));
      await as(tx, seeded("owner"));
      const ownerFuture = await fails(tx, sync("2099-07-01"));
      await as(tx, seeded("accountant"));
      const accountantPast = await fails(tx, sync("2026-01-01"));
      await as(tx, seeded("branch_manager"));
      const asToday = await rows<Change>(tx, sync(day)); // today, spelled out, is allowed
      const asNull = await rows<Change>(tx, sync(null));
      const noTask = (await one<{ n: number }>(tx, sql`select count(*)::int as n from follow_up_task where kind = 'overdue'`)).n;
      // The job may pass a date (backfill); the task is still due today at the latest.
      await as(tx, { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] });
      const job = await rows<Change>(tx, sync("2099-07-01"));
      const task = await one<{ id: string; due_on: string; overdue_since: string }>(
        tx,
        sql`select id, due_on::text, overdue_since::text from follow_up_task where kind = 'overdue' and enrolment_id = ${E1.id} and status = 'open'`,
      );
      await as(tx, seeded("branch_manager"));
      const done = await fails(tx, sql`update follow_up_task set outcome = 'Đã gọi (mẫu)', status = 'done' where id = ${task.id}`);
      await tx.execute(sql`update follow_up_task set outcome = 'Đã gọi (mẫu)' where id = ${task.id}`); // the outcome alone is fine
      const status = (await one<{ status: string }>(tx, sql`select status from follow_up_task where id = ${task.id}`)).status;
      return { day, future, past, ownerFuture, accountantPast, asToday, asNull, noTask, job, task, done, status };
    });
    for (const f of [r.future, r.past, r.ownerFuture, r.accountantPast]) expect(f).toMatchObject({ code: "42501", constraint: "follow_up_sync_as_of" });
    expect([...r.asToday, ...r.asNull].filter((c) => c.enrolment_id === E1.id)).toEqual([]);
    expect(r.noTask).toBe(0);
    expect(r.job).toContainEqual(expect.objectContaining({ enrolment_id: E1.id, change: "created" }));
    expect(r.task).toMatchObject({ due_on: r.day, overdue_since: "2099-06-01" });
    expect(r.done).toMatchObject({ code: "23514", constraint: "follow_up_task_not_yet_overdue" });
    expect(r.status).toBe("open");
  });
});

// ===== Portal =====================================================================================
describe("portal tuition (#114 AC5, defaults rows 31 and 121)", () => {
  let phoneSeq = Math.floor(Math.random() * 400_000);
  const newPhone = () => `0108${String(++phoneSeq).padStart(6, "0")}`;

  async function family(tx: Tx, opts: { adult?: boolean } = {}) {
    const phone = newPhone();
    const s = await one<{ id: string }>(
      tx,
      sql`insert into student (tenant_id, branch_id, student_code, status, full_name, date_of_birth, phone, portal_access)
          values (${A.id}, ${B1}, ${`RT-${randomUUID().slice(0, 8)}`}, 'enrolled', 'Học Viên Cổng Học Phí (Mẫu)',
                  ${opts.adult ? "2000-01-01" : "2016-01-01"}::date, ${opts.adult ? phone : null}, ${opts.adult ? true : false}) returning id`,
    );
    const e = await one<{ id: string }>(
      tx,
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
          values (${A.id}, ${B1}, ${s.id}, ${STARTERS.id}, '2026-11-01') returning id`,
    );
    await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd, created_by)
                         values (${A.id}, ${B1}, ${e.id}, 1, ${STARTERS.feeVnd}, 3000000, ${userId("owner")})`);
    await tx.execute(sql`select * from app_record_payment(${e.id}::uuid, 1000000::bigint, 'cash', ${NOW}::timestamptz, null::text, false, ${randomUUID()}::uuid)`);
    const [q] = await rows<Requested>(tx, request(e.id, { amount: 200_000 }));
    await approveB1(tx, q.refund_id);
    await rows<Requested>(tx, request(e.id, { amount: 50_000 })); // stays requested: never shown
    let account: { id: string };
    if (opts.adult) {
      account = await one(tx, sql`insert into portal_account (tenant_id, kind, student_id, phone) values (${A.id}, 'student', ${s.id}, ${phone}) returning id`);
    } else {
      const g = await one<{ id: string }>(tx, sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Phụ Huynh Học Phí (Mẫu)', ${phone}) returning id`);
      await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${A.id}, ${s.id}, ${g.id}, 'mother')`);
      account = await one(tx, sql`insert into portal_account (tenant_id, kind, guardian_id, phone) values (${A.id}, 'guardian', ${g.id}, ${phone}) returning id`);
    }
    await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${account.id}, ${s.id})`);
    return { student: s.id, enrolment: e.id, account: account.id };
  }
  const read = async (tx: Tx, account: string, student: string) => ({
    tuition: await rows<Record<string, unknown>>(tx, sql`select * from app_portal_student_tuition(${account}::uuid, ${student}::uuid)`),
    instalments: await rows(tx, sql`select * from app_portal_student_instalments(${account}::uuid, ${student}::uuid)`),
    payments: await rows<{ kind: string; amount_vnd: string; receipt_number: string | null }>(
      tx,
      sql`select * from app_portal_student_payments(${account}::uuid, ${student}::uuid)`,
    ),
  });

  it("a parent sees their own child's tuition and money history; another family's account sees nothing", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const fa = await family(tx);
      const fb = await family(tx);
      await as(tx, anonymousContext(A.id));
      return { own: await read(tx, fa.account, fa.student), cross: await read(tx, fb.account, fa.student), ownB: await read(tx, fb.account, fb.student) };
    });
    expect(r.own.tuition).toHaveLength(1);
    expect(r.own.tuition[0]).toMatchObject({
      agreed_price_vnd: "3000000",
      released_vnd: "0",
      due_vnd: "3000000",
      paid_vnd: "800000",
      balance_vnd: "2200000",
      status: "partly_paid",
      course_name: STARTERS.name,
    });
    expect(r.own.payments.map((p) => [p.kind, p.amount_vnd, p.receipt_number !== null]).sort()).toEqual(
      [["payment", "1000000", true], ["refund", "200000", false]].sort(),
    );
    expect(r.cross).toEqual({ tuition: [], instalments: [], payments: [] });
    expect(r.ownB.tuition).toHaveLength(1);
  });

  it("a student account sees its own tuition unless the center turns it off; parents always", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const fa = await family(tx);
      const sa = await family(tx, { adult: true });
      await as(tx, anonymousContext(A.id));
      const on = (await read(tx, sa.account, sa.student)).tuition.length;
      await as(tx, seeded("owner"));
      await setSetting(tx, "portal.students_see_payments", false);
      await as(tx, anonymousContext(A.id));
      return { on, off: await read(tx, sa.account, sa.student), parent: (await read(tx, fa.account, fa.student)).tuition.length };
    });
    expect(r.on).toBe(1);
    expect(r.off).toEqual({ tuition: [], instalments: [], payments: [] });
    expect(r.parent).toBe(1);
  });

  it("staff contexts and another tenant's portal get nothing", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const fa = await family(tx);
      const staff = await fails(tx, sql`select * from app_portal_student_tuition(${fa.account}::uuid, ${fa.student}::uuid)`);
      await as(tx, anonymousContext(B.id));
      const other = await read(tx, fa.account, fa.student);
      // The anonymous actor reads no tuition table directly through the app role.
      const direct = {
        payment: await count(tx, "payment"),
        refund: await count(tx, "refund"),
        enrolmentPrice: await count(tx, "enrolment_price"),
      };
      return { staff: staff.code, other, direct };
    });
    expect(r.staff).toBe("42501");
    expect(r.other).toEqual({ tuition: [], instalments: [], payments: [] });
    expect(r.direct).toEqual({ payment: 0, refund: 0, enrolmentPrice: 0 });
  });
});

// ===== Rollback of 0050 ===========================================================================
describe("rollback of 0050 (owner role, rolled back)", () => {
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  const upSql = readFileSync(path.join(DIR, "0050_refunds_transfers_pauses.sql"), "utf8");
  const downSql = readFileSync(path.join(DIR, "down", "0050_refunds_transfers_pauses.sql"), "utf8");
  // 0056 (#120) re-states the audit action list and app_audit_action_category on top of 0050 and
  // reads app_tuition_overdue_rows: rolled back first and re-applied last, as `pnpm db:rollback` would.
  const up56 = readFileSync(path.join(DIR, "0056_overdue_enrolment_block.sql"), "utf8");
  const down56 = readFileSync(path.join(DIR, "down", "0056_overdue_enrolment_block.sql"), "utf8");
  const CLEAR = `ALTER TABLE follow_up_task NO FORCE ROW LEVEL SECURITY; ALTER TABLE pause NO FORCE ROW LEVEL SECURITY;
    ALTER TABLE transfer_amount NO FORCE ROW LEVEL SECURITY; ALTER TABLE transfer NO FORCE ROW LEVEL SECURITY;
    ALTER TABLE refund NO FORCE ROW LEVEL SECURITY; ALTER TABLE commission_accrual_job NO FORCE ROW LEVEL SECURITY;
    DELETE FROM follow_up_task; DELETE FROM pause; DELETE FROM transfer_amount; DELETE FROM transfer;
    DELETE FROM commission_accrual_job WHERE refund_id IS NOT NULL; DELETE FROM refund;
    ALTER TABLE commission_accrual_job FORCE ROW LEVEL SECURITY;`;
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
      await tx`select (select count(*)::int from pg_class where relname in ('refund', 'transfer', 'transfer_amount', 'pause', 'follow_up_task') and relkind = 'r') as tables,
                      (select count(*)::int from pg_proc where proname in ('app_request_refund', 'app_decide_refund', 'app_transfer_enrolment',
                         'app_follow_up_overdue_sync', 'app_enrolment_money_rows', 'app_tuition_overdue', 'app_portal_student_tuition')) as fns,
                      (select pronargs || ':' || array_length(proallargtypes, 1) from pg_proc where proname = 'app_payment_allocation') as alloc,
                      (select string_agg(tablename || '.' || policyname || ':' || array_to_string(roles, ','), ' ' order by tablename, policyname)
                         from pg_policies where tablename in ('payment', 'payment_schedule', 'receipt', 'enrolment_price', 'enrolment', 'class_enrolment')) as policies,
                      (select md5(string_agg(prosrc, '' order by proname)) from pg_proc where proname in ('app_record_payment', 'app_correct_payment',
                         'app_replace_payment_schedule', 'app_tuition_status_rows', 'app_enrolment_next_due', 'commission_accrual_job_guard',
                         'app_audit_action_category')) as src,
                      (select pg_get_constraintdef(oid) from pg_constraint where conname = 'audit_log_action_check') as audit,
                      (select attnotnull from pg_attribute where attrelid = 'commission_accrual_job'::regclass and attname = 'payment_id') as payment_not_null`
    )[0] as { tables: number; fns: number; alloc: string; policies: string; src: string; audit: string; payment_not_null: boolean };

  it("refuses while seeded refunds, transfers, pauses or tasks exist", async () => {
    const r = await rolledBack(async (tx) => {
      await tx.unsafe(downSql);
      return "ran";
    });
    expect(r).toBeInstanceOf(Error);
    expect((r as Error).message).toMatch(/refunds, transfers, pauses or follow-up tasks exist/);
  });

  it("refuses while audit_log holds a new action", async () => {
    const r = await rolledBack(async (tx) => {
      await tx.unsafe(CLEAR);
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`);
      await tx`insert into audit_log (tenant_id, actor_type, action, entity_type, entity_id, branch_id, data)
               values (${A.id}, 'system', 'enrolment.paused', 'pause', ${randomUUID()}, ${B1}, '{}'::jsonb)`;
      await tx.unsafe(downSql);
      return "ran";
    });
    expect(r).toBeInstanceOf(Error);
    expect((r as Error).message).toMatch(/audit_log has entries of actions added by 0050/);
  });

  it("runs down (0049 shape back) and up again", async () => {
    const r = await rolledBack(async (tx) => {
      await dropAuditRowsOutside(tx, [down56, downSql]);
      await tx.unsafe(ROLLBACK_0055); // newest first, as `pnpm db:rollback` would: 0077, 0075, 0073, 0072, 0070, 0068, 0067, 0064, 0063, 0061, 0060, 0059, 0057, 0056, then 0055
      await tx.unsafe(CLEAR);
      const before = await state(tx); // 0050 is the newest applied here
      await tx.unsafe(downSql);
      const down = await state(tx);
      await tx.unsafe(upSql);
      const up = await state(tx);
      await tx.unsafe(up56); // 0056 does not depend on 0055 and applies again on top of 0050
      return { before, down, up };
    });
    if (r instanceof Error) throw r;
    expect(r.before).toMatchObject({ tables: 5, fns: 7, alloc: "1:9", payment_not_null: false });
    expect(r.down).toMatchObject({ tables: 0, fns: 0, alloc: "1:8", payment_not_null: true });
    expect(r.down.audit).not.toContain("refund.requested");
    expect(r.down.audit).toContain("registration_form.printed");
    expect(r.down.policies).not.toMatch(/\b(payment|payment_schedule|receipt|enrolment_price|enrolment)\.\w*portal_read/);
    expect(r.down.policies).not.toContain("owner_select");
    expect(r.down.policies).toContain("payment.restricted_tuition_select:public");
    expect(r.down.policies).toContain("class_enrolment.class_enrolment_plan_update:public");
    expect(r.down.src).not.toBe(r.before.src);
    expect(r.up).toEqual(r.before);
  });
});

// ===== Rollback of 0053 ===========================================================================
describe("rollback of 0053 (owner role, rolled back)", () => {
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  const upSql = readFileSync(path.join(DIR, "0053_transfer_as_of.sql"), "utf8");
  const downSql = readFileSync(path.join(DIR, "down", "0053_transfer_as_of.sql"), "utf8");
  // 0052's body of app_transfer_enrolment, as written in its migration.
  const up52 = readFileSync(path.join(DIR, "0052_earned_tuition.sql"), "utf8");
  const block = up52.slice(up52.indexOf("CREATE OR REPLACE FUNCTION app_transfer_enrolment"));
  const body52 = block.slice(block.indexOf("AS $$") + "AS $$".length, block.indexOf("\n$$;") + 1);
  let pg: postgres.Sql;
  beforeAll(() => {
    pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    await pg?.end({ timeout: 5 });
  });
  class Done extends Error {}

  it("restores 0052's app_transfer_enrolment exactly, drops the reader, and applies again", async () => {
    const state = async (tx: postgres.TransactionSql) =>
      (
        await tx`select (select prosrc from pg_proc where proname = 'app_transfer_enrolment') as src,
                        (select count(*)::int from pg_proc where proname = 'app_transfer_carry_limit') as reader,
                        (select has_function_privilege('iem_app', 'app_transfer_enrolment(uuid, uuid, uuid, date, date, integer, bigint, uuid, bigint, bigint, integer, text, uuid)', 'EXECUTE')) as app_exec,
                        (select count(*)::int from information_schema.columns
                          where table_name = 'transfer_amount' and column_name = 'kind') as kind_column,
                        (select array_agg(conname || ': ' || pg_get_constraintdef(oid) order by conname)::text[] from pg_constraint
                          where conname in ('transfer_amount_transfer_fk', 'transfer_tenant_id_transfer_on_key',
                                            'transfer_tenant_id_transfer_on_kind_key')) as constraints`
      )[0] as { src: string; reader: number; app_exec: boolean; kind_column: number; constraints: string[] };
    let out: { before: Awaited<ReturnType<typeof state>>; down: Awaited<ReturnType<typeof state>>; up: Awaited<ReturnType<typeof state>> } | undefined;
    await pg
      .begin(async (tx) => {
        await tx.unsafe(ROLLBACK_0067); // newest first (0077, 0075, 0073, 0072, 0070, 0068, then 0067): 0067 replaces app_transfer_enrolment again
        const before = await state(tx);
        await tx.unsafe(downSql);
        const down = await state(tx);
        await tx.unsafe(upSql);
        out = { before, down, up: await state(tx) };
        throw new Done();
      })
      .catch((e) => {
        if (!(e instanceof Done)) throw e;
      });
    expect(out!.before).toMatchObject({
      reader: 1,
      app_exec: true,
      kind_column: 1,
      constraints: [
        "transfer_amount_transfer_fk: FOREIGN KEY (tenant_id, transfer_id, transfer_on, kind) REFERENCES transfer(tenant_id, id, transfer_on, kind)",
        "transfer_tenant_id_transfer_on_kind_key: UNIQUE (tenant_id, id, transfer_on, kind)",
      ],
    });
    expect(out!.before.src).toContain("transfer_on_check");
    // 0052's state: its function body, FK and unique key, no kind column.
    expect(out!.down).toEqual({
      src: body52,
      reader: 0,
      app_exec: true,
      kind_column: 0,
      constraints: [
        "transfer_amount_transfer_fk: FOREIGN KEY (tenant_id, transfer_id, transfer_on) REFERENCES transfer(tenant_id, id, transfer_on)",
        "transfer_tenant_id_transfer_on_key: UNIQUE (tenant_id, id, transfer_on)",
      ],
    });
    expect(out!.up).toEqual(out!.before);
  });
});
