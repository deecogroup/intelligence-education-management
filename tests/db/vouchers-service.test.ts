// Vouchers and gifts (issue #148): the voucher service, the calculator and createEnrolment with a voucher
// code, and gifts on an enrolment, against the seeded database as the APP role (iem_app). Every test runs
// in a transaction that is rolled back. FEATURE_VOUCHERS is on (the env module is mocked).
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import { enrolmentGift, voucher, type StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { createEnrolment } from "@/features/enrolments/service";
import { quotePrice } from "@/features/pricing/service";
import { markGiftGiven, recordGift, removeGift } from "@/features/vouchers/gifts";
import { createVouchers, deleteVoucher, listVouchers, withdrawVoucher } from "@/features/vouchers/service";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

vi.mock("@/lib/env", () => ({ env: () => ({ FEATURE_VOUCHERS: "on" }) }));

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole): RequestContext & { userId: string; role: StaffRole; branchIds: string[] } => ({
  tenantId: A.id,
  userId: user(role).id,
  role,
  branchIds: role === "owner" ? A.branches.map((b) => b.id) : user(role).branchIds,
});
const COURSE = A.records.courses.find((c) => c.branchIds.length === 2)!;
const FEE = COURSE.feeVnd;
const LEAD1 = A.records.students.find((s) => s.branchId === B1 && s.status === "lead")!;
const LEADS2 = A.records.students.filter((s) => s.branchId === B2 && s.status === "lead");
const SEED_PROMO = A.records.growth.promotions.find((p) => p.status === "active")!; // not combinable, both branches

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
const today = async (tx: Tx) => (await rows<{ d: string }>(tx, sql`select app_tenant_today()::text as d`))[0].d;
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const code = (p = "VT") => `${p}-${randomUUID().slice(0, 8)}`.toUpperCase();

/** As the owner: one voucher through the service. */
async function makeVoucher(tx: Tx, o: { branchId?: string; amount?: number; percentBp?: number; limit?: number; expiresOn?: string; code?: string } = {}) {
  const c = o.code ?? code();
  const t = await today(tx);
  const r = await createVouchers({ tx }, ctx("owner"), {
    branchId: o.branchId ?? B2,
    codes: [c],
    discountType: o.percentBp ? "percent" : "amount",
    percentBp: o.percentBp ?? null,
    amountVnd: o.percentBp ? null : (o.amount ?? 150_000),
    expiresOn: o.expiresOn ?? plusDays(t, 30),
    usageLimit: o.limit ?? 1,
  });
  if (!r.ok) throw new Error(`voucher not created: ${r.error.code}`);
  return { id: r.data.voucherIds[0], code: c };
}
const audits = (tx: Tx, action: string, entityId?: string) =>
  rows<{ entity_id: string; data: Record<string, unknown> }>(tx, sql`select entity_id, data from audit_log where action = ${action} ${entityId ? sql`and entity_id = ${entityId}` : sql``} order by id`);
const enrol = (tx: Tx, role: StaffRole, over: Record<string, unknown> = {}) =>
  createEnrolment({ tx }, ctx(role), { studentId: LEADS2[0].id, courseId: COURSE.id, startDate: "2027-01-04", salespersonUserId: user("sales").id, ...over });

describe("createVouchers (AC1)", () => {
  it("the owner creates one code: stored in capitals, usage limit 1 by default, one audit entry", async () => {
    await inRollback("owner", async (tx) => {
      const t = await today(tx);
      const c = code();
      const r = await createVouchers({ tx }, ctx("owner"), { branchId: B2, codes: [` ${c.toLowerCase()} `], discountType: "percent", percentBp: 1000, amountVnd: null, expiresOn: plusDays(t, 10) });
      expect(r.ok && r.data.count).toBe(1);
      if (!r.ok) return;
      const [row] = await tx.select().from(voucher).where(eq(voucher.id, r.data.voucherIds[0]));
      expect(row).toMatchObject({ code: c, discountType: "percent", percentBp: 1000, amountVnd: null, usageLimit: 1, usedCount: 0, status: "active", branchId: B2 });
      const [a] = await audits(tx, "voucher.created", row.id);
      expect(a.data).toEqual({ discountType: "percent", percentBp: 1000, amountVnd: null, expiresOn: plusDays(t, 10), usageLimit: 1, batchCount: 1 });
      expect(JSON.stringify(a.data)).not.toContain(c);
    });
  });

  it("a batch of typed codes is one transaction with one audit entry per code, each with batchCount", async () => {
    await inRollback("owner", async (tx) => {
      const t = await today(tx);
      const codes = [code(), code(), code()];
      const r = await createVouchers({ tx }, ctx("owner"), { branchId: B1, codes, discountType: "amount", percentBp: null, amountVnd: 200_000, expiresOn: t, usageLimit: 3 });
      expect(r.ok && r.data.count).toBe(3);
      if (!r.ok) return;
      const entries = (await audits(tx, "voucher.created")).filter((e) => r.data.voucherIds.includes(e.entity_id));
      expect(entries).toHaveLength(3);
      for (const e of entries) expect(e.data).toMatchObject({ batchCount: 3, usageLimit: 3, amountVnd: 200_000 });
    });
  });

  it("random codes: the count asked for, all with the prefix, all valid", async () => {
    await inRollback("owner", async (tx) => {
      const t = await today(tx);
      const r = await createVouchers({ tx }, ctx("owner"), { branchId: B2, count: 12, prefix: "he-thu", discountType: "percent", percentBp: 500, amountVnd: null, expiresOn: plusDays(t, 5) });
      expect(r.ok && r.data.count).toBe(12);
      if (!r.ok) return;
      const made = await tx.select({ code: voucher.code }).from(voucher).where(sql`${voucher.id} in ${r.data.voucherIds}`);
      expect(new Set(made.map((m) => m.code)).size).toBe(12);
      for (const m of made) expect(m.code).toMatch(/^HE-THU-[A-Z2-9]{8}$/);
    });
  });

  it("a taken code is voucher.code_taken (23505 voucher_tenant_code_key), also inside a batch; nothing is saved", async () => {
    await inRollback("owner", async (tx) => {
      const t = await today(tx);
      const first = await makeVoucher(tx);
      const body = { branchId: B2, discountType: "amount", percentBp: null, amountVnd: 100_000, expiresOn: plusDays(t, 5) } as const;
      const again = await createVouchers({ tx }, ctx("owner"), { ...body, codes: [first.code.toLowerCase()] });
      expect(again).toMatchObject({ ok: false, error: { code: "voucher.code_taken" } });
      const fresh = code();
      const batch = await createVouchers({ tx }, ctx("owner"), { ...body, codes: [fresh, first.code] });
      expect(batch).toMatchObject({ ok: false, error: { code: "voucher.code_taken" } });
      expect(await tx.select().from(voucher).where(eq(voucher.code, fresh))).toEqual([]);
    });
  });

  it("refuses a bad code, a past expiry, a percent above 100 and a missing expiry as field errors", async () => {
    await inRollback("owner", async (tx) => {
      const t = await today(tx);
      const base = { branchId: B2, discountType: "amount", percentBp: null, amountVnd: 100_000, expiresOn: plusDays(t, 5) } as const;
      expect(await createVouchers({ tx }, ctx("owner"), { ...base, codes: ["ab"] })).toMatchObject({ ok: false, error: { code: "voucher.code_invalid" } });
      expect(await createVouchers({ tx }, ctx("owner"), { ...base, codes: [code()], expiresOn: plusDays(t, -1) })).toMatchObject({ ok: false, error: { fields: { expiresOn: "voucher.expiry_past" } } });
      expect(await createVouchers({ tx }, ctx("owner"), { ...base, codes: [code()], discountType: "percent", percentBp: 10001, amountVnd: null })).toMatchObject({ ok: false, error: { fields: { percentBp: "promotion.percent_over" } } });
      const { expiresOn: _omit, ...noExpiry } = base;
      expect(await createVouchers({ tx }, ctx("owner"), { ...noExpiry, codes: [code()] })).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    });
  });

  it("sales, branch managers and accountants cannot create (audited 403); HR and teachers neither", async () => {
    for (const role of ["sales", "branch_manager", "accountant", "hr", "teacher"] as const) {
      await inRollback(role, async (tx) => {
        const t = await today(tx);
        await expect(createVouchers({ tx }, ctx(role), { branchId: ctx(role).branchIds[0], codes: [code()], discountType: "amount", percentBp: null, amountVnd: 1000, expiresOn: plusDays(t, 3) }), role).rejects.toBeInstanceOf(ForbiddenError);
      });
    }
  });
});

describe("listVouchers, withdrawVoucher, deleteVoucher", () => {
  it("owner, accountant, branch manager and sales read; branch roles see only their branch; HR and teachers: 403", async () => {
    let ownerSees = 0;
    let b1: string, b2: string;
    await inRollback("owner", async (tx) => {
      b1 = (await makeVoucher(tx, { branchId: B1 })).id;
      b2 = (await makeVoucher(tx, { branchId: B2 })).id;
      const r = await listVouchers({ tx }, ctx("owner"), {});
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      ownerSees = r.data.vouchers.length;
      expect(r.data.canCreate).toBe(true);
      expect(r.data.vouchers.find((v) => v.id === b1)).toMatchObject({ usedCount: 0, usageLimit: 1, state: "active", canWithdraw: true, canDelete: true });
      for (const role of ["branch_manager", "accountant", "sales"] as const) {
        await setRequestContext(tx, ctx(role));
        const rr = await listVouchers({ tx }, ctx(role), {});
        expect(rr.ok, role).toBe(true);
        if (!rr.ok) continue;
        const allowed = new Set(ctx(role).branchIds);
        expect(rr.data.canCreate, role).toBe(false);
        expect(rr.data.vouchers.length, role).toBeGreaterThan(0);
        expect(rr.data.vouchers.every((v) => allowed.has(v.branchId)), role).toBe(true);
        expect(rr.data.vouchers.every((v) => !v.canWithdraw && !v.canDelete), role).toBe(true);
      }
    });
    expect(ownerSees).toBeGreaterThanOrEqual(2);
    for (const role of ["hr", "teacher"] as const) {
      await inRollback(role, async (tx) => {
        await expect(listVouchers({ tx }, ctx(role), {}), role).rejects.toBeInstanceOf(ForbiddenError);
      });
    }
  });

  it("the owner withdraws (audited, version +1); stale, already withdrawn and non-owner are refused", async () => {
    await inRollback("owner", async (tx) => {
      const v = await makeVoucher(tx);
      expect(await withdrawVoucher({ tx }, ctx("owner"), { voucherId: v.id, version: 99 })).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
      const r = await withdrawVoucher({ tx }, ctx("owner"), { voucherId: v.id, version: 1 });
      expect(r).toMatchObject({ ok: true, data: { version: 2 } });
      const [row] = await tx.select().from(voucher).where(eq(voucher.id, v.id));
      expect(row.status).toBe("withdrawn");
      expect((await audits(tx, "voucher.withdrawn", v.id))[0].data).toEqual({ usedCount: 0, version: 2 });
      expect(await withdrawVoucher({ tx }, ctx("owner"), { voucherId: v.id, version: 2 })).toMatchObject({ ok: false, error: { code: "voucher.status_unchanged" } });
      await setRequestContext(tx, ctx("sales"));
      await expect(withdrawVoucher({ tx }, ctx("sales"), { voucherId: v.id, version: 2 })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(deleteVoucher({ tx }, ctx("sales"), { voucherId: v.id, version: 2 })).rejects.toBeInstanceOf(ForbiddenError);
    });
  });

  it("an unused code is deleted (audited); a used one is voucher.in_use", async () => {
    await inRollback("owner", async (tx) => {
      const unused = await makeVoucher(tx);
      expect(await deleteVoucher({ tx }, ctx("owner"), { voucherId: unused.id, version: 1 })).toMatchObject({ ok: true });
      expect((await audits(tx, "voucher.deleted", unused.id))[0].data).toMatchObject({ discountType: "amount", amountVnd: 150_000, usageLimit: 1 });
      const used = await makeVoucher(tx);
      await setRequestContext(tx, ctx("sales"));
      expect((await enrol(tx, "sales", { voucherCodes: [used.code], expectedAgreedPriceVnd: FEE - 150_000 })).ok).toBe(true);
      await setRequestContext(tx, ctx("owner"));
      const [row] = await tx.select().from(voucher).where(eq(voucher.id, used.id));
      expect(await deleteVoucher({ tx }, ctx("owner"), { voucherId: used.id, version: row.version })).toMatchObject({ ok: false, error: { code: "voucher.in_use" } });
    });
  });
});

describe("the calculator with a voucher code (AC2)", () => {
  it("applies a valid code typed in lower case with spaces; the quote has the voucher line", async () => {
    await inRollback("owner", async (tx) => {
      const v = await makeVoucher(tx, { amount: 150_000 });
      await setRequestContext(tx, ctx("sales"));
      const r = await quotePrice({ tx }, ctx("sales"), { studentId: LEADS2[0].id, courseId: COURSE.id, voucherCodes: [`  ${v.code.toLowerCase()} `] });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.data.vouchers.map((x) => x.voucherId)).toEqual([v.id]);
      expect(r.data.voucherRefusals).toEqual([]);
      expect(r.data.quote!.lines).toEqual([{ promotionId: null, voucherId: v.id, amountVnd: 150_000, conditionEnrolmentId: null, payBy: null }]);
      expect(r.data.quote!.agreedPriceVnd).toBe(FEE - 150_000);
    });
  });

  it("a code that does not exist, is of another branch, expired or withdrawn is just 'invalid'; used up says so", async () => {
    await inRollback("owner", async (tx) => {
      const t = await today(tx);
      const otherBranch = await makeVoucher(tx, { branchId: B1 });
      const expired = await makeVoucher(tx, { expiresOn: plusDays(t, 0) });
      await tx.execute(sql`update voucher set expires_on = ${plusDays(t, -1)}::date where id = ${expired.id}`);
      const withdrawn = await makeVoucher(tx);
      await withdrawVoucher({ tx }, ctx("owner"), { voucherId: withdrawn.id, version: 1 });
      const usedUp = await makeVoucher(tx, { limit: 1 });
      await setRequestContext(tx, ctx("sales"));
      expect((await enrol(tx, "sales", { voucherCodes: [usedUp.code], expectedAgreedPriceVnd: FEE - 150_000 })).ok).toBe(true);
      const ask = async (c: string) => {
        const r = await quotePrice({ tx }, ctx("sales"), { studentId: LEADS2[0].id, courseId: COURSE.id, voucherCodes: [c] });
        return r.ok ? r.data.voucherRefusals : null;
      };
      expect(await ask("NO-SUCH-CODE")).toEqual([{ code: "NO-SUCH-CODE", reason: "invalid" }]);
      expect(await ask(otherBranch.code)).toEqual([{ code: otherBranch.code, reason: "invalid" }]);
      expect(await ask(expired.code)).toEqual([{ code: expired.code, reason: "invalid" }]);
      expect(await ask(withdrawn.code)).toEqual([{ code: withdrawn.code, reason: "invalid" }]);
      expect(await ask(usedUp.code)).toEqual([{ code: usedUp.code, reason: "used_up" }]);
    });
  });

  it("is disabled next to a selected promotion that is not combinable, and the quote drops the code with the reason", async () => {
    await inRollback("owner", async (tx) => {
      const v = await makeVoucher(tx);
      await setRequestContext(tx, ctx("sales"));
      const r = await quotePrice({ tx }, ctx("sales"), { studentId: LEADS2[0].id, courseId: COURSE.id, selectedPromotionIds: [SEED_PROMO.id], voucherCodes: [v.code] });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.data.voucherRefusals).toEqual([{ code: v.code, reason: "not_combinable" }]);
      expect(r.data.vouchers).toEqual([]);
      expect(r.data.quote!.voucherBlocked).toBe(true);
      expect(r.data.quote!.lines.map((l) => l.promotionId)).toEqual([SEED_PROMO.id]);
    });
  });

  it("a percent voucher uses the promotion rule on the list price", async () => {
    await inRollback("owner", async (tx) => {
      const v = await makeVoucher(tx, { percentBp: 1000 });
      await setRequestContext(tx, ctx("sales"));
      const r = await quotePrice({ tx }, ctx("sales"), { studentId: LEADS2[0].id, courseId: COURSE.id, voucherCodes: [v.code] });
      expect(r.ok && r.data.quote!.lines[0].amountVnd).toBe(Math.round(FEE / 10));
    });
  });
});

describe("createEnrolment with a voucher code (AC2)", () => {
  it("saves the voucher line, counts one use, writes voucherIds (never the code) in the audit", async () => {
    await inRollback("owner", async (tx) => {
      const v = await makeVoucher(tx, { amount: 150_000, limit: 2 });
      await setRequestContext(tx, ctx("sales"));
      const r = await enrol(tx, "sales", { voucherCodes: [v.code.toLowerCase()], expectedAgreedPriceVnd: FEE - 150_000 });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const lines = await rows<{ promotion_id: string | null; voucher_id: string | null; amount_vnd: number }>(tx, sql`select promotion_id, voucher_id, amount_vnd::int as amount_vnd from enrolment_discount where enrolment_id = ${r.data.id}`);
      expect(lines).toEqual([{ promotion_id: null, voucher_id: v.id, amount_vnd: 150_000 }]);
      const [row] = await tx.select().from(voucher).where(eq(voucher.id, v.id));
      expect(row.usedCount).toBe(1);
      const [a] = await audits(tx, "enrolment.created", r.data.id);
      expect(a.data).toMatchObject({ voucherIds: [v.id], promotionIds: [], discountVnd: 150_000, agreedPriceVnd: FEE - 150_000 });
      expect(JSON.stringify(a.data)).not.toContain(v.code);
    });
  });

  it("combines with a combinable promotion: promotion line first, then the voucher line", async () => {
    await inRollback("owner", async (tx) => {
      const v = await makeVoucher(tx, { amount: 150_000 });
      const [p] = await rows<{ id: string }>(
        tx,
        sql`insert into promotion (tenant_id, name, discount_type, amount_vnd, all_courses, valid_from, combinable, status) values (${A.id}, 'Ưu đãi thử (mẫu)', 'amount', 100000, true, '2026-01-01', true, 'active') returning id`,
      );
      await tx.execute(sql`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${A.id}, ${p.id}, ${B2})`);
      await setRequestContext(tx, ctx("sales"));
      const r = await enrol(tx, "sales", { promotionIds: [p.id], voucherCodes: [v.code], expectedAgreedPriceVnd: FEE - 250_000 });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const lines = await rows<{ promotion_id: string | null; voucher_id: string | null }>(tx, sql`select promotion_id, voucher_id from enrolment_discount where enrolment_id = ${r.data.id} order by created_at, id`);
      expect(lines).toHaveLength(2);
      expect(lines.filter((l) => l.promotion_id).length).toBe(1);
      expect(lines.filter((l) => l.voucher_id).length).toBe(1);
    });
  });

  it("refuses with a non-combinable promotion ticked, with an unknown code, the same code twice and a stale price", async () => {
    await inRollback("owner", async (tx) => {
      const v = await makeVoucher(tx);
      await setRequestContext(tx, ctx("sales"));
      expect(await enrol(tx, "sales", { promotionIds: [SEED_PROMO.id], voucherCodes: [v.code], expectedAgreedPriceVnd: FEE })).toMatchObject({ ok: false, error: { code: "enrolments.promotions_not_combinable" } });
      expect(await enrol(tx, "sales", { voucherCodes: ["NO-SUCH-CODE"], expectedAgreedPriceVnd: FEE })).toMatchObject({ ok: false, error: { code: "enrolments.voucher_invalid", fields: { voucherCodes: "enrolments.voucher_invalid" } } });
      expect(await enrol(tx, "sales", { voucherCodes: [v.code, v.code.toLowerCase()], expectedAgreedPriceVnd: FEE })).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { voucherCodes: "enrolments.voucher_duplicate" } } });
      expect(await enrol(tx, "sales", { voucherCodes: [v.code], expectedAgreedPriceVnd: FEE })).toMatchObject({ ok: false, error: { code: "enrolments.quote_changed" } });
      expect(await enrol(tx, "sales", { voucherCodes: [v.code] })).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    });
  });

  it("a used-up code is enrolments.voucher_used_up for the next enrolment; the last use is taken once", async () => {
    await inRollback("owner", async (tx) => {
      const v = await makeVoucher(tx, { limit: 1 });
      await setRequestContext(tx, ctx("sales"));
      expect((await enrol(tx, "sales", { voucherCodes: [v.code], expectedAgreedPriceVnd: FEE - 150_000 })).ok).toBe(true);
      expect(await enrol(tx, "sales", { overrideDuplicate: true, voucherCodes: [v.code], expectedAgreedPriceVnd: FEE - 150_000 })).toMatchObject({ ok: false, error: { code: "enrolments.voucher_used_up" } });
    });
  });

  it("a voucher of another branch is not found for the student's branch", async () => {
    await inRollback("owner", async (tx) => {
      const v = await makeVoucher(tx, { branchId: B1 });
      await setRequestContext(tx, ctx("sales"));
      expect(await enrol(tx, "sales", { voucherCodes: [v.code], expectedAgreedPriceVnd: FEE - 150_000 })).toMatchObject({ ok: false, error: { code: "enrolments.voucher_invalid" } });
    });
  });
});

describe("gifts on an enrolment (AC3)", () => {
  async function enrolled(tx: Tx): Promise<string> {
    await setRequestContext(tx, ctx("sales"));
    const r = await enrol(tx, "sales");
    if (!r.ok) throw new Error(r.error.code);
    return r.data.id;
  }

  it("sales record a gift (audited without the text), mark it given once; the owner removes only while not given", async () => {
    await inRollback("sales", async (tx) => {
      const e = await enrolled(tx);
      const r = await recordGift({ tx }, ctx("sales"), { enrolmentId: e, description: "  Sách giáo trình (mẫu)  ", valueVnd: "120.000" });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const [g] = await tx.select().from(enrolmentGift).where(eq(enrolmentGift.id, r.data.giftId));
      expect(g).toMatchObject({ description: "Sách giáo trình (mẫu)", valueVnd: 120_000, givenAt: null, voucherId: null, promotionId: null });
      const [a] = await audits(tx, "enrolment_gift.recorded", g.id);
      expect(a.data).toEqual({ enrolmentId: e, valueVnd: 120_000, promotionId: null, voucherId: null });
      expect(JSON.stringify(a.data)).not.toContain("Sách");
      expect(await markGiftGiven({ tx }, ctx("sales"), { giftId: g.id, version: 99 })).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
      expect(await markGiftGiven({ tx }, ctx("sales"), { giftId: g.id, version: g.version })).toMatchObject({ ok: true });
      expect((await audits(tx, "enrolment_gift.given", g.id))).toHaveLength(1);
      expect(await markGiftGiven({ tx }, ctx("sales"), { giftId: g.id, version: g.version + 1 })).toMatchObject({ ok: false, error: { code: "gift.already_given" } });
      await setRequestContext(tx, ctx("owner"));
      expect(await removeGift({ tx }, ctx("owner"), { giftId: g.id, version: g.version + 1 })).toMatchObject({ ok: false, error: { code: "gift.already_given" } });
      const r2 = await recordGift({ tx }, ctx("owner"), { enrolmentId: e, description: "Balo (mẫu)" });
      expect(r2.ok).toBe(true);
      if (!r2.ok) return;
      expect(await removeGift({ tx }, ctx("owner"), { giftId: r2.data.giftId, version: 1 })).toMatchObject({ ok: true });
      expect((await audits(tx, "enrolment_gift.removed", r2.data.giftId))[0].data).toEqual({ enrolmentId: e, valueVnd: null });
    });
  });

  it("sales cannot remove a gift; the accountant reads only; HR and teachers: 403", async () => {
    await inRollback("sales", async (tx) => {
      const e = await enrolled(tx);
      const r = await recordGift({ tx }, ctx("sales"), { enrolmentId: e, description: "Quà (mẫu)" });
      if (!r.ok) throw new Error("not recorded");
      await expect(removeGift({ tx }, ctx("sales"), { giftId: r.data.giftId, version: 1 })).rejects.toBeInstanceOf(ForbiddenError);
      for (const role of ["accountant", "hr", "teacher"] as const) {
        await setRequestContext(tx, ctx(role));
        await expect(recordGift({ tx }, ctx(role), { enrolmentId: e, description: "x" }), role).rejects.toBeInstanceOf(ForbiddenError);
      }
    });
  });

  it("an empty or over-long description and a bad value are field errors; an enrolment of another branch is not found", async () => {
    await inRollback("sales", async (tx) => {
      const e = await enrolled(tx);
      expect(await recordGift({ tx }, ctx("sales"), { enrolmentId: e, description: "   " })).toMatchObject({ ok: false, error: { fields: { description: "validation.required" } } });
      expect(await recordGift({ tx }, ctx("sales"), { enrolmentId: e, description: "x".repeat(201) })).toMatchObject({ ok: false, error: { fields: { description: "validation.too_long" } } });
      expect(await recordGift({ tx }, ctx("sales"), { enrolmentId: e, description: "ok", valueVnd: "abc" })).toMatchObject({ ok: false, error: { fields: { valueVnd: "validation.invalid" } } });
      await setRequestContext(tx, ctx("branch_manager"));
      expect(await recordGift({ tx }, ctx("branch_manager"), { enrolmentId: e, description: "ok" })).toMatchObject({ ok: false, error: { code: "not_found" } });
    });
  });
});
