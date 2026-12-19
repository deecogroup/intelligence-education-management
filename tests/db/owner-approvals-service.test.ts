// The owner's approvals inbox (issue #163): listOwnerApprovals, getOwnerApproval and decideOwnerApproval against the
// seeded database as the APP role. The decisions are the existing functions of each module, so what is tested here is
// the inbox itself: only the owner (every other role: ForbiddenError, which the entry point audits), tenant and branch
// isolation, what the list carries (integers, the key amount, no restricted figure), the delegation (each module's own
// rules still answer: amount above the request, decline without a note, self-approval of a refund, month still open,
// stale version) and the read-only lists added to the refund and payroll services. Every case rolls back.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { buildCommissionStatements } from "@/features/commission-statements/service";
import { proposeDiscount } from "@/features/manual-discounts/service";
import { decideOwnerApproval, getOwnerApproval, listOwnerApprovals } from "@/features/owner-approvals/service";
import { listPayStatementsAwaitingApproval } from "@/features/payroll/service";
import { createPromotion } from "@/features/promotions/service";
import { listPendingRefunds, requestEnrolmentRefund } from "@/features/refunds/service";
import { auditForbidden } from "@/lib/permissions/deny";
import { todayIn } from "@/lib/format/date";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

type Ctx = PermissionContext & { branchIds: string[] };
const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, t = A): Ctx => ({ tenantId: t.id, userId: user(role, t).id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : user(role, t).branchIds });
const OWNER = ctx("owner");
const TODAY = todayIn("Asia/Ho_Chi_Minh");
const ZONE = "Asia/Ho_Chi_Minh";
const COURSE = A.records.courses.find((c) => c.billingUnit === "sessions" && c.branchIds.length === 2)!;
const FEE = COURSE.feeVnd;
const PAY1 = A.records.payments.find((p) => p.branchId === B1)!;
const E1 = A.records.enrolments.find((e) => e.id === PAY1.enrolmentId)!;
const SALES = user("sales").id;
const PERIOD = A.records.pay.periods[1]; // open, drafts of two teachers
const OTHERS = ["branch_manager", "accountant", "hr", "sales", "teacher"] as const;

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
const rows = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };
const dep = (tx: Tx) => ({ tx, discountsEnabled: true });
const must = <T,>(r: { ok: boolean; data?: T; error?: unknown }): T => {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r.data as T;
};
async function refused(fn: () => Promise<unknown>): Promise<ForbiddenError> {
  const e = await fn().then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(ForbiddenError);
  return e as ForbiddenError;
}
async function setSetting(tx: Tx, key: string, value: unknown) {
  await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                       on conflict (tenant_id, key) do update set value = excluded.value`);
}

// ---- fixtures (generated, fake)

/** A new active enrolment at the branch with its revision-1 price, as the owner. */
async function enrol(tx: Tx, branchId: string, name = "Học viên mẫu (FAKE)"): Promise<string> {
  const sid = randomUUID();
  await tx.execute(sql`insert into student (id, tenant_id, branch_id, student_code, status, full_name, date_of_birth)
    values (${sid}, ${A.id}, ${branchId}, ${"MS-" + sid.slice(0, 8)}, 'enrolled', ${name}, (current_date - interval '9 years')::date)`);
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, status)
        values (${A.id}, ${branchId}, ${sid}, ${COURSE.id}, '2027-03-01', 24, 'active') returning id`,
  );
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                       values (${A.id}, ${branchId}, ${e.id}, 1, ${FEE}, ${FEE})`);
  return e.id;
}
/** A pending discount request (branch 1: proposed by its manager, otherwise by the owner); leaves the owner as the caller. */
async function discount(tx: Tx, amount = 300_000, branchId = B1): Promise<string> {
  const e = await enrol(tx, branchId);
  const proposer = branchId === B1 ? ctx("branch_manager") : OWNER;
  await as(tx, proposer);
  const r = await proposeDiscount({ tx }, proposer, { enrolmentId: e, amountVnd: amount, reason: "Anh chị em cùng học (FAKE)" });
  await as(tx, OWNER);
  return must(r).id;
}
/** A requested refund of the seeded enrolment, asked by the accountant; leaves the owner as the caller. */
async function refundRequest(tx: Tx, requester: Ctx = ctx("accountant")): Promise<string> {
  await as(tx, requester);
  const r = await requestEnrolmentRefund({ tx }, requester, {
    enrolmentId: E1.id,
    amountVnd: 300_000,
    priceReleasedVnd: 300_000,
    sessionsReturned: 4,
    endsEnrolment: false,
    effectiveOn: TODAY,
    reason: "Gia đình chuyển nhà (FAKE)",
    method: null,
    paidOn: null,
    idempotencyKey: randomUUID(),
  });
  await as(tx, OWNER);
  return must(r).refundId;
}
async function draftPromotion(tx: Tx, over: Record<string, unknown> = {}) {
  const r = await createPromotion({ tx }, OWNER, {
    status: "draft",
    body: { name: "Ưu đãi thử (mẫu)", kind: "standard", discountType: "percent", percentBp: 1000, amountVnd: null, allCourses: true, courseIds: [], allBranches: false, branchIds: [B1], validFrom: TODAY, validTo: null, combinable: false, usageLimit: null, ...over },
  });
  return must(r);
}
/** The seeded open period, in review. */
async function periodInReview(tx: Tx) {
  await tx.execute(sql`update payroll_period set status = 'in_review', version = version + 1 where id = ${PERIOD.id}::uuid`);
}
async function lastMonthStatement(tx: Tx): Promise<{ id: string; version: number }> {
  const [m] = await rows<{ p: string }>(tx, sql`select to_char(date_trunc('month', now() at time zone ${ZONE}) - interval '1 month', 'YYYY-MM') as p`);
  await tx.execute(sql`delete from commission_statement where status = 'draft'`);
  const sid = randomUUID();
  await tx.execute(sql`insert into student (id, tenant_id, branch_id, student_code, full_name) values (${sid}, ${A.id}, ${B2}, ${"BH-" + sid.slice(0, 8)}, 'Học Viên Bảng Hoa Hồng (Mẫu)')`);
  const course = A.records.courses.find((c) => c.branchIds.includes(B2))!;
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, salesperson_user_id)
        values (${A.id}, ${B2}, ${sid}, ${course.id}, current_date, ${course.sessionCount}, ${SALES}) returning id`,
  );
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                       select ${A.id}, ${B2}, ${e.id}, 1, f.fee_vnd, 10000000 from enrolment en left join course_fee f
                         on f.tenant_id = en.tenant_id and f.course_id = en.course_id and f.branch_id = en.branch_id where en.id = ${e.id}`);
  await tx.execute(
    sql`select payment_id from app_record_payment(${e.id}::uuid, 2000000::bigint, 'cash', ${`${m.p}-15T05:00:00Z`}::timestamptz, ${"Thu muộn (mẫu)"}::text, true, ${randomUUID()}::uuid)`,
  );
  await as(tx, SYSTEM);
  await tx.execute(sql`select * from app_commission_accrue_pending(200::integer)`);
  await as(tx, OWNER);
  const built = must(await buildCommissionStatements({ tx }, OWNER, { month: m.p, branchId: B2 }));
  const mine = built.statements.find((s) => s.salesUserId === SALES)!;
  return { id: mine.statementId, version: mine.version };
}

describe("only the owner (AC: non-owner roles are refused on the list, the detail and every decision)", () => {
  it("every other role gets ForbiddenError for owner_approvals before anything is looked up, even for ids that do not exist", async () => {
    await inRollback(OWNER, async (tx) => {
      for (const role of OTHERS) {
        await as(tx, ctx(role));
        const c = ctx(role);
        expect((await refused(() => listOwnerApprovals(dep(tx), c, {}))).permission).toBe("owner_approvals.read");
        expect((await refused(() => listOwnerApprovals(dep(tx), c, { branchId: B1 }))).permission).toBe("owner_approvals.read");
        expect((await refused(() => getOwnerApproval(dep(tx), c, { type: "discount", id: randomUUID() }))).permission).toBe("owner_approvals.read");
        for (const input of [
          { type: "discount", id: randomUUID(), version: 1, decision: "approved" },
          { type: "refund", id: randomUUID(), approve: false, note: "x" },
          { type: "commission_statement", id: randomUUID(), version: 1 },
          { type: "pay_statement", id: `${randomUUID()}_${randomUUID()}`, parts: [{ statementId: randomUUID(), version: 1 }] },
          { type: "promotion_draft", id: randomUUID(), version: 1 },
          { nonsense: true },
        ]) {
          expect((await refused(() => decideOwnerApproval(dep(tx), c, input))).permission, `${role} ${JSON.stringify(input)}`).toBe("owner_approvals.write");
        }
      }
    });
  });

  it("a refusal is written to the audit log by the entry point's helper (permission.denied, the resource and nothing else)", async () => {
    const e = await inRollback(OWNER, async (tx) => {
      await as(tx, ctx("branch_manager"));
      return refused(() => decideOwnerApproval(dep(tx), ctx("branch_manager"), { type: "discount", id: randomUUID(), version: 1, decision: "approved" }));
    });
    expect(e.reason).toBe("role");
    expect(e.resource).toBe("owner_approvals");
    const ua = `owner-approvals-test-${randomUUID()}`;
    await auditForbidden(e, { ip: null, userAgent: ua });
    const r = await withTenant(OWNER, (tx) => rows<{ data: { permission?: string }; user_id: string }>(tx, sql`select data, actor_user_id::text as user_id from audit_log where action = 'permission.denied' and user_agent = ${ua}`), app.db);
    expect(r).toHaveLength(1);
    expect(r[0].data.permission).toBe("owner_approvals.write");
    expect(r[0].user_id).toBe(ctx("branch_manager").userId);
  });
});

describe("the list", () => {
  it("gathers the five kinds, oldest first, with integer amounts and only the key amount", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const d = await discount(tx, 300_000);
      const f = await refundRequest(tx);
      const p = await draftPromotion(tx);
      await periodInReview(tx);
      const st = await lastMonthStatement(tx);
      const list = must(await listOwnerApprovals(dep(tx), OWNER, {}));
      return { list, ids: { d, f, p: p.promotionId, st: st.id } };
    });
    const { list, ids } = r;
    expect(new Set(list.items.map((i) => i.type))).toEqual(new Set(["discount", "refund", "commission_statement", "pay_statement", "promotion_draft"]));
    expect(list.counts.discount).toBeGreaterThanOrEqual(1);
    expect(list.counts.pay_statement).toBeGreaterThanOrEqual(1);
    const sorted = [...list.items].sort((a, b) => (a.requestedAt < b.requestedAt ? -1 : a.requestedAt > b.requestedAt ? 1 : 0));
    expect(list.items.map((i) => i.id)).toEqual(sorted.map((i) => i.id));
    const discountItem = list.items.find((i) => i.id === ids.d)!;
    expect(discountItem).toMatchObject({ type: "discount", keyAmountVnd: 300_000, branchId: B1, subject: "Học viên mẫu (FAKE)", actions: { approve: true, change: true, decline: true }, href: `/staff/approvals/m/discount/${ids.d}` });
    expect(list.items.find((i) => i.id === ids.f)).toMatchObject({ type: "refund", keyAmountVnd: 300_000, actions: { approve: true, change: false, decline: true } });
    expect(list.items.find((i) => i.id === ids.st)).toMatchObject({ type: "commission_statement", branchId: B2, actions: { approve: true, change: false, decline: false } });
    expect(list.items.find((i) => i.id === ids.p)).toMatchObject({ type: "promotion_draft", keyAmountVnd: null, keyPercentBp: 1000, branchId: B1, actions: { approve: true, change: false, decline: false } });
    const payItem = list.items.find((i) => i.type === "pay_statement")!;
    expect(payItem.id.startsWith(`${PERIOD.id}_`)).toBe(true);
    expect(payItem.actions).toEqual({ approve: true, change: false, decline: false });
    for (const i of list.items) {
      expect(i.keyAmountVnd === null || Number.isSafeInteger(i.keyAmountVnd)).toBe(true);
      // The payload holds the key amount and labels only: no reason text, no balance, no rate.
      expect(Object.keys(i).sort()).toEqual(
        ["actions", "allBranches", "branchCount", "branchId", "branchName", "context", "href", "id", "keyAmountVnd", "keyPercentBp", "requestedAt", "requestedByName", "subject", "type", "version"].sort(),
      );
      expect(JSON.stringify(i)).not.toContain("Anh chị em");
    }
  });

  it("the type filter narrows the items and leaves the counts complete; a branch filter keeps one branch", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const d1 = await discount(tx, 100_000, B1);
      const d2 = await discount(tx, 200_000, B2);
      const refunds = must(await listOwnerApprovals(dep(tx), OWNER, { type: "refund" }));
      const all = must(await listOwnerApprovals(dep(tx), OWNER, {}));
      const atB2 = must(await listOwnerApprovals(dep(tx), OWNER, { branchId: B2 }));
      return { d1, d2, refunds, all, atB2 };
    });
    expect(r.refunds.items.every((i) => i.type === "refund")).toBe(true);
    expect(r.refunds.counts).toEqual(r.all.counts);
    expect(r.atB2.items.map((i) => i.id)).toContain(r.d2);
    expect(r.atB2.items.map((i) => i.id)).not.toContain(r.d1);
    expect(r.atB2.items.every((i) => i.branchId === B2 || i.branchId === null)).toBe(true);
    expect(r.atB2.counts.discount).toBeLessThan(r.all.counts.discount);
  });

  it("a branch of another center is refused (403) and a malformed filter is a validation error", async () => {
    await inRollback(OWNER, async (tx) => {
      const e = await refused(() => listOwnerApprovals(dep(tx), OWNER, { branchId: B.branches[0].id }));
      expect(e.reason).toBe("branch");
      expect(await listOwnerApprovals(dep(tx), OWNER, { type: "nope" })).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    });
  });

  it("discounts are left out while FEATURE_MANUAL_DISCOUNTS is off", async () => {
    await inRollback(OWNER, async (tx) => {
      const d = await discount(tx);
      const off = must(await listOwnerApprovals({ tx, discountsEnabled: false }, OWNER, {}));
      expect(off.items.some((i) => i.id === d)).toBe(false);
      expect(off.counts.discount).toBe(0);
      expect(await getOwnerApproval({ tx, discountsEnabled: false }, OWNER, { type: "discount", id: d })).toMatchObject({ ok: false, error: { code: "not_found" } });
      expect(await decideOwnerApproval({ tx, discountsEnabled: false }, OWNER, { type: "discount", id: d, version: 1, decision: "approved" })).toMatchObject({ ok: false, error: { code: "not_found" } });
    });
  });

  it("another center's waiting items never appear for this center's owner and deciding one is not found", async () => {
    const other = ctx("owner", B);
    const foreign = await inRollback(other, async (tx) => {
      // Center B's own waiting draft promotion.
      const r = await createPromotion({ tx }, other, {
        status: "draft",
        body: { name: "Ưu đãi của trung tâm khác (mẫu)", kind: "standard", discountType: "percent", percentBp: 500, amountVnd: null, allCourses: true, courseIds: [], allBranches: false, branchIds: [B.branches[0].id], validFrom: TODAY, validTo: null, combinable: false, usageLimit: null },
      });
      const list = must(await listOwnerApprovals({ tx, discountsEnabled: true }, other, {}));
      return { id: must(r).promotionId, version: must(r).version, list };
    });
    expect(foreign.list.items.some((i) => i.id === foreign.id)).toBe(true); // visible to its own owner (rolled back after)
    await inRollback(OWNER, async (tx) => {
      const list = must(await listOwnerApprovals(dep(tx), OWNER, {}));
      expect(list.items.some((i) => i.id === foreign.id)).toBe(false);
      expect(await getOwnerApproval(dep(tx), OWNER, { type: "promotion_draft", id: foreign.id })).toMatchObject({ ok: false, error: { code: "not_found" } });
      expect(await decideOwnerApproval(dep(tx), OWNER, { type: "promotion_draft", id: foreign.id, version: foreign.version })).toMatchObject({ ok: false });
    });
  });
});

describe("the detail", () => {
  it("shows the discount with its reason and prices; an unknown or decided id is not found", async () => {
    await inRollback(OWNER, async (tx) => {
      const d = await discount(tx, 300_000);
      const detail = must(await getOwnerApproval(dep(tx), OWNER, { type: "discount", id: d }));
      expect(detail.reason).toBe("Anh chị em cùng học (FAKE)");
      expect(detail.discount).toEqual({ requestedAmountVnd: 300_000, currentPriceVnd: FEE });
      expect(detail.facts.find((f) => f.key === "after")?.value).toBe(FEE - 300_000);
      expect(detail.item.href).toBe(`/staff/approvals/m/discount/${d}`);
      expect(await getOwnerApproval(dep(tx), OWNER, { type: "discount", id: randomUUID() })).toMatchObject({ ok: false, error: { code: "not_found" } });
      expect(await getOwnerApproval(dep(tx), OWNER, { type: "bogus", id: d })).toMatchObject({ ok: false });
      must(await decideOwnerApproval(dep(tx), OWNER, { type: "discount", id: d, version: detail.item.version, decision: "approved" }));
      expect(await getOwnerApproval(dep(tx), OWNER, { type: "discount", id: d })).toMatchObject({ ok: false, error: { code: "not_found" } });
    });
  });

  it("shows a refund without balances or paid figures, a pay item with its period and a promotion with its terms", async () => {
    await inRollback(OWNER, async (tx) => {
      const f = await refundRequest(tx);
      const refund = must(await getOwnerApproval(dep(tx), OWNER, { type: "refund", id: f }));
      expect(refund.reason).toBe("Gia đình chuyển nhà (FAKE)");
      expect(refund.facts.map((x) => x.key)).toEqual(["student", "course", "sessionsReturned", "effectiveOn", "endsEnrolment"]);
      await periodInReview(tx);
      const list = must(await listOwnerApprovals(dep(tx), OWNER, { type: "pay_statement" }));
      const payItem = list.items[0];
      const pay = must(await getOwnerApproval(dep(tx), OWNER, { type: "pay_statement", id: payItem.id }));
      expect(pay.facts.find((x) => x.key === "period")?.value).toBe(`${PERIOD.startsOn}|${PERIOD.endsOn}`);
      const p = await draftPromotion(tx, { discountType: "amount", percentBp: null, amountVnd: 100_000, allCourses: false, courseIds: [COURSE.id], branchIds: [B1] });
      const promo = must(await getOwnerApproval(dep(tx), OWNER, { type: "promotion_draft", id: p.promotionId }));
      expect(promo.item).toMatchObject({ keyAmountVnd: 100_000, keyPercentBp: null });
    });
  });
});

describe("decisions delegate to the module's own function and keep its rules", () => {
  it("discount: approve, approve for less, decline with a note; above the request, no note and a stale version are refused", async () => {
    await inRollback(OWNER, async (tx) => {
      const a = await discount(tx, 300_000);
      const b = await discount(tx, 300_000);
      const c = await discount(tx, 300_000);
      const d = await discount(tx, 300_000);
      const version = (id: string) => rows<{ version: number }>(tx, sql`select version from discount_request where id = ${id}`).then((r) => r[0].version);
      expect(await decideOwnerApproval(dep(tx), OWNER, { type: "discount", id: a, version: await version(a), decision: "approved", amountVnd: 300_001 })).toMatchObject({ ok: false, error: { code: "discount_request.exceeds_requested" } });
      expect(await decideOwnerApproval(dep(tx), OWNER, { type: "discount", id: a, version: await version(a), decision: "declined" })).toMatchObject({ ok: false, error: { code: "discount_request.note_required" } });
      expect(await decideOwnerApproval(dep(tx), OWNER, { type: "discount", id: a, version: 99, decision: "approved" })).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
      const approved = must(await decideOwnerApproval(dep(tx), OWNER, { type: "discount", id: a, version: await version(a), decision: "approved" }));
      expect(approved).toMatchObject({ type: "discount", outcome: "approved", amountVnd: 300_000, requestedAmountVnd: 300_000 });
      const changed = must(await decideOwnerApproval(dep(tx), OWNER, { type: "discount", id: b, version: await version(b), decision: "approved", amountVnd: "200.000" }));
      expect(changed).toMatchObject({ outcome: "changed", amountVnd: 200_000, requestedAmountVnd: 300_000 });
      const declined = must(await decideOwnerApproval(dep(tx), OWNER, { type: "discount", id: c, version: await version(c), decision: "declined", note: "Chưa đủ điều kiện (FAKE)" }));
      expect(declined).toMatchObject({ outcome: "declined", amountVnd: null });
      const [row] = await rows<{ status: string; decided_amount_vnd: string; decision_note: string }>(tx, sql`select status, decided_amount_vnd, decision_note from discount_request where id = ${b}`);
      expect(row).toMatchObject({ status: "approved", decided_amount_vnd: "200000" });
      // The owner's own audit entries are the module's; the note is never in them.
      const [audit] = await rows<{ data: Record<string, unknown> }>(tx, sql`select data from audit_log where action = 'discount_request.declined' and entity_id = ${c}`);
      expect(JSON.stringify(audit.data)).not.toContain("Chưa đủ");
      // What is left waiting is reported for "next task".
      expect(approved.remaining).toBeGreaterThanOrEqual(1);
      // A decided request cannot be decided again.
      expect(await decideOwnerApproval(dep(tx), OWNER, { type: "discount", id: a, version: await version(a), decision: "approved" })).toMatchObject({ ok: false });
      expect(await version(d)).toBe(1);
    });
  });

  it("refund: approve with method and date, decline needs a note; the requester cannot approve their own request", async () => {
    await inRollback(OWNER, async (tx) => {
      const own = await refundRequest(tx, OWNER);
      const self = await getOwnerApproval(dep(tx), OWNER, { type: "refund", id: own });
      expect(must(self).item.actions).toEqual({ approve: false, change: false, decline: true });
      expect(await decideOwnerApproval(dep(tx), OWNER, { type: "refund", id: own, approve: true, method: "cash", paidOn: TODAY })).toMatchObject({ ok: false, error: { code: "refunds.self_approval" } });
      expect(await decideOwnerApproval(dep(tx), OWNER, { type: "refund", id: own, approve: false })).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
      const declined = must(await decideOwnerApproval(dep(tx), OWNER, { type: "refund", id: own, approve: false, note: "Chưa đủ giấy tờ (FAKE)" }));
      expect(declined).toMatchObject({ type: "refund", outcome: "declined", requestedAmountVnd: 300_000 });

      const other = await refundRequest(tx);
      expect(await decideOwnerApproval(dep(tx), OWNER, { type: "refund", id: other, approve: true, method: "cash", paidOn: "2999-01-01" })).toMatchObject({ ok: false, error: { fields: { paidOn: "refunds.date_in_future" } } });
      const approved = must(await decideOwnerApproval(dep(tx), OWNER, { type: "refund", id: other, approve: true, method: "bank_transfer", paidOn: TODAY }));
      expect(approved).toMatchObject({ outcome: "approved", amountVnd: 300_000, method: "bank_transfer", paidOn: TODAY });
      const [row] = await rows<{ status: string; method: string }>(tx, sql`select status, method from refund where id = ${other}`);
      expect(row).toEqual({ status: "approved", method: "bank_transfer" });
      expect(await decideOwnerApproval(dep(tx), OWNER, { type: "refund", id: other, approve: true, method: "cash", paidOn: TODAY })).toMatchObject({ ok: false });
    });
  });

  it("commission statement: a stale version is refused, then it is approved and locked", async () => {
    await inRollback(OWNER, async (tx) => {
      const st = await lastMonthStatement(tx);
      expect(await decideOwnerApproval(dep(tx), OWNER, { type: "commission_statement", id: st.id, version: st.version + 5 })).toMatchObject({ ok: false, error: { code: "commission_statement.stale" } });
      const done = must(await decideOwnerApproval(dep(tx), OWNER, { type: "commission_statement", id: st.id, version: st.version }));
      expect(done).toMatchObject({ type: "commission_statement", outcome: "approved" });
      expect(Number.isSafeInteger(done.amountVnd)).toBe(true);
      const [row] = await rows<{ status: string }>(tx, sql`select status from commission_statement where id = ${st.id}`);
      expect(row.status).toBe("approved");
      expect(await getOwnerApproval(dep(tx), OWNER, { type: "commission_statement", id: st.id })).toMatchObject({ ok: false, error: { code: "not_found" } });
    });
  });

  it("commission statement of a month still open is not in the inbox (the module's month rule)", async () => {
    await inRollback(OWNER, async (tx) => {
      await lastMonthStatement(tx);
      const [m] = await rows<{ t: string }>(tx, sql`select to_char(date_trunc('month', now() at time zone ${ZONE}), 'YYYY-MM') as t`);
      const list = must(await listOwnerApprovals(dep(tx), OWNER, { type: "commission_statement" }));
      expect(list.items.every((i) => i.context !== m.t)).toBe(true);
    });
  });

  it("pay statement: approves every draft part of the period at the branch; a changed part is stale", async () => {
    await inRollback(OWNER, async (tx) => {
      await periodInReview(tx);
      const list = must(await listOwnerApprovals(dep(tx), OWNER, { type: "pay_statement" }));
      const item = list.items.find((i) => i.id.startsWith(PERIOD.id))!;
      expect(item.keyAmountVnd).not.toBeNull();
      const [branchId] = item.id.split("_").slice(1);
      const shown = must(await getOwnerApproval(dep(tx), OWNER, { type: "pay_statement", id: item.id })).payParts!;
      expect(shown.length).toBeGreaterThanOrEqual(1);
      // Any change to a part since the screen loaded makes the decision stale.
      await tx.execute(sql`update pay_statement set version = version + 1 where period_id = ${PERIOD.id}::uuid and branch_id = ${branchId}::uuid`);
      expect(await decideOwnerApproval(dep(tx), OWNER, { type: "pay_statement", id: item.id, parts: shown })).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
      const fresh = must(await getOwnerApproval(dep(tx), OWNER, { type: "pay_statement", id: item.id }));
      const done = must(await decideOwnerApproval(dep(tx), OWNER, { type: "pay_statement", id: item.id, parts: fresh.payParts! }));
      expect(done).toMatchObject({ type: "pay_statement", outcome: "approved", amountVnd: item.keyAmountVnd });
      const left = await rows<{ n: number }>(tx, sql`select count(*)::int as n from pay_statement where period_id = ${PERIOD.id}::uuid and branch_id = ${branchId}::uuid and status = 'draft'`);
      expect(left[0].n).toBe(0);
      expect(await decideOwnerApproval(dep(tx), OWNER, { type: "pay_statement", id: item.id, parts: fresh.payParts! })).toMatchObject({ ok: false, error: { code: "not_found" } });
    });
  });

  it("pay statement: one part discarded, another created and a third adjusted (version sum unchanged) is still stale", async () => {
    await inRollback(OWNER, async (tx) => {
      await periodInReview(tx);
      const list = must(await listOwnerApprovals(dep(tx), OWNER, { type: "pay_statement" }));
      const item = list.items.find((i) => i.id.startsWith(PERIOD.id))!;
      const branchId = item.id.split("_")[1];
      // A second draft part at the branch (the seed has one teacher per branch here).
      const [t0] = await rows<{ id: string }>(tx, sql`insert into teacher (tenant_id, full_name, home_branch_id) values (${A.id}, 'Giáo viên thêm (FAKE)', ${branchId}::uuid) returning id`);
      await tx.execute(sql`insert into pay_statement (tenant_id, branch_id, period_id, teacher_id) values (${A.id}, ${branchId}::uuid, ${PERIOD.id}::uuid, ${t0.id}::uuid)`);
      // Raise every draft part above version 1 first, so what the screen shows already includes it and the
      // adjustment below is always a real bump.
      await tx.execute(sql`update pay_statement set version = 3 where period_id = ${PERIOD.id}::uuid and branch_id = ${branchId}::uuid and status = 'draft'`);
      const shown = must(await getOwnerApproval(dep(tx), OWNER, { type: "pay_statement", id: item.id })).payParts!;
      expect(shown.length).toBeGreaterThanOrEqual(2);
      const [gone, kept] = shown;
      expect(gone.version).toBeGreaterThan(1);
      // Discard one part, create another for a new teacher (version 1), bump a third so the versions still add up.
      const goneVersion = gone.version;
      await tx.execute(sql`delete from pay_statement_line where statement_id = ${gone.statementId}::uuid`);
      await tx.execute(sql`delete from pay_statement where id = ${gone.statementId}::uuid`);
      const [t] = await rows<{ id: string }>(tx, sql`insert into teacher (tenant_id, full_name, home_branch_id) values (${A.id}, 'Giáo viên mới (FAKE)', ${branchId}::uuid) returning id`);
      const [made] = await rows<{ version: number }>(tx, sql`insert into pay_statement (tenant_id, branch_id, period_id, teacher_id) values (${A.id}, ${branchId}::uuid, ${PERIOD.id}::uuid, ${t.id}::uuid) returning version`);
      await tx.execute(sql`update pay_statement set version = version + ${goneVersion - made.version} where id = ${kept.statementId}::uuid`);
      const sum = (ps: { version: number }[]) => ps.reduce((n, p) => n + p.version, 0);
      const now = must(await getOwnerApproval(dep(tx), OWNER, { type: "pay_statement", id: item.id })).payParts!;
      expect(sum(now)).toBe(sum(shown));
      expect(now.map((p) => p.statementId).sort()).not.toEqual(shown.map((p) => p.statementId).sort());
      expect(await decideOwnerApproval(dep(tx), OWNER, { type: "pay_statement", id: item.id, parts: shown })).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
      const left = await rows<{ n: number }>(tx, sql`select count(*)::int as n from pay_statement where period_id = ${PERIOD.id}::uuid and branch_id = ${branchId}::uuid and status = 'draft'`);
      expect(left[0].n).toBe(now.length);
    });
  });

  it("promotion draft: activated by the owner; a stale version is refused", async () => {
    await inRollback(OWNER, async (tx) => {
      const p = await draftPromotion(tx);
      expect(await decideOwnerApproval(dep(tx), OWNER, { type: "promotion_draft", id: p.promotionId, version: p.version + 3 })).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
      const done = must(await decideOwnerApproval(dep(tx), OWNER, { type: "promotion_draft", id: p.promotionId, version: p.version }));
      expect(done).toMatchObject({ type: "promotion_draft", outcome: "activated" });
      const [row] = await rows<{ status: string }>(tx, sql`select status from promotion where id = ${p.promotionId}`);
      expect(row.status).toBe("active");
    });
  });

  it("invalid input is a validation error naming the field, and writes nothing", async () => {
    await inRollback(OWNER, async (tx) => {
      expect(await decideOwnerApproval(dep(tx), OWNER, { type: "discount", id: "not-a-uuid", version: 1, decision: "approved" })).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
      expect(await decideOwnerApproval(dep(tx), OWNER, { type: "discount", id: randomUUID(), version: 1, decision: "approved", amountVnd: -5 })).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { amountVnd: "validation.invalid" } } });
      expect(await decideOwnerApproval(dep(tx), OWNER, { type: "unknown", id: randomUUID() })).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    });
  });
});

describe("the read-only lists added for the inbox", () => {
  it("listPendingRefunds: oldest first with the figures and canDecide per row; a branch manager sees only their branch; HR is refused", async () => {
    await inRollback(OWNER, async (tx) => {
      const f = await refundRequest(tx);
      const owner = must(await listPendingRefunds({ tx }, OWNER, {}));
      expect(owner.total).toBeGreaterThanOrEqual(1);
      expect(owner.items.find((i) => i.id === f)).toMatchObject({ amountVnd: 300_000, canDecide: true, approveBlockedSelf: false, branchId: B1 });
      expect(must(await listPendingRefunds({ tx }, OWNER, { refundId: f })).items).toHaveLength(1);
      await as(tx, ctx("branch_manager"));
      const bm = must(await listPendingRefunds({ tx }, ctx("branch_manager"), {}));
      expect(bm.items.every((i) => i.branchId === B1)).toBe(true);
      await as(tx, ctx("hr"));
      await refused(() => listPendingRefunds({ tx }, ctx("hr"), {}));
      await as(tx, OWNER);
      await setSetting(tx, "refunds.approval_required", false);
      expect(must(await listPendingRefunds({ tx }, OWNER, {})).items.find((i) => i.id === f)?.canDecide).toBe(true);
    });
  });

  it("listPayStatementsAwaitingApproval: only periods in review, one group per period and branch; teachers and sales are refused", async () => {
    await inRollback(OWNER, async (tx) => {
      expect(must(await listPayStatementsAwaitingApproval({ tx }, OWNER, {})).groups.filter((g) => g.periodId === PERIOD.id)).toEqual([]);
      await periodInReview(tx);
      const groups = must(await listPayStatementsAwaitingApproval({ tx }, OWNER, {})).groups.filter((g) => g.periodId === PERIOD.id);
      expect(groups.length).toBeGreaterThanOrEqual(1);
      for (const g of groups) {
        expect(g.parts.length).toBe(g.partCount);
        expect(Number.isSafeInteger(g.totalVnd)).toBe(true);
        expect(g.canApprove).toBe(true);
      }
      await as(tx, ctx("teacher"));
      await refused(() => listPayStatementsAwaitingApproval({ tx }, ctx("teacher"), {}));
      await as(tx, ctx("sales"));
      await refused(() => listPayStatementsAwaitingApproval({ tx }, ctx("sales"), {}));
    });
  });
});
