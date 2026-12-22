// Discount, referral and promotion usage report (issue #166) end to end as the database roles with fake data. Every case
// runs in a rolled-back transaction; nothing is committed.
// * Who (AC5): owner, branch manager and accountant of the named branches; sales, HR and teachers ForbiddenError before
//   any query; a manager naming another branch is refused.
// * Discounts (AC1): per month, branch and type equals an independent sum of the enrolment_discount rows (the current
//   price revision only, a promotion line split by its kind, a voucher line, a manual line, month edges in the tenant's
//   time zone) and agrees with getDiscountMonths (the owner overview's rule) to the dong.
// * Referrals (AC2): recorded, enrolled and rewarded per month from the referral rows.
// * Promotions (AC3): times used and total discount per promotion equal the promotion lines of the range.
// * Isolation: the other center never appears; a manager sees only their branch.
// * Export (AC4): one file per report and one audit entry per exported branch, without amounts.
import { strFromU8, unzipSync } from "fflate";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { makePromotionExportLabels } from "@/features/promotion-reports/labels";
import { buildPromotionFile, getPromotionReport, getPromotionTotals } from "@/features/promotion-reports/service";
import type { StaffContext } from "@/lib/auth/session";
import { ForbiddenError } from "@/lib/permissions/map";
import { getDiscountMonths } from "@/modules/records";
import vi from "../../messages/vi.json";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, t = A): StaffContext => ({
  actorType: "user",
  tenantId: t.id,
  userId: user(role, t).id,
  role,
  branchIds: role === "owner" ? t.branches.map((b) => b.id) : user(role, t).branchIds,
});
const STARTERS = A.records.courses.find((c) => c.billingUnit === "sessions" && c.branchIds.includes(B1) && c.branchIds.includes(B2))!;
const FROM = "2026-01";
const TO = "2026-03";
const ALL = [B1, B2];

const labels = makePromotionExportLabels((key, values) => {
  let v: unknown = vi.promotionReport;
  for (const k of key.split(".")) v = (v as Record<string, unknown>)[k];
  return String(v).replace(/\{(\w+)(?:, number)?\}/g, (_, n: string) => String(values?.[n] ?? ""));
});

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
async function inRollback<T>(c: StaffContext, fn: (tx: Tx) => Promise<T>, db?: Db): Promise<T> {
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
/** Discount lines get their date from the database (enrolment_discount_stamp), so past months need the stamp switched off: the table owner, in a rolled-back transaction. The figures are still read under the context's row security. */
const inOwnerRollback = <T,>(c: StaffContext, fn: (tx: Tx) => Promise<T>) =>
  inRollback(
    c,
    async (tx) => {
      await tx.execute(sql`alter table enrolment_discount disable trigger enrolment_discount_stamp`);
      await tx.execute(sql`alter table enrolment_discount disable trigger enrolment_discount_guard`);
      await tx.execute(sql`alter table referral disable trigger referral_guard`);
      return fn(tx);
    },
    owner.db,
  );
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];

let seq = 0;
async function enrol(tx: Tx, branchId: string) {
  const code = `PR-${++seq}-${Date.now().toString(36)}`;
  const [s] = await rows<{ id: string }>(tx, sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${branchId}, ${code}, ${`Học Viên Ưu Đãi ${code} (Mẫu)`}) returning id`);
  const [e] = await rows<{ id: string }>(tx, sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased) values (${A.id}, ${branchId}, ${s.id}, ${STARTERS.id}, '2026-01-05'::date, 10) returning id`);
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                       values (${A.id}, ${branchId}, ${e.id}, 1, (select f.fee_vnd from course_fee f where f.course_id = ${STARTERS.id} and f.branch_id = ${branchId}), (select f.fee_vnd from course_fee f where f.course_id = ${STARTERS.id} and f.branch_id = ${branchId}) - 500000)`);
  return { enrolmentId: e.id, studentId: s.id };
}
async function promotion(tx: Tx, name: string, kind: "standard" | "sibling" | "early_renewal") {
  const [p] = await rows<{ id: string }>(
    tx,
    sql`insert into promotion (tenant_id, name, kind, discount_type, amount_vnd, valid_from, combinable, status, all_courses, renewal_window_days)
        values (${A.id}, ${name}, ${kind}, 'amount', 1000000, '2026-01-01', true, 'active', true, ${kind === "early_renewal" ? 30 : null}) returning id`,
  );
  for (const b of ALL) await tx.execute(sql`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${A.id}, ${p.id}, ${b})`);
  return p.id;
}
const line = (tx: Tx, branchId: string, enrolmentId: string, at: string, amount: number, o: { promotionId?: string; revision?: number } = {}) =>
  tx.execute(sql`insert into enrolment_discount (tenant_id, branch_id, enrolment_id, price_revision, promotion_id, amount_vnd, created_at)
                 values (${A.id}, ${branchId}, ${enrolmentId}, ${o.revision ?? 1}, ${o.promotionId ?? null}, ${amount}, ${at}::timestamptz)`);

describe("who may read the report (AC5)", () => {
  it("owner, branch manager and accountant read their branches", async () => {
    for (const role of ["owner", "branch_manager", "accountant"] as const) {
      const c = ctx(role);
      const branchIds = role === "owner" ? ALL : c.branchIds;
      const r = await inRollback(c, (tx) => getPromotionReport(tx, c, { branchIds, from: FROM, to: TO }));
      expect(r.branchIds, role).toEqual(branchIds);
    }
  });
  it("sales, HR and teachers are refused before anything is read", async () => {
    for (const role of ["sales", "hr", "teacher"] as const) {
      const c = ctx(role);
      await expect(inRollback(c, (tx) => getPromotionReport(tx, c, { branchIds: [], from: FROM, to: TO })), role).rejects.toBeInstanceOf(ForbiddenError);
      await expect(inRollback(c, (tx) => getPromotionTotals(tx, c, { branchIds: c.branchIds, from: FROM, to: TO })), role).rejects.toBeInstanceOf(ForbiddenError);
    }
  });
  it("a branch manager naming a branch that is not theirs is refused", async () => {
    const c = ctx("branch_manager");
    const other = ALL.find((b) => !c.branchIds.includes(b));
    if (!other) return;
    await expect(inRollback(c, (tx) => getPromotionReport(tx, c, { branchIds: [other], from: FROM, to: TO }))).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("discounts by month, branch and type (AC1)", () => {
  async function fixture(tx: Tx) {
    const standard = await promotion(tx, "Ưu đãi chung (mẫu)", "standard");
    const sibling = await promotion(tx, "Ưu đãi anh chị em (mẫu)", "sibling");
    const early = await promotion(tx, "Ưu đãi gia hạn sớm (mẫu)", "early_renewal");
    const e1 = await enrol(tx, B1);
    const e2 = await enrol(tx, B1);
    const e3 = await enrol(tx, B2);
    const e4 = await enrol(tx, B2);
    await line(tx, B1, e1.enrolmentId, "2026-01-10T09:00:00+07:00", 100_001, { promotionId: standard });
    await line(tx, B1, e2.enrolmentId, "2026-01-31T23:30:00+07:00", 200_002, { promotionId: sibling }); // a January line in the local calendar
    await line(tx, B1, e2.enrolmentId, "2026-02-01T00:00:00+07:00", 300_003, { promotionId: early }); // February
    await line(tx, B2, e3.enrolmentId, "2026-02-10T09:00:00+07:00", 100_004, { promotionId: standard });
    await line(tx, B2, e3.enrolmentId, "2026-02-11T09:00:00+07:00", 55_005, { promotionId: sibling });
    // A superseded revision's line is not counted.
    await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                         select tenant_id, branch_id, enrolment_id, 2, list_price_vnd, list_price_vnd from enrolment_price where enrolment_id = ${e4.enrolmentId}`);
    await line(tx, B2, e4.enrolmentId, "2026-02-12T09:00:00+07:00", 999_999, { promotionId: standard });
    // A voucher line and a manual line (carried by their own rows; the type is read from the columns).
    const [v] = await rows<{ id: string }>(tx, sql`insert into voucher (tenant_id, branch_id, code, discount_type, amount_vnd, expires_on) values (${A.id}, ${B1}, 'PRMO-166-MAU', 'amount', 70000, '2099-12-31') returning id`);
    await tx.execute(sql`insert into enrolment_discount (tenant_id, branch_id, enrolment_id, price_revision, voucher_id, amount_vnd, created_at) values (${A.id}, ${B1}, ${e1.enrolmentId}, 1, ${v.id}, 70000, '2026-03-05T09:00:00+07:00')`);
    return { standard, sibling, early, e1, e2, e3, e4 };
  }

  it("equals an independent sum of the rows, by type, and agrees with the owner overview's discounts", async () => {
    await inOwnerRollback(ctx("owner"), async (tx) => {
      const f = await fixture(tx);
      const c = ctx("owner");
      const r = await getPromotionReport(tx, c, { branchIds: ALL, from: FROM, to: TO });
      const cell = (m: string, b: string | null) => r.rows.find((x) => x.month === m && x.branchId === b)!;
      expect(cell("2026-01", B1).byTypeVnd).toMatchObject({ promotion: 100_001, sibling: 200_002, early_renewal: 0, voucher: 0, manual: 0 });
      expect(cell("2026-02", B1).byTypeVnd.early_renewal).toBe(300_003);
      expect(cell("2026-02", B2).byTypeVnd).toMatchObject({ promotion: 100_004, sibling: 55_005 });
      expect(cell("2026-03", B1).byTypeVnd.voucher).toBe(70_000);
      expect(cell("2026-02", null).discountVnd).toBe(300_003 + 100_004 + 55_005);
      expect(r.total.discountVnd).toBe(100_001 + 200_002 + 300_003 + 100_004 + 55_005 + 70_000);
      expect(r.total.discountCount).toBe(6);
      // The same rule as the owner overview (defaults row 282): the monthly totals agree to the dong.
      const overview = await getDiscountMonths(tx, c, { branchIds: ALL, from: FROM, to: TO });
      for (const m of ["2026-01", "2026-02", "2026-03"]) for (const b of ALL) expect(cell(m, b).discountVnd, `${m} ${b}`).toBe(overview.cells.find((x) => x.month === m && x.branchId === b)?.discountVnd ?? 0);
      // The previous-period totals use the same model.
      const t = await getPromotionTotals(tx, c, { branchIds: ALL, from: FROM, to: TO });
      expect(t.total).toEqual(r.total);
      // The lists behind it carry the same lines.
      expect(r.details.discounts.reduce((n, d) => n + d.amountVnd, 0)).toBe(r.total.discountVnd);
      expect(r.details.discounts.find((d) => d.amountVnd === 70_000)).toMatchObject({ type: "voucher", sourceName: "PRMO-166-MAU" });
      expect(f.standard).toBeTruthy();
    });
  });

  it("promotions: times used and total discount per promotion, promotion lines only", async () => {
    await inOwnerRollback(ctx("owner"), async (tx) => {
      const f = await fixture(tx);
      const r = await getPromotionReport(tx, ctx("owner"), { branchIds: ALL, from: FROM, to: TO });
      const use = (id: string) => r.promotions.find((p) => p.promotionId === id)!;
      expect(use(f.standard)).toMatchObject({ timesUsed: 2, amountVnd: 200_005 });
      expect(use(f.sibling)).toMatchObject({ kind: "sibling", timesUsed: 2, amountVnd: 255_007 });
      expect(use(f.early)).toMatchObject({ kind: "early_renewal", timesUsed: 1, amountVnd: 300_003 });
      expect(r.promotions.some((p) => p.promotionId === null)).toBe(false);
    });
  });

  it("filters the lists by type and by promotion without changing the totals", async () => {
    await inOwnerRollback(ctx("owner"), async (tx) => {
      const f = await fixture(tx);
      const q = { branchIds: ALL, from: FROM, to: TO };
      const sib = await getPromotionReport(tx, ctx("owner"), q, { type: "sibling", promotionId: null, ref: null });
      expect(sib.details.discounts.map((d) => d.type)).toEqual(["sibling", "sibling"]);
      expect(sib.total.discountVnd).toBe((await getPromotionReport(tx, ctx("owner"), q)).total.discountVnd);
      const one = await getPromotionReport(tx, ctx("owner"), q, { type: null, promotionId: f.early, ref: null });
      expect(one.details.discounts).toHaveLength(1);
      expect(one.details.discounts[0].sourceName).toBe("Ưu đãi gia hạn sớm (mẫu)");
    });
  });
});

describe("referrals by month (AC2)", () => {
  it("counts recorded, enrolled and rewarded from the referral rows, month by month", async () => {
    await inOwnerRollback(ctx("owner"), async (tx) => {
      const seeded = A.records.growth.referrals.filter((x) => ALL.includes(x.branchId));
      expect(seeded.length).toBeGreaterThan(0);
      await tx.execute(sql`update referral set created_at = '2026-02-10T09:00:00+07:00'::timestamptz, status = 'recorded', reward_kind = null, reward_value_vnd = null, rewarded_at = null, reward_voucher_id = null where tenant_id = ${A.id}`);
      const first = seeded[0];
      await tx.execute(sql`update referral set created_at = '2026-01-31T23:30:00+07:00'::timestamptz, status = 'rewarded', reward_kind = 'gift', reward_value_vnd = 150000, rewarded_at = now() where tenant_id = ${A.id} and student_id = ${first.studentId}`);
      const r = await getPromotionReport(tx, ctx("owner"), { branchIds: ALL, from: FROM, to: TO });
      const oracle = await rows<{ month: string; n: number; rewarded: number; enrolled: number }>(
        tx,
        sql`select to_char(r.created_at at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM') as month, count(*)::int as n, (count(*) filter (where r.status = 'rewarded'))::int as rewarded,
                   (count(*) filter (where exists (select 1 from enrolment e where e.student_id = r.student_id and e.status <> 'cancelled')))::int as enrolled
              from referral r where r.tenant_id = ${A.id} and r.branch_id = any(array[${sql.join(ALL.map((b) => sql`${b}`), sql`, `)}]::uuid[]) group by 1`,
      );
      for (const m of ["2026-01", "2026-02", "2026-03"]) {
        const o = oracle.find((x) => x.month === m);
        const all = r.rows.filter((x) => x.month === m && x.branchId !== null);
        expect(all.reduce((n, x) => n + x.recorded, 0), m).toBe(o?.n ?? 0);
        expect(all.reduce((n, x) => n + x.rewarded, 0), m).toBe(o?.rewarded ?? 0);
        expect(all.reduce((n, x) => n + x.enrolled, 0), m).toBe(o?.enrolled ?? 0);
      }
      expect(r.rows.find((x) => x.month === "2026-01" && x.branchId === first.branchId)).toMatchObject({ recorded: 1, rewarded: 1, rewardValueVnd: 150_000 });
      expect(r.total.recorded).toBe(oracle.reduce((n, x) => n + x.n, 0));
      expect(r.details.referrals).toHaveLength(r.total.recorded);
      const rewardedOnly = await getPromotionReport(tx, ctx("owner"), { branchIds: ALL, from: FROM, to: TO }, { type: null, promotionId: null, ref: "rewarded" });
      expect(rewardedOnly.details.referrals).toHaveLength(1);
    });
  });
});

describe("isolation", () => {
  it("a branch manager sees only their branches' figures; the other center's lines never appear", async () => {
    await inOwnerRollback(ctx("owner"), async (tx) => {
      await promotion(tx, "Ưu đãi chung (mẫu)", "standard");
      const e1 = await enrol(tx, B1);
      const e2 = await enrol(tx, B2);
      const [p] = await rows<{ id: string }>(tx, sql`select id from promotion where name = 'Ưu đãi chung (mẫu)' order by created_at desc limit 1`);
      await line(tx, B1, e1.enrolmentId, "2026-02-10T09:00:00+07:00", 111_000, { promotionId: p.id });
      await line(tx, B2, e2.enrolmentId, "2026-02-10T09:00:00+07:00", 222_000, { promotionId: p.id });
      const mgr = ctx("branch_manager");
      const mine = mgr.branchIds;
      const r = await getPromotionReport(tx, mgr, { branchIds: mine, from: FROM, to: TO });
      const expected = (mine.includes(B1) ? 111_000 : 0) + (mine.includes(B2) ? 222_000 : 0);
      expect(r.total.discountVnd).toBe(expected);
      expect(r.rows.every((x) => x.branchId === null || mine.includes(x.branchId))).toBe(true);
      expect(r.details.discounts.every((d) => mine.includes(d.branchId))).toBe(true);
    });
    const c = { ...ctx("owner", B), branchIds: B.branches.map((b) => b.id) };
    const other = await inRollback(c, (tx) => getPromotionReport(tx, c, { branchIds: c.branchIds, from: "2025-01", to: "2026-12" }));
    expect(JSON.stringify(other)).not.toContain(A.name);
    for (const b of A.branches) expect(JSON.stringify(other)).not.toContain(b.name);
  });
  it("run under the branch manager's own role (row security, not the table owner), nothing from other branches is read", async () => {
    const mgr = ctx("branch_manager");
    const mine = mgr.branchIds;
    const r = await inRollback(mgr, async (tx) => {
      const foreign = await rows<{ n: number }>(tx, sql`select count(*)::int as n from enrolment_discount where branch_id not in (${sql.join(mine.map((b) => sql`${b}::uuid`), sql`, `)})`);
      expect(foreign[0].n).toBe(0);
      return getPromotionReport(tx, mgr, { branchIds: mine, from: FROM, to: TO });
    });
    expect(r.rows.every((x) => x.branchId === null || mine.includes(x.branchId))).toBe(true);
    expect(r.details.discounts.every((d) => mine.includes(d.branchId))).toBe(true);
  });
  it("a manager's detail list adds up exactly to the cards and holds no line from another branch (#495)", async () => {
    const mgr = ctx("branch_manager");
    const mine = mgr.branchIds;
    const foreignBranch = ALL.find((b) => !mine.includes(b));
    if (!foreignBranch) return; // the manager reads every branch: nothing is hidden from them
    await inOwnerRollback(ctx("owner"), async (tx) => {
      const p = await promotion(tx, "Ưu đãi chung (mẫu)", "standard");
      const own = await enrol(tx, mine[0]);
      const other = await enrol(tx, foreignBranch);
      await line(tx, mine[0], own.enrolmentId, "2026-02-10T09:00:00+07:00", 111_000, { promotionId: p });
      await line(tx, foreignBranch, other.enrolmentId, "2026-02-11T09:00:00+07:00", 222_000, { promotionId: p });
      // Same transaction, now read as the manager: row security applies to the lines and to the joined enrolment and course.
      await setRequestContext(tx, mgr);
      const r = await getPromotionReport(tx, mgr, { branchIds: mine, from: FROM, to: TO });
      const listed = r.details.discounts.reduce((n, d) => n + d.amountVnd, 0);
      expect(listed).toBe(r.total.discountVnd);
      expect(r.details.discounts.every((d) => mine.includes(d.branchId))).toBe(true);
      expect(r.details.discounts.some((d) => d.amountVnd === 222_000)).toBe(false);
      expect(r.details.discounts.some((d) => d.amountVnd === 111_000)).toBe(true);
    });
  });
});

describe("export (AC4)", () => {
  it("builds one file per report and writes one audit entry per exported branch, without amounts", async () => {
    await inOwnerRollback(ctx("owner"), async (tx) => {
      const p = await promotion(tx, "Ưu đãi chung (mẫu)", "standard");
      const e = await enrol(tx, B1);
      await line(tx, B1, e.enrolmentId, "2026-02-10T09:00:00+07:00", 123_456, { promotionId: p });
      const c = ctx("owner");
      for (const part of ["discounts", "referrals", "promotions", null] as const) {
        const file = await buildPromotionFile(tx, c, { branchIds: ALL, from: FROM, to: TO }, part, labels);
        expect(file.fileName).toMatch(/\.xlsx$/);
        const files = unzipSync(file.bytes);
        const text = strFromU8(files["xl/sharedStrings.xml"]);
        if (part === "discounts" || part === "promotions") expect(text).toContain("Ưu đãi chung (mẫu)".slice(0, 6));
      }
      const audit = await rows<{ metadata: Record<string, unknown> }>(tx, sql`select data as metadata from audit_log where action = 'finance_report.exported' and data->>'report' = 'promotion_usage' order by branch_id`);
      expect(audit).toHaveLength(4 * ALL.length);
      expect(JSON.stringify(audit)).not.toContain("123456");
      expect(audit[0].metadata).toMatchObject({ report: "promotion_usage", month: FROM, toMonth: TO });
    });
  });
  it("refuses sales, HR and teachers before reading", async () => {
    for (const role of ["sales", "hr", "teacher"] as const) {
      const c = ctx(role);
      await expect(inRollback(c, (tx) => buildPromotionFile(tx, c, { branchIds: c.branchIds, from: FROM, to: TO }, null, labels)), role).rejects.toBeInstanceOf(ForbiddenError);
    }
  });
});
