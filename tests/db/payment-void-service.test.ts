// Void and correct payment services (issue #86): voidEnrolmentPayment and correctEnrolmentPayment
// against the seeded database as the APP role. Every test runs in a transaction that is rolled
// back. The database rules themselves are tested in payment-correct.test.ts; here: the order of
// checks (403 before the lookup, 404 for other branches), the error codes and figures the dialogs
// show, sales' own-payment rule, the overpayment confirmation with the same key, replays, and what
// the payment list shows.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { toPaymentItems } from "@/features/payments/list";
import { canVoidPayment, correctEnrolmentPayment, readPaymentSettings, recordEnrolmentPayment, voidEnrolmentPayment } from "@/features/payments/service";
import { todayIn } from "@/lib/format/date";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { listEnrolmentPayments } from "@/modules/records";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, branchIds?: string[]): PermissionContext & { branchIds: string[] } => ({
  tenantId: A.id,
  userId: user(role).id,
  role,
  branchIds: branchIds ?? (role === "owner" ? A.branches.map((b) => b.id) : user(role).branchIds),
});
const PAY1 = A.records.payments.find((p) => p.branchId === B1)!;
const PAY2 = A.records.payments.find((p) => p.branchId === B2)!;
const PRICE1 = A.records.enrolments.find((e) => e.id === PAY1.enrolmentId)!.agreedPriceVnd;
const FIRST1 = PAY1.instalments[0].amountVnd;
const TODAY = todayIn("Asia/Ho_Chi_Minh");
const MISSING = "00000000-0000-4000-8000-0000000000ff";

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
async function inRollback<T>(c: PermissionContext & { branchIds: string[] }, fn: (tx: Tx) => Promise<T>, db?: Db): Promise<T> {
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
/** Runs a service call as a savepoint and returns the thrown error instead of aborting the transaction. */
async function refused(tx: Tx, fn: (sp: Tx) => Promise<unknown>): Promise<unknown> {
  try {
    await tx.transaction((sp) => fn(sp));
  } catch (e) {
    return e;
  }
  return null;
}
const seededPaymentId = async (tx: Tx, enrolmentId: string) =>
  (await rows<{ id: string }>(tx, sql`select id from payment where enrolment_id = ${enrolmentId} and voided_at is null order by created_at limit 1`))[0].id;

const record = (tx: Tx, c: PermissionContext, raw: unknown) => recordEnrolmentPayment({ tx }, c, raw);
const doVoid = (tx: Tx, c: PermissionContext, paymentId: string, reason: unknown = "Nhập nhầm số tiền") => voidEnrolmentPayment({ tx }, c, { paymentId, reason });
const correctBody = (paymentId: string, over: Record<string, unknown> = {}) => ({
  paymentId,
  reason: "Nhập sai số tiền",
  amountVnd: 100_000,
  method: "cash",
  paidOn: TODAY,
  note: null,
  idempotencyKey: crypto.randomUUID(),
  ...over,
});
const doCorrect = (tx: Tx, c: PermissionContext, raw: unknown) => correctEnrolmentPayment({ tx }, c, raw);
const recordBody = (enrolmentId: string, over: Record<string, unknown> = {}) => ({ enrolmentId, amountVnd: 100_000, method: "cash", paidOn: TODAY, note: null, idempotencyKey: crypto.randomUUID(), ...over });
const DAYS3 = new Date(Date.parse(`${TODAY}T00:00:00Z`) - 3 * 86_400_000).toISOString().slice(0, 10);

describe("voidEnrolmentPayment (AC1, AC3, AC6)", () => {
  it("voids with a reason: the row stays, the amount leaves the balance, audit and accrual request are written, the list shows it struck", async () => {
    const r = await inRollback(ctx("accountant", [B1, B2]), async (tx) => {
      const c = ctx("accountant", [B1, B2]);
      const id = await seededPaymentId(tx, PAY1.enrolmentId);
      const out = await doVoid(tx, c, id, "  Chuyển nhầm cho học viên khác  ");
      const settings = await readPaymentSettings(tx, A.id);
      const lines = (await listEnrolmentPayments(tx, [PAY1.enrolmentId])).get(PAY1.enrolmentId)!;
      const [audit] = await rows<{ data: Record<string, unknown>; branch_id: string }>(tx, sql`select data, branch_id from audit_log where action = 'payment.voided' and entity_id = ${id}`);
      const [{ jobs }] = await rows<{ jobs: number }>(tx, sql`select count(*)::int as jobs from commission_accrual_job where payment_id = ${id} and event = 'payment_voided'`);
      return { id, out, items: toPaymentItems(lines, c, settings), audit, jobs };
    });
    expect(r.out).toEqual({ ok: true, data: { paymentId: r.id, enrolmentId: PAY1.enrolmentId } });
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ voided: true, voidReason: "Chuyển nhầm cho học viên khác", amountVnd: FIRST1, canVoid: false, corrects: null, correctedBy: null });
    expect(r.audit).toMatchObject({ branch_id: B1, data: { enrolmentId: PAY1.enrolmentId, amountVnd: FIRST1 } });
    // The reason is not copied into the audit entry (free text).
    expect(JSON.stringify(r.audit.data)).not.toContain("Chuyển nhầm");
    expect(r.jobs).toBe(1);
  });

  it("accepts 500 characters counted as code points and refuses an empty or longer reason (field error)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const id = await seededPaymentId(tx, PAY1.enrolmentId);
      const empty = await doVoid(tx, ctx("owner"), id, "   ");
      const long = await doVoid(tx, ctx("owner"), id, "x".repeat(501));
      const missing = await voidEnrolmentPayment({ tx }, ctx("owner"), { paymentId: id });
      const ok500 = await doVoid(tx, ctx("owner"), id, "😀".repeat(500));
      return { empty, long, missing, ok500 };
    });
    expect(r.empty).toEqual({ ok: false, error: { code: "validation.invalid", fields: { reason: "validation.required" } } });
    expect(r.long).toEqual({ ok: false, error: { code: "validation.invalid", fields: { reason: "validation.too_long" } } });
    expect(r.missing).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    expect(r.ok500.ok).toBe(true);
  });

  it("a payment already voided answers payments.already_voided", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const id = await seededPaymentId(tx, PAY1.enrolmentId);
      await doVoid(tx, ctx("owner"), id);
      return refusedOrResult(tx, () => doVoid(tx, ctx("owner"), id));
    });
    expect(r).toEqual({ ok: false, error: { code: "payments.already_voided" } });
  });

  it.each(["hr", "teacher"] as const)("AC5: %s gets 403 before anything is looked up", async (role) => {
    const realId = await inRollback(ctx("owner"), (tx) => seededPaymentId(tx, PAY1.enrolmentId));
    const r = await inRollback(ctx(role), async (tx) => ({
      real: await refused(tx, (sp) => doVoid(sp, ctx(role), realId)),
      missing: await refused(tx, (sp) => doVoid(sp, ctx(role), MISSING)),
    }));
    expect(r.real).toBeInstanceOf(ForbiddenError);
    expect(r.missing).toBeInstanceOf(ForbiddenError);
  });

  it("AC5: another branch or an unknown payment is a 404", async () => {
    const realB1Id = await inRollback(ctx("owner"), (tx) => seededPaymentId(tx, PAY1.enrolmentId));
    const r = await inRollback(ctx("branch_manager", [B2]), async (tx) => {
      const other = realB1Id;
      return { other: await doVoid(tx, ctx("branch_manager", [B2]), other), missing: await doVoid(tx, ctx("branch_manager", [B2]), MISSING) };
    });
    expect(r.other).toEqual({ ok: false, error: { code: "not_found" } });
    expect(r.missing).toEqual({ ok: false, error: { code: "not_found" } });
  });

  it("AC4: sales voids their own payment of today, and is refused (403) for someone else's", async () => {
    const r = await inRollback(ctx("sales", [B2]), async (tx) => {
      const c = ctx("sales", [B2]);
      const saved = await recordEnrolmentPayment({ tx }, c, recordBody(PAY2.enrolmentId));
      if (!saved.ok) throw new Error("setup failed");
      const settings = await readPaymentSettings(tx, A.id);
      const lines = (await listEnrolmentPayments(tx, [PAY2.enrolmentId])).get(PAY2.enrolmentId)!;
      const buttons = toPaymentItems(lines, c, settings).map((i) => [i.id === saved.data.paymentId, i.canVoid]);
      const others = await refused(tx, async (sp) => doVoid(sp, c, await seededPaymentId(sp, PAY2.enrolmentId)));
      const own = await doVoid(tx, c, saved.data.paymentId);
      return { buttons, others, own };
    });
    expect(r.buttons).toEqual(expect.arrayContaining([[true, true], [false, false]]));
    expect(r.others).toBeInstanceOf(ForbiddenError);
    expect(r.own).toMatchObject({ ok: true });
  });

  it("AC4: sales is refused (403) for their own payment of an earlier day, and the button is not offered", async () => {
    const r = await inRollback(
      ctx("sales", [B2]),
      async (tx) => {
        const c = ctx("sales", [B2]);
        const saved = await recordEnrolmentPayment({ tx }, c, recordBody(PAY2.enrolmentId, { paidOn: DAYS3 }));
        if (!saved.ok) throw new Error("setup failed");
        await tx.execute(sql`alter table payment disable trigger payment_guard`);
        await tx.execute(sql`update payment set created_at = now() - interval '2 days' where id = ${saved.data.paymentId}`);
        await tx.execute(sql`alter table payment enable trigger payment_guard`);
        const settings = await readPaymentSettings(tx, A.id);
        const lines = (await listEnrolmentPayments(tx, [PAY2.enrolmentId])).get(PAY2.enrolmentId)!;
        const line = lines.find((l) => l.paymentId === saved.data.paymentId)!;
        return { offered: canVoidPayment(c, line, settings), voided: await refused(tx, (sp) => doVoid(sp, c, saved.data.paymentId)), corrected: await refused(tx, (sp) => doCorrect(sp, c, correctBody(saved.data.paymentId, { paidOn: DAYS3 }))) };
      },
      owner.db,
    );
    expect(r.offered).toBe(false);
    expect(r.voided).toBeInstanceOf(ForbiddenError);
    expect(r.corrected).toBeInstanceOf(ForbiddenError);
  });

  it("a role taken out of both void settings is refused", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'payments.void_roles', '["owner"]'::jsonb)
                           on conflict (tenant_id, key) do update set value = excluded.value`);
      const settings = await readPaymentSettings(tx, A.id);
      const lines = (await listEnrolmentPayments(tx, [PAY1.enrolmentId])).get(PAY1.enrolmentId)!;
      return { settings, lines };
    });
    expect(r.settings.voidRoles).toEqual(["owner"]);
    expect(canVoidPayment(ctx("owner"), r.lines[0], r.settings)).toBe(true);
    expect(canVoidPayment(ctx("accountant"), r.lines[0], r.settings)).toBe(false);
  });
});

describe("canCorrect (issue #86 follow-up)", () => {
  it("is not offered to a role that may void but is not in payments.record_roles", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'payments.record_roles', '["owner"]'::jsonb)
                           on conflict (tenant_id, key) do update set value = excluded.value`);
      const settings = await readPaymentSettings(tx, A.id);
      const lines = (await listEnrolmentPayments(tx, [PAY1.enrolmentId])).get(PAY1.enrolmentId)!;
      return { accountant: toPaymentItems(lines, ctx("accountant"), settings)[0], owner: toPaymentItems(lines, ctx("owner"), settings)[0] };
    });
    expect(r.accountant).toMatchObject({ canVoid: true, canCorrect: false });
    expect(r.owner).toMatchObject({ canVoid: true, canCorrect: true });
  });
});

/** Like `refused`, but returns the service result when it does not throw. */
async function refusedOrResult<T>(tx: Tx, fn: () => Promise<T>): Promise<T | unknown> {
  try {
    return await fn();
  } catch (e) {
    return e;
  }
}

describe("correctEnrolmentPayment (AC2, AC3)", () => {
  it("voids the original and records the corrected payment with a new receipt, linked both ways", async () => {
    const r = await inRollback(ctx("accountant", [B1, B2]), async (tx) => {
      const c = ctx("accountant", [B1, B2]);
      const id = await seededPaymentId(tx, PAY1.enrolmentId);
      const out = await doCorrect(tx, c, correctBody(id, { amountVnd: FIRST1 - 1000, method: "bank_transfer", note: "Sửa số tiền" }));
      const settings = await readPaymentSettings(tx, A.id);
      const lines = (await listEnrolmentPayments(tx, [PAY1.enrolmentId])).get(PAY1.enrolmentId)!;
      const [audit] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from audit_log where action in ('payment.voided','payment.recorded') and entity_id in (${id}, ${out.ok ? out.data.paymentId : MISSING})`);
      return { id, out, items: toPaymentItems(lines, c, settings), audit };
    });
    if (!r.out.ok) throw new Error(JSON.stringify(r.out));
    expect(r.out.data).toMatchObject({ voidedPaymentId: r.id, enrolmentId: PAY1.enrolmentId, replayed: false, balanceVnd: PRICE1 - (FIRST1 - 1000), receiptNumber: expect.stringMatching(/^CS1-\d{4}-\d{5}$/) });
    const original = r.items.find((i) => i.id === r.id)!;
    const replacementId = r.out.data.paymentId;
    const replacement = r.items.find((i) => i.id === replacementId)!;
    expect(original).toMatchObject({ voided: true, voidReason: "Nhập sai số tiền", correctedBy: { id: replacement.id } });
    expect(replacement).toMatchObject({ voided: false, amountVnd: FIRST1 - 1000, method: "bank_transfer", note: "Sửa số tiền", corrects: { id: r.id }, canVoid: true });
    expect(replacement.receiptNumber).not.toBe(original.receiptNumber);
    expect(r.audit.n).toBe(2);
  });

  it("answers payments.correction_unchanged when nothing changes, and a second correction as already voided", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const c = ctx("owner");
      const id = await seededPaymentId(tx, PAY1.enrolmentId);
      // A payment recorded through the app is dated at the start of its day, as the dialog sends it back.
      const saved = await record(tx, c, recordBody(PAY1.enrolmentId));
      if (!saved.ok) throw new Error("setup failed");
      const same = { amountVnd: 100_000, method: "cash", paidOn: TODAY, note: null };
      const unchanged = await doCorrect(tx, c, correctBody(saved.data.paymentId, same));
      const first = await doCorrect(tx, c, correctBody(saved.data.paymentId, { ...same, amountVnd: 90_000 }));
      const second = await doCorrect(tx, c, correctBody(saved.data.paymentId, { ...same, amountVnd: 80_000 }));
      void id;
      return { unchanged, first, second };
    });
    expect(r.unchanged).toEqual({ ok: false, error: { code: "payments.correction_unchanged" } });
    expect(r.first.ok).toBe(true);
    expect(r.second).toEqual({ ok: false, error: { code: "payments.already_voided" } });
  });

  it("an amount above the balance (without the original) asks for confirmation; the same key with the confirmation corrects it", async () => {
    const r = await inRollback(ctx("accountant", [B1, B2]), async (tx) => {
      const c = ctx("accountant", [B1, B2]);
      const id = await seededPaymentId(tx, PAY1.enrolmentId);
      const key = crypto.randomUUID();
      const first = await doCorrect(tx, c, correctBody(id, { amountVnd: PRICE1 + 50_000, idempotencyKey: key }));
      const [{ n }] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from payment where voided_at is not null and id = ${id}`);
      const confirmed = await doCorrect(tx, c, correctBody(id, { amountVnd: PRICE1 + 50_000, idempotencyKey: key, allowOverpayment: true }));
      return { first, n, confirmed };
    });
    expect(r.first).toEqual({ ok: false, error: { code: "payments.overpayment", meta: { balanceVnd: PRICE1, creditVnd: 50_000 } } });
    expect(r.n).toBe(0);
    expect(r.confirmed).toMatchObject({ ok: true, data: { balanceVnd: -50_000, replayed: false } });
  });

  it("a resend with the same key replays: one correction, the same receipt", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const c = ctx("owner");
      const id = await seededPaymentId(tx, PAY1.enrolmentId);
      const body = correctBody(id, { amountVnd: FIRST1 - 1000 });
      const a = await doCorrect(tx, c, body);
      const b = await doCorrect(tx, c, body);
      const [{ n }] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from payment where corrects_payment_id = ${id}`);
      return { a, b, n };
    });
    if (!r.a.ok || !r.b.ok) throw new Error("expected both to succeed");
    expect(r.b.data).toMatchObject({ replayed: true, receiptNumber: r.a.data.receiptNumber, paymentId: r.a.data.paymentId });
    expect(r.n).toBe(1);
  });

  it("a backdated date needs a note; an unchanged old date does not", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const c = ctx("owner");
      const id = await seededPaymentId(tx, PAY1.enrolmentId);
      const old = new Date(Date.parse(`${TODAY}T00:00:00Z`) - 60 * 86_400_000).toISOString().slice(0, 10);
      const noNote = await doCorrect(tx, c, correctBody(id, { paidOn: old }));
      const withNote = await doCorrect(tx, c, correctBody(id, { paidOn: old, note: "Nhập thiếu ngày" }));
      return { noNote, withNote };
    });
    expect(r.noNote).toMatchObject({ ok: false, error: { code: "payments.note_required", fields: { note: "payments.note_required" } } });
    expect(r.withNote.ok).toBe(true);
  });

  it("field errors: reason required, future date, amount", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const c = ctx("owner");
      const id = await seededPaymentId(tx, PAY1.enrolmentId);
      return {
        reason: await doCorrect(tx, c, correctBody(id, { reason: " " })),
        future: await doCorrect(tx, c, correctBody(id, { paidOn: "2999-01-01" })),
        amount: await doCorrect(tx, c, correctBody(id, { amountVnd: 0 })),
      };
    });
    expect(r.reason).toEqual({ ok: false, error: { code: "validation.invalid", fields: { reason: "validation.required" } } });
    expect(r.future).toMatchObject({ ok: false, error: { fields: { paidOn: "payments.date_in_future" } } });
    expect(r.amount).toMatchObject({ ok: false, error: { fields: { amount: "payments.invalid_amount" } } });
  });

  it.each(["hr", "teacher"] as const)("AC5: %s gets 403 before the lookup; another branch is a 404", async (role) => {
    const realB1Id = await inRollback(ctx("owner"), (tx) => seededPaymentId(tx, PAY1.enrolmentId));
    const r = await inRollback(ctx(role), async (tx) => refused(tx, (sp) => doCorrect(sp, ctx(role), correctBody(realB1Id))));
    expect(r).toBeInstanceOf(ForbiddenError);
    const other = await inRollback(ctx("accountant", [B2]), async (tx) => {
      return doCorrect(tx, ctx("accountant", [B2]), correctBody(realB1Id));
    });
    expect(other).toEqual({ ok: false, error: { code: "not_found" } });
  });
});

describe("QA additions (AC3, AC2)", () => {
  it("AC3: a correction enqueues payment_voided for the original and payment_recorded for the replacement", async () => {
    const r = await inRollback(ctx("accountant", [B1, B2]), async (tx) => {
      const id = await seededPaymentId(tx, PAY1.enrolmentId);
      const out = await doCorrect(tx, ctx("accountant", [B1, B2]), correctBody(id, { amountVnd: FIRST1 - 1000 }));
      if (!out.ok) throw new Error(JSON.stringify(out));
      const jobs = await rows<{ payment_id: string; event: string }>(tx, sql`select payment_id, event from commission_accrual_job where payment_id in (${id}, ${out.data.paymentId})`);
      return { id, newId: out.data.paymentId, jobs };
    });
    expect(r.jobs.filter((j) => j.payment_id === r.id && j.event === "payment_voided")).toHaveLength(1);
    expect(r.jobs.filter((j) => j.payment_id === r.newId && j.event === "payment_recorded")).toHaveLength(1);
  });

  it("AC2: the corrected payment cannot be corrected again, but its replacement can, with the right balance", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const c = ctx("owner");
      const id = await seededPaymentId(tx, PAY1.enrolmentId);
      const first = await doCorrect(tx, c, correctBody(id, { amountVnd: FIRST1 - 1000 }));
      if (!first.ok) throw new Error("setup failed");
      const again = await doCorrect(tx, c, correctBody(id, { amountVnd: FIRST1 - 2000 }));
      const second = await doCorrect(tx, c, correctBody(first.data.paymentId, { amountVnd: FIRST1 - 3000 }));
      return { again, second };
    });
    expect(r.again).toEqual({ ok: false, error: { code: "payments.already_voided" } });
    expect(r.second).toMatchObject({ ok: true, data: { balanceVnd: PRICE1 - (FIRST1 - 3000) } });
  });
});
