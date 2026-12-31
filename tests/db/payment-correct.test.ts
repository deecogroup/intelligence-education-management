// Voiding and correcting payments (issue #86, migration 0041), against the seeded database as the
// APP role (iem_app) unless stated otherwise. Tests run in rolled-back transactions, except the
// concurrency tests, which commit on an enrolment without payments and remove what they wrote
// again as the owner role.
// * AC1: a void keeps the row (voided, with its reason), the amount leaves the balance, and the
//   payment.voided entry names the payment whose write-once void_reason holds the reason.
// * AC2: app_correct_payment() voids and records in one transaction, same enrolment, linked
//   (corrects_payment_id), a new receipt; the overpayment check counts the void; a failure rolls
//   the void back.
// * AC3: payment_voided accrual request for the original (and payment_recorded for the new one).
// * AC4: sales only for their own payment of the same day.
// * AC5: HR and teacher 42501 (403); another branch P0002 (404).
// * AC6: app_enrolment_payments() lists voided lines with the reason, tuition readers only.
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { correctPayment, listEnrolmentPayments, paymentErrorFigures, voidPayment } from "@/modules/records/payments";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { centerYear } from "./relative-dates";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const userId = (role: StaffRole) => A.users.find((u) => u.role === role)!.id;
const ctx = (role: StaffRole, branchIds = [B1, B2]): RequestContext => ({ tenantId: A.id, userId: userId(role), role, branchIds });
const PAY1 = A.records.payments.find((p) => p.branchId === B1)!;
const PAY2 = A.records.payments.find((p) => p.branchId === B2)!;
const PRICE1 = A.records.enrolments.find((e) => e.id === PAY1.enrolmentId)!.agreedPriceVnd;
const FIRST1 = PAY1.instalments[0].amountVnd; // the seeded payment of PAY1's enrolment
const DAY = 24 * 3600_000;
/** A manual branch-1 enrolment with a price and no payments (concurrency tests). */
const FREE = A.records.enrolments.find(
  (e) => e.branchId === B1 && e.source === "manual" && e.agreedPriceVnd >= 100_000 && !A.records.payments.some((p) => p.enrolmentId === e.id),
)!;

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
async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
type PgFailure = { code?: string; constraint?: string; detail?: string; message: string };
async function fails(tx: Tx, q: ReturnType<typeof sql>): Promise<PgFailure> {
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
async function setSetting(tx: Tx, key: string, value: unknown): Promise<void> {
  await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                       on conflict (tenant_id, key) do update set value = excluded.value`);
}

const iso = (d: Date | string) => (d instanceof Date ? d.toISOString() : d);
const record = (enrolmentId: string, amount: number, opts: { paidAt?: Date; note?: string | null; allow?: boolean } = {}) =>
  sql`select * from app_record_payment(${enrolmentId}::uuid, ${amount}::bigint, 'cash',
               ${opts.paidAt ? sql`${iso(opts.paidAt)}::timestamptz` : sql`now()`}, ${opts.note ?? null}::text,
               ${opts.allow ?? false}::boolean, ${crypto.randomUUID()}::uuid)`;
const voidSql = (id: string, reason = "Nhập sai") => sql`select * from app_void_payment(${id}::uuid, ${reason})`;
type CorrectOpts = { reason?: string; method?: string; paidAt?: Date | string; note?: string | null; allow?: boolean; key?: string };
const correct = (id: string, amount: number, o: CorrectOpts = {}) =>
  sql`select * from app_correct_payment(${id}::uuid, ${o.reason ?? "Nhập sai số tiền"}, ${amount}::bigint, ${o.method ?? "cash"},
               ${o.paidAt ? sql`${iso(o.paidAt)}::timestamptz` : sql`now()`}, ${o.note ?? null}::text,
               ${o.allow ?? false}::boolean, ${o.key ?? crypto.randomUUID()}::uuid)`;
type Corrected = {
  voided_payment_id: string;
  voided_amount_vnd: string;
  payment_id: string;
  receipt_id: string;
  receipt_number: string;
  enrolment_id: string;
  branch_id: string;
  replayed: boolean;
  balance_vnd: string | null;
  own_same_day: boolean;
};
type Recorded = { payment_id: string; receipt_id: string; receipt_number: string };
const seededPayment = async (tx: Tx, enrolmentId: string) =>
  (await rows<{ id: string; paid_at: string }>(tx, sql`select id, paid_at from payment where enrolment_id = ${enrolmentId} and voided_at is null order by created_at limit 1`))[0];
const paidOf = async (tx: Tx, enrolmentId: string) =>
  Number((await rows<{ paid_vnd: string }>(tx, sql`select paid_vnd from app_tuition_status(array[${enrolmentId}]::uuid[])`))[0].paid_vnd);

describe("voiding (AC1, AC3)", () => {
  it("voidPayment keeps the row with its reason, takes it out of the balance and audits payment.voided without the text", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const p = await seededPayment(tx, PAY1.enrolmentId);
      const v = await voidPayment(tx, { paymentId: p.id, reason: "  Phụ huynh chuyển khoản nhầm  " });
      const [row] = await rows<{ void_reason: string; voided_by: string }>(tx, sql`select void_reason, voided_by from payment where id = ${p.id}`);
      const audit = await rows<{ data: Record<string, unknown>; entity_type: string; reason: string }>(
        tx,
        sql`select a.data, a.entity_type, p.void_reason as reason
              from audit_log a join payment p on p.tenant_id = a.tenant_id and p.id::text = a.entity_id::text
             where a.action = 'payment.voided' and a.entity_id::text = ${p.id}`,
      );
      const jobs = await rows<{ event: string }>(tx, sql`select event from commission_accrual_job where payment_id = ${p.id} order by event`);
      return { v, row, audit, jobs, paid: await paidOf(tx, PAY1.enrolmentId) };
    });
    expect(r.v).toMatchObject({ amountVnd: FIRST1, ownSameDay: false, enrolmentId: PAY1.enrolmentId, branchId: B1 });
    expect(r.row).toEqual({ void_reason: "Phụ huynh chuyển khoản nhầm", voided_by: userId("accountant") });
    expect(r.paid).toBe(0);
    expect(r.audit).toHaveLength(1);
    expect(r.audit[0].entity_type).toBe("payment");
    expect(r.audit[0].data).toEqual({ enrolmentId: PAY1.enrolmentId, amountVnd: FIRST1, ownSameDay: false });
    expect(r.audit[0].reason).toBe("Phụ huynh chuyển khoản nhầm"); // the entry leads to the write-once reason
    expect(r.jobs).toEqual([{ event: "payment_recorded" }, { event: "payment_voided" }]);
  });

  it("the reason cannot be changed afterwards, not even by the owner role", async () => {
    const r = await inRollback(
      ctx("owner"),
      async (tx) => {
        const p = await seededPayment(tx, PAY1.enrolmentId);
        await rows(tx, voidSql(p.id));
        return fails(tx, sql`update payment set void_reason = 'khác' where id = ${p.id}`);
      },
      owner.db,
    );
    expect(r).toMatchObject({ code: "23514", constraint: "payment_already_voided" });
  });
});

describe("correcting (AC2, AC3)", () => {
  it("voids the original and records the corrected payment on the same enrolment, linked, with a new receipt", async () => {
    const paidAt = new Date(Date.now() - 2 * DAY);
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const p = await seededPayment(tx, PAY1.enrolmentId);
      const [old] = await rows<{ receipt_number: string }>(tx, sql`select receipt_number from receipt where payment_id = ${p.id}`);
      const c = await correctPayment(tx, {
        paymentId: p.id,
        reason: "Sai số tiền",
        amountVnd: FIRST1 - 1000,
        method: "bank_transfer",
        paidAt,
        idempotencyKey: crypto.randomUUID(),
      });
      const [orig] = await rows<{ voided_at: string | null; void_reason: string; amount_vnd: string }>(
        tx,
        sql`select voided_at, void_reason, amount_vnd from payment where id = ${p.id}`,
      );
      const [neu] = await rows<{ enrolment_id: string; amount_vnd: string; method: string; paid_at: Date; corrects_payment_id: string; recorded_by: string }>(
        tx,
        sql`select enrolment_id, amount_vnd, method, paid_at, corrects_payment_id, recorded_by from payment where id = ${c.paymentId}`,
      );
      const jobs = await rows<{ payment_id: string; event: string }>(
        tx,
        sql`select payment_id, event from commission_accrual_job where payment_id in (${p.id}, ${c.paymentId}) order by created_at, event`,
      );
      const audit = await rows<{ action: string; entity_id: string; data: Record<string, unknown> }>(
        tx,
        sql`select action, entity_id::text as entity_id, data from audit_log
             where entity_id::text in (${p.id}, ${c.paymentId}) and action like 'payment.%' order by action`,
      );
      const lines = (await listEnrolmentPayments(tx, [PAY1.enrolmentId])).get(PAY1.enrolmentId)!;
      return { p, old, c, orig, neu, jobs, audit, lines, paid: await paidOf(tx, PAY1.enrolmentId) };
    });
    expect(r.c).toMatchObject({
      voidedPaymentId: r.p.id,
      voidedAmountVnd: FIRST1,
      enrolmentId: PAY1.enrolmentId,
      branchId: B1,
      replayed: false,
      balanceVnd: PRICE1 - (FIRST1 - 1000),
      ownSameDay: false,
    });
    expect(r.c.receiptNumber).not.toBe(r.old.receipt_number);
    expect(r.orig).toMatchObject({ void_reason: "Sai số tiền", amount_vnd: String(FIRST1) });
    expect(r.orig.voided_at).not.toBeNull();
    expect(r.neu).toMatchObject({
      enrolment_id: PAY1.enrolmentId,
      amount_vnd: String(FIRST1 - 1000),
      method: "bank_transfer",
      corrects_payment_id: r.p.id,
      recorded_by: userId("accountant"),
    });
    expect(new Date(r.neu.paid_at).toISOString()).toBe(paidAt.toISOString());
    expect(r.paid).toBe(FIRST1 - 1000);
    expect(r.jobs.filter((j) => j.payment_id === r.p.id).map((j) => j.event).sort()).toEqual(["payment_recorded", "payment_voided"]);
    expect(r.jobs.filter((j) => j.payment_id === r.c.paymentId).map((j) => j.event)).toEqual(["payment_recorded"]);
    expect(r.audit).toEqual([
      {
        action: "payment.recorded",
        entity_id: r.c.paymentId,
        data: {
          enrolmentId: PAY1.enrolmentId,
          amountVnd: FIRST1 - 1000,
          method: "bank_transfer",
          annotated: false,
          overpaid: false,
          correctsPaymentId: r.p.id,
        },
      },
      {
        action: "payment.voided",
        entity_id: r.p.id,
        data: { enrolmentId: PAY1.enrolmentId, amountVnd: FIRST1, ownSameDay: false, replacementPaymentId: r.c.paymentId },
      },
    ]);
    const byId = new Map(r.lines.map((l) => [l.paymentId, l]));
    expect(byId.get(r.p.id)).toMatchObject({
      voidReason: "Sai số tiền",
      voidedBy: userId("accountant"),
      correctedByPaymentId: r.c.paymentId,
      correctsPaymentId: null,
      amountVnd: FIRST1,
    });
    expect(byId.get(r.p.id)!.voidedByName).toBeTruthy();
    expect(byId.get(r.c.paymentId)).toMatchObject({
      voidedAt: null,
      correctsPaymentId: r.p.id,
      correctedByPaymentId: null,
      receiptId: r.c.receiptId,
      receiptNumber: r.c.receiptNumber,
      method: "bank_transfer",
    });
  });

  it("both receipts stay right: the original's balance as at issue, the new one without the original", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const p = await seededPayment(tx, PAY1.enrolmentId);
      const [c] = await rows<Corrected>(tx, correct(p.id, FIRST1 + 500));
      const receipt = (paymentId: string) =>
        rows<{ amount_vnd: string; balance_vnd: string; voided_at: string | null; void_reason: string | null }>(
          tx,
          sql`select d.amount_vnd, d.balance_vnd, d.voided_at, d.void_reason from receipt r, app_receipt_detail(r.id) d
               where r.payment_id = ${paymentId}`,
        );
      return { old: (await receipt(p.id))[0], neu: (await receipt(c.payment_id))[0] };
    });
    expect(r.old).toMatchObject({ amount_vnd: String(FIRST1), balance_vnd: String(PRICE1 - FIRST1), void_reason: "Nhập sai số tiền" });
    expect(r.old.voided_at).not.toBeNull();
    expect(r.neu).toEqual({ amount_vnd: String(FIRST1 + 500), balance_vnd: String(PRICE1 - FIRST1 - 500), voided_at: null, void_reason: null });
  });

  it("the overpayment check counts the void: up to the whole price passes, more needs the confirmation", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const p = await seededPayment(tx, PAY1.enrolmentId);
      const over = await fails(tx, correct(p.id, PRICE1 + 1));
      const stillPaid = await paidOf(tx, PAY1.enrolmentId); // the failed correction voided nothing
      const [full] = await rows<Corrected>(tx, correct(p.id, PRICE1));
      return { over, stillPaid, full };
    });
    expect(r.over).toMatchObject({ code: "23514", constraint: "payment_overpayment", detail: `balance_vnd=${PRICE1}` });
    expect(paymentErrorFigures({ cause: { detail: r.over.detail } })).toEqual({ balanceVnd: PRICE1 });
    expect(r.stillPaid).toBe(FIRST1);
    expect(r.full).toMatchObject({ replayed: false, balance_vnd: "0" });
  });

  it("confirmed overpayment keeps the surplus as a credit", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const p = await seededPayment(tx, PAY1.enrolmentId);
      return (await rows<Corrected>(tx, correct(p.id, PRICE1 + 7000, { allow: true })))[0];
    });
    expect(r.balance_vnd).toBe("-7000");
  });

  it("a failure after the void rolls the whole correction back (role not in payments.record_roles)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await setSetting(tx, "payments.record_roles", ["owner"]);
      await setRequestContext(tx, ctx("accountant"));
      const p = await seededPayment(tx, PAY1.enrolmentId);
      const err = await fails(tx, correct(p.id, FIRST1 - 1));
      const [row] = await rows<{ voided_at: string | null }>(tx, sql`select voided_at from payment where id = ${p.id}`);
      const jobs = await rows(tx, sql`select 1 from commission_accrual_job where payment_id = ${p.id} and event = 'payment_voided'`);
      return { err, row, jobs: jobs.length, plainVoid: (await rows<{ own_same_day: boolean }>(tx, voidSql(p.id)))[0] };
    });
    expect(r.err).toMatchObject({ code: "42501", constraint: "payment_record_role" });
    expect(r.row.voided_at).toBeNull();
    expect(r.jobs).toBe(0);
    expect(r.plainVoid).toMatchObject({ own_same_day: false }); // a plain void needs no record right
  });

  it("refuses a correction that changes nothing, and the reason rules of a void apply", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const p = await seededPayment(tx, PAY1.enrolmentId);
      const [orig] = await rows<{ amount_vnd: string; method: string; paid_at: Date; note: string | null }>(
        tx,
        sql`select amount_vnd, method, paid_at, note from payment where id = ${p.id}`,
      );
      const same = { method: orig.method, paidAt: new Date(orig.paid_at), note: orig.note };
      return {
        unchanged: await fails(tx, correct(p.id, Number(orig.amount_vnd), same)),
        blankNote: await fails(tx, correct(p.id, Number(orig.amount_vnd), { ...same, note: "   " })),
        noReason: await fails(tx, correct(p.id, 1000, { reason: "  " })),
        longReason: await fails(tx, correct(p.id, 1000, { reason: "x".repeat(501) })),
        amount: await fails(tx, correct(p.id, 0)),
        future: await fails(tx, correct(p.id, 1000, { paidAt: new Date(Date.now() + DAY) })),
        method: await fails(tx, correct(p.id, 1000, { method: "crypto" })),
        nulls: await fails(tx, sql`select * from app_correct_payment(${p.id}::uuid, 'x', null, 'cash', now(), null, false, ${crypto.randomUUID()}::uuid)`),
      };
    });
    expect(r.unchanged).toMatchObject({ code: "23514", constraint: "payment_correction_unchanged" });
    expect(r.blankNote).toMatchObject({ code: "23514", constraint: "payment_correction_unchanged" });
    expect(r.noReason).toMatchObject({ code: "23514", constraint: "payment_void_reason_check" });
    expect(r.longReason).toMatchObject({ code: "23514", constraint: "payment_void_reason_check" });
    expect(r.amount).toMatchObject({ code: "23514", constraint: "payment_amount_vnd_check" });
    expect(r.future).toMatchObject({ code: "23514", constraint: "payment_paid_at_check" });
    expect(r.method).toMatchObject({ code: "23514", constraint: "payment_method_check" });
    expect(r.nulls.code).toBe("22004");
  });

  it("a backdated date needs a note only when the correction changes it", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const old = new Date(Date.now() - 40 * DAY);
      const [p] = await rows<Recorded>(tx, record(PAY1.enrolmentId, 1000, { paidAt: old, note: "Thu hồi sổ cũ" }));
      const keepDate = (await rows<Corrected>(tx, correct(p.payment_id, 2000, { paidAt: old })))[0];
      const [q] = await rows<Recorded>(tx, record(PAY1.enrolmentId, 1000));
      const moved = await fails(tx, correct(q.payment_id, 1000, { paidAt: new Date(Date.now() - 45 * DAY) }));
      return { keepDate, moved };
    });
    expect(r.keepDate.replayed).toBe(false);
    expect(r.moved).toMatchObject({ code: "23514", constraint: "payment_note_required", detail: "backdate_note_days=30" });
  });

  it("a payment is corrected once; the correction itself can be corrected again", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const p = await seededPayment(tx, PAY1.enrolmentId);
      const [c1] = await rows<Corrected>(tx, correct(p.id, FIRST1 - 1));
      const again = await fails(tx, correct(p.id, FIRST1 - 2));
      const voidAgain = await fails(tx, voidSql(p.id));
      const [c2] = await rows<Corrected>(tx, correct(c1.payment_id, FIRST1 - 2));
      const chain = await rows<{ id: string; corrects_payment_id: string | null }>(
        tx,
        sql`select id, corrects_payment_id from payment where enrolment_id = ${PAY1.enrolmentId} order by created_at, (corrects_payment_id is not null)`,
      );
      return { p, c1, c2, again, voidAgain, chain, paid: await paidOf(tx, PAY1.enrolmentId) };
    });
    expect(r.again).toMatchObject({ code: "23514", constraint: "payment_already_voided" });
    expect(r.voidAgain).toMatchObject({ code: "23514", constraint: "payment_already_voided" });
    expect(r.c2.voided_payment_id).toBe(r.c1.payment_id);
    expect(r.paid).toBe(FIRST1 - 2);
    const links = new Map(r.chain.map((x) => [x.id, x.corrects_payment_id]));
    expect(links.get(r.c1.payment_id)).toBe(r.p.id);
    expect(links.get(r.c2.payment_id)).toBe(r.c1.payment_id);
  });

  it("a repeat with the same key replays (no second void, no audit); different input is a mismatch", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const p = await seededPayment(tx, PAY1.enrolmentId);
      const key = crypto.randomUUID();
      const input = { paymentId: p.id, reason: "Sai phương thức", amountVnd: FIRST1, method: "card" as const, paidAt: new Date(Date.now() - DAY), idempotencyKey: key };
      const first = await correctPayment(tx, input);
      const second = await correctPayment(tx, { ...input, reason: "  Sai phương thức " });
      const [audits] = await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from audit_log where entity_id::text in (${p.id}, ${first.paymentId}) and action like 'payment.%'`,
      );
      const mismatch = await fails(tx, correct(p.id, FIRST1 + 1, { method: "card", paidAt: input.paidAt, key, reason: "Sai phương thức" }));
      const otherReason = await fails(tx, correct(p.id, FIRST1, { method: "card", paidAt: input.paidAt, key, reason: "Khác" }));
      return { first, second, audits: audits.n, mismatch, otherReason };
    });
    expect(r.second).toEqual({ ...r.first, replayed: true, ownSameDay: false });
    expect(r.audits).toBe(2);
    expect(r.mismatch).toMatchObject({ code: "23505", constraint: "payment_idempotency_mismatch" });
    expect(r.otherReason).toMatchObject({ code: "23505", constraint: "payment_idempotency_mismatch" });
  });

  it("correctPayment refuses an amount that is not a safe integer before calling the database", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      try {
        await correctPayment(tx, { paymentId: PAY1.enrolmentId, reason: "x", amountVnd: 1.5, method: "cash", paidAt: new Date(), idempotencyKey: crypto.randomUUID() });
        return "called";
      } catch (e) {
        return e instanceof RangeError ? "range" : String(e);
      }
    });
    expect(r).toBe("range");
  });

  it("payment_guard: a link only to a payment of the same enrolment voided in the same transaction, never changed", async () => {
    const r = await inRollback(
      ctx("owner"),
      async (tx) => {
        const p1 = await seededPayment(tx, PAY1.enrolmentId);
        const p2 = await seededPayment(tx, PAY2.enrolmentId);
        const insert = (corrects: string, enrolmentId: string, branchId: string) =>
          sql`insert into payment (tenant_id, branch_id, enrolment_id, amount_vnd, method, paid_at, recorded_by, idempotency_key, corrects_payment_id)
              values (${A.id}, ${branchId}, ${enrolmentId}, 1000, 'cash', now(), ${userId("owner")}, ${crypto.randomUUID()}, ${corrects})`;
        const notVoided = await fails(tx, insert(p1.id, PAY1.enrolmentId, B1));
        await rows(tx, voidSql(p2.id));
        const otherEnrolment = await fails(tx, insert(p2.id, PAY1.enrolmentId, B1));
        const [c] = await rows<Corrected>(tx, correct(p1.id, 5000));
        const relink = await fails(tx, sql`update payment set corrects_payment_id = ${p2.id} where id = ${c.payment_id}`);
        return { notVoided, otherEnrolment, relink };
      },
      owner.db,
    );
    expect(r.notVoided).toMatchObject({ code: "23514", constraint: "payment_correction_link" });
    expect(r.otherEnrolment).toMatchObject({ code: "23514", constraint: "payment_correction_link" });
    expect(r.relink).toMatchObject({ code: "23514", constraint: "payment_immutable" });
  });
});

describe("who may void and correct (AC4, AC5)", () => {
  it("sales corrects their own payment of today, not someone else's", async () => {
    const r = await inRollback(ctx("sales", [B2]), async (tx) => {
      const seeded = await seededPayment(tx, PAY2.enrolmentId);
      const [own] = await rows<Recorded>(tx, record(PAY2.enrolmentId, 100_000));
      const [c] = await rows<Corrected>(tx, correct(own.payment_id, 90_000));
      return { c, others: await fails(tx, correct(seeded.id, 1000)), othersVoid: await fails(tx, voidSql(seeded.id)) };
    });
    expect(r.c).toMatchObject({ own_same_day: true, replayed: false });
    expect(r.others).toMatchObject({ code: "42501", constraint: "payment_void_role" });
    expect(r.othersVoid).toMatchObject({ code: "42501", constraint: "payment_void_role" });
  });

  it("sales cannot correct their own payment of an earlier day", async () => {
    const r = await inRollback(
      ctx("sales", [B2]),
      async (tx) => {
        const [own] = await rows<Recorded>(tx, record(PAY2.enrolmentId, 100_000, { paidAt: new Date(Date.now() - 3 * DAY) }));
        await tx.execute(sql`alter table payment disable trigger payment_guard`);
        await tx.execute(sql`update payment set created_at = now() - interval '2 days' where id = ${own.payment_id}`);
        await tx.execute(sql`alter table payment enable trigger payment_guard`);
        return fails(tx, correct(own.payment_id, 90_000, { paidAt: new Date(Date.now() - 3 * DAY) }));
      },
      owner.db,
    );
    expect(r).toMatchObject({ code: "42501", constraint: "payment_void_role" });
  });

  it.each(["branch_manager", "owner"] as const)("%s corrects any payment of their branches", async (role) => {
    const r = await inRollback(ctx(role), async (tx) => {
      const p = await seededPayment(tx, PAY1.enrolmentId);
      return (await rows<Corrected>(tx, correct(p.id, 1234)))[0];
    });
    expect(r).toMatchObject({ replayed: false, own_same_day: false });
  });

  it.each(["teacher", "hr"] as const)("%s gets 42501 for a void and a correction (403)", async (role) => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const p = await seededPayment(tx, PAY1.enrolmentId);
      await setRequestContext(tx, ctx(role));
      return { v: await fails(tx, voidSql(p.id)), c: await fails(tx, correct(p.id, 1000)) };
    });
    expect(r.v).toMatchObject({ code: "42501", constraint: "payment_void_role" });
    expect(r.c).toMatchObject({ code: "42501", constraint: "payment_void_role" });
  });

  it("another branch gets P0002 for a void and a correction (404)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const p = await seededPayment(tx, PAY2.enrolmentId);
      await setRequestContext(tx, ctx("accountant", [B1]));
      return { v: await fails(tx, voidSql(p.id)), c: await fails(tx, correct(p.id, 1000)) };
    });
    expect(r.v).toMatchObject({ code: "P0002", constraint: "payment_not_found" });
    expect(r.c).toMatchObject({ code: "P0002", constraint: "payment_not_found" });
  });

  it("an anonymous context is refused", async () => {
    const r = await inRollback(anonymousContext(A.id), async (tx) => fails(tx, correct(crypto.randomUUID(), 1000)));
    expect(r).toMatchObject({ code: "42501", constraint: "payment_void_role" });
  });
});

describe("app_enrolment_payments (AC6)", () => {
  const list = (ids: string[]) => sql`select payment_id from app_enrolment_payments(${`{${ids.join(",")}}`}::uuid[])`;

  it.each(["teacher", "hr"] as const)("%s gets zero rows", async (role) => {
    expect(await inRollback(ctx(role), (tx) => rows(tx, list([PAY1.enrolmentId])))).toEqual([]);
  });

  it("another branch gets zero rows; more than 1000 ids is 54000; non-UUIDs are dropped by the wrapper", async () => {
    const other = await inRollback(ctx("accountant", [B2]), (tx) => rows(tx, list([PAY1.enrolmentId])));
    const tooMany = await inRollback(ctx("owner"), (tx) => fails(tx, list(Array.from({ length: 1001 }, () => crypto.randomUUID()))));
    const mapped = await inRollback(ctx("sales", [B1]), (tx) => listEnrolmentPayments(tx, ["x", PAY1.enrolmentId]));
    expect(other).toEqual([]);
    expect(tooMany.code).toBe("54000");
    expect([...mapped.keys()]).toEqual([PAY1.enrolmentId]);
    expect(mapped.get(PAY1.enrolmentId)).toHaveLength(1);
    expect(mapped.get(PAY1.enrolmentId)![0]).toMatchObject({ amountVnd: FIRST1, voidedAt: null, receiptNumber: expect.any(String) });
  });
});

describe("concurrency (committed on an enrolment without payments, then removed)", () => {
  async function cleanup(): Promise<void> {
    const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    try {
      await s.begin(async (tx) => {
        await tx.unsafe(`ALTER TABLE commission_accrual_job NO FORCE ROW LEVEL SECURITY;
                         ALTER TABLE receipt NO FORCE ROW LEVEL SECURITY;
                         ALTER TABLE payment NO FORCE ROW LEVEL SECURITY;
                         ALTER TABLE receipt_counter NO FORCE ROW LEVEL SECURITY;`);
        const ids = (await tx`select id from payment where enrolment_id = ${FREE.id}`).map((x) => x.id as string);
        if (ids.length > 0) {
          await tx`delete from commission_accrual_job where payment_id in ${tx(ids)}`;
          await tx`delete from receipt where payment_id in ${tx(ids)}`;
          await tx`delete from payment where id in ${tx(ids)}`;
          await tx`update receipt_counter set next_number = next_number - ${ids.length}
                   where tenant_id = ${A.id} and branch_id = ${B1} and year = ${centerYear()}`;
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

  /** Runs `first` in c1 and holds its transaction open until `second` (c2) has started waiting. */
  async function race<T1, T2>(first: (tx: Tx) => Promise<T1>, second: (tx: Tx) => Promise<T2>) {
    const c1 = createDb(process.env.DATABASE_URL!, { max: 1 });
    const c2 = createDb(process.env.DATABASE_URL!, { max: 1 });
    try {
      let release!: () => void;
      const gate = new Promise<void>((res) => (release = res));
      let started!: () => void;
      const ready = new Promise<void>((res) => (started = res));
      const t1 = withTenant(
        ctx("owner"),
        async (tx) => {
          const out = await first(tx);
          started();
          await gate;
          return out;
        },
        c1.db,
      );
      await ready;
      let done2 = false;
      const t2 = withTenant(ctx("accountant"), (tx) => second(tx), c2.db).then(
        (ok) => ({ ok }),
        (e) => {
          const c = (e as { cause?: { code?: string; constraint_name?: string } }).cause ?? (e as { code?: string; constraint_name?: string });
          return { failed: { code: c.code, constraint: c.constraint_name } };
        },
      );
      void t2.finally(() => (done2 = true));
      await new Promise((r) => setTimeout(r, 300));
      const waited = !done2;
      release();
      const [r1, r2] = await Promise.all([t1, t2]);
      return { r1, r2, waited };
    } finally {
      await c1.close();
      await c2.close();
    }
  }
  const setup = () => withTenant(ctx("owner"), (tx) => rows<Recorded>(tx, record(FREE.id, 1000)), app.db);

  it("a correction waits for a payment of the same enrolment, then sees it in the overpayment check", async () => {
    try {
      const [p] = await setup();
      const r = await race(
        (tx) => rows(tx, record(FREE.id, FREE.agreedPriceVnd - 1000)),
        (tx) => rows(tx, correct(p.payment_id, 2000)),
      );
      expect(r.waited).toBe(true);
      expect(r.r2).toEqual({ failed: { code: "23514", constraint: "payment_overpayment" } });
      const [row] = await withTenant(ctx("owner"), (tx) => rows<{ voided_at: string | null }>(tx, sql`select voided_at from payment where id = ${p.payment_id}`), app.db);
      expect(row.voided_at).toBeNull();
    } finally {
      await cleanup();
    }
  });

  it("a payment waits for a correction, then sees the corrected amount", async () => {
    try {
      const [p] = await setup();
      const r = await race(
        (tx) => rows(tx, correct(p.payment_id, FREE.agreedPriceVnd)),
        (tx) => rows(tx, record(FREE.id, 1)),
      );
      expect(r.waited).toBe(true);
      expect(r.r2).toEqual({ failed: { code: "23514", constraint: "payment_overpayment" } });
    } finally {
      await cleanup();
    }
  });

  it("two corrections of one payment: the second waits, then is refused (already voided)", async () => {
    try {
      const [p] = await setup();
      const r = await race(
        (tx) => rows(tx, correct(p.payment_id, 1500)),
        (tx) => rows(tx, correct(p.payment_id, 1600)),
      );
      expect(r.waited).toBe(true);
      expect(r.r2).toEqual({ failed: { code: "23514", constraint: "payment_already_voided" } });
    } finally {
      await cleanup();
    }
  });
});

describe("rollback of 0041 (drizzle/down/0041_payment_correct.sql)", () => {
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  const upSql = readFileSync(path.join(DIR, "0041_payment_correct.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
  const downSql = readFileSync(path.join(DIR, "down", "0041_payment_correct.sql"), "utf8");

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
    column: (await tx`select count(*)::int as n from information_schema.columns where table_name = 'payment' and column_name = 'corrects_payment_id'`)[0].n as number,
    fns: (await tx`select count(*)::int as n from pg_proc where proname in ('app_correct_payment', 'app_enrolment_payments')`)[0].n as number,
    earlyRole: ((await tx`select prosrc from pg_proc where proname = 'app_void_payment'`)[0].prosrc as string).includes("this role may not void payments"),
    guardLink: ((await tx`select prosrc from pg_proc where proname = 'payment_guard'`)[0].prosrc as string).includes("payment_correction_link"),
    voidGrant: (await tx`select has_function_privilege('iem_app', 'app_void_payment(uuid, text)', 'EXECUTE') as b`)[0].b as boolean,
  });

  it("runs down (0038 behaviour back) and up again", async () => {
    const r = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      await tx.unsafe(downSql);
      const down = await state(tx);
      await tx.unsafe(upSql);
      return { before, down, up: await state(tx) };
    });
    if (r instanceof Error) throw r;
    const on = { column: 1, fns: 2, earlyRole: true, guardLink: true, voidGrant: true };
    expect(r).toEqual({ before: on, down: { column: 0, fns: 0, earlyRole: false, guardLink: false, voidGrant: true }, up: on });
  });

  it("refuses while a payment corrects another", async () => {
    const r = await ownerRolledBack(async (tx) => {
      await tx.unsafe(`ALTER TABLE payment NO FORCE ROW LEVEL SECURITY; ALTER TABLE payment DISABLE TRIGGER payment_guard;
                       ALTER TABLE payment DROP CONSTRAINT payment_corrects_payment_fk;
                       UPDATE payment SET corrects_payment_id = gen_random_uuid() WHERE id = (SELECT id FROM payment LIMIT 1);
                       ALTER TABLE payment ENABLE TRIGGER payment_guard;`);
      await tx.unsafe(downSql);
      return "ran";
    });
    expect(r).toBeInstanceOf(Error);
    expect((r as Error).message).toMatch(/payments correcting other payments exist/);
  });
});
