// Refund flow services (issue #121): requestEnrolmentRefund, decideEnrolmentRefund,
// proposeEnrolmentRefund, getRefundScreen and markStudentLeft against the seeded database as the
// APP role. Every test runs in a transaction that is rolled back; nothing is committed. The
// database rules themselves (money rule, caps, approval, self-approval) are in
// refunds-transfers.test.ts; here: the order of checks (403 before the lookup, 404 for other
// branches and centers), roles (sales may only request), the answers and figures the dialogs
// show, the proposal against an independent oracle, the effects of an approval (balance, the
// enrolment ends, roster places close, the commission request, audit), the leaving question, and
// the void warning.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { ENROLMENT_START } from "./relative-dates";
import { createEnrolment } from "@/features/enrolments/service";
import { proposeDiscount } from "@/features/manual-discounts/service";
import { toPaymentItems } from "@/features/payments/list";
import { readPaymentSettings } from "@/features/payments/service";
import { decideEnrolmentRefund, getRefundScreen, markStudentLeft, proposeEnrolmentRefund, requestEnrolmentRefund } from "@/features/refunds/service";
import { todayIn } from "@/lib/format/date";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { listEnrolmentPayments } from "@/modules/records";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
type Ctx = PermissionContext & { branchIds: string[] };
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, t = A): Ctx => ({
  tenantId: t.id,
  userId: user(role, t).id,
  role,
  branchIds: role === "owner" ? t.branches.map((b) => b.id) : user(role, t).branchIds,
});
const PAY1 = A.records.payments.find((p) => p.branchId === B1)!;
const PAY2 = A.records.payments.find((p) => p.branchId === B2)!;
const E1 = A.records.enrolments.find((e) => e.id === PAY1.enrolmentId)!; // by sessions, 36 sessions, 2 700 000, paid 1 350 000
const E2 = A.records.enrolments.find((e) => e.id === PAY2.enrolmentId)!; // by months, 3 months, 3 800 000, paid 1 900 000
const PAID1 = PAY1.instalments[0].amountVnd;
const TODAY = todayIn("Asia/Ho_Chi_Minh");
const MISSING = "00000000-0000-4000-8000-0000000000ff";
const SHARED = A.records.courses.find((c) => c.branchIds.length === 2)!;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: Ctx, fn: (tx: Tx) => Promise<T>): Promise<T> {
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
const as = (tx: Tx, c: Ctx) => setRequestContext(tx, c);
/** Turns payments.overdue_blocks_enrolment off (as the owner) and goes back to the branch manager. */
async function offOverdueBlock(tx: Tx) {
  await as(tx, ctx("owner"));
  await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'payments.overdue_blocks_enrolment', 'false'::jsonb)`);
  await as(tx, ctx("branch_manager"));
}
async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
async function setSetting(tx: Tx, key: string, value: unknown): Promise<void> {
  await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                       on conflict (tenant_id, key) do update set value = excluded.value`);
}

const body = (enrolmentId: string, over: Record<string, unknown> = {}) => ({
  enrolmentId,
  amountVnd: 300_000,
  priceReleasedVnd: 300_000,
  sessionsReturned: 4,
  endsEnrolment: false,
  effectiveOn: TODAY,
  reason: "Gia đình chuyển nhà",
  method: null,
  paidOn: null,
  idempotencyKey: randomUUID(),
  ...over,
});
const request = (tx: Tx, c: Ctx, raw: unknown) => requestEnrolmentRefund({ tx }, c, raw);
const decide = (tx: Tx, c: Ctx, refundId: string, approve: boolean, over: Record<string, unknown> = {}) =>
  decideEnrolmentRefund({ tx }, c, { refundId, approve, method: approve ? "cash" : null, paidOn: approve ? TODAY : null, note: approve ? null : "Không đủ điều kiện", ...over });
/** The accountant asks (any role may), a second person decides (defaults row 122). */
async function requested(tx: Tx, over: Record<string, unknown> = {}, enrolmentId = E1.id): Promise<string> {
  const r = await request(tx, ctx("accountant"), body(enrolmentId, over));
  if (!r.ok) throw new Error(`request failed: ${JSON.stringify(r.error)}`);
  return r.data.refundId;
}
async function refused(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (e) {
    return e;
  }
  return null;
}
const money = async (tx: Tx, enrolmentId: string) =>
  (await rows<{ paid_vnd: string; due_vnd: string | null; balance_vnd: string | null; released_vnd: string }>(tx, sql`select * from app_tuition_breakdown(array[${enrolmentId}]::uuid[])`))[0];

describe("who may request (AC5)", () => {
  it("accountant, branch manager, owner and sales request; the request counts nowhere until approved", async () => {
    for (const role of ["accountant", "branch_manager", "owner", "sales"] as const) {
      // The seed's sales user works at branch 2.
      const e = role === "sales" ? E2 : E1;
      await inRollback(ctx(role), async (tx) => {
        const before = await money(tx, e.id);
        const r = await request(tx, ctx(role), body(e.id));
        expect(r, role).toMatchObject({ ok: true, data: { status: "requested", replayed: false } });
        const after = await money(tx, e.id);
        expect(after.paid_vnd).toBe(before.paid_vnd);
        expect(after.due_vnd).toBe(before.due_vnd);
      });
    }
  });

  it("HR and teachers get 403 before anything is looked up, even for an enrolment that does not exist", async () => {
    for (const role of ["hr", "teacher"] as const) {
      await inRollback(ctx(role), async (tx) => {
        expect(await refused(() => request(tx, ctx(role), body(E1.id))), role).toBeInstanceOf(ForbiddenError);
        expect(await refused(() => request(tx, ctx(role), body(MISSING))), role).toBeInstanceOf(ForbiddenError);
        expect(await refused(() => decide(tx, ctx(role), MISSING, true)), role).toBeInstanceOf(ForbiddenError);
        expect(await refused(() => proposeEnrolmentRefund({ tx }, ctx(role), { enrolmentId: E1.id, effectiveOn: TODAY })), role).toBeInstanceOf(ForbiddenError);
      });
    }
  });

  it("another branch or another center is not found", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      expect(await request(tx, ctx("sales"), body(E1.id))).toMatchObject({ ok: false, error: { code: "not_found" } });
    });
    await inRollback(ctx("branch_manager"), async (tx) => {
      expect(await request(tx, ctx("branch_manager"), body(E2.id))).toMatchObject({ ok: false, error: { code: "not_found" } });
    });
    await inRollback(ctx("owner", B), async (tx) => {
      expect(await request(tx, ctx("owner", B), body(E1.id))).toMatchObject({ ok: false, error: { code: "not_found" } });
    });
    await inRollback(ctx("branch_manager"), async (tx) => {
      expect(await request(tx, ctx("branch_manager"), body(MISSING))).toMatchObject({ ok: false, error: { code: "not_found" } });
    });
  });

  it("sales cannot approve or reject: 403", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const id = await requested(tx, {}, E2.id);
      await as(tx, ctx("sales"));
      expect(await refused(() => decide(tx, ctx("sales"), id, true))).toBeInstanceOf(ForbiddenError);
      expect(await refused(() => decide(tx, ctx("sales"), id, false))).toBeInstanceOf(ForbiddenError);
    });
  });

  it("the accountant cannot approve while approval is required, but can once it is switched off", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const id = await requested(tx);
      await as(tx, ctx("accountant"));
      expect(await refused(() => decide(tx, ctx("accountant"), id, true))).toBeInstanceOf(ForbiddenError);
      await as(tx, ctx("owner"));
      await setSetting(tx, "refunds.approval_required", false);
      await as(tx, ctx("accountant"));
      expect(await decide(tx, ctx("accountant"), id, true)).toMatchObject({ ok: true, data: { status: "approved" } });
    });
  });

  it("a request from another branch's manager or another center cannot be decided", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const id = await requested(tx);
      await as(tx, ctx("owner", B));
      expect(await decide(tx, ctx("owner", B), id, true)).toMatchObject({ ok: false, error: { code: "not_found" } });
    });
  });
});

describe("approving records the refund (AC2, AC3, AC6)", () => {
  it("a partial refund: the balance changes, the enrolment stays active, one commission request and audit entries are written", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const before = await money(tx, E1.id);
      const id = await requested(tx, { sessionsReturned: 4 });
      const mid = await money(tx, E1.id);
      await as(tx, ctx("branch_manager"));
      const d = await decide(tx, ctx("branch_manager"), id, true, { note: "Đồng ý" });
      const after = await money(tx, E1.id);
      const [e] = await rows<{ status: string }>(tx, sql`select status from enrolment where id = ${E1.id}`);
      const jobs = await rows<{ event: string; refund_id: string; payment_id: string | null; branch_id: string }>(tx, sql`select event, refund_id, payment_id, branch_id from commission_accrual_job where refund_id = ${id}`);
      const audit = await rows<{ action: string; data: Record<string, unknown>; branch_id: string }>(
        tx,
        sql`select action, data, branch_id from audit_log where entity_id = ${id} order by occurred_at, id`,
      );
      const [row] = await rows<{ status: string; method: string; decided_by: string; decision_note: string }>(tx, sql`select status, method, decided_by, decision_note from refund where id = ${id}`);
      return { before, mid, after, d, e, jobs, audit, row, id };
    });
    expect(r.mid.paid_vnd).toBe(r.before.paid_vnd);
    expect(r.d).toMatchObject({ ok: true, data: { refundId: r.id, status: "approved", endsEnrolment: false, enrolmentId: E1.id } });
    expect(Number(r.after.paid_vnd)).toBe(PAID1 - 300_000);
    expect(Number(r.after.due_vnd)).toBe(E1.agreedPriceVnd - 300_000);
    expect(Number(r.after.balance_vnd)).toBe(Number(r.before.balance_vnd));
    expect(r.e.status).toBe("active");
    expect(r.jobs).toEqual([{ event: "refund_recorded", refund_id: r.id, payment_id: null, branch_id: B1 }]);
    expect(r.audit.map((a) => a.action)).toEqual(["refund.requested", "refund.approved"]);
    expect(r.audit[0]).toMatchObject({ branch_id: B1, data: { enrolmentId: E1.id, amountVnd: 300_000, releasedVnd: 300_000, endsEnrolment: false, approvedAtOnce: false } });
    expect(r.audit[1]).toMatchObject({ branch_id: B1, data: { amountVnd: 300_000, method: "cash", endsEnrolment: false } });
    // The reason and note stay on the row, never in the log.
    expect(JSON.stringify(r.audit)).not.toContain("Gia đình");
    expect(JSON.stringify(r.audit)).not.toContain("Đồng ý");
    expect(r.row).toMatchObject({ status: "approved", method: "cash", decision_note: "Đồng ý" });
    expect(r.row.decided_by).toBe(user("branch_manager").id);
  });

  it("a full refund ends the enrolment, closes its class places and the screen shows it as refunded", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const id = await requested(tx, { endsEnrolment: true, effectiveOn: TODAY });
      await as(tx, ctx("branch_manager"));
      await decide(tx, ctx("branch_manager"), id, true);
      const [e] = await rows<{ status: string; end_date: string }>(tx, sql`select status, end_date::text as end_date from enrolment where id = ${E1.id}`);
      const open = await rows<{ n: number }>(tx, sql`select count(*)::int as n from class_enrolment where enrolment_id = ${E1.id} and left_on is null`);
      const screen = await getRefundScreen(tx, ctx("branch_manager"), { id: E1.id, branchId: B1, studentId: E1.studentId, status: e.status });
      return { e, open: open[0].n, ended: screen?.endedByRefund, proposal: screen?.proposal };
    });
    expect(r.e.status).toBe("finished");
    const yesterday = new Date(Date.parse(`${TODAY}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    expect(r.e.end_date).toBe(yesterday);
    expect(r.open).toBe(0);
    expect(r.ended).toBe(true);
    expect(r.proposal).toBeNull();
  });

  it("a full refund closes the enrolment's waiting discount request and audits it (#489); a partial one does not", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      // The seed may already hold a waiting request on this enrolment; otherwise propose one.
      const waiting = await rows<{ id: string }>(tx, sql`select id::text from discount_request where enrolment_id = ${E1.id} and status = 'pending'`);
      const proposed = waiting.length ? null : await proposeDiscount({ tx }, ctx("owner"), { enrolmentId: E1.id, amountVnd: 100_000, reason: "Giảm giá thử (FAKE)" });
      if (proposed && !proposed.ok) throw new Error(`propose: ${proposed.error.code}`);
      const p = { data: { id: waiting[0]?.id ?? (proposed as { data: { id: string } }).data.id } };
      await as(tx, ctx("accountant"));
      const partial = await requested(tx, { endsEnrolment: false });
      await as(tx, ctx("branch_manager"));
      await decide(tx, ctx("branch_manager"), partial, true);
      const afterPartial = (await rows<{ status: string }>(tx, sql`select status from discount_request where id = ${p.data.id}`))[0].status;
      await as(tx, ctx("accountant"));
      const full = await requested(tx, { endsEnrolment: true, effectiveOn: TODAY });
      await as(tx, ctx("branch_manager"));
      await decide(tx, ctx("branch_manager"), full, true);
      const afterFull = (await rows<{ status: string }>(tx, sql`select status from discount_request where id = ${p.data.id}`))[0].status;
      const audit = await rows<{ data: Record<string, unknown>; branch_id: string }>(tx, sql`select data, branch_id::text from audit_log where action = 'discount_request.closed' and entity_id = ${p.data.id}`);
      return { afterPartial, afterFull, audit };
    });
    expect(r.afterPartial).toBe("pending");
    expect(r.afterFull).toBe("closed");
    expect(r.audit).toEqual([{ data: { enrolmentId: E1.id }, branch_id: B1 }]);
  });

  it("with approval switched off the recording role records at once (both audit entries), and sales still only request", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await setSetting(tx, "refunds.approval_required", false);
      await as(tx, ctx("accountant"));
      const a = await request(tx, ctx("accountant"), body(E1.id, { method: "bank_transfer", paidOn: TODAY }));
      const [{ n }] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from audit_log where entity_id = ${a.ok ? a.data.refundId : MISSING}`);
      await as(tx, ctx("sales"));
      const s = await request(tx, ctx("sales"), body(E2.id, { method: "cash", paidOn: TODAY }));
      const noMethod = await (async () => {
        await as(tx, ctx("accountant"));
        return request(tx, ctx("accountant"), body(E1.id));
      })();
      return { a, n, s, noMethod };
    });
    expect(r.a).toMatchObject({ ok: true, data: { status: "approved" } });
    expect(r.n).toBe(2);
    expect(r.s).toMatchObject({ ok: true, data: { status: "requested" } });
    expect(r.noMethod).toMatchObject({ ok: false, error: { fields: { method: "validation.required" } } });
  });

  it("rejecting needs a reason, changes nothing and queues no commission request; a second decision is refused", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const before = await money(tx, E1.id);
      const id = await requested(tx);
      await as(tx, ctx("branch_manager"));
      const noNote = await decide(tx, ctx("branch_manager"), id, false, { note: "  " });
      const ok = await decide(tx, ctx("branch_manager"), id, false, { note: "Không đủ điều kiện hoàn" });
      const again = await decide(tx, ctx("branch_manager"), id, true);
      const after = await money(tx, E1.id);
      const [{ jobs }] = await rows<{ jobs: number }>(tx, sql`select count(*)::int as jobs from commission_accrual_job where refund_id = ${id}`);
      const audit = await rows<{ action: string; data: Record<string, unknown> }>(tx, sql`select action, data from audit_log where entity_id = ${id} order by occurred_at, id`);
      return { before, noNote, ok, again, after, jobs, audit };
    });
    expect(r.noNote).toMatchObject({ ok: false, error: { fields: { note: "refunds.note_required" } } });
    expect(r.ok).toMatchObject({ ok: true, data: { status: "rejected" } });
    expect(r.again).toMatchObject({ ok: false, error: { code: "refunds.already_decided" } });
    expect(r.after).toEqual(r.before);
    expect(r.jobs).toBe(0);
    expect(r.audit.map((a) => a.action)).toEqual(["refund.requested", "refund.rejected"]);
    expect(JSON.stringify(r.audit)).not.toContain("Không đủ");
  });

  it("the requester cannot approve their own refund (they may withdraw it), unless the center allows it", async () => {
    const r = await inRollback(ctx("branch_manager"), async (tx) => {
      const c = ctx("branch_manager");
      const id = await (async () => {
        const x = await request(tx, c, body(E1.id));
        if (!x.ok) throw new Error("request failed");
        return x.data.refundId;
      })();
      const screen = await getRefundScreen(tx, c, { id: E1.id, branchId: B1, studentId: E1.studentId, status: "active" });
      const item = screen!.items.find((i) => i.id === id)!;
      const self = await decide(tx, c, id, true);
      await as(tx, ctx("owner"));
      await setSetting(tx, "refunds.allow_self_approval", true);
      await as(tx, c);
      const allowed = await decide(tx, c, id, true);
      return { item, self, allowed };
    });
    expect(r.item).toMatchObject({ status: "requested", canDecide: true, approveBlockedSelf: true });
    expect(r.self).toMatchObject({ ok: false, error: { code: "refunds.self_approval" } });
    expect(r.allowed).toMatchObject({ ok: true, data: { status: "approved" } });

    const withdraw = await inRollback(ctx("branch_manager"), async (tx) => {
      const c = ctx("branch_manager");
      const x = await request(tx, c, body(E1.id));
      return decide(tx, c, x.ok ? x.data.refundId : MISSING, false, { note: "Rút lại yêu cầu" });
    });
    expect(withdraw).toMatchObject({ ok: true, data: { status: "rejected" } });
  });
});

describe("answers and figures the dialogs show", () => {
  it("refuses more than was paid or released than is owed, with the figures", async () => {
    await inRollback(ctx("accountant"), async (tx) => {
      const c = ctx("accountant");
      expect(await request(tx, c, body(E1.id, { amountVnd: PAID1 + 1 }))).toMatchObject({ ok: false, error: { code: "refunds.amount_exceeds_paid", meta: { paidVnd: PAID1 } } });
      expect(await request(tx, c, body(E1.id, { priceReleasedVnd: E1.agreedPriceVnd + 1 }))).toMatchObject({
        ok: false,
        error: { code: "refunds.release_exceeds_due", meta: { dueVnd: E1.agreedPriceVnd } },
      });
    });
  });

  it("refuses an empty refund, an empty reason, a future date and bad figures as field errors", async () => {
    await inRollback(ctx("accountant"), async (tx) => {
      const c = ctx("accountant");
      expect(await request(tx, c, body(E1.id, { amountVnd: 0, priceReleasedVnd: 0, sessionsReturned: 0, endsEnrolment: false }))).toMatchObject({ ok: false, error: { code: "refunds.no_effect" } });
      expect(await request(tx, c, body(E1.id, { reason: "   " }))).toMatchObject({ ok: false, error: { fields: { reason: "refunds.reason_required" } } });
      expect(await request(tx, c, body(E1.id, { reason: "x".repeat(501) }))).toMatchObject({ ok: false, error: { fields: { reason: "validation.too_long" } } });
      expect(await request(tx, c, body(E1.id, { method: "cash", paidOn: "2099-01-01" }))).toMatchObject({ ok: false, error: { fields: { paidOn: "refunds.date_in_future" } } });
      expect(await request(tx, c, body(E1.id, { effectiveOn: "2099-01-01" }))).toMatchObject({ ok: false, error: { fields: { effectiveOn: "refunds.effective_in_future" } } });
      expect(await proposeEnrolmentRefund({ tx }, c, { enrolmentId: E1.id, effectiveOn: "2099-01-01" })).toMatchObject({ ok: false, error: { fields: { effectiveOn: "refunds.effective_in_future" } } });
      expect(await request(tx, c, body(E1.id, { method: "cash" }))).toMatchObject({ ok: false, error: { fields: { paidOn: "validation.required" } } });
      expect(await request(tx, c, body(E1.id, { amountVnd: 1.5 }))).toMatchObject({ ok: false, error: { fields: { amount: "refunds.invalid_amount" } } });
      expect(await request(tx, c, body(E1.id, { amountVnd: -5 }))).toMatchObject({ ok: false, error: { fields: { amount: "refunds.invalid_amount" } } });
      expect(await request(tx, c, { ...body(E1.id), surprise: 1 })).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    });
  });

  it("ending an enrolment that is not active is refused", async () => {
    await inRollback(ctx("accountant"), async (tx) => {
      const id = await requested(tx, { endsEnrolment: true });
      await as(tx, ctx("branch_manager"));
      await decide(tx, ctx("branch_manager"), id, true);
      await as(tx, ctx("accountant"));
      expect(await request(tx, ctx("accountant"), body(E1.id, { endsEnrolment: true }))).toMatchObject({ ok: false, error: { code: "refunds.not_active" } });
    });
  });

  it("the money is checked again at approval: another refund approved first can leave too little", async () => {
    await inRollback(ctx("accountant"), async (tx) => {
      const first = await requested(tx, { amountVnd: PAID1, priceReleasedVnd: 0 });
      const second = await requested(tx, { amountVnd: PAID1, priceReleasedVnd: 0 });
      await as(tx, ctx("branch_manager"));
      expect(await decide(tx, ctx("branch_manager"), first, true)).toMatchObject({ ok: true });
      expect(await decide(tx, ctx("branch_manager"), second, true)).toMatchObject({ ok: false, error: { code: "refunds.amount_exceeds_paid", meta: { paidVnd: 0 } } });
    });
  });

  it("a repeat with the same key returns the first request and writes no second audit entry; another request under that key is refused", async () => {
    await inRollback(ctx("accountant"), async (tx) => {
      const c = ctx("accountant");
      const raw = body(E1.id);
      const a = await request(tx, c, raw);
      const b = await request(tx, c, raw);
      expect(a).toMatchObject({ ok: true, data: { replayed: false } });
      expect(b).toMatchObject({ ok: true, data: { replayed: true, refundId: a.ok ? a.data.refundId : "" } });
      const [{ n }] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from audit_log where action = 'refund.requested' and entity_id = ${a.ok ? a.data.refundId : MISSING}`);
      expect(n).toBe(1);
      expect(await request(tx, c, { ...raw, amountVnd: 1 })).toMatchObject({ ok: false, error: { code: "idempotency.mismatch" } });
    });
  });

  it("ending an enrolment from a date with attendance already taken on it is refused with its own message", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const [att] = await rows<{ enrolment_id: string; branch_id: string; day: string }>(
        tx,
        sql`select ce.enrolment_id, e.branch_id, (cs.starts_at at time zone 'Asia/Ho_Chi_Minh')::date::text as day
              from attendance a join class_enrolment ce on ce.id = a.class_enrolment_id join class_session cs on cs.id = a.class_session_id
              join enrolment e on e.id = ce.enrolment_id
             where e.status = 'active' and e.branch_id = ${B1} order by cs.starts_at limit 1`,
      );
      const enrolmentId = att.enrolment_id;
      await as(tx, ctx("accountant"));
      const r = await request(tx, ctx("accountant"), body(enrolmentId, { endsEnrolment: true, effectiveOn: "2000-01-02", amountVnd: 0, priceReleasedVnd: 0, sessionsReturned: 0 }));
      expect(r.ok).toBe(true);
      await as(tx, ctx("branch_manager"));
      const d = await decide(tx, ctx("branch_manager"), r.ok ? r.data.refundId : MISSING, true);
      expect(d).toMatchObject({ ok: false, error: { code: "refunds.attendance_conflict" } });
    });
  });
});

describe("the proposal (AC1; defaults rows 11, 33, 130)", () => {
  it("sessions: unused sessions x price per session, against an independent count of attended sessions", async () => {
    await inRollback(ctx("accountant"), async (tx) => {
      const [{ used }] = await rows<{ used: number }>(
        tx,
        sql`select count(*)::int as used from attendance a
              join class_enrolment ce on ce.id = a.class_enrolment_id
              join class_session cs on cs.id = a.class_session_id
             where ce.enrolment_id = ${E1.id} and a.status in ('present', 'late', 'absent') and cs.status <> 'cancelled'
               and (cs.starts_at at time zone 'Asia/Ho_Chi_Minh')::date < ${TODAY}::date`,
      );
      const r = await proposeEnrolmentRefund({ tx }, ctx("accountant"), { enrolmentId: E1.id, effectiveOn: TODAY });
      expect(r.ok).toBe(true);
      if (!r.ok || !r.data.proposal) throw new Error("no proposal");
      const p = r.data.proposal;
      const left = 36 - Math.min(used, 36);
      const released = Math.round((E1.agreedPriceVnd * left) / 36);
      expect(p).toMatchObject({ basis: "sessions", sessionsPurchased: 36, sessionsUsed: Math.min(used, 36), sessionsLeft: left, releasedVnd: released });
      // Paid 1 350 000 of 2 700 000: only what is paid beyond the part still owed comes back.
      expect(p.amountVnd).toBe(Math.min(PAID1, Math.max(PAID1 - (E1.agreedPriceVnd - released), 0)));
    });
  });

  it("months: unused days, with the screen's summary", async () => {
    await inRollback(ctx("accountant"), async (tx) => {
      const r = await proposeEnrolmentRefund({ tx }, ctx("accountant"), { enrolmentId: E2.id, effectiveOn: TODAY });
      if (!r.ok || !r.data.proposal) throw new Error("no proposal");
      const p = r.data.proposal;
      expect(p.basis).toBe("months");
      expect(p.daysUsed! + p.daysLeft!).toBe(p.daysTotal);
      expect(p.releasedVnd).toBeLessThanOrEqual(E2.agreedPriceVnd);
      expect(p.amountVnd).toBeLessThanOrEqual(1_900_000);
    });
  });

  it("a refund before the course starts: nothing used, the whole price released, nothing paid back when nothing was paid", async () => {
    await inRollback(ctx("branch_manager"), async (tx) => {
      await offOverdueBlock(tx); // the seeded student is overdue; the block (#120) is not tested here
      const e = await createEnrolment({ tx }, ctx("branch_manager"), { studentId: E1.studentId, courseId: SHARED.id, startDate: ENROLMENT_START, salespersonUserId: "", overrideDuplicate: true });
      if (!e.ok) throw new Error(JSON.stringify(e.error));
      const r = await proposeEnrolmentRefund({ tx }, ctx("branch_manager"), { enrolmentId: e.data.id, effectiveOn: TODAY });
      if (!r.ok || !r.data.proposal) throw new Error("no proposal");
      expect(r.data.proposal).toMatchObject({ basis: "sessions", sessionsUsed: 0, sessionsLeft: SHARED.sessionCount, releasedVnd: SHARED.feeVnd, amountVnd: 0 });
    });
  });

  it("an earlier effective date gives a different proposal; sales get none", async () => {
    await inRollback(ctx("accountant"), async (tx) => {
      const [early, late] = await Promise.all([
        proposeEnrolmentRefund({ tx }, ctx("accountant"), { enrolmentId: E2.id, effectiveOn: "2026-05-01" }),
        proposeEnrolmentRefund({ tx }, ctx("accountant"), { enrolmentId: E2.id, effectiveOn: "2026-06-01" }),
      ]);
      if (!early.ok || !late.ok) throw new Error("no proposal");
      expect(early.data.proposal!.releasedVnd).toBeGreaterThan(late.data.proposal!.releasedVnd);
    });
    await inRollback(ctx("sales"), async (tx) => {
      expect(await proposeEnrolmentRefund({ tx }, ctx("sales"), { enrolmentId: E2.id, effectiveOn: TODAY })).toEqual({ ok: true, data: { proposal: null } });
      const screen = await getRefundScreen(tx, ctx("sales"), { id: E2.id, branchId: B2, studentId: E2.studentId, status: "active" });
      expect(screen).toMatchObject({ proposal: null, canRequest: true, recordsAtOnce: false });
    });
  });

  it("the screen for the accountant: figures, request button, nothing to decide", async () => {
    await inRollback(ctx("accountant"), async (tx) => {
      const screen = await getRefundScreen(tx, ctx("accountant"), { id: E1.id, branchId: B1, studentId: E1.studentId, status: "active" });
      expect(screen).toMatchObject({ canRequest: true, recordsAtOnce: false, billingUnit: "sessions", sessionsPurchased: 36 });
      expect(screen!.breakdown.paidVnd).toBe(PAID1);
      expect(screen!.proposal?.basis).toBe("sessions");
      expect(screen!.items.length).toBeGreaterThan(0);
      expect(screen!.items.every((i) => !i.canDecide)).toBe(true);
    });
    await inRollback(ctx("branch_manager"), async (tx) => {
      const screen = await getRefundScreen(tx, ctx("branch_manager"), { id: E1.id, branchId: B1, studentId: E1.studentId, status: "active" });
      expect(screen!.items.filter((i) => i.status === "requested").every((i) => i.canDecide)).toBe(true);
    });
  });

  it("HR and teachers read no refund figures at all", async () => {
    for (const role of ["hr", "teacher"] as const) {
      await inRollback(ctx(role), async (tx) => {
        expect(await getRefundScreen(tx, ctx(role), { id: E1.id, branchId: B1, studentId: E1.studentId, status: "active" }), role).toBeNull();
      });
    }
  });
});

describe("the student has left? (AC4)", () => {
  async function endE1(tx: Tx) {
    const id = await requested(tx, { endsEnrolment: true });
    await as(tx, ctx("branch_manager"));
    await decide(tx, ctx("branch_manager"), id, true);
  }
  const screenOf = (tx: Tx, c: Ctx) => getRefundScreen(tx, c, { id: E1.id, branchId: B1, studentId: E1.studentId, status: "finished" });

  it("asks the branch manager, and tells the accountant to ask a manager", async () => {
    await inRollback(ctx("accountant"), async (tx) => {
      await endE1(tx);
      expect((await screenOf(tx, ctx("branch_manager")))!.leave).toMatchObject({ kind: "prompt", studentId: E1.studentId });
      await as(tx, ctx("accountant"));
      expect((await screenOf(tx, ctx("accountant")))!.leave).toEqual({ kind: "ask_manager" });
    });
  });

  it("does not ask while the student has another active enrolment", async () => {
    await inRollback(ctx("branch_manager"), async (tx) => {
      await offOverdueBlock(tx); // the seeded student is overdue; the block (#120) is not tested here
      const e = await createEnrolment({ tx }, ctx("branch_manager"), { studentId: E1.studentId, courseId: SHARED.id, startDate: ENROLMENT_START, salespersonUserId: "", overrideDuplicate: true });
      expect(e, JSON.stringify(e)).toMatchObject({ ok: true });
      await as(tx, ctx("accountant"));
      await endE1(tx);
      expect((await screenOf(tx, ctx("branch_manager")))!.leave).toBeNull();
      const stillEnrolled = await markStudentLeft({ tx }, ctx("branch_manager"), { studentId: E1.studentId, version: 1, leavingReason: "moved" });
      expect(stillEnrolled).toMatchObject({ ok: false });
    });
  });

  it("marks the student as left with the reason, audits it, and then stops asking", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      await endE1(tx);
      const [s] = await rows<{ version: number }>(tx, sql`select version from student where id = ${E1.studentId}`);
      const stale = await markStudentLeft({ tx }, ctx("branch_manager"), { studentId: E1.studentId, version: s.version + 5, leavingReason: "moved" });
      const noReason = await markStudentLeft({ tx }, ctx("branch_manager"), { studentId: E1.studentId, version: s.version, leavingReason: "" });
      const done = await markStudentLeft({ tx }, ctx("branch_manager"), { studentId: E1.studentId, version: s.version, leavingReason: "moved", note: "Chuyển sang thành phố khác" });
      const [row] = await rows<{ status: string; leaving_reason: string; leaving_note: string; version: number }>(tx, sql`select status, leaving_reason, leaving_note, version from student where id = ${E1.studentId}`);
      const [audit] = await rows<{ data: Record<string, unknown> }>(tx, sql`select data from audit_log where action = 'student.updated' and entity_id = ${E1.studentId}`);
      await as(tx, ctx("accountant"));
      const accountant = await refused(() => markStudentLeft({ tx }, ctx("accountant"), { studentId: E1.studentId, version: s.version + 1, leavingReason: "moved" }));
      const screen = await screenOf(tx, ctx("branch_manager"));
      return { stale, noReason, done, row, audit, accountant, leave: screen!.leave, version: s.version };
    });
    expect(r.stale).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
    expect(r.noReason).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    expect(r.done).toEqual({ ok: true, data: { studentId: E1.studentId } });
    expect(r.row).toMatchObject({ status: "left", leaving_reason: "moved", leaving_note: "Chuyển sang thành phố khác", version: r.version + 1 });
    expect(r.audit.data).toMatchObject({ fields: ["status", "leavingReason", "leavingNote"], statusFrom: "enrolled", statusTo: "left" });
    expect(JSON.stringify(r.audit.data)).not.toContain("thành phố");
    expect(r.accountant).toBeInstanceOf(ForbiddenError);
    expect(r.leave).toBeNull();
  });
});

describe("voiding a payment after an approved refund (warning only)", () => {
  it("the payment list carries the negative paid amount the void would leave", async () => {
    await inRollback(ctx("accountant"), async (tx) => {
      const c = ctx("accountant");
      const settings = await readPaymentSettings(tx, A.id);
      const lines = (await listEnrolmentPayments(tx, [E1.id])).get(E1.id)!;
      const beforeScreen = await getRefundScreen(tx, c, { id: E1.id, branchId: B1, studentId: E1.studentId, status: "active" });
      expect(toPaymentItems(lines, c, settings, beforeScreen!.breakdown.paidVnd)[0].paidAfterVoidVnd).toBeNull();

      const id = await requested(tx, { amountVnd: 300_000 });
      await as(tx, ctx("branch_manager"));
      await decide(tx, ctx("branch_manager"), id, true);
      await as(tx, c);
      const screen = await getRefundScreen(tx, c, { id: E1.id, branchId: B1, studentId: E1.studentId, status: "active" });
      const items = toPaymentItems(lines, c, settings, screen!.breakdown.paidVnd);
      expect(items[0].paidAfterVoidVnd).toBe(-300_000);
    });
  });
});
