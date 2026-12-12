// QA gap tests for promotion setup (issue #110), on top of promotion-service.test.ts and promotions.test.ts.
// Real use (an enrolment_discount line saved with its price) vs delete and withdraw; AC3 on the tenant's own
// calendar day and on the usage limit; tenant isolation; branch-manager limits; accountant read-only; audit
// actions and who reads them; stale versions. Every case rolls back. Fake data is marked "(mẫu)".
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { activatePromotion, createPromotion, deletePromotion, listApplicablePromotions, listPromotions, updatePromotion, withdrawPromotion } from "@/features/promotions/service";
import { todayIn } from "@/lib/format/date";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
type Ctx = PermissionContext & { branchIds: string[] };
const ctxOf = (t: (typeof SEED_TENANTS)[number], role: StaffRole): Ctx => {
  const u = t.users.find((x) => x.role === role)!;
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
};
const ctx = (role: StaffRole) => ctxOf(A, role);
const OWNER = ctx("owner");
const MANAGER = ctx("branch_manager"); // branch 1 only
const ACCOUNTANT = ctx("accountant");
const SALES = ctx("sales"); // branch 2 only
const COURSE = A.records.courses[0]; // offered at both branches
const TODAY = todayIn("Asia/Ho_Chi_Minh");
const shift = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const dayIn = (tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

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
async function inRollback<T>(c: Ctx, fn: (tx: Tx) => Promise<T>, db?: Db): Promise<T> {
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
  name: "Ưu đãi QA (mẫu)",
  kind: "standard",
  discountType: "percent",
  percentBp: 1000,
  amountVnd: null,
  allCourses: true,
  courseIds: [],
  allBranches: false,
  branchIds: [B2],
  validFrom: TODAY,
  validTo: null,
  combinable: false,
  usageLimit: null,
  ...extra,
});
const create = (tx: Tx, status: "draft" | "active", extra: Record<string, unknown> = {}, c: Ctx = OWNER) => createPromotion({ tx }, c, { status, body: body(extra) });
const promoAudits = (tx: Tx, id?: string) =>
  rows<{ action: string; entity_id: string; actor_user_id: string | null }>(tx, sql`select action, entity_id, actor_user_id from audit_log where action like 'promotion.%' ${id ? sql`and entity_id = ${id}` : sql``} order by id`);

/** A new enrolment at branch 2 with its revision-1 price, and one discount line from `promotionId` (a real use). */
let studentIx = 0;
async function useOnce(tx: Tx, promotionId: string, amount = 1000) {
  const s = A.records.students.filter((x) => x.branchId === B2 && x.status === "enrolled" && x.importJobId === null)[studentIx++];
  const [e] = await rows<{ id: string }>(tx, sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased)
      values (${A.id}, ${B2}, ${s.id}, ${COURSE.id}, '2026-12-20', 24) returning id`);
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
      values (${A.id}, ${B2}, ${e.id}, 1, ${COURSE.feeVnd}, ${COURSE.feeVnd - amount})`);
  await tx.execute(sql`insert into enrolment_discount (tenant_id, branch_id, enrolment_id, price_revision, promotion_id, amount_vnd)
      values (${A.id}, ${B2}, ${e.id}, 1, ${promotionId}, ${amount})`);
}
const timesUsed = async (tx: Tx, id: string) => Number((await rows<{ n: number }>(tx, sql`select times_used as n from promotion where id = ${id}`))[0].n);

describe("a promotion that has been used (AC5, AC7)", () => {
  it("cannot be deleted (promotion.in_use, nothing audited), shows its uses and no delete button; withdraw still works", async () => {
    await inRollback(OWNER, async (tx) => {
      const saved = ok(await create(tx, "active", { name: "Đã dùng (mẫu)", usageLimit: 5 }));
      await useOnce(tx, saved.promotionId);
      expect(await timesUsed(tx, saved.promotionId)).toBe(1);

      const list = ok(await listPromotions({ tx }, OWNER, {}));
      expect(list.promotions.find((p) => p.id === saved.promotionId)).toMatchObject({ timesUsed: 1, canDelete: false, canWithdraw: true, state: "active" });

      const del = await deletePromotion({ tx }, OWNER, { promotionId: saved.promotionId, version: saved.version });
      expect(del).toMatchObject({ ok: false, error: { code: "promotion.in_use" } });
      expect((await promoAudits(tx, saved.promotionId)).map((a) => a.action)).toEqual(["promotion.created"]);
      expect(await rows(tx, sql`select 1 from promotion where id = ${saved.promotionId}`)).toHaveLength(1);

      const withdrawn = ok(await withdrawPromotion({ tx }, OWNER, { promotionId: saved.promotionId, version: saved.version }));
      const after = ok(await listPromotions({ tx }, OWNER, {}));
      expect(after.promotions.find((p) => p.id === saved.promotionId)).toMatchObject({ state: "withdrawn", timesUsed: 1, canDelete: false, canActivate: true });
      // Still undeletable when withdrawn; its audit entry says how often it was used.
      expect(await deletePromotion({ tx }, OWNER, { promotionId: saved.promotionId, version: withdrawn.version })).toMatchObject({ ok: false, error: { code: "promotion.in_use" } });
      const [w] = await rows<{ data: Record<string, unknown> }>(tx, sql`select data from audit_log where action = 'promotion.withdrawn' and entity_id = ${saved.promotionId}`);
      expect(w.data).toMatchObject({ timesUsed: 1 });
    });
  });

  it("a usage limit below the real uses is refused by the service; at the uses it is accepted", async () => {
    await inRollback(OWNER, async (tx) => {
      const saved = ok(await create(tx, "active", { name: "Giới hạn (mẫu)", usageLimit: 5 }));
      await useOnce(tx, saved.promotionId);
      await useOnce(tx, saved.promotionId);
      expect(await updatePromotion({ tx }, OWNER, { promotionId: saved.promotionId, version: saved.version, body: body({ name: "Giới hạn (mẫu)", usageLimit: 1 }) })).toMatchObject({
        ok: false,
        error: { fields: { usageLimit: "promotion.usage_below_used" } },
      });
      ok(await updatePromotion({ tx }, OWNER, { promotionId: saved.promotionId, version: saved.version, body: body({ name: "Giới hạn (mẫu)", usageLimit: 2 }) }));
    });
  });
});

describe("AC3: nothing needs switching off", () => {
  it("a promotion whose usage limit is reached is used_up, and leaves the applicable list and sales' list at once", async () => {
    await inRollback(OWNER, async (tx) => {
      const p = ok(await create(tx, "active", { name: "Một suất (mẫu)", usageLimit: 1 }));
      expect(ok(await listApplicablePromotions({ tx }, OWNER, { branchId: B2, courseId: COURSE.id })).map((x) => x.promotionId)).toContain(p.promotionId);
      await useOnce(tx, p.promotionId);
      const list = ok(await listPromotions({ tx }, OWNER, {}));
      expect(list.promotions.find((x) => x.id === p.promotionId)).toMatchObject({ state: "used_up", timesUsed: 1, canWithdraw: false });
      expect(ok(await listApplicablePromotions({ tx }, OWNER, { branchId: B2, courseId: COURSE.id })).map((x) => x.promotionId)).not.toContain(p.promotionId);
      expect(ok(await listApplicablePromotions({ tx }, OWNER, { branchId: B2 })).map((x) => x.promotionId)).not.toContain(p.promotionId);
      await as(tx, SALES);
      expect(ok(await listPromotions({ tx }, SALES, {})).promotions.map((x) => x.id)).not.toContain(p.promotionId);
      expect(ok(await listApplicablePromotions({ tx }, SALES, { branchId: B2 })).map((x) => x.promotionId)).not.toContain(p.promotionId);
      // And the database refuses a further line: the offer cannot be applied anywhere.
      await as(tx, OWNER);
      await expect(useOnce(tx, p.promotionId)).rejects.toThrow();
    });
  });

  it("the end date is judged on the center's own calendar day, not the server's or UTC's", async () => {
    // Kiritimati is UTC+14, Pago Pago UTC-11: the same instant is on different calendar days.
    const east = "Pacific/Kiritimati";
    const west = "Pacific/Pago_Pago";
    await inRollback(OWNER, async (tx) => {
      await tx.execute(sql`update tenant set time_zone = ${east} where id = ${A.id}`);
      const eastToday = dayIn(east);
      const last = ok(await create(tx, "active", { name: "Ngày cuối (mẫu)", validFrom: shift(eastToday, -5), validTo: eastToday }));
      const gone = ok(await create(tx, "active", { name: "Hôm qua (mẫu)", validFrom: shift(eastToday, -5), validTo: shift(eastToday, -1) }));
      const ids = async () => ok(await listApplicablePromotions({ tx }, OWNER, { branchId: B2 })).map((x) => x.promotionId);
      expect(await ids()).toContain(last.promotionId);
      expect(await ids()).not.toContain(gone.promotionId);
      const state = async (id: string) => ok(await listPromotions({ tx }, OWNER, {})).promotions.find((x) => x.id === id)?.state;
      expect(await state(last.promotionId)).toBe("active");
      expect(await state(gone.promotionId)).toBe("expired");
      // The same promotions, the center now being a day or two behind: the last day is still running; a start date
      // of the eastern "today" is not reached yet when the western day is earlier.
      await tx.execute(sql`update tenant set time_zone = ${west} where id = ${A.id}`);
      expect(await state(last.promotionId)).toBe("active");
      expect(await state(gone.promotionId), "yesterday in the east is not over yet in the west").toBe("active");
      const later = ok(await create(tx, "active", { name: "Ngày mai (mẫu)", validFrom: shift(dayIn(west), 1) }));
      expect(await state(later.promotionId)).toBe("scheduled");
      expect(await ids()).not.toContain(later.promotionId);
    }, owner.db);
  });
});

describe("tenant isolation (promotions)", () => {
  const OWNER_B = ctxOf(B, "owner");
  it("tenant B sees none of A's promotions and can neither edit, activate, withdraw nor delete them (service and database)", async () => {
    await inRollback(OWNER, async (tx) => {
      const mine = ok(await create(tx, "active", { name: "Của A (mẫu)" }));
      await as(tx, OWNER_B);
      const seen = ok(await listPromotions({ tx }, OWNER_B, {}));
      expect(seen.promotions.map((p) => p.id)).not.toContain(mine.promotionId);
      expect(seen.promotions.some((p) => p.name.includes("Của A"))).toBe(false);
      const a = { promotionId: mine.promotionId, version: mine.version };
      expect(await updatePromotion({ tx }, OWNER_B, { ...a, body: body({ branchIds: [B.branches[0].id] }) })).toMatchObject({ ok: false, error: { code: "not_found" } });
      for (const act of [activatePromotion, withdrawPromotion, deletePromotion]) expect(await act({ tx }, OWNER_B, a), act.name).toMatchObject({ ok: false, error: { code: "not_found" } });
      // A's branch is not B's: refused before the database is asked.
      expect(await refused(() => listApplicablePromotions({ tx }, OWNER_B, { branchId: B2 }))).toBeInstanceOf(ForbiddenError);
      expect(await refused(() => create(tx, "draft", { branchIds: [B2] }, OWNER_B))).toBeInstanceOf(ForbiddenError);
      // Database: nothing readable, nothing writable, no row written under A's tenant id.
      expect(await rows(tx, sql`select 1 from promotion where tenant_id = ${A.id}`)).toHaveLength(0);
      expect(await rows(tx, sql`update promotion set name = 'x' where id = ${mine.promotionId} returning 1`)).toHaveLength(0);
      expect(await rows(tx, sql`delete from promotion where id = ${mine.promotionId} returning 1`)).toHaveLength(0);
      expect(await rows(tx, sql`select * from app_promotions_applicable(${B2}::uuid, null)`)).toHaveLength(0);
      await expect(tx.transaction((sp) => sp.execute(sql`insert into promotion (tenant_id, name, discount_type, percent_bp, valid_from, status) values (${A.id}, 'x (mẫu)', 'percent', 100, '2026-01-01', 'draft')`))).rejects.toThrow();
    });
  });

  it("tenant B's own promotions never reach tenant A's list or applicable offers", async () => {
    await inRollback(OWNER_B, async (tx) => {
      const mine = ok(await createPromotion({ tx }, OWNER_B, { status: "active", body: body({ name: "Của B (mẫu)", branchIds: [B.branches[0].id] }) }));
      await as(tx, OWNER);
      expect(ok(await listPromotions({ tx }, OWNER, {})).promotions.map((p) => p.id)).not.toContain(mine.promotionId);
      expect(await updatePromotion({ tx }, OWNER, { promotionId: mine.promotionId, version: mine.version, body: body() })).toMatchObject({ ok: false, error: { code: "not_found" } });
    });
  });
});

describe("branch manager limits (AC4)", () => {
  it("a draft that spans a branch they do not hold: not editable, not deletable, no buttons, not movable onto another branch", async () => {
    await inRollback(OWNER, async (tx) => {
      const span = ok(await create(tx, "draft", { name: "Hai chi nhánh (mẫu)", branchIds: [B1, B2] }));
      const mineOnly = ok(await create(tx, "draft", { name: "Chi nhánh 1 (mẫu)", branchIds: [B1] }));
      await as(tx, MANAGER);
      const list = ok(await listPromotions({ tx }, MANAGER, {}));
      expect(list.promotions.find((p) => p.id === span.promotionId)).toMatchObject({ canEdit: false, canDelete: false, canActivate: false, canWithdraw: false });
      expect(list.promotions.find((p) => p.id === mineOnly.promotionId)).toMatchObject({ canEdit: true, canDelete: true, canActivate: false });
      expect(await refused(() => updatePromotion({ tx }, MANAGER, { promotionId: span.promotionId, version: span.version, body: body({ branchIds: [B1] }) }))).toBeInstanceOf(ForbiddenError);
      expect(await refused(() => deletePromotion({ tx }, MANAGER, { promotionId: span.promotionId, version: span.version }))).toBeInstanceOf(ForbiddenError);
      // Their own draft cannot be extended to a branch they do not hold, nor created for one.
      expect(await refused(() => updatePromotion({ tx }, MANAGER, { promotionId: mineOnly.promotionId, version: mineOnly.version, body: body({ branchIds: [B1, B2] }) }))).toBeInstanceOf(ForbiddenError);
      expect(await refused(() => create(tx, "draft", { branchIds: [B1, B2] }, MANAGER))).toBeInstanceOf(ForbiddenError);
      // Neither can they activate or withdraw anything.
      for (const act of [activatePromotion, withdrawPromotion]) expect(await refused(() => act({ tx }, MANAGER, { promotionId: mineOnly.promotionId, version: mineOnly.version })), act.name).toBeInstanceOf(ForbiddenError);
      // Database: the spanning draft is out of reach for updates and deletes; their own draft cannot become active.
      expect(await rows(tx, sql`update promotion set name = 'x (mẫu)' where id = ${span.promotionId} returning 1`)).toHaveLength(0);
      expect(await rows(tx, sql`delete from promotion where id = ${span.promotionId} returning 1`)).toHaveLength(0);
      expect(await rows(tx, sql`delete from promotion_branch where promotion_id = ${mineOnly.promotionId} and branch_id = ${B1} returning 1`)).toHaveLength(1);
    });
  });

  it("their draft stays inactive: not applicable for anyone, not in sales' list, until the owner activates it", async () => {
    await inRollback(OWNER, async (tx) => {
      await as(tx, MANAGER);
      const d = ok(await create(tx, "draft", { name: "Nháp của quản lý (mẫu)", branchIds: [B1] }, MANAGER));
      expect(ok(await listApplicablePromotions({ tx }, MANAGER, { branchId: B1 })).map((p) => p.promotionId)).not.toContain(d.promotionId);
      await as(tx, OWNER);
      expect(ok(await listApplicablePromotions({ tx }, OWNER, { branchId: B1 })).map((p) => p.promotionId)).not.toContain(d.promotionId);
      ok(await activatePromotion({ tx }, OWNER, { promotionId: d.promotionId, version: d.version }));
      expect(ok(await listApplicablePromotions({ tx }, OWNER, { branchId: B1 })).map((p) => p.promotionId)).toContain(d.promotionId);
    });
  });
});

describe("accountant is read only", () => {
  it("reads every state, has no create flag or action flags, and every write is refused with real arguments", async () => {
    await inRollback(OWNER, async (tx) => {
      const act = ok(await create(tx, "active", { name: "Kế toán xem (mẫu)", branchIds: [B1, B2] }));
      const draft = ok(await create(tx, "draft", { name: "Nháp kế toán (mẫu)", branchIds: [B1] }));
      await as(tx, ACCOUNTANT);
      const list = ok(await listPromotions({ tx }, ACCOUNTANT, {}));
      expect(list.canCreate).toBe(false);
      expect(list.canActivate).toBe(false);
      expect(list.promotions.map((p) => p.id)).toEqual(expect.arrayContaining([act.promotionId, draft.promotionId]));
      expect(list.promotions.every((p) => !p.canEdit && !p.canActivate && !p.canWithdraw && !p.canDelete)).toBe(true);
      const a = { promotionId: act.promotionId, version: act.version };
      expect(await refused(() => createPromotion({ tx }, ACCOUNTANT, { status: "draft", body: body({ branchIds: [B1] }) }))).toBeInstanceOf(ForbiddenError);
      expect(await refused(() => updatePromotion({ tx }, ACCOUNTANT, { ...a, body: body({ branchIds: [B1, B2] }) }))).toBeInstanceOf(ForbiddenError);
      for (const f of [activatePromotion, withdrawPromotion, deletePromotion]) expect(await refused(() => f({ tx }, ACCOUNTANT, a)), f.name).toBeInstanceOf(ForbiddenError);
      expect(await rows(tx, sql`update promotion set name = 'x (mẫu)' where id = ${act.promotionId} returning 1`)).toHaveLength(0);
      expect(await rows(tx, sql`delete from promotion where id = ${draft.promotionId} returning 1`)).toHaveLength(0);
      await expect(tx.transaction((sp) => sp.execute(sql`insert into promotion (tenant_id, name, discount_type, percent_bp, valid_from, status) values (${A.id}, 'x (mẫu)', 'percent', 100, '2026-01-01', 'draft')`))).rejects.toThrow();
      // Nothing was audited for the refused attempts (the entry point audits denials as permission.denied).
      await as(tx, OWNER);
      expect((await promoAudits(tx)).filter((e) => e.actor_user_id === ACCOUNTANT.userId)).toHaveLength(0);
    });
  });
});

describe("audit: right action, right actor, owner reads", () => {
  it("each change writes its own action under the actor; branch manager's draft is audited but only the owner reads it; refusals and stale answers write none", async () => {
    await inRollback(OWNER, async (tx) => {
      await as(tx, MANAGER);
      const d = ok(await create(tx, "draft", { name: "Nháp kiểm toán (mẫu)", branchIds: [B1] }, MANAGER));
      ok(await updatePromotion({ tx }, MANAGER, { promotionId: d.promotionId, version: d.version, body: body({ name: "Nháp kiểm toán (mẫu)", branchIds: [B1], percentBp: 2500 }) }));
      // Refusals and stale answers.
      await refused(() => create(tx, "active", { branchIds: [B1] }, MANAGER));
      await refused(() => activatePromotion({ tx }, MANAGER, { promotionId: d.promotionId, version: d.version + 1 }));
      expect(await updatePromotion({ tx }, MANAGER, { promotionId: d.promotionId, version: d.version, body: body({ branchIds: [B1], percentBp: 3000 }) })).toMatchObject({ error: { code: "conflict.stale" } });
      expect(await create(tx, "draft", { branchIds: [B1], percentBp: 10001 }, MANAGER)).toMatchObject({ ok: false });
      // The manager reads no promotion audit at all, even their own.
      expect(await promoAudits(tx)).toHaveLength(0);

      await as(tx, OWNER);
      expect((await promoAudits(tx, d.promotionId)).map((a) => [a.action, a.actor_user_id])).toEqual([
        ["promotion.created", MANAGER.userId],
        ["promotion.updated", MANAGER.userId],
      ]);
      expect(await promoAudits(tx)).toHaveLength(2);
      ok(await activatePromotion({ tx }, OWNER, { promotionId: d.promotionId, version: d.version + 1 }));
      const w = ok(await withdrawPromotion({ tx }, OWNER, { promotionId: d.promotionId, version: d.version + 2 }));
      ok(await deletePromotion({ tx }, OWNER, { promotionId: d.promotionId, version: w.version }));
      expect((await promoAudits(tx, d.promotionId)).map((a) => a.action)).toEqual(["promotion.created", "promotion.updated", "promotion.activated", "promotion.withdrawn", "promotion.deleted"]);
      for (const r of [ACCOUNTANT, SALES, ctx("hr"), ctx("teacher")]) {
        await as(tx, r);
        expect(await promoAudits(tx), r.role).toHaveLength(0);
      }
    });
  });
});

describe("stale versions (the owner saved first)", () => {
  it("withdraw, delete and a manager's edit on an old version are conflict.stale and change nothing", async () => {
    await inRollback(OWNER, async (tx) => {
      const p = ok(await create(tx, "active", { name: "Cũ (mẫu)", branchIds: [B1] }));
      const edited = ok(await updatePromotion({ tx }, OWNER, { promotionId: p.promotionId, version: p.version, body: body({ name: "Cũ (mẫu)", branchIds: [B1], percentBp: 1200 }) }));
      const old = { promotionId: p.promotionId, version: p.version };
      expect(await withdrawPromotion({ tx }, OWNER, old)).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
      expect(await deletePromotion({ tx }, OWNER, old)).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
      const [row] = await rows<{ status: string; version: number; percent_bp: number }>(tx, sql`select status, version, percent_bp from promotion where id = ${p.promotionId}`);
      expect(row).toMatchObject({ status: "active", version: edited.version, percent_bp: 1200 });
      expect((await promoAudits(tx, p.promotionId)).map((a) => a.action)).toEqual(["promotion.created", "promotion.updated"]);

      const d = ok(await create(tx, "draft", { name: "Nháp cũ (mẫu)", branchIds: [B1] }));
      await as(tx, MANAGER);
      ok(await updatePromotion({ tx }, MANAGER, { promotionId: d.promotionId, version: d.version, body: body({ name: "Nháp cũ (mẫu)", branchIds: [B1], percentBp: 700 }) }));
      expect(await updatePromotion({ tx }, MANAGER, { promotionId: d.promotionId, version: d.version, body: body({ name: "Nháp cũ (mẫu)", branchIds: [B1], percentBp: 800 }) })).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
      expect(await deletePromotion({ tx }, MANAGER, { promotionId: d.promotionId, version: d.version })).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
      expect((await rows<{ percent_bp: number }>(tx, sql`select percent_bp from promotion where id = ${d.promotionId}`))[0].percent_bp).toBe(700);
    });
  });
});
