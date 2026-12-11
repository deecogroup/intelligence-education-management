// Commission rules screen and preview, database side (issue #151, drizzle/0057_commission_rule_preview.sql;
// defaults rows 9, 36, 140, 144, 145). Runs as the APP role (iem_app) against the seed
// (scripts/db/seed-data.mts): tenant A, the branch manager works at branch 1, sales at branch 2,
// accountant, HR and teacher at both; a 5 % rule at both branches from 2026-01 and a fixed 100 000
// per new enrolment at branch 2. Every case rolls back.
// * app_commission_preview agrees with what the accrual job writes (one rule-choice definition);
// * who may preview (42501 commission_rule_read_role) and what it validates (22023);
// * app_commission_tier_bonus: latest tier set only, highest reached tier only;
// * the two unique indexes; the commission audit category; the down migration.
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";
import { DOWN_0057, UP_0057 } from "./rollback-0057";
import { ROLLBACK_0059, UP_0059 } from "./rollback-0059";
import { UP_0060 } from "./rollback-0060";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!.id;
const ctx = (role: StaffRole, branchIds?: string[]): RequestContext => ({
  tenantId: A.id,
  userId: user(role),
  role,
  branchIds: branchIds ?? (role === "owner" ? [B1, B2] : A.users.find((u) => u.role === role)!.branchIds),
});
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };
const SALES = user("sales");
const COURSE2 = A.records.courses.find((c) => c.branchIds.includes(B2))!;
const OTHER_COURSE = crypto.randomUUID(); // a course no rule names

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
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
async function rows<T = Record<string, unknown>>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
type PgFailure = { code?: string; constraint?: string; message: string };
async function fails(tx: Tx, q: ReturnType<typeof sql>): Promise<PgFailure> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
  } catch (e) {
    const err = e as { message: string; code?: string; constraint_name?: string; cause?: { message: string; code?: string; constraint_name?: string } };
    const c = err.cause ?? err;
    return { code: c.code, constraint: c.constraint_name, message: c.message };
  }
  throw new Error("expected the statement to fail");
}
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
const setting = (tx: Tx, key: string, value: unknown) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);
const rule = async (tx: Tx, v: { branch: string; kind: string; course?: string | null; ek?: string; bp?: number | null; vnd?: number | null; threshold?: number | null; from: string; to?: string | null }) =>
  (
    await rows<{ id: string }>(
      tx,
      sql`insert into commission_rule (tenant_id, branch_id, kind, course_id, enrolment_kind, percent_bp, amount_vnd, threshold_vnd, from_month, to_month)
          values (${A.id}, ${v.branch}, ${v.kind}, ${v.course ?? null}, ${v.ek ?? "any"}, ${v.bp ?? null}, ${v.vnd ?? null}, ${v.threshold ?? null},
                  ${v.from}, ${v.to ?? null}) returning id`,
    )
  )[0].id;
type Preview = { rule_id: string; kind: string; course_id: string | null; enrolment_kind: string; from_month: string; to_month: string | null; outcome: string; commission_vnd: string | null };
const preview = (tx: Tx, a: { branch?: string; month: string; course?: string | null; ek?: string; amount?: number; first?: boolean | null; revenue?: number | null }) =>
  rows<Preview>(
    tx,
    sql`select * from app_commission_preview(${a.branch ?? B2}::uuid, ${a.month}::date, ${a.course ?? null}::uuid, ${a.ek ?? "new"}::text,
          ${a.amount ?? 1_000_000}::bigint, ${a.first === undefined ? true : a.first}::boolean, ${a.revenue ?? null}::bigint)`,
  );
const tier = (tx: Tx, branch: string, month: string, revenue: number) =>
  rows<{ rule_id: string; threshold_vnd: string; bonus_vnd: string }>(
    tx,
    sql`select * from app_commission_tier_bonus(${branch}::uuid, ${month}::date, ${revenue}::bigint)`,
  );
const record = (enrolmentId: string, amount: number, paidAt: string) =>
  sql`select payment_id from app_record_payment(${enrolmentId}::uuid, ${amount}::bigint, 'cash', ${paidAt}::timestamptz, null::text, true,
        ${crypto.randomUUID()}::uuid)`;
/** As the owner: an enrolment in COURSE2 at branch 2 for a new student (a "new" enrolment), credited to sales. */
async function newEnrolment(tx: Tx): Promise<string> {
  const [s] = await rows<{ id: string }>(
    tx,
    sql`insert into student (tenant_id, branch_id, student_code, full_name)
        values (${A.id}, ${B2}, ${`HH-${crypto.randomUUID().slice(0, 8)}`}, 'Học Viên Cúc Vàng (Mẫu)') returning id`,
  );
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, salesperson_user_id)
        values (${A.id}, ${B2}, ${s.id}, ${COURSE2.id}, current_date, ${COURSE2.sessionCount}, ${SALES}) returning id`,
  );
  return e.id;
}

// ===== Preview = accrual =========================================================================

describe("app_commission_preview agrees with the accrual job (#151 AC2, defaults row 140)", () => {
  it("the rules marked 'applies' are the ones the job writes, with the same amounts, on a first and a later payment", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      // A course rule (beats the seeded all-course 5 %), a course + new rule (beats both) and a
      // course fixed amount (beats the seeded fixed 100 000).
      const coursePct = await rule(tx, { branch: B2, kind: "percent", course: COURSE2.id, bp: 750, from: "2026-01-01" });
      const courseNewPct = await rule(tx, { branch: B2, kind: "percent", course: COURSE2.id, ek: "new", bp: 1234, from: "2026-01-01" });
      const courseFixed = await rule(tx, { branch: B2, kind: "fixed_per_enrolment", course: COURSE2.id, vnd: 250_000, from: "2026-01-01" });
      const e = await newEnrolment(tx);
      const [p1] = await rows<{ payment_id: string }>(tx, record(e, 1_234_567, new Date(Date.now() - 2 * 3600_000).toISOString()));
      const [p2] = await rows<{ payment_id: string }>(tx, record(e, 333_333, new Date(Date.now() - 3600_000).toISOString()));
      await as(tx, SYSTEM);
      await tx.execute(sql`select * from app_commission_accrue_pending(100)`);
      const lines = await rows<{ payment_id: string; percent_rule_id: string | null; fixed_rule_id: string | null; amount_vnd: string; month: string }>(
        tx,
        sql`select payment_id, percent_rule_id, fixed_rule_id, amount_vnd, to_char(date_trunc('month', earned_on), 'YYYY-MM-DD') as month
              from commission_line where enrolment_id = ${e} and kind = 'payment'`,
      );
      await as(tx, ctx("owner"));
      const l1 = lines.find((l) => l.payment_id === p1.payment_id)!;
      const l2 = lines.find((l) => l.payment_id === p2.payment_id)!;
      const pv1 = await preview(tx, { month: l1.month, course: COURSE2.id, ek: "new", amount: 1_234_567, first: true });
      const pv2 = await preview(tx, { month: l2.month, course: COURSE2.id, ek: "new", amount: 333_333, first: false });
      return { coursePct, courseNewPct, courseFixed, l1, l2, pv1, pv2 };
    });
    const applied = (pv: Preview[], kind: string) => pv.find((x) => x.kind === kind && x.outcome === "applies")?.rule_id ?? null;
    const total = (pv: Preview[]) => pv.filter((x) => x.outcome === "applies").reduce((s, x) => s + Number(x.commission_vnd), 0);
    // First payment: the course + new percent and the course fixed amount.
    expect(applied(r.pv1, "percent")).toBe(r.l1.percent_rule_id);
    expect(applied(r.pv1, "fixed_per_enrolment")).toBe(r.l1.fixed_rule_id);
    expect(r.l1.percent_rule_id).toBe(r.courseNewPct);
    expect(r.l1.fixed_rule_id).toBe(r.courseFixed);
    expect(String(total(r.pv1))).toBe(r.l1.amount_vnd);
    // 12.34 % of 1 234 567 = 152 345.5678 -> 152 346; plus 250 000.
    expect(r.l1.amount_vnd).toBe("402346");
    // Later payment: no fixed amount (the preview says why), the same percent.
    expect(applied(r.pv2, "percent")).toBe(r.l2.percent_rule_id);
    expect(applied(r.pv2, "fixed_per_enrolment")).toBeNull();
    expect(r.l2.fixed_rule_id).toBeNull();
    expect(r.pv2.find((x) => x.rule_id === r.courseFixed)?.outcome).toBe("not_first_payment");
    expect(String(total(r.pv2))).toBe(r.l2.amount_vnd);
    // The others are listed as overridden with what they would compute, in specificity order.
    expect(r.pv1.map((x) => [x.rule_id === r.courseNewPct ? "courseNew" : x.rule_id === r.coursePct ? "course" : x.rule_id === r.courseFixed ? "courseFixed" : x.kind, x.outcome, x.commission_vnd])).toEqual([
      ["courseNew", "applies", "152346"],
      ["course", "overridden", "92593"],
      ["percent", "overridden", "61728"],
      ["courseFixed", "applies", "250000"],
      ["fixed_per_enrolment", "overridden", "100000"],
    ]);
  });

  it("filters: another course, another enrolment kind; a renewal on another course gets the all-course rule only", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await rule(tx, { branch: B2, kind: "percent", course: COURSE2.id, bp: 750, from: "2026-01-01" });
      return preview(tx, { month: "2026-12-01", course: OTHER_COURSE, ek: "renewal", amount: 1_000_000 });
    });
    expect(r.map((x) => [x.kind, x.course_id === null ? "all" : "course", x.enrolment_kind, x.outcome, x.commission_vnd])).toEqual([
      ["percent", "course", "any", "other_course", null],
      ["percent", "all", "any", "applies", "50000"],
      ["fixed_per_enrolment", "all", "new", "other_enrolment_kind", null],
    ]);
  });

  it("only rules valid in the month are listed; a newer start month wins among equals", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const newer = await rule(tx, { branch: B2, kind: "percent", bp: 800, from: "2027-03-01" });
      const ended = await rule(tx, { branch: B2, kind: "percent", ek: "renewal", bp: 900, from: "2026-01-01", to: "2026-02-01" });
      return {
        newer,
        ended,
        march: await preview(tx, { month: "2027-03-01", ek: "renewal" }),
        feb: await preview(tx, { month: "2027-02-01", ek: "renewal" }),
        jan26: await preview(tx, { month: "2026-01-01", ek: "renewal" }),
      };
    });
    const pct = (pv: Preview[]) => pv.filter((x) => x.kind === "percent").map((x) => [x.rule_id === r.newer ? "newer" : x.rule_id === r.ended ? "ended" : "seed", x.outcome]);
    expect(pct(r.march)).toEqual([
      ["newer", "applies"],
      ["seed", "overridden"],
    ]);
    expect(pct(r.feb)).toEqual([["seed", "applies"]]);
    expect(pct(r.jan26)).toEqual([
      ["ended", "applies"],
      ["seed", "overridden"],
    ]);
  });
});

// ===== Who may preview, what it validates ========================================================

describe("app_commission_preview: readers and validation (#151 AC4, defaults row 36)", () => {
  const call = (branch: string) => sql`select * from app_commission_preview(${branch}::uuid, '2026-12-01', null::uuid, 'new', 1000000::bigint, true, null::bigint)`;

  it("HR, teachers and sales (setting off) get 42501 commission_rule_read_role; so does a branch manager at another branch", async () => {
    for (const role of ["hr", "teacher", "sales"] as const) {
      expect(await inRollback(ctx(role), (tx) => fails(tx, call(B2))), role).toMatchObject({ code: "42501", constraint: "commission_rule_read_role" });
    }
    expect(await inRollback(ctx("branch_manager"), (tx) => fails(tx, call(B2)))).toMatchObject({ code: "42501", constraint: "commission_rule_read_role" });
    expect(await inRollback(SYSTEM, async (tx) => (await rows(tx, call(B2))).length)).toBe(2);
  });

  it("owner, accountant and the branch manager of the branch read it; sales once the center allows it", async () => {
    for (const [role, branch] of [["owner", B2], ["accountant", B2], ["branch_manager", B1]] as const) {
      expect(await inRollback(ctx(role), async (tx) => (await rows(tx, call(branch))).length), role).toBeGreaterThan(0);
    }
    const sales = await inRollback(ctx("owner"), async (tx) => {
      await setting(tx, "commission.sales_see_rules", true);
      await as(tx, ctx("sales"));
      return (await rows<Preview>(tx, call(B2))).map((x) => [x.kind, x.outcome, x.commission_vnd]);
    });
    expect(sales).toEqual([
      ["percent", "applies", "50000"],
      ["fixed_per_enrolment", "applies", "100000"],
    ]);
  });

  it("refuses a month that is not a first day, a wrong enrolment kind, an amount out of range, a negative revenue, a missing first-payment flag (22023)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => ({
      month: await fails(tx, sql`select * from app_commission_preview(${B2}::uuid, '2026-12-15', null::uuid, 'new', 1::bigint, true, null::bigint)`),
      kind: await fails(tx, sql`select * from app_commission_preview(${B2}::uuid, '2026-12-01', null::uuid, 'any', 1::bigint, true, null::bigint)`),
      zero: await fails(tx, sql`select * from app_commission_preview(${B2}::uuid, '2026-12-01', null::uuid, 'new', 0::bigint, true, null::bigint)`),
      huge: await fails(tx, sql`select * from app_commission_preview(${B2}::uuid, '2026-12-01', null::uuid, 'new', 1000000000000::bigint, true, null::bigint)`),
      revenue: await fails(tx, sql`select * from app_commission_preview(${B2}::uuid, '2026-12-01', null::uuid, 'new', 1::bigint, true, -1::bigint)`),
      first: await fails(tx, sql`select * from app_commission_preview(${B2}::uuid, '2026-12-01', null::uuid, 'new', 1::bigint, null::boolean, null::bigint)`),
      pick: await fails(tx, sql`select * from app_commission_rule_pick(${B2}::uuid, 'tier_bonus', null::uuid, 'new', '2026-12-01')`),
    }));
    expect(r.month).toMatchObject({ code: "22023", constraint: "commission_preview_month" });
    expect(r.kind).toMatchObject({ code: "22023", constraint: "commission_preview_enrolment_kind" });
    expect(r.zero).toMatchObject({ code: "22023", constraint: "commission_preview_amount" });
    expect(r.huge).toMatchObject({ code: "22023", constraint: "commission_preview_amount" });
    expect(r.revenue).toMatchObject({ code: "22023", constraint: "commission_preview_revenue" });
    expect(r.first).toMatchObject({ code: "22023", constraint: "commission_preview_first_payment" });
    expect(r.pick).toMatchObject({ code: "22023", constraint: "commission_rule_pick_kind" });
  });

  it("app_commission_rule_pick gives a row of NULLs when nothing matches; app_commission_percent_vnd rounds half up", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => ({
      none: await rows(tx, sql`select (app_commission_rule_pick(${B1}::uuid, 'fixed_per_enrolment', null::uuid, 'new', '2026-12-01')).id`),
      half: await rows(tx, sql`select app_commission_percent_vnd(10, 500) as a, app_commission_percent_vnd(30, 500) as b, app_commission_percent_vnd(29, 500) as c`),
    }));
    expect(r.none).toEqual([{ id: null }]);
    // 0.5 -> 1, 1.5 -> 2, 1.45 -> 1
    expect(r.half).toEqual([{ a: "1", b: "2", c: "1" }]);
  });
});

// ===== Tier bonus ================================================================================

describe("app_commission_tier_bonus (#153, defaults row 145)", () => {
  it("uses the latest tier set only and the highest tier reached; percent of the whole month revenue", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const old1m = await rule(tx, { branch: B1, kind: "tier_bonus", threshold: 1_000_000, vnd: 999, from: "2026-06-01" });
      const t10 = await rule(tx, { branch: B1, kind: "tier_bonus", threshold: 10_000_000, vnd: 500_000, from: "2027-01-01" });
      const t20 = await rule(tx, { branch: B1, kind: "tier_bonus", threshold: 20_000_000, bp: 100, from: "2027-01-01" });
      return {
        ids: { old1m, t10, t20 },
        r25: await tier(tx, B1, "2027-03-01", 25_000_000),
        r15: await tier(tx, B1, "2027-03-01", 15_000_000),
        r5: await tier(tx, B1, "2027-03-01", 5_000_000),
        r0: await tier(tx, B1, "2027-03-01", 0),
        old: await tier(tx, B1, "2026-08-01", 2_000_000),
        other: await tier(tx, B2, "2027-03-01", 25_000_000),
        pv15: await preview(tx, { branch: B1, month: "2027-03-01", revenue: 15_000_000 }),
        pvNone: await preview(tx, { branch: B1, month: "2027-03-01", revenue: null }),
      };
    });
    expect(r.r25).toEqual([{ rule_id: r.ids.t20, threshold_vnd: "20000000", bonus_vnd: "250000" }]);
    expect(r.r15).toEqual([{ rule_id: r.ids.t10, threshold_vnd: "10000000", bonus_vnd: "500000" }]);
    expect(r.r5).toEqual([]); // the older set's 1 000 000 tier is replaced, not merged
    expect(r.r0).toEqual([]);
    expect(r.old).toEqual([{ rule_id: r.ids.old1m, threshold_vnd: "1000000", bonus_vnd: "999" }]);
    expect(r.other).toEqual([]);
    const tiers = (pv: Preview[]) => pv.filter((x) => x.kind === "tier_bonus").map((x) => [x.rule_id, x.outcome, x.commission_vnd]);
    expect(tiers(r.pv15)).toEqual([
      [r.ids.t20, "below_threshold", null],
      [r.ids.t10, "applies", "500000"],
      [r.ids.old1m, "older_tier_set", null],
    ]);
    expect(tiers(r.pvNone)).toEqual([
      [r.ids.t20, "no_revenue", null],
      [r.ids.t10, "no_revenue", null],
      [r.ids.old1m, "older_tier_set", null],
    ]);
  });
});

// ===== Unique indexes ============================================================================

describe("one rule per scope and month (0057 unique indexes)", () => {
  it("refuses a second percent or fixed rule with the same course, enrolment kind and month, and a second tier with the same threshold and month", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      // Seed: 5 % for all courses, any enrolment, from 2026-01 at branch 1.
      const samePct = await fails(tx, sql`insert into commission_rule (tenant_id, branch_id, kind, percent_bp, from_month) values (${A.id}, ${B1}, 'percent', 700, '2026-01-01')`);
      // Seed: fixed 100 000 per new enrolment from 2026-01 at branch 2.
      const sameFixed = await fails(tx, sql`insert into commission_rule (tenant_id, branch_id, kind, enrolment_kind, amount_vnd, from_month) values (${A.id}, ${B2}, 'fixed_per_enrolment', 'new', 5, '2026-01-01')`);
      // Allowed: another month, another enrolment kind, a course, the other kind.
      await rule(tx, { branch: B1, kind: "percent", bp: 700, from: "2026-02-01" });
      await rule(tx, { branch: B1, kind: "percent", ek: "new", bp: 700, from: "2026-01-01" });
      await rule(tx, { branch: B1, kind: "percent", course: COURSE2.id, bp: 700, from: "2026-01-01" });
      await rule(tx, { branch: B1, kind: "fixed_per_enrolment", vnd: 1, from: "2026-01-01" });
      const sameCourse = await fails(tx, sql`insert into commission_rule (tenant_id, branch_id, kind, course_id, percent_bp, from_month) values (${A.id}, ${B1}, 'percent', ${COURSE2.id}, 1, '2026-01-01')`);
      await rule(tx, { branch: B1, kind: "tier_bonus", threshold: 1_000, vnd: 1, from: "2027-01-01" });
      await rule(tx, { branch: B1, kind: "tier_bonus", threshold: 2_000, vnd: 1, from: "2027-01-01" });
      await rule(tx, { branch: B1, kind: "tier_bonus", threshold: 1_000, vnd: 1, from: "2027-02-01" });
      const sameTier = await fails(tx, sql`insert into commission_rule (tenant_id, branch_id, kind, threshold_vnd, percent_bp, from_month) values (${A.id}, ${B1}, 'tier_bonus', 1000, 5, '2027-01-01')`);
      return { samePct, sameFixed, sameCourse, sameTier };
    });
    expect(r.samePct).toMatchObject({ code: "23505", constraint: "commission_rule_scope_month_key" });
    expect(r.sameFixed).toMatchObject({ code: "23505", constraint: "commission_rule_scope_month_key" });
    expect(r.sameCourse).toMatchObject({ code: "23505", constraint: "commission_rule_scope_month_key" });
    expect(r.sameTier).toMatchObject({ code: "23505", constraint: "commission_rule_tier_month_key" });
  });
});

// ===== Audit entries =============================================================================

describe("commission_rule.* audit entries are restricted as commission", () => {
  it("are read by the owner, accountants and branch managers of the entry's branch only", async () => {
    const MARK = `t151-${crypto.randomUUID()}`;
    const seen = async (viewer: RequestContext) =>
      inRollback(ctx("owner"), async (tx) => {
        for (const [action, branch] of [
          ["commission_rule.created", B1],
          ["commission_rule.ended", B2],
          ["commission_rule.deleted", B2],
        ] as const) {
          await tx.execute(sql`insert into audit_log (tenant_id, branch_id, actor_type, actor_user_id, action, entity_type, entity_id, data)
            values (${A.id}, ${branch}, 'user', ${user("owner")}, ${action}, 'commission_rule', ${MARK}, '{"percentBp": 500}'::jsonb)`);
        }
        await setRequestContext(tx, viewer);
        const [c] = await rows<{ b1: number; b2: number; cat: string }>(
          tx,
          sql`select count(*) filter (where branch_id = ${B1})::int as b1, count(*) filter (where branch_id = ${B2})::int as b2,
                     app_audit_action_category('commission_rule.created') as cat
                from audit_log where entity_id = ${MARK}`,
        );
        return c;
      });
    expect(await seen(ctx("owner"))).toEqual({ b1: 1, b2: 2, cat: "commission" });
    expect(await seen(ctx("accountant"))).toEqual({ b1: 1, b2: 2, cat: "commission" });
    expect(await seen(ctx("branch_manager"))).toEqual({ b1: 1, b2: 0, cat: "commission" });
    for (const role of ["sales", "hr", "teacher"] as const) {
      expect(await seen(ctx(role)), role).toEqual({ b1: 0, b2: 0, cat: "commission" });
    }
    expect(await seen(SYSTEM)).toEqual({ b1: 0, b2: 0, cat: "commission" });
  });
});

// ===== Rollback ==================================================================================

describe("rollback of 0057 (drizzle/down/0057_commission_rule_preview.sql)", () => {
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  async function ownerRolledBack<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T | Error> {
    const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    let out: T | Error = new Error("not run");
    try {
      await s.begin(async (tx) => {
        try {
          out = await fn(tx);
        } catch (e) {
          out = e as Error;
        }
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    } finally {
      await s.end({ timeout: 5 });
    }
    return out;
  }
  const state = async (tx: postgres.TransactionSql) =>
    (
      await tx<{ fns: number; idx: number; cat: string | null; job_uses_pick: boolean; job_src: string }[]>`
        select (select count(*)::int from pg_proc where proname in ('app_commission_rule_pick', 'app_commission_percent_vnd',
                  'app_commission_tier_bonus', 'app_commission_preview')) as fns,
               (select count(*)::int from pg_class where relname in ('commission_rule_scope_month_key', 'commission_rule_tier_month_key')) as idx,
               app_audit_action_category('commission_rule.created') as cat,
               (select prosrc ~ 'app_commission_rule_pick' from pg_proc where proname = 'app_commission_accrue_job') as job_uses_pick,
               (select prosrc from pg_proc where proname = 'app_commission_accrue_job') as job_src`
    )[0];

  it("refuses while a commission_rule audit entry exists", async () => {
    const err = await ownerRolledBack(async (tx) => {
      // Rows other test files committed with newer actions would fail the CHECK the chain restores.
      await dropAuditRowsOutside(tx, [ROLLBACK_0059, DOWN_0057]);
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`);
      await tx`insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id)
               values (${A.id}, ${B1}, 'system', 'commission_rule.created', 'commission_rule', ${crypto.randomUUID()})`;
      await tx.unsafe(ROLLBACK_0059); // newest first, as `pnpm db:rollback` would: 0077, 0075, 0073, 0072, 0070, 0068, 0067, 0064, 0063, 0061, 0060, 0059, then 0057
      await tx.unsafe(DOWN_0057);
      return "ran";
    });
    expect((err as Error).message).toMatch(/remove them by hand before rolling back 0057/);
  });

  it("restores 0055's accrual job verbatim and 0050's audit list, drops the new functions and indexes, and the up file restores them", async () => {
    const src0055 = readFileSync(path.join(DIR, "0055_commission_referrals.sql"), "utf8");
    const job0055 = /CREATE FUNCTION app_commission_accrue_job\(p_job_id uuid\) RETURNS text[\s\S]*?AS \$\$([\s\S]*?)\$\$;/.exec(src0055)![1];
    const out = await ownerRolledBack(async (tx) => {
      await dropAuditRowsOutside(tx, [ROLLBACK_0059, DOWN_0057]); // rows other files committed with newer actions
      await tx.unsafe(ROLLBACK_0059); // newest first, as `pnpm db:rollback` would: 0077, 0075, 0073, 0072, 0070, 0068, 0067, 0064, 0063, 0061, 0060, 0059, then 0057
      const before = await state(tx);
      await tx.unsafe(DOWN_0057);
      const down = await state(tx);
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`); // reach the CHECK, not the tenant policy
      const refused = await tx
        .savepoint((sp) => sp`insert into audit_log (tenant_id, actor_type, action, entity_type, entity_id)
                              values (${A.id}, 'system', 'commission_rule.created', 'commission_rule', 'x')`)
        .then(() => "inserted")
        .catch((e: { constraint_name?: string }) => e.constraint_name);
      await tx.unsafe(UP_0057);
      const up = await state(tx); // `before` is 0057 as the newest: compare before 0064 replaces the job again
      await tx.unsafe(UP_0059);
      await tx.unsafe(UP_0060); // 0060, 0061, 0063, 0064, 0067, 0068, 0070, 0072, 0073, 0075, then 0077
      return { before, down, refused, up };
    });
    if (out instanceof Error) throw out;
    expect(out.down.job_src).toBe(job0055);
    expect(out.before.job_src).not.toBe(job0055);
    const strip = (s: Awaited<ReturnType<typeof state>>) => ({ fns: s.fns, idx: s.idx, cat: s.cat, job_uses_pick: s.job_uses_pick });
    expect(strip(out.before)).toEqual({ fns: 4, idx: 2, cat: "commission", job_uses_pick: true });
    expect(strip(out.down)).toEqual({ fns: 0, idx: 0, cat: null, job_uses_pick: false });
    expect(out.refused).toBe("audit_log_action_check");
    expect(out.up).toEqual(out.before);
  });
});
