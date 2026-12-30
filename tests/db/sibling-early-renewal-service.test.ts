// Sibling and early-renewal discounts in the app (issue #112): quotePrice (absent selection =
// automatic), createEnrolment writing the condition columns, describeDiscountLines (who reads it,
// late payment) and the promotion service's kind and window rules. Rolled-back transactions on the
// seeded database as the APP role; families and promotions are made inside them as the owner.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { ENROLMENT_START } from "./relative-dates";
import { createEnrolment } from "@/features/enrolments/service";
import { describeDiscountLines } from "@/features/pricing/discount-lines";
import { quotePrice } from "@/features/pricing/service";
import { createPromotion, updatePromotion } from "@/features/promotions/service";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { endEnrolment } from "./end-enrolment";
import { REAPPLY_0172, ROLLBACK_0172 } from "./rollback-0172";

const [A] = SEED_TENANTS;
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole): RequestContext & { userId: string; role: StaffRole; branchIds: string[] } => ({
  tenantId: A.id,
  userId: user(role).id,
  role,
  branchIds: role === "owner" ? A.branches.map((b) => b.id) : user(role).branchIds,
});
const HOME = user("sales").branchIds[0];
const OTHER = A.branches.map((b) => b.id).find((b) => !user("sales").branchIds.includes(b))!;
const COURSE = A.records.courses.find((c) => c.branchIds.includes(HOME) && c.branchIds.includes(OTHER))!;
const FEE = COURSE.feeVnd;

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
async function inRollback(role: StaffRole, fn: (tx: Tx) => Promise<void>, via: "app" | "owner" = "app"): Promise<void> {
  await withTenant(
    ctx(role),
    async (tx) => {
      await fn(tx);
      throw new Rollback();
    },
    via === "owner" ? owner.db : app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
}
const rows = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const todayOf = async (tx: Tx) => (await rows<{ d: string }>(tx, sql`select app_tenant_today()::text as d`))[0].d;

async function student(tx: Tx, branchId: string, name: string): Promise<string> {
  const id = randomUUID();
  await tx.execute(sql`insert into student (id, tenant_id, branch_id, student_code, status, full_name, date_of_birth)
    values (${id}, ${A.id}, ${branchId}, ${"SV-" + id.slice(0, 8)}, 'enrolled', ${name}, (current_date - interval '9 years')::date)`);
  return id;
}
async function guardianOf(tx: Tx, studentIds: string[]): Promise<void> {
  const g = randomUUID();
  await tx.execute(sql`insert into guardian (id, tenant_id, full_name, phone) values (${g}, ${A.id}, 'Phụ huynh mẫu (FAKE)', ${"09" + String(Math.floor(Math.random() * 1e8)).padStart(8, "0")})`);
  for (const s of studentIds) await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${A.id}, ${s}, ${g}, 'mother')`);
}
async function activeEnrolment(tx: Tx, studentId: string, branchId: string, start: string, end: string | null = null, createdAt: string | null = null): Promise<string> {
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, end_date, sessions_purchased, status, created_at)
        values (${A.id}, ${branchId}, ${studentId}, ${COURSE.id}, ${start}, ${end}, 24, 'active', coalesce(${createdAt}::timestamptz, now())) returning id`,
  );
  return e.id;
}
async function promotion(
  tx: Tx,
  kind: "standard" | "sibling" | "early_renewal",
  o: { name?: string; percent?: number; window?: number; combinable?: boolean } = {},
): Promise<string> {
  const [p] = await rows<{ id: string }>(
    tx,
    sql`insert into promotion (tenant_id, name, kind, renewal_window_days, discount_type, percent_bp, valid_from, combinable, status, all_courses)
        values (${A.id}, ${o.name ?? `Ưu đãi ${kind} (mẫu)`}, ${kind}, ${kind === "early_renewal" ? (o.window ?? 14) : null}, 'percent', ${o.percent ?? 1000},
                '2026-01-01', ${o.combinable ?? true}, 'active', true) returning id`,
  );
  for (const b of [HOME, OTHER]) await tx.execute(sql`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${A.id}, ${p.id}, ${b})`);
  return p.id;
}
/** An elder child at the other branch (active enrolment) and a younger one at the sales user's branch. */
async function family(tx: Tx) {
  const elder = await student(tx, OTHER, "Anh chị mẫu (FAKE)");
  const younger = await student(tx, HOME, "Em mẫu (FAKE)");
  await guardianOf(tx, [elder, younger]);
  const elderEnrolment = await activeEnrolment(tx, elder, OTHER, "2026-01-05");
  return { elder, younger, elderEnrolment };
}
const enrol = (tx: Tx, studentId: string, promotionIds: string[], expected: number) =>
  createEnrolment({ tx }, ctx("sales"), { studentId, courseId: COURSE.id, startDate: ENROLMENT_START, salespersonUserId: user("sales").id, promotionIds, expectedAgreedPriceVnd: expected, overrideDuplicate: true });

describe("quotePrice with conditional promotions (AC1-AC3, AC5)", () => {
  it("an absent selection ticks the sibling discount; the owner sees the name, sales of another branch sees none", async () => {
    await inRollback("owner", async (tx) => {
      const f = await family(tx);
      const sib = await promotion(tx, "sibling", { percent: 1000 });
      const asOwner = await quotePrice({ tx }, ctx("owner"), { studentId: f.younger, courseId: COURSE.id });
      expect(asOwner.ok && asOwner.data.autoSelectedIds).toEqual([sib]);
      expect(asOwner.ok && asOwner.data.quote!.lines).toEqual([{ promotionId: sib, amountVnd: Math.round(FEE / 10), conditionEnrolmentId: f.elderEnrolment, voucherId: null, payBy: null }]);
      expect(asOwner.ok && asOwner.data.conditions.sibling).toEqual({ enrolmentId: f.elderEnrolment, studentId: f.elder, studentName: "Anh chị mẫu (FAKE)" });

      await setRequestContext(tx, ctx("sales"));
      const asSales = await quotePrice({ tx }, ctx("sales"), { studentId: f.younger, courseId: COURSE.id });
      expect(asSales.ok && asSales.data.autoSelectedIds).toEqual([sib]);
      // The sibling studies at a branch the salesperson cannot see: no name (row 336).
      expect(asSales.ok && asSales.data.conditions.sibling).toMatchObject({ enrolmentId: f.elderEnrolment, studentName: null });
    });
  });

  it("an explicit selection is exactly that: [] means no discount; an unmet one is reported", async () => {
    await inRollback("owner", async (tx) => {
      const f = await family(tx);
      const sib = await promotion(tx, "sibling");
      const none = await quotePrice({ tx }, ctx("owner"), { studentId: f.younger, courseId: COURSE.id, selectedPromotionIds: [] });
      expect(none.ok && none.data.quote!.discountVnd).toBe(0);
      expect(none.ok && none.data.autoSelectedIds).toEqual([sib]);
      // The elder child has no sibling ahead of them.
      const first = await quotePrice({ tx }, ctx("owner"), { studentId: f.elder, courseId: COURSE.id, selectedPromotionIds: [sib] });
      expect(first.ok && first.data.selectionError).toMatchObject({ error: "conditions_not_met", promotionId: sib });
      expect(first.ok && first.data.quote!.discountVnd).toBe(0);
    });
  });

  it("early renewal: inside the window only, with the end date as pay-by", async () => {
    await inRollback("owner", async (tx) => {
      const today = await todayOf(tx);
      const s = await student(tx, HOME, "Học viên gia hạn mẫu (FAKE)");
      const cur = await activeEnrolment(tx, s, HOME, plusDays(today, -60), plusDays(today, 10));
      const early = await promotion(tx, "early_renewal", { window: 14 });
      const inside = await quotePrice({ tx }, ctx("owner"), { studentId: s, courseId: COURSE.id });
      expect(inside.ok && inside.data.autoSelectedIds).toEqual([early]);
      expect(inside.ok && inside.data.quote!.lines[0]).toMatchObject({ conditionEnrolmentId: cur, voucherId: null, payBy: plusDays(today, 10) });
      await tx.execute(sql`update promotion set renewal_window_days = 5 where id = ${early}`);
      const outside = await quotePrice({ tx }, ctx("owner"), { studentId: s, courseId: COURSE.id });
      expect(outside.ok && outside.data.autoSelectedIds).toEqual([]);
      const listed = outside.ok && outside.data.quote!.options.find((o) => o.promotionId === early);
      expect(listed && listed.disabledReason).toBe("conditions_not_met");
      expect(listed && listed.condition).toMatchObject({ kind: "early_renewal", windowOpensOn: plusDays(today, 5) });
    });
  });

  it("early renewal: not offered while the current course is paused (row 337), offered again after the pause is cancelled", async () => {
    await inRollback("owner", async (tx) => {
      const today = await todayOf(tx);
      const s = await student(tx, HOME, "Học viên bảo lưu mẫu (FAKE)");
      const cur = await activeEnrolment(tx, s, HOME, plusDays(today, -60), plusDays(today, 10));
      const early = await promotion(tx, "early_renewal", { window: 14 });
      await tx.execute(sql`insert into pause (tenant_id, branch_id, enrolment_id, starts_on, ends_on, reason)
        values (${A.id}, ${HOME}, ${cur}, ${plusDays(today, -1)}, ${plusDays(today, 3)}, 'Việc gia đình (mẫu)')`);
      const paused = await quotePrice({ tx }, ctx("owner"), { studentId: s, courseId: COURSE.id });
      expect(paused.ok && paused.data.autoSelectedIds).toEqual([]);
      expect(paused.ok && paused.data.quote!.options.find((o) => o.promotionId === early)?.disabledReason).toBe("conditions_not_met");
      await tx.execute(sql`update pause set status = 'cancelled' where enrolment_id = ${cur}`);
      const back = await quotePrice({ tx }, ctx("owner"), { studentId: s, courseId: COURSE.id });
      expect(back.ok && back.data.autoSelectedIds).toEqual([early]);
    });
  });

  it("non-combinable sibling and early renewal: the larger one is ticked", async () => {
    await inRollback("owner", async (tx) => {
      const today = await todayOf(tx);
      const f = await family(tx);
      await activeEnrolment(tx, f.younger, HOME, plusDays(today, -60), plusDays(today, 3));
      await promotion(tx, "sibling", { percent: 500, combinable: false });
      const big = await promotion(tx, "early_renewal", { percent: 1500, combinable: false });
      const r = await quotePrice({ tx }, ctx("owner"), { studentId: f.younger, courseId: COURSE.id });
      expect(r.ok && r.data.autoSelectedIds).toEqual([big]);
    });
  });
});

describe("createEnrolment and describeDiscountLines", () => {
  it("stores the sibling's enrolment on the line; staff who read tuition see the name; a conditioned line without a condition is refused", async () => {
    await inRollback("owner", async (tx) => {
      const f = await family(tx);
      const sib = await promotion(tx, "sibling");
      await setRequestContext(tx, ctx("sales"));
      const q = await quotePrice({ tx }, ctx("sales"), { studentId: f.younger, courseId: COURSE.id });
      const r = await enrol(tx, f.younger, [sib], q.ok ? q.data.quote!.agreedPriceVnd : 0);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const [line] = await rows<{ condition_enrolment_id: string; pay_by: string | null }>(tx, sql`select condition_enrolment_id, pay_by from enrolment_discount where enrolment_id = ${r.data.id}`);
      expect(line).toMatchObject({ condition_enrolment_id: f.elderEnrolment, pay_by: null });
      const audit = await rows<{ data: Record<string, unknown> }>(tx, sql`select data from audit_log where action = 'enrolment.created' and entity_id = ${r.data.id}`);
      expect(JSON.stringify(audit[0].data)).not.toContain("Anh chị mẫu");

      const seen = await describeDiscountLines(tx, [r.data.id]);
      expect(seen).toEqual([
        { id: expect.any(String), enrolmentId: r.data.id, promotionId: sib, promotionName: "Ưu đãi sibling (mẫu)", kind: "sibling", voucherId: null, voucherCode: null, discountRequestId: null, discountRequestReason: null, amountVnd: Math.round(FEE / 10), conditionEnrolmentId: f.elderEnrolment, conditionStudentName: null, payBy: null, paidInFull: null },
      ]);
      await setRequestContext(tx, ctx("owner"));
      expect((await describeDiscountLines(tx, [r.data.id]))[0].conditionStudentName).toBe("Anh chị mẫu (FAKE)");
      // HR and teachers read no line.
      for (const role of ["hr", "teacher"] as const) {
        await setRequestContext(tx, ctx(role));
        expect(await describeDiscountLines(tx, [r.data.id]), role).toEqual([]);
      }
    });
  });

  it("a condition that no longer holds at save is promotion_unavailable (the form refreshes)", async () => {
    await inRollback("owner", async (tx) => {
      const f = await family(tx);
      const sib = await promotion(tx, "sibling");
      await tx.execute(endEnrolment(f.elderEnrolment, "finished"));
      await setRequestContext(tx, ctx("sales"));
      const r = await enrol(tx, f.younger, [sib], FEE - Math.round(FEE / 10));
      expect(r).toMatchObject({ ok: false, error: { code: "enrolments.promotion_unavailable" } });
    });
  });

  it("early renewal: pay_by is the end date; paidInFull follows payments made by then", async () => {
    await inRollback("owner", async (tx) => {
      const today = await todayOf(tx);
      const s = await student(tx, HOME, "Học viên gia hạn mẫu (FAKE)");
      await activeEnrolment(tx, s, HOME, plusDays(today, -60), plusDays(today, 2));
      const early = await promotion(tx, "early_renewal", { window: 7 });
      await setRequestContext(tx, ctx("sales"));
      const q = await quotePrice({ tx }, ctx("sales"), { studentId: s, courseId: COURSE.id });
      const agreed = q.ok ? q.data.quote!.agreedPriceVnd : 0;
      const r = await enrol(tx, s, [early], agreed);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const [d] = await describeDiscountLines(tx, [r.data.id]);
      expect(d).toMatchObject({ kind: "early_renewal", payBy: plusDays(today, 2), paidInFull: false });
    });
  });
});

/** X enrolled first for a course starting later; Y (other branch) enrolled later for a course starting sooner. */
async function enrolmentOrderPair(tx: Tx, xBranch = HOME, yBranch = OTHER) {
  const x = await student(tx, xBranch, "Học viên X mẫu (FAKE)");
  const y = await student(tx, yBranch, "Học viên Y mẫu (FAKE)");
  await guardianOf(tx, [x, y]);
  const ex = await activeEnrolment(tx, x, xBranch, "2026-09-01", null, "2026-05-01T03:00:00Z");
  const ey = await activeEnrolment(tx, y, yBranch, "2026-06-01", null, "2026-05-10T03:00:00Z");
  return { x, y, ex, ey };
}

describe("sibling discount follows the order of enrolment (migration 0172, #112 AC1)", () => {
  it("quote: no automatic sibling discount for X (enrolled first, starts later), automatic for Y; Y's enrolment stores X's as the condition", async () => {
    await inRollback("owner", async (tx) => {
      const f = await enrolmentOrderPair(tx, OTHER, HOME);
      const sib = await promotion(tx, "sibling");
      const forX = await quotePrice({ tx }, ctx("owner"), { studentId: f.x, courseId: COURSE.id });
      expect(forX.ok && forX.data.autoSelectedIds).toEqual([]);
      expect(forX.ok && forX.data.quote!.discountVnd).toBe(0);
      expect(forX.ok && forX.data.quote!.agreedPriceVnd).toBe(FEE);
      expect(forX.ok && forX.data.conditions.sibling).toBeNull();
      const forY = await quotePrice({ tx }, ctx("owner"), { studentId: f.y, courseId: COURSE.id });
      expect(forY.ok && forY.data.autoSelectedIds).toEqual([sib]);
      expect(forY.ok && forY.data.quote!.lines[0]).toMatchObject({ promotionId: sib, conditionEnrolmentId: f.ex });

      // Y enrols through the service (Y studies at the sales user's branch).
      await setRequestContext(tx, ctx("sales"));
      const r = await enrol(tx, f.y, [sib], forY.ok ? forY.data.quote!.agreedPriceVnd : 0);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const [stored] = await rows<{ condition_enrolment_id: string }>(tx, sql`select condition_enrolment_id from enrolment_discount where enrolment_id = ${r.data.id}`);
      expect(stored.condition_enrolment_id).toBe(f.ex);
    });
  });

  it("recorded prices and discount lines stay as they were when 0172 is applied; a new quote follows the new rule", async () => {
    await inRollback(
      "owner",
      async (tx) => {
        const f = await enrolmentOrderPair(tx);
        const sib = await promotion(tx, "sibling");
        await tx.execute(sql.raw(ROLLBACK_0172));
        // Today's audit writer names this column of 0194, which is rolled back too.
        await tx.execute(sql`alter table audit_log add column platform_admin_id uuid`);
        // Old rule (course start first): Y ranks first, X is the second child and is offered the discount.
        const old = await quotePrice({ tx }, ctx("owner"), { studentId: f.x, courseId: COURSE.id });
        expect(old.ok && old.data.autoSelectedIds).toEqual([sib]);
        const r = await createEnrolment({ tx }, ctx("owner"), { studentId: f.x, courseId: COURSE.id, startDate: ENROLMENT_START, salespersonUserId: user("sales").id, promotionIds: [sib], expectedAgreedPriceVnd: old.ok ? old.data.quote!.agreedPriceVnd : 0, overrideDuplicate: true });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const recorded = async () => ({
          price: await rows(tx, sql`select revision, list_price_vnd, agreed_price_vnd from enrolment_price where enrolment_id = ${r.data.id} order by revision`),
          discount: await rows(tx, sql`select promotion_id, amount_vnd, condition_enrolment_id, pay_by, price_revision from enrolment_discount where enrolment_id = ${r.data.id} order by price_revision, promotion_id`),
        });
        const before = await recorded();
        expect(before.discount).toHaveLength(1);
        expect(before.discount[0]).toMatchObject({ promotion_id: sib, condition_enrolment_id: f.ey });

        await tx.execute(sql`alter table audit_log drop column platform_admin_id`);
        await tx.execute(sql.raw(REAPPLY_0172));
        expect(await recorded()).toEqual(before);
        const fresh = await quotePrice({ tx }, ctx("owner"), { studentId: f.x, courseId: COURSE.id });
        expect(fresh.ok && fresh.data.autoSelectedIds).toEqual([]);
        expect(fresh.ok && fresh.data.quote!.discountVnd).toBe(0);
      },
      "owner",
    );
  });
});

describe("promotion service: kind and window (#112)", () => {
  const body = (over: Record<string, unknown> = {}) => ({
    name: "Ưu đãi gia hạn sớm thử (mẫu)",
    kind: "early_renewal",
    renewalWindowDays: 10,
    discountType: "percent",
    percentBp: 1000,
    amountVnd: null,
    allCourses: true,
    courseIds: [],
    allBranches: false,
    branchIds: [HOME],
    validFrom: "2026-01-01",
    validTo: null,
    combinable: false,
    usageLimit: null,
    ...over,
  });
  it("creates early renewal and sibling drafts; the window is required for early renewal only", async () => {
    await inRollback("owner", async (tx) => {
      const made = await createPromotion({ tx }, ctx("owner"), { status: "draft", body: body() });
      expect(made.ok).toBe(true);
      if (!made.ok) return;
      const [row] = await rows<{ kind: string; renewal_window_days: number | null }>(tx, sql`select kind, renewal_window_days from promotion where id = ${made.data.promotionId}`);
      expect(row).toEqual({ kind: "early_renewal", renewal_window_days: 10 });
      expect(await createPromotion({ tx }, ctx("owner"), { status: "draft", body: body({ renewalWindowDays: null }) })).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
      const sib = await createPromotion({ tx }, ctx("owner"), { status: "draft", body: body({ kind: "sibling", renewalWindowDays: null }) });
      expect(sib.ok).toBe(true);
    });
  });

  it("kind and window change in a draft, not after activation; other terms still do", async () => {
    await inRollback("owner", async (tx) => {
      const made = await createPromotion({ tx }, ctx("owner"), { status: "draft", body: body() });
      if (!made.ok) throw new Error("create failed");
      const id = made.data.promotionId;
      const changed = await updatePromotion({ tx }, ctx("owner"), { promotionId: id, version: made.data.version, body: body({ kind: "sibling", renewalWindowDays: null }) });
      expect(changed.ok).toBe(true);
      if (!changed.ok) return;
      await tx.execute(sql`update promotion set status = 'active', version = version + 1 where id = ${id}`);
      const [v] = await rows<{ version: number }>(tx, sql`select version from promotion where id = ${id}`);
      const refused = await updatePromotion({ tx }, ctx("owner"), { promotionId: id, version: v.version, body: body({ kind: "standard", renewalWindowDays: null }) });
      expect(refused).toMatchObject({ ok: false, error: { code: "promotion.not_editable" } });
      const name = await updatePromotion({ tx }, ctx("owner"), { promotionId: id, version: v.version, body: body({ kind: "sibling", renewalWindowDays: null, name: "Đổi tên (mẫu)" }) });
      expect(name.ok).toBe(true);
    });
  });

  it("a branch manager drafts, never activates", async () => {
    await inRollback("branch_manager", async (tx) => {
      const bm = ctx("branch_manager");
      const mine = bm.branchIds[0];
      const draft = await createPromotion({ tx }, bm, { status: "draft", body: body({ branchIds: [mine] }) });
      expect(draft.ok).toBe(true);
      await expect(createPromotion({ tx }, bm, { status: "active", body: body({ branchIds: [mine] }) })).rejects.toBeInstanceOf(ForbiddenError);
    });
  });
});
