// The price calculator and enrolments with promotions (issue #111): quotePrice and createEnrolment
// against the seeded database as the APP role (iem_app). Every test runs in a transaction that is
// rolled back; promotions are made as the owner inside it, then the context switches to the role
// under test.
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import { enrolmentDiscount, enrolmentPrice, type StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { ENROLMENT_START } from "./relative-dates";
import { createEnrolment } from "@/features/enrolments/service";
import { quotePrice } from "@/features/pricing/service";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole): RequestContext & { userId: string; role: StaffRole; branchIds: string[] } => ({
  tenantId: A.id,
  userId: user(role).id,
  role,
  branchIds: role === "owner" ? A.branches.map((b) => b.id) : user(role).branchIds,
});

const SHARED = A.records.courses.find((c) => c.branchIds.length === 2)!;
const FEE = SHARED.feeVnd;
const LEAD1 = A.records.students.find((s) => s.branchId === B1 && s.status === "lead")!;
const LEADS2 = A.records.students.filter((s) => s.branchId === B2 && s.status === "lead");
const SEED_PROMO = A.records.growth.promotions.find((p) => p.status === "active")!; // 200,000 đ, not combinable, both branches

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback(role: StaffRole, fn: (tx: Tx) => Promise<void>): Promise<void> {
  await withTenant(
    ctx(role),
    async (tx) => {
      await fn(tx);
      throw new Rollback();
    },
    app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
}

const rows = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];

/** As the owner: an active promotion for all courses at the branches (percent in basis points, or an amount). */
async function makePromotion(
  tx: Tx,
  o: { percent?: number; amount?: number; combinable?: boolean; limit?: number | null; branches?: string[]; name?: string },
): Promise<string> {
  const [p] = await rows<{ id: string }>(
    tx,
    sql`insert into promotion (tenant_id, name, discount_type, percent_bp, amount_vnd, all_courses, valid_from, combinable, usage_limit, status)
        values (${A.id}, ${o.name ?? "Ưu đãi thử (mẫu)"}, ${o.percent ? "percent" : "amount"}, ${o.percent ?? null}, ${o.amount ?? null}, true,
                '2026-01-01', ${o.combinable ?? true}, ${o.limit ?? null}, 'active') returning id`,
  );
  for (const b of o.branches ?? [B2]) {
    await tx.execute(sql`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${A.id}, ${p.id}, ${b})`);
  }
  return p.id;
}
const timesUsed = async (tx: Tx, id: string) => Number((await rows<{ n: number }>(tx, sql`select times_used as n from promotion where id = ${id}`))[0].n);

const input = (over: Record<string, unknown> = {}) => ({
  studentId: LEADS2[0].id,
  courseId: SHARED.id,
  startDate: ENROLMENT_START,
  salespersonUserId: user("sales").id,
  // The form always sends the price it showed; tests that care about it pass their own.
  ...(Array.isArray(over.promotionIds) && over.promotionIds.length > 0 ? { expectedAgreedPriceVnd: FEE } : {}),
  ...over,
});
const auditOf = (tx: Tx, id: string) =>
  rows<{ data: Record<string, unknown> }>(tx, sql`select data from audit_log where action = 'enrolment.created' and entity_id = ${id}`);

describe("quotePrice (AC1, AC6)", () => {
  it("lists the fee and the promotions valid today at the student's branch, with amounts", async () => {
    await inRollback("owner", async (tx) => {
      const pct = await makePromotion(tx, { percent: 1000, name: "Giảm 10% (mẫu)" });
      await setRequestContext(tx, ctx("sales"));
      const r = await quotePrice({ tx }, ctx("sales"), { studentId: LEADS2[0].id, courseId: SHARED.id });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const q = r.data;
      expect(q).toMatchObject({ studentId: LEADS2[0].id, branchId: B2, courseId: SHARED.id, feeVnd: FEE, selectionError: null });
      expect(q.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(q.rounding).toEqual({ unitVnd: 1, mode: "nearest" });
      const ids = q.promotions.map((p) => p.promotionId);
      expect(ids).toContain(pct);
      expect(ids).toContain(SEED_PROMO.id);
      expect(q.quote!.options.find((o) => o.promotionId === pct)!.valueVnd).toBe(Math.round(FEE / 10));
      expect(q.quote!.options.find((o) => o.promotionId === SEED_PROMO.id)!.valueVnd).toBe(200_000);
      expect(q.quote!.agreedPriceVnd).toBe(FEE);
    });
  });

  it("a ticked set gives the final price; an invalid set is answered with the valid part and the reason", async () => {
    await inRollback("owner", async (tx) => {
      const a = await makePromotion(tx, { percent: 1000 });
      await setRequestContext(tx, ctx("sales"));
      const both = await quotePrice({ tx }, ctx("sales"), { studentId: LEADS2[0].id, courseId: SHARED.id, selectedPromotionIds: [a, SEED_PROMO.id] });
      expect(both.ok && both.data.selectionError).toMatchObject({ error: "not_combinable", promotionId: SEED_PROMO.id });
      expect(both.ok && both.data.quote!.lines.map((l) => l.promotionId)).toEqual([a]);
      const gone = await quotePrice({ tx }, ctx("sales"), { studentId: LEADS2[0].id, courseId: SHARED.id, selectedPromotionIds: ["11111111-1111-4111-8111-111111111111"] });
      expect(gone.ok && gone.data.selectionError).toMatchObject({ error: "promotion_unavailable" });
      expect(gone.ok && gone.data.quote!.discountVnd).toBe(0);
    });
  });

  it("owner, branch manager and sales of the branch may ask", async () => {
    for (const [role, student] of [["owner", LEADS2[0]], ["branch_manager", LEAD1], ["sales", LEADS2[0]]] as const) {
      await inRollback(role, async (tx) => {
        const r = await quotePrice({ tx }, ctx(role), { studentId: student.id, courseId: SHARED.id });
        expect(r.ok, role).toBe(true);
      });
    }
  });

  it("HR, teachers and the accountant get an audited 403 (AC6, defaults row 203)", async () => {
    for (const role of ["hr", "teacher", "accountant"] as const) {
      await inRollback(role, async (tx) => {
        await expect(quotePrice({ tx }, ctx(role), { studentId: LEAD1.id, courseId: SHARED.id }), role).rejects.toBeInstanceOf(ForbiddenError);
      });
    }
  });

  it("a student of another branch is not found; a course not offered there is refused", async () => {
    await inRollback("sales", async (tx) => {
      const r = await quotePrice({ tx }, ctx("sales"), { studentId: LEAD1.id, courseId: SHARED.id });
      expect(r).toMatchObject({ ok: false, error: { code: "not_found" } });
      const other = A.records.courses.find((c) => !c.branchIds.includes(B2))!;
      const r2 = await quotePrice({ tx }, ctx("sales"), { studentId: LEADS2[0].id, courseId: other.id });
      expect(r2).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { courseId: "enrolments.course_not_offered" } } });
    });
  });
});

describe("createEnrolment with promotions (AC3, AC4, AC5)", () => {
  it("sales saves with promotions: price revision, one discount line each, usage counts up, audit (AC4)", async () => {
    await inRollback("owner", async (tx) => {
      const a = await makePromotion(tx, { percent: 1000 });
      const b = await makePromotion(tx, { amount: 100_000 });
      const before = [await timesUsed(tx, a), await timesUsed(tx, b)];
      await setRequestContext(tx, ctx("sales"));
      const expected = FEE - Math.round(FEE / 10) - 100_000;
      const r = await createEnrolment({ tx }, ctx("sales"), input({ promotionIds: [b, a], expectedAgreedPriceVnd: expected }));
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const [price] = await tx.select().from(enrolmentPrice).where(eq(enrolmentPrice.enrolmentId, r.data.id));
      expect(price).toMatchObject({ revision: 1, listPriceVnd: FEE, agreedPriceVnd: expected });
      const lines = await tx.select().from(enrolmentDiscount).where(eq(enrolmentDiscount.enrolmentId, r.data.id));
      expect(lines.map((l) => [l.promotionId, l.amountVnd]).sort()).toEqual(
        [[a, Math.round(FEE / 10)], [b, 100_000]].sort(),
      );
      expect([await timesUsed(tx, a), await timesUsed(tx, b)]).toEqual([before[0] + 1, before[1] + 1]);
      const [log] = await auditOf(tx, r.data.id);
      expect(log.data).toMatchObject({ listPriceVnd: FEE, agreedPriceVnd: expected, discountVnd: Math.round(FEE / 10) + 100_000, priceOverridden: false });
      expect((log.data.promotionIds as string[]).sort()).toEqual([a, b].sort());
    });
  });

  it("the owner and a branch manager save with a promotion too", async () => {
    for (const [role, student, branch] of [["owner", LEADS2[0], B2], ["branch_manager", LEAD1, B1]] as const) {
      await inRollback("owner", async (tx) => {
        const p = await makePromotion(tx, { percent: 500, branches: [branch] });
        await setRequestContext(tx, ctx(role));
        const r = await createEnrolment({ tx }, ctx(role), input({ studentId: student.id, salespersonUserId: "", promotionIds: [p], expectedAgreedPriceVnd: FEE - Math.round(FEE / 20) }));
        expect(r.ok, role).toBe(true);
        expect(await timesUsed(tx, p)).toBe(1);
      });
    }
  });

  it("no promotion: the fee, an empty list and 0 discount in the audit; an expected price equal to the fee passes", async () => {
    await inRollback("sales", async (tx) => {
      const r = await createEnrolment({ tx }, ctx("sales"), input({ expectedAgreedPriceVnd: FEE }));
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const [log] = await auditOf(tx, r.data.id);
      expect(log.data).toMatchObject({ promotionIds: [], discountVnd: 0, agreedPriceVnd: FEE });
    });
  });

  it("promotions without an expected price are refused as validation.invalid on that field", async () => {
    await inRollback("owner", async (tx) => {
      const p = await makePromotion(tx, { percent: 1000 });
      await setRequestContext(tx, ctx("sales"));
      const r = await createEnrolment({ tx }, ctx("sales"), input({ promotionIds: [p], expectedAgreedPriceVnd: undefined }));
      expect(r).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { expectedAgreedPriceVnd: "validation.invalid" } } });
    });
  });

  it("a different expected price is quote_changed with the new price, and nothing is written (never a price the user did not see)", async () => {
    await inRollback("owner", async (tx) => {
      const p = await makePromotion(tx, { percent: 1000 });
      await setRequestContext(tx, ctx("sales"));
      const r = await createEnrolment({ tx }, ctx("sales"), input({ promotionIds: [p], expectedAgreedPriceVnd: FEE }));
      expect(r).toMatchObject({ ok: false, error: { code: "enrolments.quote_changed", meta: { agreedPriceVnd: FEE - Math.round(FEE / 10) } } });
      expect(await rows(tx, sql`select 1 from enrolment where student_id = ${LEADS2[0].id}`)).toHaveLength(
        A.records.enrolments.filter((e) => e.studentId === LEADS2[0].id).length,
      );
      expect(await timesUsed(tx, p)).toBe(0);
    });
  });

  it("expired between opening and saving: promotion_unavailable, nothing written, and the quote no longer lists it (AC5)", async () => {
    await inRollback("owner", async (tx) => {
      const p = await makePromotion(tx, { percent: 1000 });
      await setRequestContext(tx, ctx("sales"));
      const shown = await quotePrice({ tx }, ctx("sales"), { studentId: LEADS2[0].id, courseId: SHARED.id });
      expect(shown.ok && shown.data.promotions.map((x) => x.promotionId)).toContain(p);
      await setRequestContext(tx, ctx("owner"));
      await tx.execute(sql`update promotion set valid_to = (now() at time zone 'Asia/Ho_Chi_Minh')::date - 1, version = version + 1 where id = ${p}`);
      await setRequestContext(tx, ctx("sales"));
      const r = await createEnrolment({ tx }, ctx("sales"), input({ promotionIds: [p] }));
      expect(r).toMatchObject({ ok: false, error: { code: "enrolments.promotion_unavailable", meta: { promotionId: p } } });
      expect(await timesUsed(tx, p)).toBe(0);
      const fresh = await quotePrice({ tx }, ctx("sales"), { studentId: LEADS2[0].id, courseId: SHARED.id, selectedPromotionIds: [p] });
      expect(fresh.ok && fresh.data.promotions.map((x) => x.promotionId)).not.toContain(p);
      expect(fresh.ok && fresh.data.selectionError).toMatchObject({ error: "promotion_unavailable" });
    });
  });

  it("the last use: taken by the first enrolment, the second gets promotion_unavailable", async () => {
    await inRollback("owner", async (tx) => {
      const p = await makePromotion(tx, { percent: 1000, limit: 1 });
      await setRequestContext(tx, ctx("sales"));
      const first = await createEnrolment({ tx }, ctx("sales"), input({ promotionIds: [p], expectedAgreedPriceVnd: FEE - Math.round(FEE / 10) }));
      expect(first.ok).toBe(true);
      const second = await createEnrolment({ tx }, ctx("sales"), input({ overrideDuplicate: true, promotionIds: [p] }));
      expect(second).toMatchObject({ ok: false, error: { code: "enrolments.promotion_unavailable" } });
      expect(await timesUsed(tx, p)).toBe(1);
    });
  });

  it("promotions that cannot be combined are refused (promotions_not_combinable)", async () => {
    await inRollback("sales", async (tx) => {
      const r = await createEnrolment({ tx }, ctx("sales"), input({ promotionIds: [SEED_PROMO.id, SEED_PROMO.id] }));
      expect(r).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { promotionIds: "validation.invalid" } } });
    });
    await inRollback("owner", async (tx) => {
      const a = await makePromotion(tx, { percent: 1000 });
      await setRequestContext(tx, ctx("sales"));
      const r = await createEnrolment({ tx }, ctx("sales"), input({ promotionIds: [a, SEED_PROMO.id] }));
      expect(r).toMatchObject({ ok: false, error: { code: "enrolments.promotions_not_combinable" } });
    });
  });

  it("clamps to 0: the last of two combinable amounts is cut to what is left; a third one is refused", async () => {
    await inRollback("owner", async (tx) => {
      // Lines follow the list order (ending soonest, then name), so the names fix the order.
      const a = await makePromotion(tx, { amount: 100_000, name: "A ưu đãi (mẫu)" });
      const b = await makePromotion(tx, { amount: FEE, name: "B ưu đãi (mẫu)" });
      const c = await makePromotion(tx, { amount: 50_000, name: "C ưu đãi (mẫu)" });
      await setRequestContext(tx, ctx("sales"));
      const refused = await createEnrolment({ tx }, ctx("sales"), input({ promotionIds: [a, b, c] }));
      expect(refused).toMatchObject({ ok: false, error: { code: "enrolments.promotion_unavailable", meta: { promotionId: c } } }); // nothing_left
      const r = await createEnrolment({ tx }, ctx("sales"), input({ promotionIds: [b, a], expectedAgreedPriceVnd: 0 }));
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const lines = await tx.select().from(enrolmentDiscount).where(eq(enrolmentDiscount.enrolmentId, r.data.id));
      expect(lines.map((l) => [l.promotionId, l.amountVnd]).sort()).toEqual([[a, 100_000], [b, FEE - 100_000]].sort());
      const [price] = await tx.select().from(enrolmentPrice).where(eq(enrolmentPrice.enrolmentId, r.data.id));
      expect(price.agreedPriceVnd).toBe(0);
    });
  });

  it("the owner's own price takes no promotion (override_with_promotions); an equal price counts as no override", async () => {
    await inRollback("owner", async (tx) => {
      const p = await makePromotion(tx, { percent: 1000 });
      const bad = await createEnrolment({ tx }, ctx("owner"), input({ promotionIds: [p], agreedPriceVnd: "1000000", reasonCode: "agreed_discount" }));
      expect(bad).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { agreedPriceVnd: "enrolments.override_with_promotions" } } });
      const same = await createEnrolment({ tx }, ctx("owner"), input({ overrideDuplicate: true, promotionIds: [p], agreedPriceVnd: String(FEE), expectedAgreedPriceVnd: FEE - Math.round(FEE / 10) }));
      expect(same.ok).toBe(true);
      const typed = await createEnrolment({ tx }, ctx("owner"), input({ overrideDuplicate: true, agreedPriceVnd: "1000000", reasonCode: "agreed_discount" }));
      expect(typed.ok).toBe(true);
      if (!typed.ok) return;
      const [log] = await auditOf(tx, typed.data.id);
      expect(log.data).toMatchObject({ priceOverridden: true, promotionIds: [], discountVnd: 0, agreedPriceVnd: 1_000_000 });
    });
  });

  it("more than 10 promotions and a malformed id are validation errors", async () => {
    await inRollback("sales", async (tx) => {
      const many = Array.from({ length: 11 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
      expect(await createEnrolment({ tx }, ctx("sales"), input({ promotionIds: many }))).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
      expect(await createEnrolment({ tx }, ctx("sales"), input({ promotionIds: ["x"] }))).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    });
  });

  it("HR, teachers and the accountant are refused (403)", async () => {
    for (const role of ["hr", "teacher", "accountant"] as const) {
      await inRollback(role, async (tx) => {
        await expect(createEnrolment({ tx }, ctx(role), input({ studentId: LEAD1.id, promotionIds: [SEED_PROMO.id] })), role).rejects.toBeInstanceOf(ForbiddenError);
      });
    }
  });
});
