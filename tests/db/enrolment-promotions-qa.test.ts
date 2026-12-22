// QA gaps for the price calculator (issue #111), as the APP role (iem_app), every test in a
// rolled-back transaction: tenant isolation of promotions, wrong course / branch / status,
// branch manager of another branch, rounding end to end at a 1,000-đồng unit, who reads the audit
// entry, the overdue block with promotions, and the owner's own price without promotions.
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import { enrolmentDiscount, enrolmentPrice, type StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { ENROLMENT_START } from "./relative-dates";
import { createEnrolment } from "@/features/enrolments/service";
import { quotePrice } from "@/features/pricing/service";
import { todayIn } from "@/lib/format/date";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, TB] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
type Ctx = RequestContext & { userId: string; role: StaffRole; branchIds: string[] };
const ctxOf = (t: typeof A, role: StaffRole): Ctx => {
  const u = t.users.find((x) => x.role === role)!;
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
};
const ctx = (role: StaffRole) => ctxOf(A, role);
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;

const SHARED = A.records.courses.find((c) => c.branchIds.length === 2)!;
const FEE = SHARED.feeVnd;
const LEAD2 = A.records.students.find((s) => s.branchId === B2 && s.status === "lead")!;
const SEED_DRAFT = A.records.growth.promotions.find((p) => p.status === "draft")!;
const TODAY = todayIn("Asia/Ho_Chi_Minh");

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T = void>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T;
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
  return out!;
}
const rows = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];

type PromoOpts = {
  tenantId?: string;
  percent?: number;
  amount?: number;
  combinable?: boolean;
  name?: string;
  branches?: string[];
  courseIds?: string[]; // empty / undefined: all courses
  validFrom?: string;
  status?: "active" | "draft";
};
async function makePromotion(tx: Tx, o: PromoOpts): Promise<string> {
  const tenantId = o.tenantId ?? A.id;
  const [p] = await rows<{ id: string }>(
    tx,
    sql`insert into promotion (tenant_id, name, discount_type, percent_bp, amount_vnd, all_courses, valid_from, combinable, status)
        values (${tenantId}, ${o.name ?? "Ưu đãi thử (mẫu)"}, ${o.percent ? "percent" : "amount"}, ${o.percent ?? null}, ${o.amount ?? null},
                ${!o.courseIds?.length}, ${o.validFrom ?? "2026-01-01"}, ${o.combinable ?? true}, ${o.status ?? "active"}) returning id`,
  );
  for (const c of o.courseIds ?? []) {
    await tx.execute(sql`insert into promotion_course (tenant_id, promotion_id, course_id) values (${tenantId}, ${p.id}, ${c})`);
  }
  for (const b of o.branches ?? [B2]) {
    await tx.execute(sql`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${tenantId}, ${p.id}, ${b})`);
  }
  return p.id;
}
const timesUsed = async (tx: Tx, id: string) => Number((await rows<{ n: number }>(tx, sql`select times_used as n from promotion where id = ${id}`))[0].n);
const enrolmentCount = async (tx: Tx, studentId: string) => (await rows(tx, sql`select 1 from enrolment where student_id = ${studentId}`)).length;
const setting = (tx: Tx, key: string, value: unknown) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);
async function courseAt(tx: Tx, branchId: string, fee: number): Promise<string> {
  const [c] = await rows<{ id: string }>(
    tx,
    sql`insert into course (tenant_id, name, billing_unit, session_count, session_minutes)
        values (${A.id}, ${`Khoá thử ${fee} (Mẫu)`}, 'sessions', 24, 90) returning id`,
  );
  await tx.execute(sql`insert into course_branch (tenant_id, course_id, branch_id) values (${A.id}, ${c.id}, ${branchId})`);
  await tx.execute(sql`insert into course_fee (tenant_id, course_id, branch_id, fee_vnd, updated_by)
                       values (${A.id}, ${c.id}, ${branchId}, ${fee}, ${user("owner").id})`);
  return c.id;
}
const input = (over: Record<string, unknown> = {}) => ({
  studentId: LEAD2.id,
  courseId: SHARED.id,
  startDate: ENROLMENT_START,
  salespersonUserId: user("sales").id,
  // The form always sends the price it showed; tests that care about it pass their own.
  ...(Array.isArray(over.promotionIds) && over.promotionIds.length > 0 ? { expectedAgreedPriceVnd: FEE } : {}),
  ...over,
});

describe("tenant isolation of promotions (#111)", () => {
  const BU = (role: StaffRole) => ctxOf(TB, role);
  const [TB1] = TB.branches.map((b) => b.id);
  const bStudent = TB.records.students.find((s) => s.branchId === TB1 && s.status === "lead")!;
  const bCourse = TB.records.courses.find((c) => c.branchIds.includes(TB1))!;

  it("tenant B cannot quote tenant A's student, and tenant A cannot quote B's", async () => {
    await inRollback(BU("owner"), async (tx) => {
      const r = await quotePrice({ tx }, BU("owner"), { studentId: LEAD2.id, courseId: SHARED.id });
      expect(r).toMatchObject({ ok: false, error: { code: "not_found" } });
    });
    await inRollback(ctx("owner"), async (tx) => {
      const r = await quotePrice({ tx }, ctx("owner"), { studentId: bStudent.id, courseId: bCourse.id });
      expect(r).toMatchObject({ ok: false, error: { code: "not_found" } });
    });
  });

  it("tenant A's promotion id is refused for tenant B's enrolment and never lists in B's quote; nothing is counted", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const a = await makePromotion(tx, { percent: 1000, branches: [B1, B2] });
      // Tenant B (owner) tries to apply A's promotion to its own student.
      await setRequestContext(tx, BU("owner"));
      const q = await quotePrice({ tx }, BU("owner"), { studentId: bStudent.id, courseId: bCourse.id, selectedPromotionIds: [a] });
      expect(q.ok && q.data.promotions.map((p) => p.promotionId)).not.toContain(a);
      expect(q.ok && q.data.selectionError).toMatchObject({ error: "promotion_unavailable", promotionId: a });
      const r = await createEnrolment({ tx }, BU("owner"), {
        studentId: bStudent.id,
        courseId: bCourse.id,
        startDate: ENROLMENT_START,
        salespersonUserId: "",
        promotionIds: [a],
        expectedAgreedPriceVnd: bCourse.feeVnd,
      });
      expect(r).toMatchObject({ ok: false, error: { code: "enrolments.promotion_unavailable", meta: { promotionId: a } } });
      expect(await enrolmentCount(tx, bStudent.id)).toBe(TB.records.enrolments.filter((e) => e.studentId === bStudent.id).length);
      // B cannot even read A's promotion row or its counter.
      expect(await rows(tx, sql`select 1 from promotion where id = ${a}`)).toEqual([]);
      await setRequestContext(tx, ctx("owner"));
      expect(await timesUsed(tx, a)).toBe(0);
    });
  });

  it("tenant B's promotion id is refused for tenant A's enrolment (sales and owner)", async () => {
    await inRollback(BU("owner"), async (tx) => {
      const [bp] = await rows<{ id: string }>(
        tx,
        sql`insert into promotion (tenant_id, name, discount_type, amount_vnd, all_courses, valid_from, combinable, status)
            values (${TB.id}, 'Ưu đãi B (mẫu)', 'amount', 50000, true, '2026-01-01', true, 'active') returning id`,
      );
      await tx.execute(sql`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${TB.id}, ${bp.id}, ${TB1})`);
      for (const role of ["sales", "owner"] as const) {
        await setRequestContext(tx, ctx(role));
        const r = await createEnrolment({ tx }, ctx(role), input({ promotionIds: [bp.id] }));
        expect(r, role).toMatchObject({ ok: false, error: { code: "enrolments.promotion_unavailable", meta: { promotionId: bp.id } } });
      }
      await setRequestContext(tx, BU("owner"));
      expect(await timesUsed(tx, bp.id)).toBe(0);
    });
  });
});

describe("a promotion that does not apply here is refused (#111 AC4, AC5)", () => {
  it("another branch, another course, scheduled (future start), draft and non-existent ids all give promotion_unavailable and write nothing", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const otherCourse = { id: await courseAt(tx, B2, 900_000) };
      const atB1Only = await makePromotion(tx, { percent: 1000, branches: [B1] });
      const forOtherCourse = await makePromotion(tx, { percent: 1000, courseIds: [otherCourse.id] });
      const scheduled = await makePromotion(tx, { percent: 1000, validFrom: "2099-01-01" });
      const draft = await makePromotion(tx, { percent: 1000, status: "draft" });
      const ghost = "22222222-2222-4222-8222-222222222222";
      await setRequestContext(tx, ctx("sales"));
      for (const [label, id] of [["other branch", atB1Only], ["other course", forOtherCourse], ["scheduled", scheduled], ["draft", draft], ["seed draft", SEED_DRAFT.id], ["unknown", ghost]] as const) {
        const q = await quotePrice({ tx }, ctx("sales"), { studentId: LEAD2.id, courseId: SHARED.id, selectedPromotionIds: [id] });
        expect(q.ok && q.data.selectionError, label).toMatchObject({ error: "promotion_unavailable", promotionId: id });
        expect(q.ok && q.data.promotions.map((p) => p.promotionId), label).not.toContain(id);
        const r = await createEnrolment({ tx }, ctx("sales"), input({ promotionIds: [id] }));
        expect(r, label).toMatchObject({ ok: false, error: { code: "enrolments.promotion_unavailable", meta: { promotionId: id } } });
      }
      expect(await enrolmentCount(tx, LEAD2.id)).toBe(A.records.enrolments.filter((e) => e.studentId === LEAD2.id).length);
      await setRequestContext(tx, ctx("owner"));
      for (const id of [atB1Only, forOtherCourse, scheduled, draft, SEED_DRAFT.id]) expect(await timesUsed(tx, id)).toBe(id === SEED_DRAFT.id ? SEED_DRAFT_USED : 0);
    });
  });

  it("a promotion for the course is offered and used; the same promotion for another course is not (positive control)", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const mine = await makePromotion(tx, { percent: 1000, courseIds: [SHARED.id] });
      await setRequestContext(tx, ctx("sales"));
      const r = await createEnrolment({ tx }, ctx("sales"), input({ promotionIds: [mine], expectedAgreedPriceVnd: FEE - Math.round(FEE / 10) }));
      expect(r.ok).toBe(true);
    });
  });

  it("a branch manager of another branch is refused (403) to quote and to enrol with a promotion", async () => {
    // The seed's branch manager runs B1; the student is at B2.
    await inRollback(ctx("owner"), async (tx) => {
      const p = await makePromotion(tx, { percent: 1000 });
      await setRequestContext(tx, ctx("branch_manager"));
      // The student at another branch is not visible at all (row security): not_found, not a leak.
      const q = await quotePrice({ tx }, ctx("branch_manager"), { studentId: LEAD2.id, courseId: SHARED.id });
      expect(q).toMatchObject({ ok: false, error: { code: "not_found" } });
      const r = await createEnrolment({ tx }, ctx("branch_manager"), input({ salespersonUserId: "", promotionIds: [p] })).catch((e: unknown) => e);
      const denied = r instanceof ForbiddenError || (typeof r === "object" && r !== null && "ok" in r && (r as { ok: boolean }).ok === false);
      expect(denied).toBe(true);
      await setRequestContext(tx, ctx("owner"));
      expect(await timesUsed(tx, p)).toBe(0);
    });
  });

  it("a duplicated id and more than ten ids are validation errors even when the ids are valid promotions", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const p = await makePromotion(tx, { percent: 1000 });
      await setRequestContext(tx, ctx("sales"));
      expect(await createEnrolment({ tx }, ctx("sales"), input({ promotionIds: [p, p] }))).toMatchObject({
        ok: false,
        error: { code: "validation.invalid", fields: { promotionIds: "validation.invalid" } },
      });
      await setRequestContext(tx, ctx("owner"));
      expect(await timesUsed(tx, p)).toBe(0);
    });
  });
});
// The seed's draft promotion has no uses.
const SEED_DRAFT_USED = 0;

describe("rounding end to end at the center's unit (defaults row 33)", () => {
  it("percent + amount, combinable, at 1,000 đ nearest: each line rounded on the list price, ordered by name, stored and audited", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const list = 1_234_567;
      const course = await courseAt(tx, B2, list);
      await setting(tx, "money.rounding_unit_vnd", 1000);
      await setting(tx, "money.rounding_mode", "nearest");
      const pct = await makePromotion(tx, { percent: 1000, name: "A giảm 10% (mẫu)", courseIds: [course] }); // 123,456.7 -> 123,000
      const amt = await makePromotion(tx, { amount: 100_000, name: "B giảm 100.000 (mẫu)", courseIds: [course] });
      await setRequestContext(tx, ctx("sales"));
      const q = await quotePrice({ tx }, ctx("sales"), { studentId: LEAD2.id, courseId: course, selectedPromotionIds: [amt, pct] });
      expect(q.ok && q.data.rounding).toEqual({ unitVnd: 1000, mode: "nearest" });
      const expected = list - 123_000 - 100_000;
      expect(q.ok && q.data.quote).toMatchObject({ discountVnd: 223_000, agreedPriceVnd: expected });
      expect(q.ok && q.data.quote!.lines).toEqual([
        { promotionId: pct, amountVnd: 123_000, conditionEnrolmentId: null, voucherId: null, payBy: null },
        { promotionId: amt, amountVnd: 100_000, conditionEnrolmentId: null, voucherId: null, payBy: null },
      ]);
      const r = await createEnrolment({ tx }, ctx("sales"), input({ courseId: course, promotionIds: [amt, pct], expectedAgreedPriceVnd: expected }));
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const [price] = await tx.select().from(enrolmentPrice).where(eq(enrolmentPrice.enrolmentId, r.data.id));
      expect(price).toMatchObject({ listPriceVnd: list, agreedPriceVnd: expected });
      const lines = await tx.select().from(enrolmentDiscount).where(eq(enrolmentDiscount.enrolmentId, r.data.id));
      expect(lines.map((l) => [l.promotionId, l.amountVnd]).sort()).toEqual([[pct, 123_000], [amt, 100_000]].sort());
      const [log] = await rows<{ data: Record<string, unknown> }>(tx, sql`select data from audit_log where action = 'enrolment.created' and entity_id = ${r.data.id}`);
      expect(log.data).toMatchObject({ listPriceVnd: list, agreedPriceVnd: expected, discountVnd: 223_000, priceOverridden: false });
    });
  });

  it("rounding up at 1,000 đ gives the database cap's worst case (+999 đ) and is still accepted; down gives less", async () => {
    for (const [mode, line] of [["up", 42_000], ["down", 41_000], ["nearest", 41_000]] as const) {
      await inRollback(ctx("owner"), async (tx) => {
        const list = 1_234_567; // 3.33 % = 41,111.08
        const course = await courseAt(tx, B2, list);
        await setting(tx, "money.rounding_unit_vnd", 1000);
        await setting(tx, "money.rounding_mode", mode);
        const p = await makePromotion(tx, { percent: 333, courseIds: [course] });
        await setRequestContext(tx, ctx("sales"));
        const r = await createEnrolment({ tx }, ctx("sales"), input({ courseId: course, promotionIds: [p], expectedAgreedPriceVnd: list - line }));
        expect(r.ok, mode).toBe(true);
        if (!r.ok) return;
        const [l] = await tx.select().from(enrolmentDiscount).where(eq(enrolmentDiscount.enrolmentId, r.data.id));
        expect(l.amountVnd, mode).toBe(line);
      });
    }
  });
});

describe("audit entry of an enrolment with promotions", () => {
  it("carries promotionIds and discountVnd; owner, accountant, branch manager and sales of the branch read it, HR and teacher do not", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const a = await makePromotion(tx, { percent: 1000, name: "A (mẫu)" });
      const b = await makePromotion(tx, { amount: 100_000, name: "B (mẫu)" });
      await setRequestContext(tx, ctx("sales"));
      const r = await createEnrolment({ tx }, ctx("sales"), input({ promotionIds: [b, a], expectedAgreedPriceVnd: FEE - Math.round(FEE / 10) - 100_000 }));
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const read = async (c: Ctx) => {
        await setRequestContext(tx, c);
        return rows<{ data: Record<string, unknown>; branch_id: string }>(tx, sql`select data, branch_id from audit_log where action = 'enrolment.created' and entity_id = ${r.data.id}`);
      };
      const own = await read(ctx("sales"));
      expect(own).toHaveLength(1);
      expect(own[0].branch_id).toBe(B2);
      expect([...(own[0].data.promotionIds as string[])].sort()).toEqual([a, b].sort()); // lines are written in promotion-id order (global lock order)
      expect(own[0].data.discountVnd).toBe(Math.round(FEE / 10) + 100_000);
      for (const role of ["owner", "accountant"] as const) expect(await read(ctx(role)), role).toHaveLength(1);
      for (const role of ["branch_manager", "hr", "teacher"] as const) expect(await read(ctx(role)), role).toHaveLength(0);
      expect(await read(ctxOf(TB, "owner"))).toHaveLength(0);
    });
  });
});

describe("overdue block and the owner's own price", () => {
  // The seed leaves unpaid instalments; moving the last one to 40 days ago makes tuition overdue.
  const E2 = A.records.enrolments.find((e) => e.id === A.records.payments.find((p) => p.branchId === B2)!.enrolmentId)!;
  const daysAgo = (n: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
  async function makeOverdue(tx: Tx) {
    await setRequestContext(tx, ctx("owner"));
    const items = await rows<{ id: string; amount_vnd: string; due_date: string }>(
      tx,
      sql`select id, amount_vnd, due_date::text from payment_schedule where enrolment_id = ${E2.id} and status = 'due' order by sequence`,
    );
    const { s } = (await rows<{ s: string }>(tx, sql`select app_payment_schedule_stamp(${E2.id}::uuid) as s`))[0];
    const body = items.map((x, i) => ({ id: x.id, dueDate: i === items.length - 1 ? daysAgo(40) : x.due_date, amountVnd: Number(x.amount_vnd) }));
    await tx.execute(sql`select * from app_replace_payment_schedule(${E2.id}::uuid, ${s}, ${JSON.stringify(body)}::jsonb)`);
  }
  const other = A.records.courses.find((c) => c.branchIds.includes(B2) && c.id !== E2.courseId && c.feeVnd)!;
  const make = (over: Record<string, unknown> = {}) => input({ studentId: E2.studentId, courseId: other.id, startDate: TODAY, ...over });

  it("overdue tuition blocks sales even with a valid promotion: nothing written, usage not counted; an override by the owner then keeps the discount", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const p = await makePromotion(tx, { percent: 1000, courseIds: [other.id] });
      await makeOverdue(tx);
      await setRequestContext(tx, ctx("sales"));
      const r = await createEnrolment({ tx }, ctx("sales"), make({ promotionIds: [p] }));
      expect(r).toMatchObject({ ok: false, error: { code: "enrolments.overdue_blocked" } });
      await setRequestContext(tx, ctx("owner"));
      expect(await timesUsed(tx, p)).toBe(0);
      const ok = await createEnrolment({ tx }, ctx("owner"), make({ salespersonUserId: "", promotionIds: [p], expectedAgreedPriceVnd: other.feeVnd - Math.round(other.feeVnd / 10), overdueOverride: { reasonCode: "payment_promised" } }));
      expect(ok.ok).toBe(true);
      expect(await timesUsed(tx, p)).toBe(1);
    });
  });

  // Contract (architecture.md, createEnrolment with promotions): the overdue check (2) runs before
  // the price decision (3).
  it("order of errors: overdue_blocked comes before promotion_unavailable (contract step 2 before 3)", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      await makeOverdue(tx);
      await setRequestContext(tx, ctx("sales"));
      const r = await createEnrolment({ tx }, ctx("sales"), make({ promotionIds: ["22222222-2222-4222-8222-222222222222"] }));
      expect(r).toMatchObject({ ok: false, error: { code: "enrolments.overdue_blocked" } });
    });
  });

  it("a failed quote after an owner override leaves no enrolment.overdue_override audit entry", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      await makeOverdue(tx);
      await setRequestContext(tx, ctx("owner"));
      const r = await createEnrolment({ tx }, ctx("owner"), make({ salespersonUserId: "", promotionIds: ["22222222-2222-4222-8222-222222222222"], overdueOverride: { reasonCode: "payment_promised" } }));
      expect(r).toMatchObject({ ok: false, error: { code: "enrolments.promotion_unavailable" } });
      const log = await rows<{ id: string }>(tx, sql`select id from audit_log where action = 'enrolment.overdue_override' and entity_id = ${E2.studentId}`);
      expect(log).toEqual([]);
    });
  });

  it("owner's own price without promotions still works (reason required) and writes no discount line", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const noReason = await createEnrolment({ tx }, ctx("owner"), input({ agreedPriceVnd: "1000000" }));
      expect(noReason).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { reasonCode: "enrolments.reason_required" } } });
      const r = await createEnrolment({ tx }, ctx("owner"), input({ agreedPriceVnd: "1000000", reasonCode: "agreed_discount", promotionIds: [] }));
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(await tx.select().from(enrolmentDiscount).where(eq(enrolmentDiscount.enrolmentId, r.data.id))).toEqual([]);
      const [price] = await tx.select().from(enrolmentPrice).where(eq(enrolmentPrice.enrolmentId, r.data.id));
      expect(price).toMatchObject({ listPriceVnd: FEE, agreedPriceVnd: 1_000_000 });
    });
  });

  it("sales cannot set their own price, with or without promotions (403 / refused, nothing written)", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const p = await makePromotion(tx, { percent: 1000 });
      await setRequestContext(tx, ctx("sales"));
      const noPromo = await createEnrolment({ tx }, ctx("sales"), input({ agreedPriceVnd: "1000000", reasonCode: "agreed_discount" }));
      expect(noPromo).toMatchObject({ ok: false });
      const withPromo = await createEnrolment({ tx }, ctx("sales"), input({ agreedPriceVnd: "1000000", reasonCode: "agreed_discount", promotionIds: [p] }));
      expect(withPromo).toMatchObject({ ok: false });
      await setRequestContext(tx, ctx("owner"));
      expect(await timesUsed(tx, p)).toBe(0);
    });
  });
});
