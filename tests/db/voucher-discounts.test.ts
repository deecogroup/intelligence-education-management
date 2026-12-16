// Voucher discount lines (issue #148, drizzle/0148_voucher_discounts.sql; defaults rows 56, 142):
// the new enrolment_discount constraints (exactly one source, no condition on a voucher line, one
// line per voucher and revision, the voucher's branch), the voucher branch of
// enrolment_discount_guard (active, expiry in the tenant's calendar inclusive, usage limit, value
// cap with the promotion rounding, combinable with promotions, list-price total, one use counted),
// the commit-time agreed-price check, who writes and reads voucher lines (RLS, roles, branches,
// tenants), the use never given back, the audit categories, and the rollback with its chain.
// Rolled-back transactions on the seeded database as the APP role; vouchers, promotions and
// enrolments are made inside them (generated, obviously fake).
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";
import { CLEAR_0147, DOWN_0147, REAPPLY_0147, ROLLBACK_0147, UP_0147 } from "./rollback-0147";
import { CLEAR_0148, DOWN_0148, REAPPLY_0148, ROLLBACK_0148, UP_0148 } from "./rollback-0148";
import { REAPPLY_0149, ROLLBACK_0149 } from "./rollback-0149";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
type Tenant = (typeof SEED_TENANTS)[number];
const staff = (role: StaffRole, t: Tenant = A): RequestContext => {
  const u = t.users.find((x) => x.role === role)!;
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
};
const system = (t: Tenant = A): RequestContext => ({ actorType: "system", tenantId: t.id, userId: null, role: null, branchIds: t.branches.map((b) => b.id) });
// Sessions course offered at both branches (seed fee at each).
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
const today = async (tx: Tx) => (await rows<{ d: string }>(tx, sql`select app_tenant_today()::text as d`))[0].d;
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const commitChecks = (tx: Tx) => tx.execute(sql`set constraints enrolment_price_agreed_fee, enrolment_discount_agreed_price immediate`);

async function addStudent(tx: Tx, branchId: string): Promise<string> {
  const id = randomUUID();
  await tx.execute(sql`insert into student (id, tenant_id, branch_id, student_code, status, full_name, date_of_birth)
    values (${id}, ${A.id}, ${branchId}, ${"VD-" + id.slice(0, 8)}, 'enrolled', 'Học viên mẫu (FAKE)', (current_date - interval '9 years')::date)`);
  return id;
}
/** A new manual enrolment at the branch with its revision-1 price (list = the course fee), as the current caller. */
async function priced(tx: Tx, branchId: string, agreed: number): Promise<string> {
  const studentId = await addStudent(tx, branchId);
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, status)
        values (${A.id}, ${branchId}, ${studentId}, ${COURSE.id}, '2027-03-01', 24, 'active') returning id`,
  );
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                       values (${A.id}, ${branchId}, ${e.id}, 1, ${FEE}, ${agreed})`);
  return e.id;
}
/** A voucher, inserted as the owner (the only creator). */
async function voucher(
  tx: Tx,
  o: { branchId?: string; amount?: number; percentBp?: number; expiresOn?: string; limit?: number; status?: "active" | "withdrawn" } = {},
): Promise<string> {
  const code = `VD-${randomUUID().slice(0, 8)}`.toUpperCase();
  const percent = o.percentBp !== undefined;
  const [v] = await rows<{ id: string }>(
    tx,
    sql`insert into voucher (tenant_id, branch_id, code, discount_type, percent_bp, amount_vnd, expires_on, usage_limit, status)
        values (${A.id}, ${o.branchId ?? B2}, ${code}, ${percent ? "percent" : "amount"}, ${percent ? o.percentBp! : null},
                ${percent ? null : (o.amount ?? 100_000)}, ${o.expiresOn ?? "2099-12-31"}, ${o.limit ?? 1}, ${o.status ?? "active"}) returning id`,
  );
  return v.id;
}
async function promotion(tx: Tx, o: { amount?: number; combinable?: boolean } = {}): Promise<string> {
  const [p] = await rows<{ id: string }>(
    tx,
    sql`insert into promotion (tenant_id, name, kind, discount_type, amount_vnd, valid_from, combinable, status, all_courses)
        values (${A.id}, 'Ưu đãi mẫu (FAKE)', 'standard', 'amount', ${o.amount ?? 100_000}, '2026-01-01', ${o.combinable ?? true}, 'active', true) returning id`,
  );
  for (const b of [B1, B2]) await tx.execute(sql`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${A.id}, ${p.id}, ${b})`);
  return p.id;
}
const vline = (branchId: string, enrolmentId: string, voucherId: string, amount: number) =>
  sql`insert into enrolment_discount (tenant_id, branch_id, enrolment_id, price_revision, voucher_id, amount_vnd)
      values (${A.id}, ${branchId}, ${enrolmentId}, 1, ${voucherId}, ${amount})`;
const pline = (branchId: string, enrolmentId: string, promotionId: string, amount: number) =>
  sql`insert into enrolment_discount (tenant_id, branch_id, enrolment_id, price_revision, promotion_id, amount_vnd)
      values (${A.id}, ${branchId}, ${enrolmentId}, 1, ${promotionId}, ${amount})`;
const usedCount = async (tx: Tx, id: string) => Number((await rows<{ n: number }>(tx, sql`select used_count as n from voucher where id = ${id}`))[0].n);

describe("enrolment_discount: voucher columns and constraints (0148)", () => {
  it("exactly one of promotion_id / voucher_id; a voucher line has no condition; one line per voucher and revision", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const v = await voucher(tx, { limit: 5 });
      const p = await promotion(tx);
      const e = await priced(tx, B2, FEE - 100_000);
      const out: Record<string, PgFailure> = {};
      out.both = await fails(tx, sql`insert into enrolment_discount (tenant_id, branch_id, enrolment_id, price_revision, promotion_id, voucher_id, amount_vnd)
                                     values (${A.id}, ${B2}, ${e}, 1, ${p}, ${v}, 100000)`);
      out.neither = await fails(tx, sql`insert into enrolment_discount (tenant_id, branch_id, enrolment_id, price_revision, amount_vnd)
                                        values (${A.id}, ${B2}, ${e}, 1, 100000)`);
      out.condition = await fails(tx, sql`insert into enrolment_discount (tenant_id, branch_id, enrolment_id, price_revision, voucher_id, amount_vnd, pay_by)
                                          values (${A.id}, ${B2}, ${e}, 1, ${v}, 100000, '2027-01-01')`);
      await tx.execute(vline(B2, e, v, 50_000));
      out.twice = await fails(tx, vline(B2, e, v, 50_000));
      return out;
    });
    expect(r.both).toMatchObject({ code: "23514", constraint: "enrolment_discount_source_check" });
    expect(r.neither).toMatchObject({ code: "23514", constraint: "enrolment_discount_source_check" });
    expect(r.condition).toMatchObject({ code: "23514", constraint: "enrolment_discount_voucher_condition_check" });
    expect(r.twice).toMatchObject({ code: "23505", constraint: "enrolment_discount_tenant_price_voucher_key" });
  });

  it("a voucher of another branch is refused by the composite foreign key", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const v = await voucher(tx, { branchId: B1 });
      const e = await priced(tx, B2, FEE - 100_000);
      return fails(tx, vline(B2, e, v, 100_000));
    });
    expect(r).toMatchObject({ code: "23503", constraint: "enrolment_discount_voucher_fk" });
  });

  it("existing promotion lines keep promotion_id; the column is nullable only for voucher lines", async () => {
    const r = await inRollback(staff("owner"), async (tx) =>
      rows<{ promo: number; voucher: number }>(
        tx,
        sql`select count(*) filter (where promotion_id is not null)::int as promo, count(*) filter (where voucher_id is not null)::int as voucher from enrolment_discount`,
      ),
    );
    expect(r[0].voucher).toBe(0);
    expect(r[0].promo).toBeGreaterThan(0);
  });
});

describe("enrolment_discount_guard: voucher lines (#148 AC2)", () => {
  it("sales of the branch apply a valid voucher: the line is saved, one use is counted and the agreed price holds at commit", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const v = await voucher(tx, { amount: 150_000, limit: 2 });
      await setRequestContext(tx, staff("sales"));
      const e = await priced(tx, B2, FEE - 150_000);
      await tx.execute(vline(B2, e, v, 150_000));
      await commitChecks(tx);
      const used = await usedCount(tx, v);
      const stored = await rows(tx, sql`select promotion_id, voucher_id, amount_vnd::int as amount_vnd, created_by from enrolment_discount where enrolment_id = ${e}`);
      return { v, used, stored };
    });
    expect(r.used).toBe(1);
    expect(r.stored).toEqual([{ promotion_id: null, voucher_id: r.v, amount_vnd: 150_000, created_by: staff("sales").userId }]);
  });

  it("the agreed price must be the list price less every line, voucher lines included (checked at commit)", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const v = await voucher(tx, { amount: 150_000 });
      await setRequestContext(tx, staff("sales"));
      const e = await priced(tx, B2, FEE - 100_000);
      await tx.execute(vline(B2, e, v, 150_000));
      return fails(tx, sql`set constraints enrolment_discount_agreed_price immediate`);
    });
    expect(r).toMatchObject({ code: "23514", constraint: "enrolment_discount_agreed_price" });
  });

  it("withdrawn or expired vouchers are unavailable; the expiry day itself (tenant calendar) still counts", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const t = await today(tx);
      const withdrawn = await voucher(tx, { status: "withdrawn" });
      const expired = await voucher(tx, { expiresOn: plusDays(t, -1) });
      const lastDay = await voucher(tx, { expiresOn: t });
      await setRequestContext(tx, staff("sales"));
      const e1 = await priced(tx, B2, FEE - 100_000);
      const out: Record<string, unknown> = {};
      out.withdrawn = await fails(tx, vline(B2, e1, withdrawn, 100_000));
      out.expired = await fails(tx, vline(B2, e1, expired, 100_000));
      await tx.execute(vline(B2, e1, lastDay, 100_000));
      await commitChecks(tx);
      out.lastDayUsed = await usedCount(tx, lastDay);
      out.expiredUsed = await usedCount(tx, expired);
      return out;
    });
    expect(r.withdrawn).toMatchObject({ code: "23514", constraint: "enrolment_discount_voucher_unavailable" });
    expect(r.expired).toMatchObject({ code: "23514", constraint: "enrolment_discount_voucher_unavailable" });
    expect(r.lastDayUsed).toBe(1);
    expect(r.expiredUsed).toBe(0);
  });

  it("a used-up voucher is refused for the next enrolment; uses are never given back when an enrolment is deleted", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const v = await voucher(tx, { limit: 1 });
      await setRequestContext(tx, staff("sales"));
      const e1 = await priced(tx, B2, FEE - 100_000);
      await tx.execute(vline(B2, e1, v, 100_000));
      const e2 = await priced(tx, B2, FEE - 100_000);
      const usedUp = await fails(tx, vline(B2, e2, v, 100_000));
      await setRequestContext(tx, staff("owner"));
      await tx.execute(sql`delete from enrolment where id in (${e1}, ${e2})`);
      const after = await usedCount(tx, v);
      return { usedUp, after };
    });
    expect(r.usedUp).toMatchObject({ code: "23514", constraint: "enrolment_discount_voucher_used_up" });
    expect(r.after).toBe(1);
  });

  it("the line is capped by the voucher's value: amount, or percent rounded up to the next 1,000 đồng like promotions", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const amount = await voucher(tx, { amount: 120_000 });
      const percent = await voucher(tx, { percentBp: 1250 });
      const cap = Math.min(Math.ceil((FEE * 1250) / 10_000_000) * 1000, FEE);
      await setRequestContext(tx, staff("sales"));
      const e1 = await priced(tx, B2, FEE - 120_000);
      const overAmount = await fails(tx, vline(B2, e1, amount, 120_001));
      await tx.execute(vline(B2, e1, amount, 120_000));
      const e2 = await priced(tx, B2, FEE - cap);
      const overPercent = await fails(tx, vline(B2, e2, percent, cap + 1));
      await tx.execute(vline(B2, e2, percent, cap));
      await commitChecks(tx);
      return { overAmount, overPercent, cap };
    });
    expect(r.overAmount).toMatchObject({ code: "23514", constraint: "enrolment_discount_over_voucher_value" });
    expect(r.overPercent).toMatchObject({ code: "23514", constraint: "enrolment_discount_over_voucher_value" });
    expect(r.cap % 1000).toBe(0);
  });

  it("combinable (row 142): a voucher goes with combinable promotions and other vouchers, never with a non-combinable promotion, in either order", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const alone = await promotion(tx, { combinable: false });
      const friendly = await promotion(tx, { combinable: true });
      const v1 = await voucher(tx, { limit: 10 });
      const v2 = await voucher(tx, { limit: 10 });
      await setRequestContext(tx, staff("sales"));
      const out: Record<string, unknown> = {};
      // Promotion first, then the voucher.
      const e1 = await priced(tx, B2, FEE - 200_000);
      await tx.execute(pline(B2, e1, alone, 100_000));
      out.afterAlone = await fails(tx, vline(B2, e1, v1, 100_000));
      // Voucher first, then the promotion.
      const e2 = await priced(tx, B2, FEE - 200_000);
      await tx.execute(vline(B2, e2, v1, 100_000));
      out.aloneAfter = await fails(tx, pline(B2, e2, alone, 100_000));
      // Combinable promotion + two vouchers.
      const e3 = await priced(tx, B2, FEE - 300_000);
      await tx.execute(pline(B2, e3, friendly, 100_000));
      await tx.execute(vline(B2, e3, v1, 100_000));
      await tx.execute(vline(B2, e3, v2, 100_000));
      // e1 and e2 have one line of 100,000 for a 200,000 discount: removed before the commit check.
      await setRequestContext(tx, staff("owner"));
      await tx.execute(sql`delete from enrolment where id in (${e1}, ${e2})`);
      await commitChecks(tx);
      out.e3 = (await rows(tx, sql`select 1 from enrolment_discount where enrolment_id = ${e3}`)).length;
      return out;
    });
    expect(r.afterAlone).toMatchObject({ code: "23514", constraint: "enrolment_discount_not_combinable" });
    expect(r.aloneAfter).toMatchObject({ code: "23514", constraint: "enrolment_discount_not_combinable" });
    expect(r.e3).toBe(3);
  });

  it("promotion and voucher lines together never exceed the list price", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const p = await promotion(tx, { amount: FEE - 50_000 });
      const v = await voucher(tx, { amount: 100_000 });
      const e = await priced(tx, B2, 0);
      await tx.execute(pline(B2, e, p, FEE - 50_000));
      return fails(tx, vline(B2, e, v, 100_000));
    });
    expect(r).toMatchObject({ code: "23514", constraint: "enrolment_discount_over_list_price" });
  });

  it("a voucher line goes with its price revision only, and only from signed-in staff", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const v = await voucher(tx, { limit: 5 });
      // Seed enrolments' prices were written by another transaction.
      const [old] = await rows<{ enrolment_id: string; branch_id: string }>(
        tx,
        sql`select enrolment_id, branch_id from enrolment_price where revision = 1 and branch_id = ${B2} and list_price_vnd is not null limit 1`,
      );
      const otherXact = await fails(tx, vline(old.branch_id, old.enrolment_id, v, 1_000));
      const e = await priced(tx, B2, FEE - 1_000);
      await setRequestContext(tx, system());
      const sys = await fails(tx, vline(B2, e, v, 1_000));
      return { otherXact, sys };
    });
    expect(r.otherXact).toMatchObject({ code: "23514", constraint: "enrolment_discount_price_decision" });
    expect(r.sys.code).toBe("42501");
  });
});

describe("who writes and reads voucher lines (#148 AC4, RLS)", () => {
  it("HR and teachers cannot write a voucher line; sales of another branch cannot see the voucher", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const v2 = await voucher(tx, { branchId: B2 });
      const v1 = await voucher(tx, { branchId: B1 });
      const e2 = await priced(tx, B2, FEE - 100_000);
      const e1 = await priced(tx, B1, FEE - 100_000);
      const out: Record<string, unknown> = {};
      for (const role of ["hr", "teacher"] as const) {
        await setRequestContext(tx, staff(role));
        out[role] = await fails(tx, vline(B2, e2, v2, 100_000));
      }
      // Sales work at branch 2 only: the branch-1 voucher is invisible, and so is the enrolment.
      await setRequestContext(tx, staff("sales"));
      out.salesSees = (await rows(tx, sql`select id from voucher where id in (${v1}, ${v2})`)).length;
      out.salesOtherBranch = await fails(tx, vline(B1, e1, v1, 100_000));
      // The branch manager works at branch 1 only.
      await setRequestContext(tx, staff("branch_manager"));
      out.bmOtherBranch = await fails(tx, vline(B2, e2, v2, 100_000));
      return out;
    });
    expect(r.hr).toMatchObject({ code: "42501" });
    expect(r.teacher).toMatchObject({ code: "42501" });
    expect(r.salesSees).toBe(1);
    expect(r.salesOtherBranch).toMatchObject({ code: "42501" });
    expect(r.bmOtherBranch).toMatchObject({ code: "42501" });
  });

  it("the branch manager of the voucher's branch applies it; owner, accountant and sales of the branch read the line and its voucher; HR, teacher and another tenant nothing", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const v1 = await voucher(tx, { branchId: B1 });
      await setRequestContext(tx, staff("branch_manager"));
      const e = await priced(tx, B1, FEE - 100_000);
      await tx.execute(vline(B1, e, v1, 100_000));
      await commitChecks(tx);
      const out: Record<string, number> = {};
      for (const role of ["owner", "branch_manager", "accountant", "hr", "sales", "teacher"] as const) {
        await setRequestContext(tx, staff(role));
        out[role] = (
          await rows(tx, sql`select v.code from enrolment_discount d join voucher v on v.tenant_id = d.tenant_id and v.id = d.voucher_id where d.enrolment_id = ${e}`)
        ).length;
      }
      await setRequestContext(tx, staff("owner", B));
      out.otherTenant = (await rows(tx, sql`select 1 from enrolment_discount where enrolment_id = ${e}`)).length;
      return out;
    });
    // Sales work at branch 2 only; the line is at branch 1.
    expect(r).toEqual({ owner: 1, branch_manager: 1, accountant: 1, hr: 0, sales: 0, teacher: 0, otherTenant: 0 });
  });
});

describe("audit categories of the #148 actions", () => {
  it("voucher.* and enrolment_gift.* are tuition entries in the database", async () => {
    const r = await inRollback(staff("owner"), async (tx) =>
      rows<{ action: string; category: string | null }>(
        tx,
        sql`select a as action, app_audit_action_category(a) as category
              from unnest(array['voucher.created', 'voucher.updated', 'voucher.withdrawn', 'voucher.deleted',
                                'enrolment_gift.recorded', 'enrolment_gift.given', 'enrolment_gift.removed']) a`,
      ),
    );
    expect(r.every((x) => x.category === "tuition")).toBe(true);
    expect(r).toHaveLength(7);
  });
});

describe("rollback of 0148 (drizzle/down/0148_voucher_discounts.sql)", () => {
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
  type State = { column: boolean; notNull: boolean; guard: boolean; category: string | null; action: boolean };
  const state = async (tx: postgres.TransactionSql): Promise<State> =>
    (
      await tx<State[]>`
        select exists (select 1 from information_schema.columns where table_name = 'enrolment_discount' and column_name = 'voucher_id') as column,
               (select is_nullable = 'NO' from information_schema.columns where table_name = 'enrolment_discount' and column_name = 'promotion_id') as "notNull",
               (select prosrc like '%enrolment_discount_voucher_used_up%' from pg_proc where proname = 'enrolment_discount_guard') as guard,
               app_audit_action_category('voucher.created') as category,
               (select pg_get_constraintdef(oid) like '%''voucher.created''%' from pg_constraint where conname = 'audit_log_action_check') as action`
    )[0];
  const asOwnerUser = (tx: postgres.TransactionSql) => tx`
    select set_config('app.tenant_id', ${A.id}, true), set_config('app.actor_type', 'user', true),
           set_config('app.user_id', ${staff("owner").userId}, true), set_config('app.role', 'owner', true),
           set_config('app.branch_ids', ${A.branches.map((b) => b.id).join(",")}, true)`;

  it("refuses while a voucher line exists", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await asOwnerUser(tx);
      const [v] = await tx<{ id: string }[]>`
        insert into voucher (tenant_id, branch_id, code, discount_type, amount_vnd, expires_on)
        values (${A.id}, ${B2}, ${"RB-" + randomUUID().slice(0, 8).toUpperCase()}, 'amount', 100000, '2099-12-31') returning id`;
      const [s] = await tx<{ id: string }[]>`
        insert into student (tenant_id, branch_id, student_code, status, full_name, date_of_birth)
        values (${A.id}, ${B2}, ${"RB-" + randomUUID().slice(0, 8)}, 'enrolled', 'Học viên mẫu (FAKE)', '2017-01-01') returning id`;
      const [e] = await tx<{ id: string }[]>`
        insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, status)
        values (${A.id}, ${B2}, ${s.id}, ${COURSE.id}, '2027-03-01', 24, 'active') returning id`;
      await tx`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
               values (${A.id}, ${B2}, ${e.id}, 1, ${FEE}, ${FEE - 100_000})`;
      await tx`insert into enrolment_discount (tenant_id, branch_id, enrolment_id, price_revision, voucher_id, amount_vnd)
               values (${A.id}, ${B2}, ${e.id}, 1, ${v.id}, 100000)`;
      await tx`set constraints all immediate`;
      await tx.unsafe(DOWN_0148);
      return "ran";
    });
    expect((err as Error).message).toMatch(/voucher discount lines exist; .* before rolling back 0148/);
  });

  it("refuses while a voucher.* or enrolment_gift.* audit entry exists", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx`alter table audit_log no force row level security`;
      await tx`insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id)
               values (${A.id}, ${B2}, 'system', 'voucher.created', 'voucher', ${randomUUID()})`;
      await tx`alter table audit_log force row level security`;
      await tx.unsafe(DOWN_0148);
      return "ran";
    });
    expect((err as Error).message).toMatch(/audit_log has voucher or enrolment_gift entries/);
  });

  it("restores 0147's state (0138's guard, 0139's categories, 0147's action list, promotion_id NOT NULL) and the up file re-applies it", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      // 0149 (data export, #181, idx 116) is newer: rolled back first, as db:rollback would, and re-applied last.
      await dropAuditRowsOutside(tx, [ROLLBACK_0149, DOWN_0148]);
      await tx.unsafe(ROLLBACK_0149);
      await tx.unsafe(CLEAR_0148);
      await tx.unsafe(DOWN_0148);
      const down = await state(tx);
      await tx.unsafe(UP_0148);
      await tx.unsafe(REAPPLY_0149);
      return { before, down, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.before).toEqual({ column: true, notNull: false, guard: true, category: "tuition", action: true });
    expect(out.down).toEqual({ column: false, notNull: true, guard: false, category: null, action: false });
    expect(out.up).toEqual(out.before);
  });

  it("is chained after 0149 (newer): ROLLBACK_0147 runs it first and REAPPLY_0147 re-applies it last", async () => {
    expect(ROLLBACK_0148).toBe(`${ROLLBACK_0149}\n${CLEAR_0148}\n${DOWN_0148}`);
    expect(REAPPLY_0148).toBe(`${UP_0148}\n${REAPPLY_0149}`);
    expect(ROLLBACK_0147).toBe(`${ROLLBACK_0148}\n${CLEAR_0147}\n${DOWN_0147}`);
    expect(REAPPLY_0147).toBe(`${UP_0147}\n${REAPPLY_0148}`);
    const out = await ownerRolledBack(async (tx) => {
      await dropAuditRowsOutside(tx, [ROLLBACK_0147]);
      await tx.unsafe(ROLLBACK_0147);
      const down = await state(tx);
      await tx.unsafe(REAPPLY_0147);
      return { down, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.down).toMatchObject({ column: false, notNull: true, action: false });
    expect(out.up).toEqual({ column: true, notNull: false, guard: true, category: "tuition", action: true });
  });
});
