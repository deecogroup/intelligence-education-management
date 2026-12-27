// Payment history import (issue #87, drizzle/0048_payment_import.sql), against the seeded database
// as the APP role (iem_app) unless stated otherwise. Seed tenant A: the branch manager works at
// branch 1, sales at branch 2, accountant, HR and teacher at both; the owner sees both.
// Every case rolls back, except one job committed for real in beforeAll by branch-2 sales (so the
// undo runs in another transaction than the commit, as in production), undone for real and
// removed by the owner in afterAll. No audit entry is written.
// * AC1-AC3: import kind 'payments' (job, mapping), method 'other', the writer app_import_payment()
//   and its checks; the payment counts toward paid like any other.
// * AC4: the file's receipt number is kept as external_receipt_number; no receipt row, the receipt
//   counter is untouched.
// * AC5: commit only in the transaction that commits the job; no commission accrual request; the
//   undo deletes exactly the job's payments (app_import_undo_payments) and is refused once one was
//   voided; an enrolment import whose enrolment has a payment reports 'payment'.
// * AC6: HR and teachers: 42501 and zero rows of payment jobs, rows and mappings; another branch:
//   nothing visible.
import { readFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const rec = A.records;
const unpaid = (b: string) =>
  rec.enrolments.filter((e) => e.branchId === b && e.source === "manual" && !rec.payments.some((p) => p.enrolmentId === e.id));
const [E2, E2b, E2real] = unpaid(B2);
const [E1] = unpaid(B1);
const PAID2 = rec.payments.find((p) => p.branchId === B2)!; // seeded payment's enrolment at branch 2

function ctx(role: StaffRole): RequestContext {
  const u = A.users.find((x) => x.role === role)!;
  return { tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? [B1, B2] : u.branchIds };
}
const userId = (role: StaffRole) => A.users.find((x) => x.role === role)!.id;

let app: { db: Db; close: () => Promise<void> };
let owner: { db: Db; close: () => Promise<void> };

async function rows<T = Record<string, unknown>>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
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
type PgFailure = { code?: string; constraint?: string; message: string };
async function fails(tx: Tx, q: ReturnType<typeof sql>): Promise<PgFailure> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
  } catch (e) {
    const err = e as { message: string; cause?: { message: string; code?: string; constraint_name?: string } };
    const c = (err.cause ?? err) as { message: string; code?: string; constraint_name?: string };
    return { code: c.code, constraint: c.constraint_name, message: c.message };
  }
  throw new Error("expected the statement to fail");
}

const newJob = (role: StaffRole, branchId: string, kind = "payments", status = "validated") =>
  sql`insert into import_job (tenant_id, branch_id, created_by, kind, file_key, file_name, headers, total_rows, status)
      values (${A.id}, ${branchId}, ${userId(role)}, ${kind}, 'imports/payments.xlsx', 'payments.xlsx', '{a}', 3, ${status})
      returning id`;

/** A validated payments job with `n` valid rows (row numbers 2..n+1), not yet committed. */
async function stageJob(tx: Tx, role: StaffRole, branchId: string, n: number, kind = "payments") {
  const [job] = await rows<{ id: string }>(tx, newJob(role, branchId, kind));
  const rowIds: string[] = [];
  for (let i = 0; i < n; i++) {
    const [r] = await rows<{ id: string }>(
      tx,
      sql`insert into import_row (tenant_id, branch_id, import_job_id, row_number, data, status, action)
          values (${A.id}, ${branchId}, ${job.id}, ${i + 2}, '{"amount": "1.500.000"}'::jsonb, 'valid', 'create') returning id`,
    );
    rowIds.push(r.id);
  }
  return { jobId: job.id, rowIds };
}
const commitJob = (tx: Tx, jobId: string) =>
  rows<{ committed_xact: string }>(tx, sql`update import_job set status = 'committed' where id = ${jobId} and status = 'validated' returning committed_xact::text`);
const undoJob = (tx: Tx, jobId: string) =>
  rows(tx, sql`update import_job set status = 'undone' where id = ${jobId} and status = 'committed' returning 1`);

const DAY = 24 * 3600_000;
type ImportOpts = { method?: string; paidAt?: Date; note?: string | null; receipt?: string | null };
const importSql = (rowId: string, enrolmentId: string, amount: number, o: ImportOpts = {}) =>
  sql`select * from app_import_payment(${rowId}::uuid, ${enrolmentId}::uuid, ${amount}::bigint, ${o.method ?? "cash"},
               ${(o.paidAt ?? new Date(Date.now() - 400 * DAY)).toISOString()}::timestamptz, ${o.note ?? null}::text,
               ${o.receipt ?? null}::text)`;
const usedSql = (jobId: string) => sql`select record_kind, record_id, student_id, reason from app_import_used_records(${jobId}::uuid)`;
const undoPaymentsSql = (jobId: string) => sql`select app_import_undo_payments(${jobId}::uuid) as n`;
const paidOf = async (tx: Tx, enrolmentId: string) =>
  Number((await rows<{ paid_vnd: string }>(tx, sql`select paid_vnd from app_tuition_status(array[${enrolmentId}]::uuid[])`))[0].paid_vnd);
const studentOf = (enrolmentId: string) => rec.enrolments.find((e) => e.id === enrolmentId)!.studentId;

// Committed for real by branch-2 sales: one imported payment on E2real.
let realJob: { jobId: string; rowIds: string[]; paymentId: string };

beforeAll(async () => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
  owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
  expect(E2 && E2b && E2real && E1).toBeTruthy();
  realJob = await withTenant(
    ctx("sales"),
    async (tx) => {
      const j = await stageJob(tx, "sales", B2, 1);
      await commitJob(tx, j.jobId);
      const [p] = await rows<{ payment_id: string }>(tx, importSql(j.rowIds[0], E2real.id, 1_000_000, { receipt: "PT-0001" }));
      return { ...j, paymentId: p.payment_id };
    },
    app.db,
  );
});

afterAll(async () => {
  if (realJob) {
    await withTenant(
      ctx("sales"),
      async (tx) => {
        const still = await rows(tx, sql`select 1 from import_job where id = ${realJob.jobId} and status = 'committed'`);
        if (still.length === 0) return;
        await undoJob(tx, realJob.jobId);
        await tx.execute(undoPaymentsSql(realJob.jobId));
        await tx.execute(sql`update import_row set status = 'undone' where import_job_id = ${realJob.jobId} and status = 'imported'`);
      },
      app.db,
    );
    await withTenant(ctx("owner"), (tx) => tx.execute(sql`delete from import_job where id = ${realJob.jobId}`), app.db);
  }
  await app?.close();
  await owner?.close();
});

describe("kind, columns and checks (AC1, AC3, AC4)", () => {
  it("accepts kind 'payments' for jobs and saved mappings, and method 'other'", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const [job] = await rows<{ id: string }>(tx, newJob("accountant", B2));
      await tx.execute(sql`insert into import_mapping (tenant_id, branch_id, kind, header_signature, headers, mapping, updated_by)
          values (${A.id}, ${B2}, 'payments', 'sig-0048', '{a}', '{"amount": "Số tiền"}'::jsonb, ${userId("accountant")})`);
      const kinds = await rows<{ kind: string }>(tx, sql`select kind from import_mapping where header_signature = 'sig-0048'`);
      return { job, kinds };
    });
    expect(r.job.id).toBeTruthy();
    expect(r.kinds).toEqual([{ kind: "payments" }]);
  });

  it("imports a row: payment with job and file receipt number, row result, no receipt, no counter, no accrual", async () => {
    const r = await inRollback(ctx("sales"), async (tx) => {
      const counterBefore = await rows(tx, sql`select year, next_number from receipt_counter where branch_id = ${B2} order by year`);
      const paidBefore = await paidOf(tx, E2.id);
      const j = await stageJob(tx, "sales", B2, 2);
      await commitJob(tx, j.jobId);
      const [a] = await rows<{ payment_id: string; branch_id: string }>(
        tx,
        importSql(j.rowIds[0], E2.id, 1_500_000, { method: "other", note: "  Đóng tại quầy cũ  ", receipt: "  PT-2023/0042  " }),
      );
      const [b] = await rows<{ payment_id: string }>(tx, importSql(j.rowIds[1], E2.id, 500_000, { method: "bank_transfer", receipt: "  " }));
      const pays = await rows(
        tx,
        sql`select id, amount_vnd::int as amount, method, note, external_receipt_number, import_job_id, recorded_by,
                   idempotency_key is not null as keyed
              from payment where import_job_id = ${j.jobId} order by amount_vnd desc`,
      );
      const rowsAfter = await rows(
        tx,
        sql`select status, payment_id, enrolment_id from import_row where import_job_id = ${j.jobId} order by row_number`,
      );
      const receipts = await rows(tx, sql`select 1 from receipt where payment_id in (${a.payment_id}, ${b.payment_id})`);
      const accruals = await rows(tx, sql`select 1 from commission_accrual_job where payment_id in (${a.payment_id}, ${b.payment_id})`);
      const counterAfter = await rows(tx, sql`select year, next_number from receipt_counter where branch_id = ${B2} order by year`);
      const lines = await rows<{ payment_id: string; receipt_id: string | null; receipt_number: string | null; import_job_id: string; external_receipt_number: string | null }>(
        tx,
        sql`select payment_id, receipt_id, receipt_number, import_job_id, external_receipt_number
              from app_enrolment_payments(array[${E2.id}]::uuid[]) where import_job_id is not null order by amount_vnd desc`,
      );
      return { a, b, j, pays, rowsAfter, receipts, accruals, counterBefore, counterAfter, lines, paid: (await paidOf(tx, E2.id)) - paidBefore };
    });
    expect(r.a.branch_id).toBe(B2);
    expect(r.pays).toEqual([
      { id: r.a.payment_id, amount: 1_500_000, method: "other", note: "Đóng tại quầy cũ", external_receipt_number: "PT-2023/0042", import_job_id: r.j.jobId, recorded_by: userId("sales"), keyed: true },
      { id: r.b.payment_id, amount: 500_000, method: "bank_transfer", note: null, external_receipt_number: null, import_job_id: r.j.jobId, recorded_by: userId("sales"), keyed: true },
    ]);
    expect(r.rowsAfter).toEqual([
      { status: "imported", payment_id: r.a.payment_id, enrolment_id: E2.id },
      { status: "imported", payment_id: r.b.payment_id, enrolment_id: E2.id },
    ]);
    expect(r.receipts).toEqual([]);
    expect(r.accruals).toEqual([]);
    expect(r.counterAfter).toEqual(r.counterBefore);
    expect(r.paid).toBe(2_000_000); // counts toward paid (allocation and ledger read the same rows)
    expect(r.lines).toEqual([
      { payment_id: r.a.payment_id, receipt_id: null, receipt_number: null, import_job_id: r.j.jobId, external_receipt_number: "PT-2023/0042" },
      { payment_id: r.b.payment_id, receipt_id: null, receipt_number: null, import_job_id: r.j.jobId, external_receipt_number: null },
    ]);
  });

  it("refuses bad input with the payment constraint names, before touching the row", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const j = await stageJob(tx, "owner", B2, 1);
      await commitJob(tx, j.jobId);
      const row = j.rowIds[0];
      return {
        zero: await fails(tx, importSql(row, E2.id, 0)),
        huge: await fails(tx, importSql(row, E2.id, 1_000_000_000_000)),
        note: await fails(tx, importSql(row, E2.id, 1000, { note: "x".repeat(501) })),
        future: await fails(tx, importSql(row, E2.id, 1000, { paidAt: new Date(Date.now() + DAY) })),
        old: await fails(tx, importSql(row, E2.id, 1000, { paidAt: new Date("1999-12-31T00:00:00Z") })),
        receipt: await fails(tx, importSql(row, E2.id, 1000, { receipt: "R".repeat(51) })),
        method: await fails(tx, importSql(row, E2.id, 1000, { method: "cheque" })),
        nulls: await fails(tx, sql`select * from app_import_payment(${row}::uuid, null, 1000, 'cash', now(), null, null)`),
        still: await rows(tx, sql`select status, payment_id from import_row where id = ${row}`),
      };
    });
    expect(r.zero).toMatchObject({ code: "23514", constraint: "payment_amount_vnd_check" });
    expect(r.huge).toMatchObject({ code: "23514", constraint: "payment_amount_vnd_check" });
    expect(r.note).toMatchObject({ code: "23514", constraint: "payment_note_check" });
    expect(r.future).toMatchObject({ code: "23514", constraint: "payment_paid_at_check" });
    expect(r.old).toMatchObject({ code: "23514", constraint: "payment_paid_at_check" });
    expect(r.receipt).toMatchObject({ code: "23514", constraint: "payment_external_receipt_number_check" });
    expect(r.method).toMatchObject({ code: "23514", constraint: "payment_method_check" });
    expect(r.nulls.code).toBe("22004");
    expect(r.still).toEqual([{ status: "valid", payment_id: null }]);
  });

  it("writes only inside the transaction that commits a payments job, once per valid row", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const staged = await stageJob(tx, "owner", B2, 1);
      const notCommitted = await fails(tx, importSql(staged.rowIds[0], E2.id, 1000));
      const students = await stageJob(tx, "owner", B2, 1, "enrolments");
      await commitJob(tx, students.jobId);
      const otherKind = await fails(tx, importSql(students.rowIds[0], E2.id, 1000));
      const j = await stageJob(tx, "owner", B2, 2);
      await tx.execute(sql`update import_row set status = 'error' where id = ${j.rowIds[1]}`);
      await commitJob(tx, j.jobId);
      await tx.execute(importSql(j.rowIds[0], E2.id, 1000));
      const twice = await fails(tx, importSql(j.rowIds[0], E2.id, 1000));
      const errorRow = await fails(tx, importSql(j.rowIds[1], E2.id, 1000));
      const missing = await fails(tx, importSql(crypto.randomUUID(), E2.id, 1000));
      const wrongBranch = await fails(tx, importSql(j.rowIds[1], E1.id, 1000));
      return { notCommitted, otherKind, twice, errorRow, missing, wrongBranch };
    });
    expect(r.notCommitted).toMatchObject({ code: "23514", constraint: "payment_import_job" });
    expect(r.otherKind).toMatchObject({ code: "23514", constraint: "payment_import_job" });
    expect(r.twice).toMatchObject({ code: "23514", constraint: "payment_import_row_status" });
    expect(r.errorRow).toMatchObject({ code: "23514", constraint: "payment_import_row_status" });
    expect(r.missing).toMatchObject({ code: "P0002", constraint: "payment_import_row" });
    // The error row is refused before the enrolment is looked up.
    expect(r.wrongBranch).toMatchObject({ code: "23514", constraint: "payment_import_row_status" });
  });

  it("refuses an enrolment of another branch than the job (owner sees both)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const j = await stageJob(tx, "owner", B2, 1);
      await commitJob(tx, j.jobId);
      return fails(tx, importSql(j.rowIds[0], E1.id, 1000));
    });
    expect(r).toMatchObject({ code: "23514", constraint: "payment_import_branch" });
  });

  it("honours payments.record_roles", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'payments.record_roles', '["owner", "accountant"]'::jsonb)
                           on conflict (tenant_id, key) do update set value = excluded.value`);
      await setRequestContext(tx, ctx("sales"));
      const j = await stageJob(tx, "sales", B2, 1);
      await commitJob(tx, j.jobId);
      return fails(tx, importSql(j.rowIds[0], E2.id, 1000));
    });
    expect(r).toMatchObject({ code: "42501", constraint: "payment_import_role" });
  });
});

describe("direct writes stay closed (AC4, AC5)", () => {
  it("the app cannot insert or delete payments, nor point a row at another payment", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const j = await stageJob(tx, "owner", B2, 2);
      await commitJob(tx, j.jobId);
      const [p] = await rows<{ payment_id: string }>(tx, importSql(j.rowIds[0], E2.id, 1000));
      const seeded = (await rows<{ id: string }>(tx, sql`select id from payment where enrolment_id = ${PAID2.enrolmentId} limit 1`))[0].id;
      return {
        insert: await fails(
          tx,
          sql`insert into payment (tenant_id, branch_id, enrolment_id, amount_vnd, method, paid_at, recorded_by, idempotency_key, import_job_id)
              values (${A.id}, ${B2}, ${E2.id}, 1000, 'cash', now(), ${userId("owner")}, gen_random_uuid(), ${j.jobId})`,
        ),
        del: await fails(tx, sql`delete from payment where id = ${p.payment_id}`),
        otherPayment: await fails(tx, sql`update import_row set payment_id = ${seeded} where id = ${j.rowIds[1]}`),
      };
    });
    expect(r.insert.code).toBe("42501");
    expect(r.del.code).toBe("42501");
    expect(r.otherPayment.code).toBe("23514");
  });

  it("owner role (bound by the policies): import link only in the committing transaction, columns immutable, no delete outside the undo", async () => {
    const r = await inRollback(
      ctx("owner"),
      async (tx) => {
        const staged = await stageJob(tx, "owner", B2, 1);
        const link = await fails(
          tx,
          sql`insert into payment (tenant_id, branch_id, enrolment_id, amount_vnd, method, paid_at, recorded_by, idempotency_key, import_job_id)
              values (${A.id}, ${B2}, ${E2.id}, 1000, 'cash', now(), ${userId("owner")}, gen_random_uuid(), ${staged.jobId})`,
        );
        const external = await fails(
          tx,
          sql`insert into payment (tenant_id, branch_id, enrolment_id, amount_vnd, method, paid_at, recorded_by, idempotency_key, external_receipt_number)
              values (${A.id}, ${B2}, ${E2.id}, 1000, 'cash', now(), ${userId("owner")}, gen_random_uuid(), 'PT-1')`,
        );
        const immutable = await fails(tx, sql`update payment set external_receipt_number = 'PT-9' where id = ${realJob.paymentId}`);
        const deleted = await rows(tx, sql`delete from payment where id = ${realJob.paymentId} returning 1`);
        return { link, external, immutable, deleted };
      },
      owner.db,
    );
    expect(r.link).toMatchObject({ code: "23514", constraint: "payment_import_link" });
    expect(r.external).toMatchObject({ code: "23514", constraint: "payment_external_receipt_number_check" });
    expect(r.immutable).toMatchObject({ code: "23514", constraint: "payment_immutable" });
    expect(r.deleted).toEqual([]);
  });
});

describe("who (AC6, roles allowed)", () => {
  it("the accountant saves and undoes a payments job, but still not a students job", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const j = await stageJob(tx, "accountant", B1, 1);
      await commitJob(tx, j.jobId);
      await tx.execute(importSql(j.rowIds[0], E1.id, 2000));
      const used = await rows(tx, usedSql(j.jobId));
      const undone = await undoJob(tx, j.jobId);
      const [{ n }] = await rows<{ n: number }>(tx, undoPaymentsSql(j.jobId));
      const students = await stageJob(tx, "accountant", B1, 0, "students");
      const save = await fails(tx, sql`update import_job set status = 'committed' where id = ${students.jobId}`);
      return { used, undone, n, save };
    });
    expect(r.used).toEqual([]);
    expect(r.undone).toHaveLength(1);
    expect(r.n).toBe(1);
    expect(r.save.code).toBe("42501");
  });

  it.each(["hr", "teacher"] as const)("%s: cannot create, read, import into or undo a payments job (42501, zero rows)", async (role) => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const j = await stageJob(tx, "owner", B2, 1);
      await tx.execute(sql`insert into import_mapping (tenant_id, branch_id, kind, header_signature, headers, mapping, updated_by)
          values (${A.id}, ${B2}, 'payments', 'sig-0048', '{a}', '{}'::jsonb, ${userId("owner")})`);
      await setRequestContext(tx, ctx(role));
      return {
        create: await fails(tx, newJob(role, B2)),
        jobs: await rows(tx, sql`select 1 from import_job where kind = 'payments'`),
        jobRows: await rows(tx, sql`select 1 from import_row where import_job_id = ${j.jobId}`),
        mappings: await rows(tx, sql`select 1 from import_mapping where kind = 'payments'`),
        write: await fails(tx, importSql(j.rowIds[0], E2.id, 1000)),
        used: await fails(tx, usedSql(realJob.jobId)),
        undo: await fails(tx, undoPaymentsSql(realJob.jobId)),
        payments: await rows(tx, sql`select 1 from payment where import_job_id is not null`),
      };
    });
    expect(r.create.code).toBe("42501");
    expect(r.jobs).toEqual([]);
    expect(r.jobRows).toEqual([]);
    expect(r.mappings).toEqual([]);
    expect(r.write).toMatchObject({ code: "42501", constraint: "payment_import_role" });
    // HR may undo teacher files (0173), so it is told what it sees: no such job.
    expect(r.used.code).toBe(role === "hr" ? "P0002" : "42501");
    expect(r.undo).toMatchObject({ code: "42501", constraint: "payment_import_role" });
    expect(r.payments).toEqual([]);
  });

  it("payment jobs stay tuition data if student records are ever widened (HR given records in a rolled-back owner transaction)", async () => {
    const r = await inRollback(
      ctx("owner"),
      async (tx) => {
        const pay = await stageJob(tx, "owner", B2, 1);
        const stu = await stageJob(tx, "owner", B2, 1, "students");
        await tx.execute(sql`insert into import_mapping (tenant_id, branch_id, kind, header_signature, headers, mapping, updated_by)
            values (${A.id}, ${B2}, 'payments', 'sig-0048', '{a}', '{}'::jsonb, ${userId("owner")})`);
        await tx.execute(sql.raw(`CREATE OR REPLACE FUNCTION app_can_see_student_records() RETURNS boolean LANGUAGE sql STABLE PARALLEL SAFE
          AS $$ SELECT coalesce(public.app_current_role() IN ('owner', 'branch_manager', 'accountant', 'sales', 'hr'), false) $$`));
        await setRequestContext(tx, ctx("hr"));
        return {
          jobs: await rows<{ kind: string }>(tx, sql`select kind from import_job where id in (${pay.jobId}, ${stu.jobId})`),
          jobRows: await rows<{ import_job_id: string }>(tx, sql`select import_job_id from import_row where import_job_id in (${pay.jobId}, ${stu.jobId})`),
          mappings: await rows(tx, sql`select 1 from import_mapping where kind = 'payments'`),
          stuJob: stu.jobId,
        };
      },
      owner.db,
    );
    expect(r.jobs).toEqual([{ kind: "students" }]);
    expect(r.jobRows).toEqual([{ import_job_id: r.stuJob }]);
    expect(r.mappings).toEqual([]);
  });

  it("another branch: branch-1 manager sees nothing of a branch-2 job and cannot use its rows", async () => {
    const r = await inRollback(ctx("branch_manager"), async (tx) => ({
      jobs: await rows(tx, sql`select 1 from import_job where id = ${realJob.jobId}`),
      jobRows: await rows(tx, sql`select 1 from import_row where import_job_id = ${realJob.jobId}`),
      payments: await rows(tx, sql`select 1 from payment where import_job_id = ${realJob.jobId}`),
      used: await fails(tx, usedSql(realJob.jobId)),
      undo: await fails(tx, undoPaymentsSql(realJob.jobId)),
    }));
    expect(r.jobs).toEqual([]);
    expect(r.jobRows).toEqual([]);
    expect(r.payments).toEqual([]);
    expect(r.used.code).toBe("P0002");
    expect(r.undo).toMatchObject({ code: "P0002", constraint: "payment_import_job" });
  });

  it("another branch: branch-2 sales cannot import onto a branch-1 enrolment", async () => {
    const r = await inRollback(ctx("sales"), async (tx) => {
      const j = await stageJob(tx, "sales", B2, 1);
      await commitJob(tx, j.jobId);
      return fails(tx, importSql(j.rowIds[0], E1.id, 1000));
    });
    expect(r).toMatchObject({ code: "23503", constraint: "payment_enrolment_fk" });
  });
});

describe("undo (AC5, defaults row 18)", () => {
  it("in a later transaction: nothing used, the undo deletes the job's payment and clears the row", async () => {
    const r = await inRollback(ctx("sales"), async (tx) => {
      const used = await rows(tx, usedSql(realJob.jobId));
      const early = await fails(tx, undoPaymentsSql(realJob.jobId)); // job not undone yet
      await undoJob(tx, realJob.jobId);
      const [{ n }] = await rows<{ n: number }>(tx, undoPaymentsSql(realJob.jobId));
      const left = await rows(tx, sql`select 1 from payment where import_job_id = ${realJob.jobId}`);
      const marked = await rows(tx, sql`update import_row set status = 'undone' where import_job_id = ${realJob.jobId} and status = 'imported' returning payment_id`);
      return { used, early, n, left, marked };
    });
    expect(r.used).toEqual([]);
    expect(r.early).toMatchObject({ code: "23514", constraint: "payment_import_job" });
    expect(r.n).toBe(1);
    expect(r.left).toEqual([]);
    expect(r.marked).toEqual([{ payment_id: null }]);
  });

  it("is refused once an imported payment is voided (or corrected); a voided payment is never deleted", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      await tx.execute(sql`select * from app_void_payment(${realJob.paymentId}::uuid, 'Nhập trùng')`);
      const used = await rows(tx, usedSql(realJob.jobId));
      await undoJob(tx, realJob.jobId);
      const [{ n }] = await rows<{ n: number }>(tx, undoPaymentsSql(realJob.jobId));
      return { used, n };
    });
    expect(r.used).toEqual([{ record_kind: "payment", record_id: realJob.paymentId, student_id: studentOf(E2real.id), reason: "voided" }]);
    expect(r.n).toBe(0);
  });

  it("a void of an imported payment queues no payment_voided accrual (it never had a payment_recorded); a desk void still does", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      await tx.execute(sql`select * from app_void_payment(${realJob.paymentId}::uuid, 'Nhập trùng')`);
      const imported = await rows(tx, sql`select event from commission_accrual_job where payment_id = ${realJob.paymentId}`);
      const [d] = await rows<{ payment_id: string }>(
        tx,
        sql`select * from app_record_payment(${E2real.id}::uuid, 1000::bigint, 'cash', now() - interval '1 minute', null, true, ${crypto.randomUUID()}::uuid)`,
      );
      await tx.execute(sql`select * from app_void_payment(${d.payment_id}::uuid, 'Nhập nhầm')`);
      const desk = await rows<{ event: string }>(tx, sql`select event from commission_accrual_job where payment_id = ${d.payment_id} order by event`);
      return { imported, desk };
    });
    expect(r.imported).toEqual([]);
    expect(r.desk.map((j) => j.event)).toEqual(["payment_recorded", "payment_voided"]);
  });

  it("a correction of an imported payment queues payment_recorded for the new payment only (defaults row 110)", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const [c] = await rows<{ payment_id: string }>(
        tx,
        sql`select * from app_correct_payment(${realJob.paymentId}::uuid, 'Sai số tiền', 1200000::bigint, 'cash',
                    ${new Date(Date.now() - 400 * DAY).toISOString()}::timestamptz, 'Theo sổ cũ', false, ${crypto.randomUUID()}::uuid)`,
      );
      return {
        original: await rows(tx, sql`select event from commission_accrual_job where payment_id = ${realJob.paymentId}`),
        corrected: await rows<{ event: string }>(tx, sql`select event from commission_accrual_job where payment_id = ${c.payment_id}`),
      };
    });
    expect(r.original).toEqual([]);
    expect(r.corrected).toEqual([{ event: "payment_recorded" }]);
  });

  it("a correction of an imported payment is a desk payment: new receipt, linked, the import is blocked", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const [c] = await rows<{ payment_id: string; receipt_number: string }>(
        tx,
        sql`select * from app_correct_payment(${realJob.paymentId}::uuid, 'Sai số tiền', 1200000::bigint, 'cash',
                    ${new Date(Date.now() - 400 * DAY).toISOString()}::timestamptz, 'Theo sổ cũ', false, ${crypto.randomUUID()}::uuid)`,
      );
      const [np] = await rows(tx, sql`select import_job_id, external_receipt_number, corrects_payment_id from payment where id = ${c.payment_id}`);
      return { c, np, used: await rows<{ reason: string }>(tx, usedSql(realJob.jobId)) };
    });
    expect(r.c.receipt_number).toMatch(/\d/);
    expect(r.np).toEqual({ import_job_id: null, external_receipt_number: null, corrects_payment_id: realJob.paymentId });
    expect(r.used.map((u) => u.reason)).toEqual(["voided"]);
  });

  it("an enrolment import whose enrolment received a payment reports 'payment' instead of failing on the foreign key", async () => {
    const r = await inRollback(ctx("sales"), async (tx) => {
      const [job] = await rows<{ id: string }>(
        tx,
        sql`insert into import_job (tenant_id, branch_id, created_by, kind, file_key, file_name, headers, total_rows, status)
            values (${A.id}, ${B2}, ${userId("sales")}, 'enrolments', 'k', 'k.xlsx', '{a}', 1, 'validated') returning id`,
      );
      await commitJob(tx, job.id);
      const [e] = await rows<{ id: string; student_id: string }>(
        tx,
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, status, source, import_job_id)
            values (${A.id}, ${B2}, ${E2.studentId}, ${E2.courseId}, '2024-01-08', 'finished', 'import', ${job.id}) returning id, student_id`,
      );
      await tx.execute(sql`select * from app_record_payment(${e.id}::uuid, 1000::bigint, 'cash', now() - interval '1 minute', null, false, ${crypto.randomUUID()}::uuid)`);
      return { e, used: await rows(tx, usedSql(job.id)) };
    });
    expect(r.used).toContainEqual({ record_kind: "enrolment", record_id: r.e.id, student_id: r.e.student_id, reason: "payment" });
  });
});

describe("migration 0048 down and up (owner, rolled back)", () => {
  const upSql = readFileSync(path.join(process.cwd(), "drizzle/0048_payment_import.sql"), "utf8");
  const downSql = readFileSync(path.join(process.cwd(), "drizzle/down/0048_payment_import.sql"), "utf8");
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
  const state = async (tx: postgres.TransactionSql) => ({
    columns: (await tx`select count(*)::int as n from information_schema.columns
                        where (table_name = 'payment' and column_name in ('import_job_id', 'external_receipt_number'))
                           or (table_name = 'import_row' and column_name = 'payment_id')`)[0].n as number,
    fns: (await tx`select count(*)::int as n from pg_proc where proname in ('app_import_payment', 'app_import_undo_payments', 'app_import_job_saver')`)[0].n as number,
    policies: (await tx`select count(*)::int as n from pg_policies where policyname like 'import_%_payments_tuition'`)[0].n as number,
    deleteRule: (await tx`select qual from pg_policies where tablename = 'payment' and policyname = 'append_only_delete'`)[0].qual as string,
    lineColumns: (await tx`select 'external_receipt_number' = any (proargnames) as b from pg_proc where proname = 'app_enrolment_payments'`)[0].b as boolean,
    linesGrant: (await tx`select has_function_privilege('iem_app', 'app_enrolment_payments(uuid[])', 'EXECUTE') as b`)[0].b as boolean,
    voidSkipsImported: (await tx`select prosrc like '%v_payment.import_job_id IS NULL%' as b from pg_proc where proname = 'app_void_payment'`)[0].b as boolean,
    voidGrant: (await tx`select has_function_privilege('iem_app', 'app_void_payment(uuid, text)', 'EXECUTE') as b`)[0].b as boolean,
  });

  it("refuses while a payments job exists (the one committed in beforeAll)", async () => {
    const r = await ownerRolledBack(async (tx) => {
      await tx.unsafe(downSql);
      return "ran";
    });
    expect(r).toBeInstanceOf(Error);
    expect((r as Error).message).toMatch(/payment import jobs or saved mappings exist/);
  });

  it("runs down (0045 shape back) and up again once no payment import exists", async () => {
    const r = await ownerRolledBack(async (tx) => {
      await tx.unsafe(`ALTER TABLE payment NO FORCE ROW LEVEL SECURITY; ALTER TABLE payment DISABLE TRIGGER payment_guard;
                       ALTER TABLE import_job NO FORCE ROW LEVEL SECURITY; ALTER TABLE import_job DISABLE TRIGGER USER;
                       ALTER TABLE import_row DISABLE TRIGGER USER;
                       DELETE FROM payment WHERE import_job_id IS NOT NULL;
                       DELETE FROM import_job WHERE kind = 'payments';
                       ALTER TABLE import_mapping NO FORCE ROW LEVEL SECURITY;
                       DELETE FROM import_mapping WHERE kind = 'payments';
                       ALTER TABLE import_mapping FORCE ROW LEVEL SECURITY;
                       ALTER TABLE payment ENABLE TRIGGER payment_guard; ALTER TABLE payment FORCE ROW LEVEL SECURITY;
                       ALTER TABLE import_job ENABLE TRIGGER USER; ALTER TABLE import_job FORCE ROW LEVEL SECURITY;
                       ALTER TABLE import_row ENABLE TRIGGER USER;`);
      const before = await state(tx);
      await tx.unsafe(downSql);
      const down = await state(tx);
      await tx.unsafe(upSql);
      return { before, down, up: await state(tx) };
    });
    if (r instanceof Error) throw r;
    expect(r.before).toMatchObject({ columns: 3, fns: 3, policies: 3, lineColumns: true, linesGrant: true, voidSkipsImported: true, voidGrant: true });
    expect(r.before.deleteRule).toMatch(/import_job_id IS NOT NULL/);
    expect(r.down).toEqual({ columns: 0, fns: 0, policies: 0, deleteRule: "false", lineColumns: false, linesGrant: true, voidSkipsImported: false, voidGrant: true });
    expect(r.up).toEqual(r.before);
  });
});
