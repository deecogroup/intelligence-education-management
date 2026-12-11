// Record payment service (issue #84): recordEnrolmentPayment against the seeded database as the
// APP role. Every test runs in a transaction that is rolled back. The database rules themselves
// are tested in payment-record.test.ts; here: the order of checks (403 before the lookup, 404 for
// other branches), the error codes and figures the dialog shows, the overpayment confirmation with
// the same key, replays, the settings, and what the payment writes (audit, receipt, commission
// request, allocation).
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { canRecordPayment, readPaymentSettings, recordEnrolmentPayment } from "@/features/payments/service";
import { todayIn } from "@/lib/format/date";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { getPaymentSchedule } from "@/modules/records";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, t = A): PermissionContext & { branchIds: string[] } => ({
  tenantId: t.id,
  userId: user(role, t).id,
  role,
  branchIds: role === "owner" ? t.branches.map((b) => b.id) : user(role, t).branchIds,
});

const PAY1 = A.records.payments.find((p) => p.branchId === B1)!;
const PRICE1 = A.records.enrolments.find((e) => e.id === PAY1.enrolmentId)!.agreedPriceVnd;
const FIRST1 = PAY1.instalments[0].amountVnd;
const BALANCE1 = PRICE1 - FIRST1;
const PAY2 = A.records.payments.find((p) => p.branchId !== B1)!;
const MISSING = "00000000-0000-4000-8000-0000000000ff";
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

async function setSetting(tx: Tx, key: string, value: unknown) {
  await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                       on conflict (tenant_id, key) do update set value = excluded.value`);
}
const actAs = (tx: Tx, role: StaffRole) => setRequestContext(tx, ctx(role));

const body = (over: Record<string, unknown> = {}) => ({
  enrolmentId: PAY1.enrolmentId,
  amountVnd: 100_000,
  method: "cash",
  paidOn: TODAY,
  note: null,
  idempotencyKey: crypto.randomUUID(),
  ...over,
});
const record = (tx: Tx, c: PermissionContext, raw: unknown) => recordEnrolmentPayment({ tx }, c, raw);
async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}

describe("recordEnrolmentPayment (AC1, AC3, AC4)", () => {
  it("records the payment, applies it to the oldest unpaid instalment and returns the receipt and balance", async () => {
    const r = await inRollback(ctx("branch_manager"), async (tx) => {
      const c = ctx("branch_manager");
      const saved = await record(tx, c, body({ amountVnd: 300_000, method: "bank_transfer" }));
      if (!saved.ok) return { saved };
      const id = saved.data.paymentId;
      const [row] = await rows<{ amount_vnd: string; method: string; paid_at: string; note: string | null; payment_schedule_id: string | null }>(
        tx,
        sql`select amount_vnd::text, method, to_char(paid_at at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI') as paid_at, note, payment_schedule_id from payment where id = ${id}`,
      );
      const audit = await rows<{ data: Record<string, unknown>; branch_id: string; entity_type: string }>(
        tx,
        sql`select data, branch_id, entity_type from audit_log where action = 'payment.recorded' and entity_id = ${id}`,
      );
      const [{ jobs }] = await rows<{ jobs: number }>(tx, sql`select count(*)::int as jobs from commission_accrual_job where payment_id = ${id}`);
      const [{ receipts }] = await rows<{ receipts: number }>(tx, sql`select count(*)::int as receipts from receipt where payment_id = ${id}`);
      const schedule = await getPaymentSchedule(tx, PAY1.enrolmentId);
      return { saved, row, audit, jobs, receipts, schedule };
    });
    expect(r.saved).toMatchObject({ ok: true, data: { replayed: false, balanceVnd: BALANCE1 - 300_000, receiptNumber: expect.stringMatching(/^CS1-\d{4}-\d{5}$/) } });
    expect(r.row).toEqual({ amount_vnd: "300000", method: "bank_transfer", paid_at: `${TODAY} 00:00`, note: null, payment_schedule_id: null });
    expect(r.audit).toEqual([
      {
        data: { enrolmentId: PAY1.enrolmentId, amountVnd: 300_000, method: "bank_transfer", annotated: false, overpaid: false },
        branch_id: B1,
        entity_type: "payment",
      },
    ]);
    expect(r.jobs).toBe(1);
    expect(r.receipts).toBe(1);
    // AC1 and AC3: the second instalment is partly paid; the status follows the balance.
    expect(r.schedule!.instalments.map((i) => [i.paidVnd, i.paid])).toEqual([
      [FIRST1, "paid"],
      [300_000, "partly_paid"],
    ]);
    expect(r.schedule).toMatchObject({ paidVnd: FIRST1 + 300_000, balanceVnd: BALANCE1 - 300_000, tuitionStatus: "partly_paid" });
  });

  it("AC2: more than the balance asks for confirmation; the same key with the confirmation records it as a credit", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const c = ctx("accountant");
      const key = crypto.randomUUID();
      const first = await record(tx, c, body({ amountVnd: BALANCE1 + 50_000, idempotencyKey: key }));
      const [{ n }] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from payment where idempotency_key = ${key}`);
      const confirmed = await record(tx, c, body({ amountVnd: BALANCE1 + 50_000, idempotencyKey: key, allowOverpayment: true }));
      const schedule = await getPaymentSchedule(tx, PAY1.enrolmentId);
      const [audit] = await rows<{ data: Record<string, unknown> }>(
        tx,
        sql`select data from audit_log where action = 'payment.recorded' and entity_id = ${confirmed.ok ? confirmed.data.paymentId : MISSING}`,
      );
      return { first, n, confirmed, schedule, audit };
    });
    expect(r.first).toEqual({ ok: false, error: { code: "payments.overpayment", meta: { balanceVnd: BALANCE1, creditVnd: 50_000 } } });
    expect(r.n).toBe(0);
    expect(r.confirmed).toMatchObject({ ok: true, data: { balanceVnd: -50_000, replayed: false } });
    expect(r.schedule).toMatchObject({ balanceVnd: -50_000, tuitionStatus: "paid" });
    expect(r.schedule!.instalments.map((i) => i.paid)).toEqual(["paid", "paid"]);
    expect(r.audit.data).toMatchObject({ overpaid: true });
  });

  it("AC7: the same key and input replays the first payment, once; a different input is idempotency.mismatch", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const c = ctx("owner");
      const input = body({ amountVnd: 200_000, method: "card" });
      const first = await record(tx, c, input);
      const again = await record(tx, c, input);
      const other = await record(tx, c, { ...input, amountVnd: 200_001 });
      const [{ n }] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from payment where idempotency_key = ${input.idempotencyKey}`);
      const [{ a }] = await rows<{ a: number }>(
        tx,
        sql`select count(*)::int as a from audit_log where action = 'payment.recorded' and entity_id = ${first.ok ? first.data.paymentId : MISSING}`,
      );
      return { first, again, other, n, a };
    });
    expect(r.first).toMatchObject({ ok: true, data: { replayed: false } });
    expect(r.again).toMatchObject({ ok: true, data: { replayed: true } });
    expect(r.first.ok && r.again.ok && r.again.data.paymentId === r.first.data.paymentId && r.again.data.receiptNumber === r.first.data.receiptNumber).toBe(true);
    expect(r.other).toEqual({ ok: false, error: { code: "idempotency.mismatch" } });
    expect(r.n).toBe(1);
    expect(r.a).toBe(1);
  });
});

describe("a concurrent request with the same key (AC7)", () => {
  const race = () => Object.assign(new Error("duplicate key"), { code: "23505", constraint_name: "payment_tenant_idempotency_key_key" });
  // A tx whose first savepoint fails as if another request had just inserted the key.
  const racing = (tx: Tx, times: number): { tx: Tx; calls: () => number } => {
    let n = 0;
    const wrapped = new Proxy(tx, {
      get(target, prop, receiver) {
        if (prop === "transaction") {
          return (fn: never) => {
            if (n++ < times) return Promise.reject(race());
            return (target.transaction as (f: never) => Promise<unknown>)(fn);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    return { tx: wrapped, calls: () => n };
  };

  it("retries once and returns the winner's payment; a second race is idempotency.mismatch", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const c = ctx("owner");
      const input = body();
      const once = racing(tx, 1);
      const retried = await recordEnrolmentPayment({ tx: once.tx }, c, input);
      const twice = racing(tx, 2);
      const gaveUp = await recordEnrolmentPayment({ tx: twice.tx }, c, body());
      return { retried, retriedCalls: once.calls(), gaveUp, gaveUpCalls: twice.calls() };
    });
    expect(r.retried).toMatchObject({ ok: true, data: { replayed: false } });
    expect(r.retriedCalls).toBe(2);
    expect(r.gaveUp).toEqual({ ok: false, error: { code: "idempotency.mismatch" } });
    expect(r.gaveUpCalls).toBe(2);
  });
});

describe("dates and note (AC5)", () => {
  it("refuses a date after today", async () => {
    const tomorrow = new Date(Date.parse(`${TODAY}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    const r = await inRollback(ctx("owner"), (tx) => record(tx, ctx("owner"), body({ paidOn: tomorrow })));
    expect(r).toEqual({ ok: false, error: { code: "validation.invalid", fields: { paidOn: "payments.date_in_future" } } });
  });

  it("needs a note more than payments.backdate_note_days days back, naming N", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const c = ctx("owner");
      const thirty = await record(tx, c, body({ paidOn: daysAgo(30) }));
      const missing = await record(tx, c, body({ paidOn: daysAgo(31), note: "  " }));
      const noted = await record(tx, c, body({ paidOn: daysAgo(31), note: " Nhập bù phiếu giấy " }));
      await setSetting(tx, "payments.backdate_note_days", 10);
      const ten = await record(tx, c, body({ paidOn: daysAgo(11) }));
      const [stored] = await rows<{ note: string }>(tx, sql`select note from payment where id = ${noted.ok ? noted.data.paymentId : MISSING}`);
      const [audit] = await rows<{ data: Record<string, unknown> }>(
        tx,
        sql`select data from audit_log where action = 'payment.recorded' and entity_id = ${noted.ok ? noted.data.paymentId : MISSING}`,
      );
      return { thirty, missing, noted, ten, stored, audit };
    });
    expect(r.thirty.ok).toBe(true);
    expect(r.missing).toEqual({ ok: false, error: { code: "payments.note_required", fields: { note: "payments.note_required" }, meta: { days: 30 } } });
    expect(r.noted.ok).toBe(true);
    expect(r.stored.note).toBe("Nhập bù phiếu giấy");
    expect(r.audit.data).toMatchObject({ annotated: true });
    expect(JSON.stringify(r.audit.data)).not.toContain("phiếu giấy");
    expect(r.ten).toEqual({ ok: false, error: { code: "payments.note_required", fields: { note: "payments.note_required" }, meta: { days: 10 } } });
  });
});

describe("who may record (AC6)", () => {
  it.each(["teacher", "hr"] as const)("refuses %s before looking anything up (403)", async (role) => {
    await expect(inRollback(ctx(role), (tx) => record(tx, ctx(role), body({ enrolmentId: MISSING })))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(inRollback(ctx(role), (tx) => record(tx, ctx(role), body()))).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("is not_found for another branch's enrolment, another center's, and a missing one", async () => {
    // Sales of center A work at branch 2 only.
    expect(await inRollback(ctx("sales"), (tx) => record(tx, ctx("sales"), body()))).toEqual({ ok: false, error: { code: "not_found" } });
    expect(await inRollback(ctx("owner", B), (tx) => record(tx, ctx("owner", B), body()))).toEqual({ ok: false, error: { code: "not_found" } });
    expect(await inRollback(ctx("owner"), (tx) => record(tx, ctx("owner"), body({ enrolmentId: MISSING })))).toEqual({ ok: false, error: { code: "not_found" } });
  });

  it("sales record at their own branch", async () => {
    const r = await inRollback(ctx("sales"), (tx) => record(tx, ctx("sales"), body({ enrolmentId: PAY2.enrolmentId, amountVnd: 1000 })));
    expect(r).toMatchObject({ ok: true, data: { receiptNumber: expect.stringMatching(/^CS2-/) } });
  });

  it("refuses a role taken out of payments.record_roles (403), and the dialog is not offered", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await setSetting(tx, "payments.record_roles", ["owner", "branch_manager"]);
      await actAs(tx, "accountant");
      const settings = await readPaymentSettings(tx, A.id);
      let refused: unknown = null;
      try {
        await tx.transaction((sp) => record(sp, ctx("accountant"), body()));
      } catch (e) {
        refused = e;
      }
      return { settings, refused };
    });
    expect(r.refused).toBeInstanceOf(ForbiddenError);
    expect(canRecordPayment(ctx("accountant"), B1, r.settings)).toBe(false);
    expect(canRecordPayment(ctx("branch_manager"), B1, r.settings)).toBe(true);
  });

  it("reads the defaults: the tuition roles, 30 days, today in the center's time zone", async () => {
    const s = await inRollback(ctx("owner"), (tx) => readPaymentSettings(tx, A.id));
    expect(s).toEqual({
      recordRoles: ["owner", "branch_manager", "accountant", "sales"],
      voidRoles: ["owner", "branch_manager", "accountant"],
      voidOwnSameDayRoles: ["sales"],
      backdateNoteDays: 30, timeZone: "Asia/Ho_Chi_Minh",
      today: TODAY,
    });
    for (const role of ["teacher", "hr"] as const) expect(canRecordPayment(ctx(role), B1, s)).toBe(false);
    expect(canRecordPayment(ctx("sales"), B1, s)).toBe(false);
  });
});

describe("input", () => {
  it("answers field codes for malformed input without touching the database", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => ({
      amount: await record(tx, ctx("owner"), body({ amountVnd: 1.5 })),
      zero: await record(tx, ctx("owner"), body({ amountVnd: 0 })),
      method: await record(tx, ctx("owner"), body({ method: "cheque" })),
      date: await record(tx, ctx("owner"), body({ paidOn: "08/12/2026" })),
      key: await record(tx, ctx("owner"), body({ idempotencyKey: "x" })),
    }));
    expect(r.amount).toEqual({ ok: false, error: { code: "validation.invalid", fields: { amount: "payments.invalid_amount" } } });
    expect(r.zero).toEqual({ ok: false, error: { code: "validation.invalid", fields: { amount: "payments.invalid_amount" } } });
    expect(r.method).toEqual({ ok: false, error: { code: "validation.invalid", fields: { method: "validation.required" } } });
    expect(r.date).toEqual({ ok: false, error: { code: "validation.invalid", fields: { paidOn: "payments.invalid_date" } } });
    expect(r.key).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
  });
});
