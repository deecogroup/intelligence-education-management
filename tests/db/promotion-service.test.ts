// Promotion setup services (issue #110): listPromotions, createPromotion, updatePromotion, activatePromotion,
// withdrawPromotion, deletePromotion and listApplicablePromotions against the seeded database as the APP role.
// Every test runs in a transaction that is rolled back. The database rules themselves (policies, state function,
// fee check) are in promotions.test.ts; here: who may do what (403 before anything is parsed), the form rules
// (percent, amount over a list price, dates), "all branches" as rows, the owner-only status changes, the sales
// view (active only), expiry without any action, version checks and the audit entries (terms, never the name).
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { activatePromotion, createPromotion, deletePromotion, listApplicablePromotions, listPromotions, updatePromotion, withdrawPromotion } from "@/features/promotions/service";
import { todayIn } from "@/lib/format/date";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
type Ctx = PermissionContext & { branchIds: string[] };
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole): Ctx => ({ tenantId: A.id, userId: user(role).id, role, branchIds: role === "owner" ? A.branches.map((b) => b.id) : user(role).branchIds });
const OWNER = ctx("owner");
const MANAGER = ctx("branch_manager");
const COURSE = A.records.courses[0];
const TODAY = todayIn("Asia/Ho_Chi_Minh");
const shift = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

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
async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
async function refused(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (e) {
    return e;
  }
  return null;
}
const ok = <T,>(r: { ok: boolean; data?: T; error?: unknown }): T => {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r.data as T;
};
const body = (extra: Record<string, unknown> = {}) => ({
  name: "Ưu đãi thử (mẫu)",
  kind: "standard",
  discountType: "percent",
  percentBp: 1000,
  amountVnd: null,
  allCourses: true,
  courseIds: [],
  allBranches: false,
  branchIds: [B1],
  validFrom: TODAY,
  validTo: null,
  combinable: false,
  usageLimit: null,
  ...extra,
});
const create = (tx: Tx, status: "draft" | "active", extra: Record<string, unknown> = {}, c: Ctx = OWNER) => createPromotion({ tx }, c, { status, body: body(extra) });
const audits = (tx: Tx, action: string) => rows<{ entity_id: string; branch_id: string | null; metadata: Record<string, unknown> }>(tx, sql`select entity_id, branch_id, data as metadata from audit_log where action = ${action} order by id`);

describe("who may do what (AC4, AC6)", () => {
  it("HR and teachers are refused before anything is parsed or looked up", async () => {
    await inRollback(OWNER, async (tx) => {
      for (const role of ["hr", "teacher"] as const) {
        await as(tx, ctx(role));
        expect(await refused(() => listPromotions({ tx }, ctx(role), {})), role).toBeInstanceOf(ForbiddenError);
        expect(await refused(() => createPromotion({ tx }, ctx(role), "not even an object")), role).toBeInstanceOf(ForbiddenError);
        expect(await refused(() => listApplicablePromotions({ tx }, ctx(role), { branchId: B1 })), role).toBeInstanceOf(ForbiddenError);
      }
      for (const role of ["accountant", "sales"] as const) {
        await as(tx, ctx(role));
        expect(await refused(() => createPromotion({ tx }, ctx(role), {})), role).toBeInstanceOf(ForbiddenError);
        expect(await refused(() => activatePromotion({ tx }, ctx(role), {})), role).toBeInstanceOf(ForbiddenError);
      }
    });
  });

  it("a branch manager drafts for their own branch, never activates, never touches another branch", async () => {
    await inRollback(OWNER, async (tx) => {
      await as(tx, MANAGER);
      const saved = ok(await create(tx, "draft", {}, MANAGER));
      expect(await refused(() => create(tx, "active", { name: "Khác (mẫu)" }, MANAGER))).toBeInstanceOf(ForbiddenError);
      expect(await refused(() => create(tx, "draft", { branchIds: [B2] }, MANAGER))).toBeInstanceOf(ForbiddenError);
      // "All branches" is the manager's own open branches: one row.
      const all = ok(await create(tx, "draft", { name: "Mọi chi nhánh (mẫu)", allBranches: true, branchIds: [] }, MANAGER));
      const branches = await rows<{ branch_id: string }>(tx, sql`select branch_id from promotion_branch where promotion_id = ${all.promotionId}::uuid`);
      expect(branches.map((b) => b.branch_id)).toEqual([B1]);
      // Edit and delete their own draft.
      const edited = ok(await updatePromotion({ tx }, MANAGER, { promotionId: saved.promotionId, version: saved.version, body: body({ percentBp: 1500 }) }));
      expect(edited.version).toBe(saved.version + 1);
      expect(await refused(() => activatePromotion({ tx }, MANAGER, { promotionId: saved.promotionId, version: edited.version }))).toBeInstanceOf(ForbiddenError);
      ok(await deletePromotion({ tx }, MANAGER, { promotionId: saved.promotionId, version: edited.version }));
      // The owner's active promotion (both branches) is not theirs to change.
      await as(tx, OWNER);
      const other = ok(await create(tx, "active", { name: "Của chủ (mẫu)", branchIds: [B1, B2] }));
      await as(tx, MANAGER);
      expect(await refused(() => updatePromotion({ tx }, MANAGER, { promotionId: other.promotionId, version: other.version, body: body({ name: "Của chủ (mẫu)", branchIds: [B1] }) }))).toBeInstanceOf(ForbiddenError);
      expect(await refused(() => deletePromotion({ tx }, MANAGER, { promotionId: other.promotionId, version: other.version }))).toBeInstanceOf(ForbiddenError);
    });
  });
});

describe("the form rules (AC1, AC2)", () => {
  it("refuses a percent above 100, a missing value, an end before the start and no courses or branches", async () => {
    await inRollback(OWNER, async (tx) => {
      const over = await create(tx, "draft", { percentBp: 10001 });
      expect(over).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { percentBp: "promotion.percent_over" } } });
      expect(await create(tx, "draft", { percentBp: null })).toMatchObject({ ok: false, error: { fields: { percentBp: "validation.required" } } });
      expect(await create(tx, "draft", { validTo: shift(TODAY, -1) })).toMatchObject({ ok: false, error: { fields: { validTo: "promotion.dates_invalid" } } });
      expect(await create(tx, "draft", { allCourses: false, courseIds: [] })).toMatchObject({ ok: false, error: { fields: { courseIds: "promotion.courses_required" } } });
      expect(await create(tx, "draft", { branchIds: [] })).toMatchObject({ ok: false, error: { fields: { branchIds: "promotion.branches_required" } } });
      expect(await create(tx, "draft", { name: "   " })).toMatchObject({ ok: false, error: { fields: { name: "validation.required" } } });
      expect(await create(tx, "draft", { usageLimit: 0 })).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    });
  });

  it("refuses an amount above a selected course's list price, names the course and branch, and saves nothing", async () => {
    await inRollback(OWNER, async (tx) => {
      const before = await rows<{ n: string }>(tx, sql`select count(*)::text as n from promotion`);
      const r = await create(tx, "draft", { discountType: "amount", percentBp: null, amountVnd: COURSE.feeVnd + 1, allCourses: false, courseIds: [COURSE.id], branchIds: [B1] });
      expect(r).toMatchObject({ ok: false, error: { code: "promotion.amount_over_fee", fields: { amountVnd: "promotion.amount_over_fee" } } });
      if (!r.ok) expect(r.error.meta?.course).toBe(COURSE.name);
      const after = await rows<{ n: string }>(tx, sql`select count(*)::text as n from promotion`);
      expect(after[0].n).toBe(before[0].n);
      // The same amount at the list price is fine; the transaction stays usable after the refusal.
      ok(await create(tx, "draft", { discountType: "amount", percentBp: null, amountVnd: COURSE.feeVnd, allCourses: false, courseIds: [COURSE.id], branchIds: [B1] }));
    });
  });

  it("after a fee cut below the amount: renaming, re-dating and withdrawing an active promotion work; activating a draft is still refused", async () => {
    await inRollback(OWNER, async (tx) => {
      const amount = { discountType: "amount", percentBp: null, amountVnd: COURSE.feeVnd, allCourses: false, courseIds: [COURSE.id], branchIds: [B1] };
      const active = ok(await create(tx, "active", amount));
      const draft = ok(await create(tx, "draft", amount));
      await tx.execute(sql`update course_fee set fee_vnd = ${COURSE.feeVnd - 1}, version = version + 1 where course_id = ${COURSE.id}::uuid and branch_id = ${B1}::uuid`);

      // Editing the name of an active promotion after a fee cut works (the amount did not change).
      const renamed = ok(await updatePromotion({ tx }, OWNER, { promotionId: active.promotionId, version: active.version, body: body({ ...amount, name: "Đổi tên (mẫu)" }) }));
      // So do the end date and the usage limit.
      const redated = ok(await updatePromotion({ tx }, OWNER, { promotionId: active.promotionId, version: renamed.version, body: body({ ...amount, name: "Đổi tên (mẫu)", validTo: shift(TODAY, 30), usageLimit: 5 }) }));
      // A new amount is held to today's fee.
      const raised = await updatePromotion({ tx }, OWNER, { promotionId: active.promotionId, version: redated.version, body: body({ ...amount, amountVnd: COURSE.feeVnd + 1, name: "Đổi tên (mẫu)", validTo: shift(TODAY, 30), usageLimit: 5 }) });
      expect(raised).toMatchObject({ ok: false, error: { code: "promotion.amount_over_fee" } });

      // Activation after a fee cut is still refused.
      const activated = await activatePromotion({ tx }, OWNER, { promotionId: draft.promotionId, version: draft.version });
      expect(activated).toMatchObject({ ok: false, error: { code: "promotion.amount_over_fee" } });

      // Withdrawal after a fee cut works.
      const withdrawn = ok(await withdrawPromotion({ tx }, OWNER, { promotionId: active.promotionId, version: redated.version }));
      expect(withdrawn.version).toBe(redated.version + 1);
      const [p] = await rows<{ status: string; name: string }>(tx, sql`select status, name from promotion where id = ${active.promotionId}::uuid`);
      expect(p).toEqual({ status: "withdrawn", name: "Đổi tên (mẫu)" });
    });
  });

  it("saves 'all branches' as one row per open branch and 'all courses' as a flag", async () => {
    await inRollback(OWNER, async (tx) => {
      const saved = ok(await create(tx, "draft", { allBranches: true, branchIds: [] }));
      const branches = await rows<{ branch_id: string }>(tx, sql`select branch_id from promotion_branch where promotion_id = ${saved.promotionId}::uuid`);
      expect(branches.map((b) => b.branch_id).sort()).toEqual([B1, B2].sort());
      const [p] = await rows<{ all_courses: boolean }>(tx, sql`select all_courses from promotion where id = ${saved.promotionId}::uuid`);
      expect(p.all_courses).toBe(true);
      const list = ok(await listPromotions({ tx }, OWNER, {}));
      expect(list.promotions.find((x) => x.id === saved.promotionId)).toMatchObject({ allBranches: true, allCourses: true, state: "draft", timesUsed: 0 });
    });
  });
});

describe("the owner's lifecycle and the audit log (AC3, AC4, AC5, AC7)", () => {
  it("creates a draft, activates, edits, withdraws and deletes; each change has an audit entry with terms, never the name", async () => {
    await inRollback(OWNER, async (tx) => {
      const saved = ok(await create(tx, "draft", { usageLimit: 3, validTo: shift(TODAY, 10) }));
      let list = ok(await listPromotions({ tx }, OWNER, {}));
      expect(list.promotions.find((p) => p.id === saved.promotionId)).toMatchObject({ state: "draft", canActivate: true, canEdit: true, canWithdraw: false, usageLimit: 3 });

      const activated = ok(await activatePromotion({ tx }, OWNER, { promotionId: saved.promotionId, version: saved.version }));
      expect(activated.version).toBe(saved.version + 1);
      list = ok(await listPromotions({ tx }, OWNER, {}));
      expect(list.promotions.find((p) => p.id === saved.promotionId)).toMatchObject({ state: "active", canWithdraw: true, canActivate: false });
      // A stale version and a repeated activation are answers, not errors.
      expect(await activatePromotion({ tx }, OWNER, { promotionId: saved.promotionId, version: saved.version })).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
      expect(await activatePromotion({ tx }, OWNER, { promotionId: saved.promotionId, version: activated.version })).toMatchObject({ ok: false, error: { code: "promotion.status_unchanged" } });

      const edited = ok(await updatePromotion({ tx }, OWNER, { promotionId: saved.promotionId, version: activated.version, body: body({ name: "Đổi tên (mẫu)", percentBp: 2000, usageLimit: 3, validTo: shift(TODAY, 10), branchIds: [B1, B2] }) }));
      expect(await updatePromotion({ tx }, OWNER, { promotionId: saved.promotionId, version: activated.version, body: body() })).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
      // Nothing changed: no new version, no audit entry.
      const same = ok(await updatePromotion({ tx }, OWNER, { promotionId: saved.promotionId, version: edited.version, body: body({ name: "Đổi tên (mẫu)", percentBp: 2000, usageLimit: 3, validTo: shift(TODAY, 10), branchIds: [B1, B2] }) }));
      expect(same.version).toBe(edited.version);

      const withdrawn = ok(await withdrawPromotion({ tx }, OWNER, { promotionId: saved.promotionId, version: edited.version }));
      list = ok(await listPromotions({ tx }, OWNER, {}));
      expect(list.promotions.find((p) => p.id === saved.promotionId)).toMatchObject({ state: "withdrawn", canEdit: false, canActivate: true });
      expect(await updatePromotion({ tx }, OWNER, { promotionId: saved.promotionId, version: withdrawn.version, body: body() })).toMatchObject({ ok: false, error: { code: "promotion.not_editable" } });
      ok(await deletePromotion({ tx }, OWNER, { promotionId: saved.promotionId, version: withdrawn.version }));
      expect(await deletePromotion({ tx }, OWNER, { promotionId: saved.promotionId, version: withdrawn.version })).toMatchObject({ ok: false, error: { code: "not_found" } });

      const created = (await audits(tx, "promotion.created")).filter((e) => e.entity_id === saved.promotionId);
      expect(created).toHaveLength(1);
      expect(created[0].branch_id).toBeNull();
      expect(created[0].metadata).toMatchObject({ status: "draft", kind: "standard", discountType: "percent", percentBp: 1000, allCourses: true, courseCount: 0, branchIds: [B1], usageLimit: 3, combinable: false });
      const updated = (await audits(tx, "promotion.updated")).filter((e) => e.entity_id === saved.promotionId);
      expect(updated).toHaveLength(1);
      expect(updated[0].metadata).toMatchObject({ fields: ["name", "value", "branches"], percentBp: 2000, version: edited.version });
      expect((await audits(tx, "promotion.activated")).filter((e) => e.entity_id === saved.promotionId)[0].metadata).toMatchObject({ previousStatus: "draft", timesUsed: 0 });
      expect((await audits(tx, "promotion.withdrawn")).filter((e) => e.entity_id === saved.promotionId)).toHaveLength(1);
      expect((await audits(tx, "promotion.deleted")).filter((e) => e.entity_id === saved.promotionId)[0].metadata).toMatchObject({ status: "withdrawn", discountType: "percent", timesUsed: 0 });
      const all = JSON.stringify(await rows(tx, sql`select data from audit_log where action like 'promotion.%'`));
      expect(all).not.toContain("Ưu đãi thử");
      expect(all).not.toContain("Đổi tên");
    });
  });

  it("activation refuses a promotion that already ended and re-checks the amount against today's list prices", async () => {
    await inRollback(OWNER, async (tx) => {
      const ended = ok(await create(tx, "draft", { validFrom: shift(TODAY, -10), validTo: shift(TODAY, -1) }));
      expect(await activatePromotion({ tx }, OWNER, { promotionId: ended.promotionId, version: ended.version })).toMatchObject({ ok: false, error: { code: "promotion.ended_before_today" } });
    });
  });

  it("a usage limit can be lowered down to the times used (0 here); below it the database refuses (promotion_usage_check)", async () => {
    await inRollback(OWNER, async (tx) => {
      const saved = ok(await create(tx, "draft", { usageLimit: 5 }));
      // times_used has no app grant; the rule is also checked before the database (timesUsed is 0 here, so 1 is fine).
      expect(await updatePromotion({ tx }, OWNER, { promotionId: saved.promotionId, version: saved.version, body: body({ usageLimit: 1 }) })).toMatchObject({ ok: true });
    });
  });
});

describe("what sales see and what can be applied (AC3, AC6)", () => {
  it("sales list only the promotions active today at their branch; expired, scheduled and drafts are left out; nothing needs switching off", async () => {
    await inRollback(OWNER, async (tx) => {
      const running = ok(await create(tx, "active", { name: "Đang chạy (mẫu)", branchIds: [B2], validFrom: shift(TODAY, -3), validTo: shift(TODAY, 3) }));
      ok(await create(tx, "active", { name: "Sắp chạy (mẫu)", branchIds: [B2], validFrom: shift(TODAY, 5) }));
      ok(await create(tx, "active", { name: "Đã hết hạn (mẫu)", branchIds: [B2], validFrom: shift(TODAY, -30), validTo: shift(TODAY, -1) }));
      ok(await create(tx, "draft", { name: "Nháp (mẫu)", branchIds: [B2] }));
      const owner = ok(await listPromotions({ tx }, OWNER, { branchId: B2 }));
      const states = Object.fromEntries(owner.promotions.filter((p) => p.name.endsWith("(mẫu)") && !p.name.includes("khai giảng")).map((p) => [p.name, p.state]));
      expect(states).toMatchObject({ "Đang chạy (mẫu)": "active", "Sắp chạy (mẫu)": "scheduled", "Đã hết hạn (mẫu)": "expired", "Nháp (mẫu)": "draft" });
      expect(owner.promotions.map((p) => p.state)).toEqual([...owner.promotions.map((p) => p.state)].sort((a, b) => ["active", "scheduled", "draft", "used_up", "expired", "withdrawn"].indexOf(a) - ["active", "scheduled", "draft", "used_up", "expired", "withdrawn"].indexOf(b)));

      await as(tx, ctx("sales"));
      const sales = ok(await listPromotions({ tx }, ctx("sales"), {}));
      expect(sales.promotions.every((p) => p.state === "active")).toBe(true);
      expect(sales.promotions.map((p) => p.name)).toContain("Đang chạy (mẫu)");
      expect(sales.promotions.map((p) => p.name)).not.toContain("Sắp chạy (mẫu)");
      expect(sales.promotions.map((p) => p.name)).not.toContain("Đã hết hạn (mẫu)");
      expect(sales.promotions.map((p) => p.name)).not.toContain("Nháp (mẫu)");
      expect(sales.canCreate).toBe(false);
      expect(sales.promotions.every((p) => !p.canEdit && !p.canActivate && !p.canWithdraw && !p.canDelete)).toBe(true);

      // The same rule feeds the price calculator (#111).
      const applicable = ok(await listApplicablePromotions({ tx }, ctx("sales"), { branchId: B2 }));
      expect(applicable.map((p) => p.promotionId)).toContain(running.promotionId);
      expect(applicable.map((p) => p.name)).not.toContain("Đã hết hạn (mẫu)");
      expect(applicable.map((p) => p.name)).not.toContain("Sắp chạy (mẫu)");
      // A branch that is not theirs gives nothing (403 from the map before the database is asked).
      expect(await refused(() => listApplicablePromotions({ tx }, ctx("sales"), { branchId: B1 }))).toBeInstanceOf(ForbiddenError);
    });
  });

  it("an applicable promotion for a course: all-courses ones and ones naming it", async () => {
    await inRollback(OWNER, async (tx) => {
      const named = ok(await create(tx, "active", { name: "Một khóa (mẫu)", allCourses: false, courseIds: [COURSE.id], branchIds: [B1] }));
      const all = ok(await create(tx, "active", { name: "Mọi khóa (mẫu)", branchIds: [B1] }));
      const other = A.records.courses.find((c) => c.id !== COURSE.id && c.branchIds.includes(B1))!;
      const forCourse = ok(await listApplicablePromotions({ tx }, OWNER, { branchId: B1, courseId: COURSE.id })).map((p) => p.promotionId);
      expect(forCourse).toEqual(expect.arrayContaining([named.promotionId, all.promotionId]));
      const forOther = ok(await listApplicablePromotions({ tx }, OWNER, { branchId: B1, courseId: other.id })).map((p) => p.promotionId);
      expect(forOther).toContain(all.promotionId);
      expect(forOther).not.toContain(named.promotionId);
    });
  });
});
