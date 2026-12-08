// Payments, schema v3 part 1 (issue #72, migration 0032), against the seeded database as the APP
// role (iem_app) unless stated otherwise. Tests run in rolled-back transactions, except the
// concurrency test, which commits two payments and removes them again as the owner role.
// * payment_schedule, payment, receipt, receipt_counter: tuition family, restricted as whole
//   tables (ADR 0006 §2); teacher, HR, anonymous and system contexts read nothing.
// * app_record_payment() / app_void_payment() are the only writers of payments, receipts and
//   counters; amounts never change (void plus new payment).
// * Receipt numbers: per branch and year, format a tenant setting, unique per tenant.
// * Commission accrual is only enqueued (commission_accrual_job), for the system actor.
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withSystemActor, withTenant } from "@/db/tenant";
import { getTuitionStatus, recordPayment, voidPayment as voidPaymentService } from "@/modules/records/payments";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const CODE = Object.fromEntries(A.branches.map((b) => [b.id, b.code]));
const userId = (role: StaffRole) => A.users.find((u) => u.role === role)!.id;
const ctx = (role: StaffRole, branchIds = [B1, B2]): RequestContext => ({
  tenantId: A.id,
  userId: userId(role),
  role,
  branchIds,
});
const PAY1 = A.records.payments.find((p) => p.branchId === B1)!;
const PAY2 = A.records.payments.find((p) => p.branchId === B2)!;
const RESTRICTED = ["payment_schedule", "payment", "receipt", "receipt_counter"] as const;
const YEAR = new Date().getUTCFullYear();

let app: { db: Db; close: () => Promise<void> };
let owner: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
  owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
  await owner?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>, db?: Db): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
    async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    },
    db ?? app.db,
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

async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}

type PgFailure = { code?: string; constraint?: string; message: string };
/** Runs `q` inside a savepoint (so the transaction goes on) and returns the Postgres error. */
async function fails(tx: Tx, q: ReturnType<typeof sql>): Promise<PgFailure> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
  } catch (e) {
    const err = e as { message: string; code?: string; constraint_name?: string; cause?: { message: string; code?: string; constraint_name?: string } };
    const c = err.cause ?? err;
    return { code: c.code, constraint: c.constraint_name, message: c.message };
  }
  throw new Error("expected the statement to fail");
}

type Recorded = { payment_id: string; receipt_id: string; receipt_number: string; branch_id: string; replayed: boolean };
const record = (
  enrolmentId: string,
  amount: number,
  opts: { key?: string; scheduleId?: string | null; method?: string; paidAt?: string } = {},
) =>
  sql`select * from app_record_payment(${enrolmentId}::uuid, ${amount}::bigint, ${opts.method ?? "cash"},
        ${opts.paidAt ?? new Date(Date.now() - 3600_000).toISOString()}::timestamptz, ${opts.scheduleId ?? null}::uuid,
        ${opts.key ?? crypto.randomUUID()}::uuid)`;
const voidPayment = (paymentId: string, reason = "Nhập sai số tiền") =>
  sql`select * from app_void_payment(${paymentId}::uuid, ${reason})`;

async function counts(tx: Tx): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of [...RESTRICTED, "commission_accrual_job"]) {
    const [r] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from ${sql.identifier(t)}`);
    out[t] = r.n;
  }
  return out;
}

async function setSetting(tx: Tx, key: string, value: unknown): Promise<void> {
  await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                       on conflict (tenant_id, key) do update set value = excluded.value`);
}

describe("restricted as whole tables (AC1, AC2)", () => {
  it("every table carries tenant_id and branch_id NOT NULL and is branch-scoped with tuition policies", async () => {
    const r = await inRollback(ctx("owner"), (tx) =>
      rows<{ table_name: string; column_name: string; is_nullable: string }>(
        tx,
        sql`select table_name::text, column_name::text, is_nullable::text from information_schema.columns
            where table_schema = 'public' and column_name in ('tenant_id', 'branch_id')
              and table_name in ('payment_schedule', 'payment', 'receipt', 'receipt_counter', 'commission_accrual_job')
            order by 1, 2`,
      ),
    );
    expect(r).toHaveLength(10);
    expect(r.every((c) => c.is_nullable === "NO")).toBe(true);
    const policies = await inRollback(ctx("owner"), (tx) =>
      rows<{ tablename: string; policyname: string; permissive: string; cmd: string }>(
        tx,
        sql`select tablename::text, policyname::text, permissive::text, cmd::text from pg_policies
            where tablename in ('payment_schedule', 'payment', 'receipt', 'receipt_counter') order by 1, 2`,
      ),
    );
    for (const t of RESTRICTED) {
      const own = policies.filter((p) => p.tablename === t);
      expect(own.filter((p) => p.permissive === "PERMISSIVE").map((p) => p.policyname), t).toEqual(["tenant_branch_isolation"]);
      expect(own.find((p) => p.policyname === "restricted_tuition_select"), t).toMatchObject({ permissive: "RESTRICTIVE", cmd: "SELECT" });
    }
  });

  it.each(["owner", "accountant"] as const)("%s (both branches) reads the seeded rows of both branches", async (role) => {
    const c = await inRollback(ctx(role), counts);
    expect(c).toEqual({ payment_schedule: 4, payment: 2, receipt: 2, receipt_counter: 2, commission_accrual_job: 2 });
  });

  it.each([
    ["branch_manager", B1],
    ["sales", B2],
  ] as const)("%s reads only the rows of their branch", async (role, branchId) => {
    const r = await inRollback(ctx(role, [branchId]), async (tx) => ({
      counts: await counts(tx),
      branches: await rows<{ b: string }>(
        tx,
        sql`select distinct branch_id::text as b from payment union select distinct branch_id::text from receipt
            union select distinct branch_id::text from payment_schedule union select distinct branch_id::text from receipt_counter`,
      ),
    }));
    expect(r.counts).toEqual({ payment_schedule: 2, payment: 1, receipt: 1, receipt_counter: 1, commission_accrual_job: 1 });
    expect(r.branches).toEqual([{ b: branchId }]);
  });

  it.each(["teacher", "hr"] as const)("%s reads zero rows from every payment table", async (role) => {
    expect(await inRollback(ctx(role), counts)).toEqual({
      payment_schedule: 0,
      payment: 0,
      receipt: 0,
      receipt_counter: 0,
      commission_accrual_job: 0,
    });
  });

  it("the anonymous (pre-sign-in, portal) context reads zero rows", async () => {
    expect(await inRollback(anonymousContext(A.id), counts)).toEqual({
      payment_schedule: 0,
      payment: 0,
      receipt: 0,
      receipt_counter: 0,
      commission_accrual_job: 0,
    });
  });

  it("the system actor reads no tuition rows, only the accrual requests", async () => {
    expect(await asSystem(counts)).toEqual({ payment_schedule: 0, payment: 0, receipt: 0, receipt_counter: 0, commission_accrual_job: 2 });
  });

  it("tenant B's owner sees none of tenant A's payments", async () => {
    const r = await inRollback(
      { tenantId: B.id, userId: B.users.find((u) => u.role === "owner")!.id, role: "owner", branchIds: B.branches.map((b) => b.id) },
      (tx) => rows<{ others: number }>(tx, sql`select count(*)::int as others from payment where tenant_id = ${A.id}`),
    );
    expect(r).toEqual([{ others: 0 }]);
  });
});

describe("the app role cannot write payments, receipts or counters directly (AC4, AC5)", () => {
  it.each([
    ["insert payment", sql`insert into payment (tenant_id, branch_id, enrolment_id, amount_vnd, method, paid_at, recorded_by, idempotency_key)
      values (${A.id}, ${B1}, ${PAY1.enrolmentId}, 1000, 'cash', now(), ${userId("owner")}, gen_random_uuid())`],
    ["update payment amount", sql`update payment set amount_vnd = 1`],
    ["void payment directly", sql`update payment set voided_at = now(), voided_by = ${userId("owner")}, void_reason = 'x'`],
    ["delete payment", sql`delete from payment`],
    ["insert receipt", sql`insert into receipt (tenant_id, branch_id, payment_id, receipt_number) select tenant_id, branch_id, id, 'X-1' from payment`],
    ["update receipt", sql`update receipt set receipt_number = 'X-1'`],
    ["delete receipt", sql`delete from receipt`],
    ["reset counter", sql`update receipt_counter set next_number = 1`],
    ["insert counter", sql`insert into receipt_counter (tenant_id, branch_id, year) values (${A.id}, ${B1}, 2001)`],
    ["insert accrual request", sql`insert into commission_accrual_job (tenant_id, branch_id, payment_id, event) select tenant_id, branch_id, id, 'payment_voided' from payment`],
    ["update instalment amount", sql`update payment_schedule set amount_vnd = 1`],
    ["update instalment date", sql`update payment_schedule set due_date = '2030-01-01'`],
    ["delete instalment", sql`delete from payment_schedule`],
    ["call the receipt numbering", sql`select app_receipt_number(${B1}::uuid, now())`],
    ["call the role setting helper", sql`select app_payment_roles_setting('payments.record_roles', '{}')`],
  ])("owner context: %s is refused (42501)", async (_label, q) => {
    const f = await inRollback(ctx("owner"), (tx) => fails(tx, q));
    expect(f.code).toBe("42501");
  });

  it("even the owner role (as inside the definers) cannot change an amount or un-void (payment_guard)", async () => {
    const r = await inRollback(
      ctx("owner"),
      async (tx) => ({
        amount: await fails(tx, sql`update payment set amount_vnd = amount_vnd + 1 where enrolment_id = ${PAY1.enrolmentId}`),
        method: await fails(tx, sql`update payment set method = 'card' where enrolment_id = ${PAY1.enrolmentId}`),
        insertVoided: await fails(
          tx,
          sql`insert into payment (tenant_id, branch_id, enrolment_id, amount_vnd, method, paid_at, recorded_by, idempotency_key, voided_at, voided_by, void_reason)
              values (${A.id}, ${B1}, ${PAY1.enrolmentId}, 1000, 'cash', now(), ${userId("owner")}, gen_random_uuid(), now(), ${userId("owner")}, 'x')`,
        ),
        // Restrictive policies that are always false: nothing matches, even for the table owner.
        deleted: await rows(tx, sql`delete from payment returning 1`),
        receiptUpdated: await rows(tx, sql`update receipt set receipt_number = 'X' returning 1`),
        receiptDeleted: await rows(tx, sql`delete from receipt returning 1`),
        counterDeleted: await rows(tx, sql`delete from receipt_counter returning 1`),
        seen: await rows(tx, sql`select 1 from payment`),
      }),
      owner.db,
    );
    expect(r.amount).toMatchObject({ code: "23514", constraint: "payment_immutable" });
    expect(r.method).toMatchObject({ code: "23514", constraint: "payment_immutable" });
    expect(r.insertVoided).toMatchObject({ code: "23514", constraint: "payment_void_check" });
    expect(r.deleted).toEqual([]);
    expect(r.receiptUpdated).toEqual([]);
    expect(r.receiptDeleted).toEqual([]);
    expect(r.counterDeleted).toEqual([]);
    expect(r.seen).toHaveLength(2);
  });
});

describe("payment_schedule (instalments)", () => {
  const insertPlan = (enrolmentId: string, branchId: string, sequence: number, amount = 100_000) =>
    sql`insert into payment_schedule (tenant_id, branch_id, enrolment_id, sequence, due_date, amount_vnd, created_by)
        values (${A.id}, ${branchId}, ${enrolmentId}, ${sequence}, '2027-02-01', ${amount}, ${userId("teacher")}) returning id, created_by, status`;

  it.each(["owner", "branch_manager", "accountant"] as const)("%s adds instalments; created_by is the database's", async (role) => {
    const r = await inRollback(ctx(role, [B1]), (tx) => rows<{ created_by: string; status: string }>(tx, insertPlan(PAY1.enrolmentId, B1, 3)));
    expect(r).toEqual([{ id: expect.any(String), created_by: userId(role), status: "due" }]);
  });

  it.each(["teacher", "hr"] as const)("%s cannot add instalments (row security)", async (role) => {
    const f = await inRollback(ctx(role, [B1]), (tx) => fails(tx, insertPlan(PAY1.enrolmentId, B1, 3)));
    expect(f.message).toMatch(/row-level security/);
  });

  it("sales of branch 2 cannot add an instalment at branch 1", async () => {
    const f = await inRollback(ctx("sales", [B2]), (tx) => fails(tx, insertPlan(PAY1.enrolmentId, B1, 3)));
    expect(f.message).toMatch(/row-level security/);
  });

  it("an instalment amount is 1 to 999 999 999 999 VND", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => ({
      tooLarge: await fails(tx, insertPlan(PAY1.enrolmentId, B1, 3, 1_000_000_000_000)),
      zero: await fails(tx, insertPlan(PAY1.enrolmentId, B1, 3, 0)),
      largest: (await rows(tx, insertPlan(PAY1.enrolmentId, B1, 3, 999_999_999_999))).length,
    }));
    expect(r.tooLarge).toMatchObject({ code: "23514", constraint: "payment_schedule_amount_vnd_check" });
    expect(r.zero).toMatchObject({ code: "23514", constraint: "payment_schedule_amount_vnd_check" });
    expect(r.largest).toBe(1);
  });

  it("an instalment cannot point at another tenant's enrolment", async () => {
    const other = B.records.payments[0];
    const f = await inRollback(ctx("owner"), (tx) => fails(tx, insertPlan(other.enrolmentId, B1, 3)));
    expect(f.code).toBe("23503");
  });

  it("a new plan cancels the old rows; cancelled stays cancelled; sequences are unique among due rows", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const dup = await fails(tx, insertPlan(PAY1.enrolmentId, B1, 1));
      const cancelled = await rows<{ status: string; version: number }>(
        tx,
        sql`update payment_schedule set status = 'cancelled', version = version + 1
            where enrolment_id = ${PAY1.enrolmentId} and sequence = 2 returning status, version`,
      );
      const reopened = await fails(tx, sql`update payment_schedule set status = 'due' where enrolment_id = ${PAY1.enrolmentId} and sequence = 2`);
      const replaced = await rows(tx, insertPlan(PAY1.enrolmentId, B1, 2, 50_000));
      return { dup, cancelled, reopened, replaced: replaced.length };
    });
    expect(r.dup).toMatchObject({ code: "23505", constraint: "payment_schedule_tenant_enrolment_sequence_key" });
    expect(r.cancelled).toEqual([{ status: "cancelled", version: 2 }]);
    expect(r.reopened).toMatchObject({ code: "23514", constraint: "payment_schedule_status_transition" });
    expect(r.replaced).toBe(1);
  });
});

describe("app_record_payment (AC3, AC5, AC6)", () => {
  it.each([
    ["owner", [B1, B2]],
    ["branch_manager", [B1]],
    ["accountant", [B1, B2]],
  ] as const)("%s records a payment at branch 1: payment, receipt and a pending accrual request in one call", async (role, branches) => {
    const r = await inRollback(ctx(role, [...branches]), async (tx) => {
      const [p] = await rows<Recorded>(tx, record(PAY1.enrolmentId, 300_000, { method: "card" }));
      const [row] = await rows<{ recorded_by: string; amount_vnd: string; method: string; branch_id: string }>(
        tx,
        sql`select recorded_by, amount_vnd, method, branch_id from payment where id = ${p.payment_id}`,
      );
      const jobs = await rows<{ event: string; status: string; processed_at: string | null }>(
        tx,
        sql`select event, status, processed_at from commission_accrual_job where payment_id = ${p.payment_id}`,
      );
      const commissionTables = await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from information_schema.tables where table_name in ('commission_line', 'commission_statement')`,
      );
      return { p, row, jobs, commissionTables };
    });
    expect(r.p).toMatchObject({ replayed: false, receipt_number: expect.stringMatching(new RegExp(`^${CODE[B1]}-${YEAR}-\\d{5}$`)) });
    expect(r.row).toEqual({ recorded_by: userId(role), amount_vnd: "300000", method: "card", branch_id: B1 });
    expect(r.jobs).toEqual([{ event: "payment_recorded", status: "pending", processed_at: null }]);
    // Commission is not written in the user's transaction (there is no commission table yet).
    expect(r.commissionTables).toEqual([{ n: 0 }]);
  });

  it("sales records at their own branch", async () => {
    const [p] = await inRollback(ctx("sales", [B2]), (tx) => rows<Recorded>(tx, record(PAY2.enrolmentId, 100_000)));
    expect(p.receipt_number).toMatch(new RegExp(`^${CODE[B2]}-${YEAR}-\\d{5}$`));
  });

  it.each(["teacher", "hr"] as const)("%s cannot record a payment (42501 payment_record_role)", async (role) => {
    const f = await inRollback(ctx(role), (tx) => fails(tx, record(PAY1.enrolmentId, 100_000)));
    expect(f).toMatchObject({ code: "42501", constraint: "payment_record_role" });
  });

  it("the anonymous and system contexts cannot record a payment", async () => {
    const anon = await inRollback(anonymousContext(A.id), (tx) => fails(tx, record(PAY1.enrolmentId, 100_000)));
    const sys = await asSystem((tx) => fails(tx, record(PAY1.enrolmentId, 100_000)));
    expect(anon).toMatchObject({ code: "42501", constraint: "payment_record_role" });
    expect(sys).toMatchObject({ code: "42501", constraint: "payment_record_role" });
  });

  it("an enrolment of another branch (or tenant) is not found (23503 payment_enrolment_fk)", async () => {
    const r = await inRollback(ctx("sales", [B2]), async (tx) => ({
      otherBranch: await fails(tx, record(PAY1.enrolmentId, 100_000)),
      otherTenant: await fails(tx, record(B.records.payments[0].enrolmentId, 100_000)),
    }));
    expect(r.otherBranch).toMatchObject({ code: "23503", constraint: "payment_enrolment_fk" });
    expect(r.otherTenant).toMatchObject({ code: "23503", constraint: "payment_enrolment_fk" });
  });

  it("checks the instalment, the amount, the method and the paid-at time", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const [other] = await rows<{ id: string }>(tx, sql`select id from payment_schedule where enrolment_id = ${PAY2.enrolmentId} limit 1`);
      const [mine] = await rows<{ id: string }>(
        tx,
        sql`update payment_schedule set status = 'cancelled' where enrolment_id = ${PAY1.enrolmentId} and sequence = 2 returning id`,
      );
      return {
        otherEnrolment: await fails(tx, record(PAY1.enrolmentId, 100_000, { scheduleId: other.id })),
        cancelled: await fails(tx, record(PAY1.enrolmentId, 100_000, { scheduleId: mine.id })),
        zero: await fails(tx, record(PAY1.enrolmentId, 0)),
        negative: await fails(tx, record(PAY1.enrolmentId, -5)),
        tooLarge: await fails(tx, record(PAY1.enrolmentId, 1_000_000_000_000)),
        largest: (await rows<Recorded>(tx, record(PAY1.enrolmentId, 999_999_999_999))).length,
        before2000: await fails(tx, record(PAY1.enrolmentId, 100_000, { paidAt: "1999-12-31T23:59:59Z" })),
        method: await fails(tx, record(PAY1.enrolmentId, 100_000, { method: "cheque" })),
        future: await fails(tx, record(PAY1.enrolmentId, 100_000, { paidAt: new Date(Date.now() + 3600_000).toISOString() })),
      };
    });
    expect(r.otherEnrolment).toMatchObject({ code: "23503", constraint: "payment_schedule_fk" });
    expect(r.cancelled).toMatchObject({ code: "23514", constraint: "payment_schedule_cancelled" });
    expect(r.zero).toMatchObject({ code: "23514", constraint: "payment_amount_vnd_check" });
    expect(r.negative).toMatchObject({ code: "23514", constraint: "payment_amount_vnd_check" });
    expect(r.tooLarge).toMatchObject({ code: "23514", constraint: "payment_amount_vnd_check" });
    expect(r.largest).toBe(1);
    expect(r.before2000).toMatchObject({ code: "23514", constraint: "payment_paid_at_check" });
    expect(r.method).toMatchObject({ code: "23514", constraint: "payment_method_check" });
    expect(r.future).toMatchObject({ code: "23514", constraint: "payment_paid_at_check" });
  });

  it("a repeat with the same idempotency key returns the first payment; other input is refused", async () => {
    const key = crypto.randomUUID();
    const paidAt = new Date(Date.now() - 60_000).toISOString();
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const [first] = await rows<Recorded>(tx, record(PAY1.enrolmentId, 200_000, { key, paidAt }));
      const [again] = await rows<Recorded>(tx, record(PAY1.enrolmentId, 200_000, { key, paidAt }));
      const mismatch = await fails(tx, record(PAY1.enrolmentId, 250_000, { key, paidAt }));
      const [n] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from payment where idempotency_key = ${key}`);
      await setRequestContext(tx, ctx("owner"));
      const otherUser = await fails(tx, record(PAY1.enrolmentId, 200_000, { key, paidAt }));
      return { first, again, mismatch, n: n.n, otherUser };
    });
    expect(r.again).toEqual({ ...r.first, replayed: true });
    expect(r.mismatch).toMatchObject({ code: "23505", constraint: "payment_idempotency_mismatch" });
    expect(r.n).toBe(1);
    expect(r.otherUser).toMatchObject({ code: "23505", constraint: "payment_idempotency_mismatch" });
  });

  it("payments.record_roles narrows who records (defaults row 45); a malformed value raises 22023", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await setSetting(tx, "payments.record_roles", ["owner", "accountant"]);
      const owner = await rows<Recorded>(tx, record(PAY1.enrolmentId, 100_000));
      await setRequestContext(tx, ctx("branch_manager", [B1]));
      const bm = await fails(tx, record(PAY1.enrolmentId, 100_000));
      await setRequestContext(tx, ctx("owner"));
      await setSetting(tx, "payments.record_roles", ["owner", "teacher"]);
      const teacherListed = await fails(tx, record(PAY1.enrolmentId, 100_000));
      await setSetting(tx, "payments.record_roles", "owner");
      const notArray = await fails(tx, record(PAY1.enrolmentId, 100_000));
      return { owner: owner.length, bm, teacherListed, notArray };
    });
    expect(r.owner).toBe(1);
    expect(r.bm).toMatchObject({ code: "42501", constraint: "payment_record_role" });
    expect(r.teacherListed.code).toBe("22023");
    expect(r.notArray.code).toBe("22023");
  });
});

describe("receipt numbers (AC3, defaults row 47)", () => {
  it("count per branch and year, consecutively, with the default format", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const out: string[] = [];
      for (const e of [PAY1.enrolmentId, PAY1.enrolmentId, PAY2.enrolmentId]) {
        out.push((await rows<Recorded>(tx, record(e, 100_000)))[0].receipt_number);
      }
      const counters = await rows<{ branch_id: string; year: number; next_number: string }>(
        tx,
        sql`select branch_id, year, next_number from receipt_counter order by branch_id`,
      );
      return { out, counters };
    });
    // The seed recorded one payment per branch, so this year's numbers continue at 2.
    expect(r.out).toEqual([`${CODE[B1]}-${YEAR}-00002`, `${CODE[B1]}-${YEAR}-00003`, `${CODE[B2]}-${YEAR}-00002`]);
    expect(r.counters).toEqual([
      { branch_id: B1, year: YEAR, next_number: "4" },
      { branch_id: B2, year: YEAR, next_number: "3" },
    ]);
  });

  it("follows the tenant's format setting, never truncates, and can run without a yearly restart", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await setSetting(tx, "payments.receipt_number_format", "PT{yy}/{branch}/{seq:1}");
      const custom = (await rows<Recorded>(tx, record(PAY1.enrolmentId, 100_000)))[0].receipt_number;
      await setSetting(tx, "payments.receipt_number_reset", "never");
      await setSetting(tx, "payments.receipt_number_format", "{branch}-{seq:3}");
      const never = (await rows<Recorded>(tx, record(PAY1.enrolmentId, 100_000)))[0].receipt_number;
      const [counter] = await rows<{ next_number: string }>(tx, sql`select next_number from receipt_counter where branch_id = ${B1} and year = 0`);
      return { custom, never, counter };
    });
    expect(r.custom).toBe(`PT${String(YEAR).slice(2)}/${CODE[B1]}/2`);
    expect(r.never).toBe(`${CODE[B1]}-001`);
    expect(r.counter).toEqual({ next_number: "2" });
  });

  it.each([
    ["no {seq}", "{branch}-{yyyy}"],
    ["no {branch}", "{yyyy}-{seq}"],
    ["no year with a yearly restart", "{branch}-{seq}"],
    ["{branch} run into the year", "{branch}{yy}{seq}"],
    ["{branch} run into a literal", "PT{branch}-{yyyy}-{seq}"],
    ["{branch} right after {seq}", "{yyyy}-{seq}{branch}"],
    ["two {seq}", "{branch}{yyyy}{seq}{seq}"],
    ["an unknown token", "{branch}-{yyyy}-{seq}-{month}"],
    ["a stray brace", "{branch}-{yyyy}-{seq}}"],
    ["a width of 0", "{branch}-{yyyy}-{seq:0}"],
    ["not a string", 5],
    ["too long", `${"X".repeat(40)}{branch}{yyyy}{seq}`],
  ])("a malformed format (%s) raises 22023 and records nothing", async (_label, value) => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await setSetting(tx, "payments.receipt_number_format", value);
      return fails(tx, record(PAY1.enrolmentId, 100_000));
    });
    expect(r.code).toBe("22023");
  });

  it("switching an existing tenant to \"never\": a year token is refused (22023), and a format that renders this year's numbers skips the taken ones", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const first = (await rows<Recorded>(tx, record(PAY1.enrolmentId, 100_000)))[0].receipt_number; // -00002
      await setSetting(tx, "payments.receipt_number_reset", "never");
      const defaultFormat = await fails(tx, record(PAY1.enrolmentId, 100_000));
      await setSetting(tx, "payments.receipt_number_format", "{branch}-{yyyy}/{seq}");
      const yearToken = await fails(tx, record(PAY1.enrolmentId, 100_000));
      // The year written literally: the new year-0 counter starts at 1, and 00001 (seed) and
      // 00002 (above) are taken.
      await setSetting(tx, "payments.receipt_number_format", `{branch}-${YEAR}-{seq:5}`);
      const next = (await rows<Recorded>(tx, record(PAY1.enrolmentId, 100_000)))[0].receipt_number;
      const after = (await rows<Recorded>(tx, record(PAY1.enrolmentId, 100_000)))[0].receipt_number;
      const [counter] = await rows<{ next_number: string }>(tx, sql`select next_number from receipt_counter where branch_id = ${B1} and year = 0`);
      return { first, defaultFormat, yearToken, next, after, counter };
    });
    expect(r.first).toBe(`${CODE[B1]}-${YEAR}-00002`);
    expect(r.defaultFormat.code).toBe("22023");
    expect(r.yearToken.code).toBe("22023");
    expect(r.next).toBe(`${CODE[B1]}-${YEAR}-00003`);
    expect(r.after).toBe(`${CODE[B1]}-${YEAR}-00004`);
    expect(r.counter).toEqual({ next_number: "5" });
  });

  it("a format change that renders an old number again skips it instead of blocking payments", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await setSetting(tx, "payments.receipt_number_reset", "never");
      await setSetting(tx, "payments.receipt_number_format", "{branch}-N{seq:1}0");
      const old = (await rows<Recorded>(tx, record(PAY1.enrolmentId, 100_000)))[0].receipt_number; // seq 1
      await setSetting(tx, "payments.receipt_number_format", "{branch}-N{seq:1}");
      const out: string[] = [];
      for (let i = 0; i < 9; i++) out.push((await rows<Recorded>(tx, record(PAY1.enrolmentId, 100_000)))[0].receipt_number);
      return { old, out };
    });
    expect(r.old).toBe(`${CODE[B1]}-N10`);
    // seq 2-9, then 10 renders the old number and is skipped: 11.
    expect(r.out).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 11].map((n) => `${CODE[B1]}-N${n}`));
  });

  it("a number taken at a branch the caller cannot see is skipped too (unique key, no disclosure)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      // A branch code containing the separator, so branch 2 renders branch 1's seed receipt.
      await tx.execute(sql`update branch set code = ${`${CODE[B1]}-${YEAR}`} where id = ${B2}`);
      await setSetting(tx, "payments.receipt_number_reset", "never");
      await setSetting(tx, "payments.receipt_number_format", "{branch}-{seq:5}");
      await setRequestContext(tx, ctx("sales", [B2]));
      const visible = await rows(tx, sql`select 1 from receipt where receipt_number = ${`${CODE[B1]}-${YEAR}-00001`}`);
      const [p] = await rows<Recorded>(tx, record(PAY2.enrolmentId, 100_000));
      return { visible: visible.length, number: p.receipt_number, branch: p.branch_id };
    });
    expect(r.visible).toBe(0);
    expect(r).toMatchObject({ number: `${CODE[B1]}-${YEAR}-00002`, branch: B2 });
  });

  it("two concurrent payments in one branch never share a number (committed, then removed)", async () => {
    const keys = [crypto.randomUUID(), crypto.randomUUID()];
    const c1 = createDb(process.env.DATABASE_URL!, { max: 1 });
    const c2 = createDb(process.env.DATABASE_URL!, { max: 1 });
    try {
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      let firstDone!: () => void;
      const firstRecorded = new Promise<void>((resolve) => (firstDone = resolve));
      const t1 = withTenant(
        ctx("accountant"),
        async (tx) => {
          const [p] = await rows<Recorded>(tx, record(PAY1.enrolmentId, 100_000, { key: keys[0] }));
          firstDone();
          await held; // keep the counter row locked while the second payment starts
          return p.receipt_number;
        },
        c1.db,
      );
      await firstRecorded;
      const t2 = withTenant(
        ctx("sales", [B1, B2]),
        async (tx) => (await rows<Recorded>(tx, record(PAY1.enrolmentId, 100_000, { key: keys[1] })))[0].receipt_number,
        c2.db,
      );
      await new Promise((r) => setTimeout(r, 200));
      release();
      const [n1, n2] = await Promise.all([t1, t2]);
      expect(n1).not.toBe(n2);
      const seq = (n: string) => Number(n.split("-").at(-1));
      expect(seq(n2)).toBe(seq(n1) + 1);
    } finally {
      await c1.close();
      await c2.close();
      // Remove the committed rows as the owner role (RLS lifted for this transaction only) and
      // give the counter its numbers back, so the rest of the suite sees the seed.
      const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
      try {
        await s.begin(async (tx) => {
          await tx.unsafe(`ALTER TABLE commission_accrual_job NO FORCE ROW LEVEL SECURITY;
                           ALTER TABLE receipt NO FORCE ROW LEVEL SECURITY;
                           ALTER TABLE payment NO FORCE ROW LEVEL SECURITY;
                           ALTER TABLE receipt_counter NO FORCE ROW LEVEL SECURITY;`);
          const ids = await tx`select id from payment where idempotency_key in ${tx(keys)}`;
          const removed = ids.map((r) => r.id as string);
          if (removed.length > 0) {
            await tx`delete from commission_accrual_job where payment_id in ${tx(removed)}`;
            await tx`delete from receipt where payment_id in ${tx(removed)}`;
            await tx`delete from payment where id in ${tx(removed)}`;
            await tx`update receipt_counter set next_number = next_number - ${removed.length}
                     where tenant_id = ${A.id} and branch_id = ${B1} and year = ${YEAR}`;
          }
          await tx.unsafe(`ALTER TABLE commission_accrual_job FORCE ROW LEVEL SECURITY;
                           ALTER TABLE receipt FORCE ROW LEVEL SECURITY;
                           ALTER TABLE payment FORCE ROW LEVEL SECURITY;
                           ALTER TABLE receipt_counter FORCE ROW LEVEL SECURITY;`);
        });
      } finally {
        await s.end({ timeout: 5 });
      }
    }
  });
});

describe("app_void_payment (AC4, defaults row 45)", () => {
  it("the accountant voids with a reason; paid drops, an accrual request is enqueued; a second void is refused", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const [p] = await rows<{ id: string }>(tx, sql`select id from payment where enrolment_id = ${PAY1.enrolmentId}`);
      const [before] = await rows<{ paid_vnd: string }>(tx, sql`select paid_vnd from app_tuition_status(array[${PAY1.enrolmentId}::uuid])`);
      const [v] = await rows<{ payment_id: string; own_same_day: boolean; amount_vnd: string }>(tx, voidPayment(p.id, "  Nhập sai  "));
      const [row] = await rows<{ void_reason: string; voided_by: string; amount_vnd: string }>(
        tx,
        sql`select void_reason, voided_by, amount_vnd from payment where id = ${p.id}`,
      );
      const [after] = await rows<{ paid_vnd: string; status: string }>(tx, sql`select paid_vnd, status from app_tuition_status(array[${PAY1.enrolmentId}::uuid])`);
      const jobs = await rows<{ event: string }>(tx, sql`select event from commission_accrual_job where payment_id = ${p.id} order by event`);
      const again = await fails(tx, voidPayment(p.id));
      const receipts = await rows(tx, sql`select 1 from receipt where payment_id = ${p.id}`);
      return { before, v, row, after, jobs, again, receipts: receipts.length };
    });
    expect(Number(r.before.paid_vnd)).toBe(PAY1.instalments[0].amountVnd);
    expect(r.v).toMatchObject({ own_same_day: false, amount_vnd: String(PAY1.instalments[0].amountVnd) });
    expect(r.row).toEqual({ void_reason: "Nhập sai", voided_by: userId("accountant"), amount_vnd: String(PAY1.instalments[0].amountVnd) });
    expect(r.after).toEqual({ paid_vnd: "0", status: "unpaid" });
    expect(r.jobs).toEqual([{ event: "payment_recorded" }, { event: "payment_voided" }]);
    expect(r.again).toMatchObject({ code: "23514", constraint: "payment_already_voided" });
    expect(r.receipts).toBe(1);
  });

  it("a void needs a reason", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const [p] = await rows<{ id: string }>(tx, sql`select id from payment where enrolment_id = ${PAY1.enrolmentId}`);
      return [await fails(tx, voidPayment(p.id, "   ")), await fails(tx, voidPayment(p.id, "x".repeat(501)))];
    });
    for (const f of r) expect(f).toMatchObject({ code: "23514", constraint: "payment_void_reason_check" });
  });

  it("sales voids their own payment on the day it was recorded, not someone else's", async () => {
    const r = await inRollback(ctx("sales", [B2]), async (tx) => {
      const [own] = await rows<Recorded>(tx, record(PAY2.enrolmentId, 100_000));
      const [v] = await rows<{ own_same_day: boolean }>(tx, voidPayment(own.payment_id));
      const [seeded] = await rows<{ id: string }>(tx, sql`select id from payment where enrolment_id = ${PAY2.enrolmentId} and voided_at is null`);
      const others = await fails(tx, voidPayment(seeded.id));
      return { v, others };
    });
    expect(r.v).toMatchObject({ own_same_day: true });
    expect(r.others).toMatchObject({ code: "42501", constraint: "payment_void_role" });
  });

  it("sales cannot void their own payment of an earlier day", async () => {
    // As the owner role: back-date a fresh payment's created_at (payment_guard lifted for that
    // one statement, inside this rolled-back transaction), then void as the sales user.
    const r = await inRollback(
      ctx("sales", [B2]),
      async (tx) => {
        const [own] = await rows<Recorded>(tx, record(PAY2.enrolmentId, 100_000, { paidAt: new Date(Date.now() - 3 * 86400_000).toISOString() }));
        await tx.execute(sql`alter table payment disable trigger payment_guard`);
        await tx.execute(sql`update payment set created_at = now() - interval '2 days' where id = ${own.payment_id}`);
        await tx.execute(sql`alter table payment enable trigger payment_guard`);
        return fails(tx, voidPayment(own.payment_id));
      },
      owner.db,
    );
    expect(r).toMatchObject({ code: "42501", constraint: "payment_void_role" });
  });

  it.each(["teacher", "hr"] as const)("%s cannot void (the payment is invisible: P0002)", async (role) => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const [p] = await rows<{ id: string }>(tx, sql`select id from payment where enrolment_id = ${PAY1.enrolmentId}`);
      await setRequestContext(tx, ctx(role));
      return fails(tx, voidPayment(p.id));
    });
    expect(r).toMatchObject({ code: "P0002", constraint: "payment_not_found" });
  });

  it("a branch manager of branch 1 cannot void a branch-2 payment", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const [p] = await rows<{ id: string }>(tx, sql`select id from payment where enrolment_id = ${PAY2.enrolmentId}`);
      await setRequestContext(tx, ctx("branch_manager", [B1]));
      return fails(tx, voidPayment(p.id));
    });
    expect(r).toMatchObject({ code: "P0002", constraint: "payment_not_found" });
  });

  it("payments.void_roles and payments.void_own_same_day_roles are tenant settings", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await setSetting(tx, "payments.void_roles", ["owner"]);
      await setSetting(tx, "payments.void_own_same_day_roles", []);
      const [p] = await rows<{ id: string }>(tx, sql`select id from payment where enrolment_id = ${PAY1.enrolmentId}`);
      await setRequestContext(tx, ctx("accountant"));
      const accountant = await fails(tx, voidPayment(p.id));
      await setRequestContext(tx, ctx("sales", [B2]));
      const [own] = await rows<Recorded>(tx, record(PAY2.enrolmentId, 100_000));
      const sales = await fails(tx, voidPayment(own.payment_id));
      return { accountant, sales };
    });
    expect(r.accountant).toMatchObject({ code: "42501", constraint: "payment_void_role" });
    expect(r.sales).toMatchObject({ code: "42501", constraint: "payment_void_role" });
  });
});

describe("app_tuition_status (getTuitionStatus, AC5)", () => {
  const status = (ids: string[]) => sql`select * from app_tuition_status(${`{${ids.join(",")}}`}::uuid[])`;

  it("returns price, paid, balance and status for tuition roles in their branches", async () => {
    const e1 = A.records.enrolments.find((e) => e.id === PAY1.enrolmentId)!;
    const r = await inRollback(ctx("owner"), async (tx) => {
      const partly = await rows(tx, status([PAY1.enrolmentId]));
      await rows(tx, record(PAY1.enrolmentId, e1.agreedPriceVnd - PAY1.instalments[0].amountVnd));
      const paid = await rows(tx, status([PAY1.enrolmentId]));
      await rows(tx, record(PAY1.enrolmentId, 1000));
      const over = await rows(tx, status([PAY1.enrolmentId]));
      return { partly, paid, over };
    });
    const base = { enrolment_id: PAY1.enrolmentId, branch_id: B1, agreed_price_vnd: String(e1.agreedPriceVnd) };
    expect(r.partly).toEqual([
      { ...base, paid_vnd: String(PAY1.instalments[0].amountVnd), balance_vnd: String(e1.agreedPriceVnd - PAY1.instalments[0].amountVnd), status: "partly_paid" },
    ]);
    expect(r.paid).toEqual([{ ...base, paid_vnd: String(e1.agreedPriceVnd), balance_vnd: "0", status: "paid" }]);
    expect(r.over).toEqual([{ ...base, paid_vnd: String(e1.agreedPriceVnd + 1000), balance_vnd: "-1000", status: "paid" }]);
  });

  it("an enrolment without a price row is 'no_price' (unknown, never 0)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const student = A.records.students.find((s) => s.branchId === B1 && s.status === "lead")!;
      const course = A.records.courses.find((c) => c.branchIds.includes(B1))!;
      const [e] = await rows<{ id: string }>(
        tx,
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
            values (${A.id}, ${B1}, ${student.id}, ${course.id}, '2027-01-04') returning id`,
      );
      return rows(tx, status([e.id]));
    });
    expect(r).toEqual([expect.objectContaining({ agreed_price_vnd: null, paid_vnd: "0", balance_vnd: null, status: "no_price" })]);
  });

  it.each(["teacher", "hr"] as const)("%s gets zero rows (not a row of zeros)", async (role) => {
    const r = await inRollback(ctx(role), async (tx) => ({
      visible: (await rows(tx, sql`select id from enrolment where id in (${PAY1.enrolmentId}, ${PAY2.enrolmentId})`)).length,
      status: await rows(tx, status([PAY1.enrolmentId, PAY2.enrolmentId])),
    }));
    expect(r.visible).toBe(2);
    expect(r.status).toEqual([]);
  });

  it("the anonymous and system contexts, and other branches, get zero rows", async () => {
    const anon = await inRollback(anonymousContext(A.id), (tx) => rows(tx, status([PAY1.enrolmentId])));
    const sys = await asSystem((tx) => rows(tx, status([PAY1.enrolmentId])));
    const sales = await inRollback(ctx("sales", [B2]), (tx) => rows<{ enrolment_id: string }>(tx, status([PAY1.enrolmentId, PAY2.enrolmentId])));
    expect(anon).toEqual([]);
    expect(sys).toEqual([]);
    expect(sales.map((x) => x.enrolment_id)).toEqual([PAY2.enrolmentId]);
  });

  it("refuses more than 1000 ids (54000)", async () => {
    const ids = Array.from({ length: 1001 }, () => crypto.randomUUID());
    const f = await inRollback(ctx("owner"), (tx) => fails(tx, status(ids)));
    expect(f.code).toBe("54000");
  });
});

describe("commission_accrual_job (AC6): completed by the system actor only", () => {
  it("the system job marks a request done (processed_at stamped); it cannot go back to pending", async () => {
    const r = await asSystem(async (tx) => {
      const done = await rows<{ status: string; stamped: boolean }>(
        tx,
        sql`update commission_accrual_job set status = 'done', processed_at = '2000-01-01'
            where branch_id = ${B1} returning status, processed_at > now() - interval '1 minute' as stamped`,
      );
      const back = await fails(tx, sql`update commission_accrual_job set status = 'pending' where branch_id = ${B1}`);
      const moved = await fails(tx, sql`update commission_accrual_job set event = 'payment_voided' where branch_id = ${B2}`);
      return { done, back, moved };
    });
    expect(r.done).toEqual([{ status: "done", stamped: true }]);
    expect(r.back).toMatchObject({ code: "23514", constraint: "commission_accrual_job_status_transition" });
    expect(r.moved.code).toBe("42501"); // event is not an updatable column
  });

  it.each(["owner", "accountant", "sales"] as const)("%s cannot complete a request (zero rows updated)", async (role) => {
    const r = await inRollback(ctx(role), (tx) => rows(tx, sql`update commission_accrual_job set status = 'done' returning 1`));
    expect(r).toEqual([]);
  });
});

describe("slice A service wrappers (src/modules/records/payments.ts)", () => {
  it("record, replay and void write one audit entry each, with ids and amounts only", async () => {
    const key = crypto.randomUUID();
    const paidAt = new Date(Date.now() - 60_000);
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const input = { enrolmentId: PAY1.enrolmentId, amountVnd: 150_000, method: "bank_transfer" as const, paidAt, idempotencyKey: key };
      const first = await recordPayment(tx, input);
      const again = await recordPayment(tx, input);
      const voided = await voidPaymentService(tx, { paymentId: first.paymentId, reason: "Khách chuyển nhầm" });
      const status = await getTuitionStatus(tx, [PAY1.enrolmentId]);
      const audit = await rows<{ action: string; entity_id: string; branch_id: string; data: Record<string, unknown> }>(
        tx,
        sql`select action, entity_id, branch_id, data from audit_log where entity_type = 'payment' order by id`,
      );
      return { first, again, voided, status, audit };
    });
    expect(r.again).toEqual({ ...r.first, replayed: true });
    expect(r.voided).toMatchObject({ paymentId: r.first.paymentId, amountVnd: 150_000, ownSameDay: false, branchId: B1 });
    expect(r.status).toEqual([expect.objectContaining({ enrolmentId: PAY1.enrolmentId, paidVnd: PAY1.instalments[0].amountVnd, status: "partly_paid" })]);
    expect(r.audit).toEqual([
      {
        action: "payment.recorded",
        entity_id: r.first.paymentId,
        branch_id: B1,
        data: { enrolmentId: PAY1.enrolmentId, paymentScheduleId: null, amountVnd: 150_000, method: "bank_transfer" },
      },
      {
        action: "payment.voided",
        entity_id: r.first.paymentId,
        branch_id: B1,
        data: { enrolmentId: PAY1.enrolmentId, amountVnd: 150_000, ownSameDay: false },
      },
    ]);
  });

  it("recordPayment refuses an amount that is not a safe integer before calling the database", async () => {
    const base = { enrolmentId: PAY1.enrolmentId, method: "cash" as const, paidAt: new Date(Date.now() - 60_000) };
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const out: string[] = [];
      for (const amountVnd of [150_000.5, Number.NaN, 2 ** 53]) {
        out.push(
          await recordPayment(tx, { ...base, amountVnd, idempotencyKey: crypto.randomUUID() }).then(
            () => "recorded",
            (e: Error) => e.name,
          ),
        );
      }
      const [n] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from payment where enrolment_id = ${PAY1.enrolmentId}`);
      return { out, n: n.n };
    });
    expect(r.out).toEqual(["RangeError", "RangeError", "RangeError"]);
    expect(r.n).toBe(1); // the seed's payment only
  });

  it("getTuitionStatus ignores ids that are not UUIDs (no array literal injection, no 500)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => ({
      bad: await getTuitionStatus(tx, ["not-a-uuid", `${PAY2.enrolmentId},${PAY2.enrolmentId}`, "}"]),
      mixed: await getTuitionStatus(tx, ["x", PAY1.enrolmentId]),
    }));
    expect(r.bad).toEqual([]);
    expect(r.mixed.map((x) => x.enrolmentId)).toEqual([PAY1.enrolmentId]);
  });

  it("getTuitionStatus returns nothing for a teacher", async () => {
    expect(await inRollback(ctx("teacher"), (tx) => getTuitionStatus(tx, [PAY1.enrolmentId, PAY2.enrolmentId]))).toEqual([]);
  });
});

describe("rollback of 0032 (drizzle/down/0032_payments.sql)", () => {
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  const upSql = readFileSync(path.join(DIR, "0032_payments.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
  const downSql = readFileSync(path.join(DIR, "down", "0032_payments.sql"), "utf8");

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

  it("refuses while payments exist", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx.unsafe(downSql);
      return "ran";
    });
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/payments exist/);
  });

  it("runs down and up again once the payments are gone", async () => {
    const tables = async (tx: postgres.TransactionSql) =>
      (await tx`select count(*)::int as n from pg_class where relname in
                ('payment_schedule', 'payment', 'receipt', 'receipt_counter', 'commission_accrual_job') and relkind = 'r'`)[0].n;
    const r = await ownerRolledBack(async (tx) => {
      await tx.unsafe(`ALTER TABLE commission_accrual_job NO FORCE ROW LEVEL SECURITY; DELETE FROM commission_accrual_job;
                       ALTER TABLE receipt NO FORCE ROW LEVEL SECURITY; DELETE FROM receipt;
                       ALTER TABLE payment NO FORCE ROW LEVEL SECURITY; DELETE FROM payment;`);
      await tx.unsafe(downSql);
      const down = await tables(tx);
      const action = (await tx`select pg_get_constraintdef(oid) as d from pg_constraint where conname = 'audit_log_action_check'`)[0].d as string;
      await tx.unsafe(upSql);
      return { down, downHasPayment: action.includes("payment."), up: await tables(tx) };
    });
    if (r instanceof Error) throw r;
    expect(r).toEqual({ down: 0, downHasPayment: false, up: 5 });
  });
});
