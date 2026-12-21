// Manual discounts (issue #147): the service layer (src/features/manual-discounts) against the seeded database
// as the APP role: proposeDiscount, decideDiscount, withdrawDiscount, the lists, getPendingDiscounts and
// describeDiscountLines for a manual line. Who may do what (HR and teachers 403 before any lookup, sales own
// only, branch managers per the center's setting), the audit entries (never the reason or the note) and the
// error mapping. Every test runs in a transaction that is rolled back; enrolments are generated and fake.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { auditClosedDiscountRequests, decideDiscount, getEnrolmentDiscountScreen, getPendingDiscounts, listDiscountRequests, listEnrolmentDiscountRequests, proposeDiscount, withdrawDiscount } from "@/features/manual-discounts/service";
import { describeDiscountLines } from "@/features/pricing/discount-lines";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
type Tenant = (typeof SEED_TENANTS)[number];
const staff = (role: StaffRole, t: Tenant = A): RequestContext & { userId: string; role: StaffRole; branchIds: string[] } => {
  const u = t.users.find((x) => x.role === role)!;
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
};
const COURSE = A.records.courses.find((c) => c.billingUnit === "sessions" && c.branchIds.length === 2)!;
const FEE = COURSE.feeVnd;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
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
const rows = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
const as = (tx: Tx, role: StaffRole) => setRequestContext(tx, staff(role));
const setting = (tx: Tx, key: string, value: unknown) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);
const refused = async (p: Promise<unknown>) => {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(ForbiddenError);
  return e as ForbiddenError;
};

/** A new active enrolment at the branch with its revision-1 price (list = the course fee). */
async function enrol(tx: Tx, branchId: string, o: { agreed?: number; salesperson?: string | null; price?: boolean } = {}): Promise<string> {
  const sid = randomUUID();
  await tx.execute(sql`insert into student (id, tenant_id, branch_id, student_code, status, full_name, date_of_birth)
    values (${sid}, ${A.id}, ${branchId}, ${"MS-" + sid.slice(0, 8)}, 'enrolled', 'Học viên mẫu (FAKE)', (current_date - interval '9 years')::date)`);
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, status, salesperson_user_id)
        values (${A.id}, ${branchId}, ${sid}, ${COURSE.id}, '2027-03-01', 24, 'active', ${o.salesperson ?? null}) returning id`,
  );
  if (o.price !== false)
    await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                         values (${A.id}, ${branchId}, ${e.id}, 1, ${FEE}, ${o.agreed ?? FEE})`);
  return e.id;
}
const audits = (tx: Tx, action: string, entityId: string) =>
  rows<{ data: Record<string, unknown>; branch_id: string }>(tx, sql`select data, branch_id::text from audit_log where action = ${action} and entity_id = ${entityId}`);
const priceRows = (tx: Tx, e: string) => rows<{ revision: number; agreed: number }>(tx, sql`select revision::int, agreed_price_vnd::int as agreed from enrolment_price where enrolment_id = ${e} order by revision`);
const REASON = "Gia đình mẫu gặp khó khăn (FAKE)";

describe("proposeDiscount (AC1, AC4, AC6)", () => {
  it("a branch manager proposes: pending, one audit entry without the reason, the owner is notified", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const e = await enrol(tx, B1);
      await as(tx, "branch_manager");
      const res = await proposeDiscount({ tx }, staff("branch_manager"), { enrolmentId: e, amountVnd: 300_000, reason: `  ${REASON}  ` });
      if (!res.ok) throw new Error(res.error.code);
      const [row] = await rows<{ status: string; reason: string; proposed_by: string; version: number }>(tx, sql`select status, reason, proposed_by::text, version from discount_request where id = ${res.data.id}`);
      const [a] = await audits(tx, "discount_request.proposed", res.data.id);
      await as(tx, "owner");
      const notices = await rows<{ kind: string }>(tx, sql`select kind from notification where entity_id = ${res.data.id}`);
      return { row, a, notices };
    });
    expect(r.row).toEqual({ status: "pending", reason: REASON, proposed_by: staff("branch_manager").userId, version: 1 });
    expect(r.a.data).toEqual({ enrolmentId: expect.any(String), requestedAmountVnd: 300_000 });
    expect(r.a.branch_id).toBe(B1);
    expect(JSON.stringify(r.a.data)).not.toContain("Gia");
    expect(r.notices).toEqual([{ kind: "discount_request.proposed" }]);
  });

  it("HR, teachers and the accountant get 403 before anything is looked up (even for an id that does not exist)", async () => {
    await inRollback(staff("owner"), async (tx) => {
      for (const role of ["hr", "teacher", "accountant"] as const) {
        await as(tx, role);
        const e = await refused(proposeDiscount({ tx }, staff(role), { enrolmentId: randomUUID(), amountVnd: 1000, reason: "x" }));
        expect(e.permission).toBe("discount_requests.write");
      }
    });
  });

  it("sales: refused by default; allowed on their own enrolments only when the center lists them", async () => {
    await inRollback(staff("owner"), async (tx) => {
      const own = await enrol(tx, B2, { salesperson: staff("sales").userId });
      const other = await enrol(tx, B2);
      await as(tx, "sales");
      await refused(proposeDiscount({ tx }, staff("sales"), { enrolmentId: own, amountVnd: 100_000, reason: REASON }));
      await as(tx, "owner");
      await setting(tx, "discounts.request_roles", ["owner", "branch_manager", "sales"]);
      await as(tx, "sales");
      const ok = await proposeDiscount({ tx }, staff("sales"), { enrolmentId: own, amountVnd: 100_000, reason: REASON });
      expect(ok.ok).toBe(true);
      await refused(proposeDiscount({ tx }, staff("sales"), { enrolmentId: other, amountVnd: 100_000, reason: REASON }));
    });
  });

  it("another branch's enrolment is not found for a branch manager; invalid input is a validation error", async () => {
    await inRollback(staff("owner"), async (tx) => {
      const atB2 = await enrol(tx, B2);
      const atB1 = await enrol(tx, B1);
      await as(tx, "branch_manager");
      expect(await proposeDiscount({ tx }, staff("branch_manager"), { enrolmentId: atB2, amountVnd: 100_000, reason: REASON })).toEqual({ ok: false, error: { code: "not_found" } });
      const bad = await proposeDiscount({ tx }, staff("branch_manager"), { enrolmentId: atB1, amountVnd: "abc", reason: "" });
      expect(bad).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { amountVnd: "validation.invalid", reason: "validation.required" } } });
      expect(await proposeDiscount({ tx }, staff("branch_manager"), { enrolmentId: atB1, amountVnd: 0, reason: REASON })).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    });
  });

  it("maps the database's refusals: second request, above the price, no price, ended enrolment", async () => {
    await inRollback(staff("owner"), async (tx) => {
      const e = await enrol(tx, B1, { agreed: FEE - 200_000 });
      const unpriced = await enrol(tx, B1, { price: false });
      const ended = await enrol(tx, B1);
      await tx.execute(sql`update enrolment set status = 'finished', end_date = '2027-06-01' where id = ${ended}`);
      await as(tx, "branch_manager");
      const bm = staff("branch_manager");
      expect(await proposeDiscount({ tx }, bm, { enrolmentId: e, amountVnd: FEE - 200_000 + 1, reason: REASON })).toMatchObject({
        ok: false,
        error: { code: "discount_request.exceeds_price", meta: { agreedPriceVnd: FEE - 200_000 }, fields: { amountVnd: "discount_request.exceeds_price" } },
      });
      expect(await proposeDiscount({ tx }, bm, { enrolmentId: unpriced, amountVnd: 1000, reason: REASON })).toMatchObject({ ok: false, error: { code: "discount_request.no_price" } });
      expect(await proposeDiscount({ tx }, bm, { enrolmentId: ended, amountVnd: 1000, reason: REASON })).toMatchObject({ ok: false, error: { code: "discount_request.enrolment_not_active" } });
      expect((await proposeDiscount({ tx }, bm, { enrolmentId: e, amountVnd: 1000, reason: REASON })).ok).toBe(true);
      expect(await proposeDiscount({ tx }, bm, { enrolmentId: e, amountVnd: 2000, reason: REASON })).toMatchObject({ ok: false, error: { code: "discount_request.already_pending" } });
    });
  });
});

describe("decideDiscount (AC2)", () => {
  it("the owner approves for less: a new price revision, a manual line, the proposer is notified, audit with both prices", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const e = await enrol(tx, B1);
      await as(tx, "branch_manager");
      const p = await proposeDiscount({ tx }, staff("branch_manager"), { enrolmentId: e, amountVnd: 400_000, reason: REASON });
      if (!p.ok) throw new Error("propose");
      await as(tx, "owner");
      const d = await decideDiscount({ tx }, staff("owner"), { id: p.data.id, version: 1, decision: "approved", amountVnd: 250_000, note: "Duyệt mức thấp hơn (FAKE)" });
      const prices = await priceRows(tx, e);
      const lines = await describeDiscountLines(tx, [e]);
      const [a] = await audits(tx, "discount_request.approved", p.data.id);
      await as(tx, "branch_manager");
      const notices = await rows<{ kind: string }>(tx, sql`select kind from notification where entity_id = ${p.data.id}`);
      const item = await listEnrolmentDiscountRequests(tx, staff("branch_manager"), e);
      return { d, prices, lines, a, notices, item };
    });
    expect(r.d).toEqual({ ok: true, data: { status: "approved", priceRevision: 2, agreedPriceVnd: FEE - 250_000 } });
    expect(r.prices).toEqual([
      { revision: 1, agreed: FEE },
      { revision: 2, agreed: FEE - 250_000 },
    ]);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatchObject({ promotionId: null, voucherId: null, amountVnd: 250_000, discountRequestReason: REASON });
    expect(r.lines[0].discountRequestId).toEqual(expect.any(String));
    expect(r.a.data).toEqual({ enrolmentId: expect.any(String), requestedAmountVnd: 400_000, decidedAmountVnd: 250_000, priceRevision: 2, previousAgreedPriceVnd: FEE, agreedPriceVnd: FEE - 250_000 });
    expect(JSON.stringify(r.a.data)).not.toContain("Duyệt");
    expect(r.notices.map((n) => n.kind)).toEqual(["discount_request.approved"]);
    expect(r.item.ok && r.item.data[0]).toMatchObject({ status: "approved", decidedAmountVnd: 250_000, priceRevision: 2, canDecide: false, canWithdraw: false });
  });

  it("declining needs a note; a decision is final; a stale version is a conflict; more than asked is refused", async () => {
    await inRollback(staff("owner"), async (tx) => {
      const e = await enrol(tx, B1);
      await as(tx, "branch_manager");
      const p = await proposeDiscount({ tx }, staff("branch_manager"), { enrolmentId: e, amountVnd: 100_000, reason: REASON });
      if (!p.ok) throw new Error("propose");
      await as(tx, "owner");
      const owner = staff("owner");
      expect(await decideDiscount({ tx }, owner, { id: p.data.id, version: 1, decision: "declined" })).toMatchObject({ ok: false, error: { code: "discount_request.note_required", fields: { note: "discount_request.note_required" } } });
      expect(await decideDiscount({ tx }, owner, { id: p.data.id, version: 1, decision: "approved", amountVnd: 100_001 })).toMatchObject({ ok: false, error: { code: "discount_request.exceeds_requested" } });
      expect(await decideDiscount({ tx }, owner, { id: p.data.id, version: 9, decision: "approved" })).toEqual({ ok: false, error: { code: "conflict.stale" } });
      expect(await decideDiscount({ tx }, owner, { id: p.data.id, version: 1, decision: "declined", note: "Chưa phù hợp (FAKE)" })).toEqual({ ok: true, data: { status: "declined", priceRevision: null, agreedPriceVnd: null } });
      expect(await decideDiscount({ tx }, owner, { id: p.data.id, version: 2, decision: "approved" })).toEqual({ ok: false, error: { code: "discount_request.final" } });
      expect(await decideDiscount({ tx }, owner, { id: randomUUID(), version: 1, decision: "approved" })).toEqual({ ok: false, error: { code: "not_found" } });
      expect((await priceRows(tx, e)).length).toBe(1);
      const [a] = await audits(tx, "discount_request.declined", p.data.id);
      expect(a.data).toEqual({ enrolmentId: e, requestedAmountVnd: 100_000 });
    });
  });

  it("a branch manager decides nothing by default; within discounts.manager_approve_max_vnd only up to it; HR, teachers, accountant and sales never", async () => {
    await inRollback(staff("owner"), async (tx) => {
      const e1 = await enrol(tx, B1);
      const e2 = await enrol(tx, B1);
      await as(tx, "branch_manager");
      const small = await proposeDiscount({ tx }, staff("branch_manager"), { enrolmentId: e1, amountVnd: 50_000, reason: REASON });
      const big = await proposeDiscount({ tx }, staff("branch_manager"), { enrolmentId: e2, amountVnd: 500_000, reason: REASON });
      if (!small.ok || !big.ok) throw new Error("propose");
      const bm = staff("branch_manager");
      await refused(decideDiscount({ tx }, bm, { id: small.data.id, version: 1, decision: "approved" }));
      for (const role of ["accountant", "hr", "teacher", "sales"] as const) {
        await as(tx, role);
        const err = await refused(decideDiscount({ tx }, staff(role), { id: randomUUID(), version: 1, decision: "approved" }));
        expect(err.permission).toBe("discount_decisions.write");
      }
      await as(tx, "owner");
      await setting(tx, "discounts.manager_approve_max_vnd", 100_000);
      // These are the manager's own requests: deciding them needs discounts.allow_self_approval (#488, 0157).
      await setting(tx, "discounts.allow_self_approval", true);
      await as(tx, "branch_manager");
      expect((await decideDiscount({ tx }, bm, { id: small.data.id, version: 1, decision: "approved" })).ok).toBe(true);
      await refused(decideDiscount({ tx }, bm, { id: big.data.id, version: 1, decision: "approved" }));
    });
  });
});

describe("no self-decision (#488)", () => {
  it("a manager cannot approve or decline their own request by default: no canDecide, a refusal before the database, the owner can; the switch allows it", async () => {
    await inRollback(staff("owner"), async (tx) => {
      const e1 = await enrol(tx, B1);
      const e2 = await enrol(tx, B1);
      await setting(tx, "discounts.manager_approve_max_vnd", 1_000_000);
      await as(tx, "branch_manager");
      const bm = staff("branch_manager");
      const p1 = await proposeDiscount({ tx }, bm, { enrolmentId: e1, amountVnd: 100_000, reason: REASON });
      if (!p1.ok) throw new Error("propose");
      const own = async () => {
        const l = await listEnrolmentDiscountRequests(tx, bm, e1);
        if (!l.ok) throw new Error("list");
        return l.data[0];
      };
      expect((await own()).canDecide).toBe(false);
      expect((await own()).canWithdraw).toBe(true);
      await refused(decideDiscount({ tx }, bm, { id: p1.data.id, version: 1, decision: "approved" }));
      await refused(decideDiscount({ tx }, bm, { id: p1.data.id, version: 1, decision: "declined", note: "Không đủ điều kiện (FAKE)" }));
      // The owner decides it; a decision of the owner on their own request is allowed too.
      await as(tx, "owner");
      const ownerReq = await proposeDiscount({ tx }, staff("owner"), { enrolmentId: e2, amountVnd: 100_000, reason: REASON });
      if (!ownerReq.ok) throw new Error("propose");
      expect((await decideDiscount({ tx }, staff("owner"), { id: ownerReq.data.id, version: 1, decision: "approved" })).ok).toBe(true);
      expect((await decideDiscount({ tx }, staff("owner"), { id: p1.data.id, version: 1, decision: "declined", note: "Chưa phù hợp (FAKE)" })).ok).toBe(true);
      // With the switch on, a manager decides their own request (within the amount).
      const e3 = await enrol(tx, B1);
      await setting(tx, "discounts.allow_self_approval", true);
      await as(tx, "branch_manager");
      const p3 = await proposeDiscount({ tx }, bm, { enrolmentId: e3, amountVnd: 100_000, reason: REASON });
      if (!p3.ok) throw new Error("propose");
      const l3 = await listEnrolmentDiscountRequests(tx, bm, e3);
      expect(l3.ok && l3.data[0].canDecide).toBe(true);
      expect((await decideDiscount({ tx }, bm, { id: p3.data.id, version: 1, decision: "approved" })).ok).toBe(true);
    });
  });
});

describe("closing on enrolment end (#489)", () => {
  it("auditClosedDiscountRequests writes one entry per request the database closed, ids only, once; nothing for other enrolments", async () => {
    await inRollback(staff("owner"), async (tx) => {
      const e = await enrol(tx, B1);
      const other = await enrol(tx, B1);
      await as(tx, "branch_manager");
      const p = await proposeDiscount({ tx }, staff("branch_manager"), { enrolmentId: e, amountVnd: 100_000, reason: REASON });
      if (!p.ok) throw new Error("propose");
      await as(tx, "owner");
      expect(await auditClosedDiscountRequests(tx, [e, other])).toBe(0);
      await tx.execute(sql`update enrolment set status = 'finished', end_date = '2027-06-01' where id = ${e}`);
      expect(await auditClosedDiscountRequests(tx, [])).toBe(0);
      expect(await auditClosedDiscountRequests(tx, [e, e, other])).toBe(1);
      const [a] = await audits(tx, "discount_request.closed", p.data.id);
      expect(a.branch_id).toBe(B1);
      expect(a.data).toEqual({ enrolmentId: e });
      const [row] = await rows<{ status: string }>(tx, sql`select status from discount_request where id = ${p.data.id}`);
      expect(row.status).toBe("closed");
      const list = await listEnrolmentDiscountRequests(tx, staff("owner"), e);
      expect(list.ok && list.data[0].status === "closed" && !list.data[0].canDecide && !list.data[0].canWithdraw).toBe(true);
    });
  });

  it("an accountant ending nothing of theirs can still call it: ids only, no amount, read-only", async () => {
    await inRollback(staff("owner"), async (tx) => {
      const e = await enrol(tx, B1);
      await as(tx, "accountant");
      expect(await auditClosedDiscountRequests(tx, [e])).toBe(0);
    });
  });
});

describe("withdrawDiscount", () => {
  it("the proposer withdraws a waiting request (audit, no notice); the owner may too; others and decided requests cannot", async () => {
    await inRollback(staff("owner"), async (tx) => {
      const e1 = await enrol(tx, B1);
      const e2 = await enrol(tx, B1);
      await as(tx, "branch_manager");
      const bm = staff("branch_manager");
      const a = await proposeDiscount({ tx }, bm, { enrolmentId: e1, amountVnd: 10_000, reason: REASON });
      const b = await proposeDiscount({ tx }, bm, { enrolmentId: e2, amountVnd: 10_000, reason: REASON });
      if (!a.ok || !b.ok) throw new Error("propose");
      await as(tx, "accountant");
      await refused(withdrawDiscount({ tx }, staff("accountant"), { id: a.data.id, version: 1 }));
      await as(tx, "branch_manager");
      expect(await withdrawDiscount({ tx }, bm, { id: a.data.id, version: 5 })).toEqual({ ok: false, error: { code: "conflict.stale" } });
      expect((await withdrawDiscount({ tx }, bm, { id: a.data.id, version: 1 })).ok).toBe(true);
      expect(await withdrawDiscount({ tx }, bm, { id: a.data.id, version: 2 })).toEqual({ ok: false, error: { code: "discount_request.final" } });
      const [w] = await audits(tx, "discount_request.withdrawn", a.data.id);
      expect(w.data).toEqual({ enrolmentId: e1, requestedAmountVnd: 10_000 });
      await as(tx, "owner");
      expect((await withdrawDiscount({ tx }, staff("owner"), { id: b.data.id, version: 1 })).ok).toBe(true);
      // The enrolment is free again.
      await as(tx, "branch_manager");
      expect((await proposeDiscount({ tx }, bm, { enrolmentId: e1, amountVnd: 20_000, reason: REASON })).ok).toBe(true);
    });
  });

  it("sales who proposed withdraw their own; another proposer's request is refused", async () => {
    await inRollback(staff("owner"), async (tx) => {
      await setting(tx, "discounts.request_roles", ["owner", "branch_manager", "sales"]);
      const mine = await enrol(tx, B2, { salesperson: staff("sales").userId });
      await as(tx, "sales");
      const p = await proposeDiscount({ tx }, staff("sales"), { enrolmentId: mine, amountVnd: 10_000, reason: REASON });
      if (!p.ok) throw new Error("propose");
      expect((await withdrawDiscount({ tx }, staff("sales"), { id: p.data.id, version: 1 })).ok).toBe(true);
      await as(tx, "hr");
      await refused(withdrawDiscount({ tx }, staff("hr"), { id: p.data.id, version: 2 }));
    });
  });
});

describe("lists and the price-pending flag (AC3, AC4, AC6)", () => {
  it("owner all, branch manager their branch, accountant read only, sales their own enrolments' requests, HR and teachers 403", async () => {
    await inRollback(staff("owner"), async (tx) => {
      await setting(tx, "discounts.request_roles", ["owner", "branch_manager", "sales"]);
      const own = await enrol(tx, B2, { salesperson: staff("sales").userId });
      const other = await enrol(tx, B2);
      const atB1 = await enrol(tx, B1);
      await as(tx, "owner");
      const o = staff("owner");
      const ids = [
        await proposeDiscount({ tx }, o, { enrolmentId: own, amountVnd: 100_000, reason: REASON }),
        await proposeDiscount({ tx }, o, { enrolmentId: other, amountVnd: 100_000, reason: REASON }),
        await proposeDiscount({ tx }, o, { enrolmentId: atB1, amountVnd: 100_000, reason: REASON }),
      ].map((r) => (r.ok ? r.data.id : ""));
      const seen = async (role: StaffRole) => {
        await as(tx, role);
        const res = await listDiscountRequests({ tx }, staff(role), { status: "pending" });
        if (!res.ok) throw new Error(res.error.code);
        return res.data.items.filter((i) => ids.includes(i.id));
      };
      expect((await seen("owner")).length).toBe(3);
      const bmItems = await seen("branch_manager");
      expect(bmItems.map((i) => i.branchId)).toEqual([B1]);
      expect(bmItems[0]).toMatchObject({ canDecide: false, canWithdraw: false, studentName: "Học viên mẫu (FAKE)", courseName: COURSE.name, currentAgreedPriceVnd: FEE, status: "pending" });
      const acc = await seen("accountant");
      expect(acc.every((i) => !i.canDecide && !i.canWithdraw)).toBe(true);
      const salesItems = await seen("sales");
      expect(salesItems.map((i) => i.id)).toEqual([ids[0]]);
      await as(tx, "owner");
      const ownerItems = await listDiscountRequests({ tx }, o, { status: "pending" });
      expect(ownerItems.ok && ownerItems.data.items.every((i) => i.canDecide && i.canWithdraw)).toBe(true);
      for (const role of ["hr", "teacher"] as const) {
        await as(tx, role);
        const e = await refused(listDiscountRequests({ tx }, staff(role), {}));
        expect(e.permission).toBe("discount_requests.read");
      }
    });
  });

  it("paging: one statement per page with a cursor", async () => {
    await inRollback(staff("owner"), async (tx) => {
      const ids: string[] = [];
      for (let i = 0; i < 3; i++) {
        const e = await enrol(tx, B1);
        const p = await proposeDiscount({ tx }, staff("owner"), { enrolmentId: e, amountVnd: 1000 + i, reason: REASON });
        if (p.ok) ids.push(p.data.id);
      }
      const first = await listDiscountRequests({ tx }, staff("owner"), { limit: 2, branchId: B1 });
      expect(first.ok && first.data.items).toHaveLength(2);
      expect(first.ok && first.data.nextBefore).toBeTruthy();
      if (!first.ok || !first.data.nextBefore) return;
      const second = await listDiscountRequests({ tx }, staff("owner"), { limit: 2, branchId: B1, before: first.data.nextBefore });
      expect(second.ok && second.data.items.some((i) => first.data.items.some((f) => f.id === i.id))).toBe(false);
      expect(await listDiscountRequests({ tx }, staff("owner"), { before: "nonsense" })).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    });
  });

  it("getPendingDiscounts: every tuition reader of the branch sees the flag, without amount or reason; HR and other centers do not", async () => {
    await inRollback(staff("owner"), async (tx) => {
      const e = await enrol(tx, B2);
      const none = await enrol(tx, B2);
      await as(tx, "owner");
      const p = await proposeDiscount({ tx }, staff("owner"), { enrolmentId: e, amountVnd: 1000, reason: REASON });
      expect(p.ok).toBe(true);
      for (const role of ["owner", "accountant", "sales"] as const) {
        await as(tx, role);
        const m = await getPendingDiscounts(tx, [e, none, e]);
        expect([...m.keys()]).toEqual([e]);
        expect(m.get(e)).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
      }
      for (const role of ["hr", "teacher", "branch_manager"] as const) {
        await as(tx, role);
        expect((await getPendingDiscounts(tx, [e])).size).toBe(0);
      }
      expect((await getPendingDiscounts(tx, [])).size).toBe(0);
      await setRequestContext(tx, staff("owner", B));
      expect((await getPendingDiscounts(tx, [e])).size).toBe(0);
    });
  });

  it("the enrolment screen: who may propose now, and none while one waits", async () => {
    await inRollback(staff("owner"), async (tx) => {
      const own = await enrol(tx, B2, { salesperson: staff("sales").userId });
      const atB1 = await enrol(tx, B1);
      await as(tx, "branch_manager");
      const bm = staff("branch_manager");
      const before = await getEnrolmentDiscountScreen(tx, bm, { id: atB1, branchId: B1, status: "active" });
      expect(before).toMatchObject({ canPropose: true, canOpenApprovals: false, requests: [] });
      expect((await getEnrolmentDiscountScreen(tx, bm, { id: atB1, branchId: B1, status: "finished" })).canPropose).toBe(false);
      await proposeDiscount({ tx }, bm, { enrolmentId: atB1, amountVnd: 1000, reason: REASON });
      const after = await getEnrolmentDiscountScreen(tx, bm, { id: atB1, branchId: B1, status: "active" });
      expect(after.canPropose).toBe(false);
      expect(after.requests).toHaveLength(1);
      await as(tx, "sales");
      expect((await getEnrolmentDiscountScreen(tx, staff("sales"), { id: own, branchId: B2, status: "active" })).canPropose).toBe(false);
      await as(tx, "owner");
      expect((await getEnrolmentDiscountScreen(tx, staff("owner"), { id: atB1, branchId: B1, status: "active" })).canOpenApprovals).toBe(true);
    });
  });
});

describe("describeDiscountLines with a manual line on top of a promotion line", () => {
  it("a copied promotion line shows once next to the manual line (the current revision only)", async () => {
    await inRollback(staff("owner"), async (tx) => {
      const e = await enrol(tx, B1, { agreed: FEE - 100_000 });
      const [promo] = await rows<{ id: string }>(
        tx,
        sql`insert into promotion (tenant_id, name, kind, discount_type, amount_vnd, valid_from, combinable, status, all_courses)
            values (${A.id}, 'Ưu đãi mẫu (FAKE)', 'standard', 'amount', 100000, '2026-01-01', false, 'active', true) returning id`,
      );
      for (const b of [B1, B2]) await tx.execute(sql`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${A.id}, ${promo.id}, ${b})`);
      // Revision 1 carries the promotion line; the manual approval writes revision 2 with the line copied.
      await tx.execute(sql`insert into enrolment_discount (tenant_id, branch_id, enrolment_id, price_revision, promotion_id, amount_vnd) values (${A.id}, ${B1}, ${e}, 1, ${promo.id}, 100000)`);
      await as(tx, "branch_manager");
      const p = await proposeDiscount({ tx }, staff("branch_manager"), { enrolmentId: e, amountVnd: 50_000, reason: REASON });
      if (!p.ok) throw new Error("propose");
      await as(tx, "owner");
      expect((await decideDiscount({ tx }, staff("owner"), { id: p.data.id, version: 1, decision: "approved" })).ok).toBe(true);
      const lines = await describeDiscountLines(tx, [e]);
      // Both lines share the transaction's timestamp here, so compare in a fixed order.
      const sorted = [...lines].sort((a, b) => b.amountVnd - a.amountVnd);
      expect(sorted.map((l) => [l.promotionId !== null, l.discountRequestId !== null, l.amountVnd])).toEqual([
        [true, false, 100_000],
        [false, true, 50_000],
      ]);
      // The reason is visible to the readers of the request, not to HR (who read no tuition lines at all).
      expect(sorted[1].discountRequestReason).toBe(REASON);
      await as(tx, "hr");
      expect(await describeDiscountLines(tx, [e])).toEqual([]);
    });
  });
});
