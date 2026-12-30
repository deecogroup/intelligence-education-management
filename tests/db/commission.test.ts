// Referrals, vouchers, gifts, discount requests, sales targets and commission, schema v4 part 4
// (issue #117, drizzle/0055_commission_referrals.sql; defaults rows 9, 10, 34, 36, 120, 140-142).
// Runs as the APP role (iem_app) against the seed (scripts/db/seed-data.mts): tenant A, the branch
// manager works at branch 1, sales at branch 2, accountant, HR and teacher at both. Seed: one
// referral, voucher, gift and pending discount request per branch, a branch target at branch 1 and
// the sales user's target at branch 2, a 5 % rule at both branches plus a fixed amount per new
// enrolment at branch 2, a draft statement of the sales user per branch, and one commission line
// per branch accrued from the seeded payments by the system job (both credited to the sales user,
// who works at branch 2 only). Every case rolls back.
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withSystemActor, withTenant } from "@/db/tenant";
import { accrueCommissionTenant } from "@/jobs/commission-accrual";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { ROLLBACK_0057 } from "./rollback-0057";
import { REAPPLY_0064, ROLLBACK_0064 } from "./rollback-0064";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const g = A.records.growth;
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!.id;
const ctx = (role: StaffRole, branchIds?: string[]): RequestContext => ({
  tenantId: A.id,
  userId: user(role),
  role,
  branchIds: branchIds ?? (role === "owner" ? [B1, B2] : A.users.find((u) => u.role === role)!.branchIds),
});
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };
const ALL_ROLES: StaffRole[] = ["owner", "branch_manager", "accountant", "hr", "sales", "teacher"];
const SALES = user("sales");
const OWNER = user("owner");
const PAY1 = A.records.payments.find((p) => p.branchId === B1)!;
const PAY2 = A.records.payments.find((p) => p.branchId === B2)!;
const NEW_TABLES = [
  "referral",
  "voucher",
  "enrolment_gift",
  "discount_request",
  "sales_target",
  "commission_rule",
  "commission_statement",
  "commission_line",
] as const;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 3 });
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
/** Runs `q` inside a savepoint (so the transaction goes on) and returns the Postgres error. */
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
const RLS = { code: "42501", message: expect.stringMatching(/row-level security/) };
const DENIED = { code: "42501", message: expect.stringMatching(/permission denied/) };
const count = async (tx: Tx, table: string) =>
  Number((await rows<{ n: string }>(tx, sql`select count(*) as n from ${sql.identifier(table)}`))[0].n);
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
const setting = (tx: Tx, key: string, value: unknown) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);
const record = (enrolmentId: string, amount: number, paidAt?: string) =>
  sql`select payment_id from app_record_payment(${enrolmentId}::uuid, ${amount}::bigint, 'cash',
        coalesce(${paidAt ?? null}::timestamptz, now()), null::text, true, ${crypto.randomUUID()}::uuid)`;
const accrue = (tx: Tx, limit = 100) =>
  rows<{ accrual_job_id: string; event: string; outcome: string }>(tx, sql`select * from app_commission_accrue_pending(${limit}::integer)`);
type Line = { kind: string; sales_user_id: string; branch_id: string; base_vnd: string; amount_vnd: string; percent_bp: number | null; fixed_vnd: string | null; enrolment_kind: string };
const lines = (tx: Tx, where: ReturnType<typeof sql>) =>
  rows<Line>(
    tx,
    sql`select kind, sales_user_id, branch_id, base_vnd, amount_vnd, percent_bp, fixed_vnd, enrolment_kind
          from commission_line where ${where} order by created_at, kind, base_vnd desc`,
  );
/** As the owner: a manual enrolment at `branchId` for a new student (so a "new" enrolment), credited to `salesperson`. */
async function newEnrolment(tx: Tx, branchId: string, salesperson: string | null): Promise<string> {
  const [s] = await rows<{ id: string }>(
    tx,
    sql`insert into student (tenant_id, branch_id, student_code, full_name)
        values (${A.id}, ${branchId}, ${`HH-${crypto.randomUUID().slice(0, 8)}`}, 'Học Viên Hoa Hồng (Mẫu)') returning id`,
  );
  const course = A.records.courses.find((c) => c.branchIds.includes(branchId))!;
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, salesperson_user_id)
        values (${A.id}, ${branchId}, ${s.id}, ${course.id}, current_date, ${course.sessionCount}, ${salesperson}) returning id`,
  );
  return e.id;
}

/** As the owner: revision 1 of an enrolment's price, listed at the course fee of its branch. */
async function price(tx: Tx, branchId: string, enrolmentId: string, agreed: number): Promise<void> {
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                       select ${A.id}, ${branchId}, ${enrolmentId}, 1, f.fee_vnd, ${agreed}
                         from enrolment e left join course_fee f
                           on f.tenant_id = e.tenant_id and f.course_id = e.course_id and f.branch_id = e.branch_id
                        where e.id = ${enrolmentId}`);
}

/** As the owner: an approved refund of `amount` on the enrolment, paid back now. */
async function refundNow(tx: Tx, enrolmentId: string, amount: number): Promise<string> {
  const [refund] = await rows<{ refund_id: string; status: string }>(
    tx,
    sql`select refund_id, status from app_request_refund(${enrolmentId}::uuid, ${amount}::bigint, 0::bigint, null::integer, false,
          current_date, 'Hoàn một phần (mẫu)', 'cash', now(), ${crypto.randomUUID()}::uuid)`,
  );
  if (refund.status !== "approved") {
    await setting(tx, "refunds.allow_self_approval", true);
    await tx.execute(sql`select * from app_decide_refund(${refund.refund_id}::uuid, true, 'cash', now(), null::text)`);
  }
  return refund.refund_id;
}

// ===== Tenancy and roles across the new tables (AC1, AC3, AC6) ====================================

describe("every new table: tenant and branch scoped, restricted by family", () => {
  it("each table has seed rows in both branches of both centers (owner), and none of the other center", async () => {
    for (const t of [A, B]) {
      const owner = t.users.find((u) => u.role === "owner")!;
      const r = await inRollback(
        { tenantId: t.id, userId: owner.id, role: "owner", branchIds: t.branches.map((b) => b.id) },
        async (tx) => {
          const out: Record<string, { branches: number; other: number }> = {};
          for (const table of NEW_TABLES) {
            const [x] = await rows<{ branches: number; other: number }>(
              tx,
              sql`select count(distinct branch_id)::int as branches,
                         count(*) filter (where tenant_id <> ${t.id})::int as other from ${sql.identifier(table)}`,
            );
            out[table] = x;
          }
          return out;
        },
      );
      for (const table of NEW_TABLES) expect(r[table], `${t.subdomain} ${table}`).toEqual({ branches: 2, other: 0 });
    }
  });

  it("HR, teachers, the anonymous context and a context without one read nothing in any new table", async () => {
    for (const c of [ctx("hr"), ctx("teacher"), anonymousContext(A.id)]) {
      const n = await inRollback(c, async (tx) => {
        let total = 0;
        for (const table of NEW_TABLES) total += await count(tx, table);
        return total;
      });
      expect(n, c.role ?? c.actorType).toBe(0);
    }
    const bare = await app.db.transaction(async (tx) => {
      let total = 0;
      for (const table of NEW_TABLES) total += await count(tx, table);
      return total;
    });
    expect(bare).toBe(0);
  });

  it("the branch manager (branch 1) and sales (branch 2) read nothing of the other branch", async () => {
    for (const [role, mine] of [
      ["branch_manager", B1],
      ["sales", B2],
    ] as const) {
      const r = await inRollback(ctx(role), async (tx) => {
        const out: Record<string, number> = {};
        for (const table of NEW_TABLES) {
          out[table] = (await rows<{ n: number }>(tx, sql`select count(*)::int as n from ${sql.identifier(table)} where branch_id <> ${mine}`))[0].n;
        }
        return out;
      });
      for (const table of NEW_TABLES) expect(r[table], `${role} ${table}`).toBe(0);
    }
  });

  it("tenant B's owner reads none of tenant A's rows, even by id", async () => {
    const r = await inRollback(
      { tenantId: B.id, userId: B.users.find((u) => u.role === "owner")!.id, role: "owner", branchIds: B.branches.map((b) => b.id) },
      async (tx) => {
        let n = 0;
        for (const table of NEW_TABLES) n += (await rows<{ n: number }>(tx, sql`select count(*)::int as n from ${sql.identifier(table)} where tenant_id = ${A.id}`))[0].n;
        return n;
      },
    );
    expect(r).toBe(0);
  });

  it("composite foreign keys: no row can point at another center's enrolment, rule, statement or user", async () => {
    const bEnrolment = B.records.enrolments.find((e) => e.branchId === B.branches[0].id)!.id;
    const r = await inRollback(ctx("owner"), async (tx) => ({
      gift: await fails(tx, sql`insert into enrolment_gift (tenant_id, branch_id, enrolment_id, description) values (${A.id}, ${B1}, ${bEnrolment}, 'Sách')`),
      target: await fails(
        tx,
        sql`insert into sales_target (tenant_id, branch_id, month, sales_user_id, revenue_target_vnd)
            values (${A.id}, ${B1}, '2026-12-01', ${B.users[0].id}, 1)`,
      ),
      statement: await fails(
        tx,
        sql`insert into commission_statement (tenant_id, branch_id, sales_user_id, period_month) values (${A.id}, ${B1}, ${B.users[0].id}, '2026-12-01')`,
      ),
    }));
    expect(r.gift.code).toBe("23503");
    expect(r.target.code).toMatch(/23503|23514/);
    expect(r.statement.code).toBe("23503");
  });
});

// ===== AC1: referrals, vouchers, gifts =============================================================

describe("referral (AC1, defaults row 10)", () => {
  const LEAD2 = g.referrals.find((r) => r.branchId === B2)!;

  it("tuition roles of the branch read referrals; HR and teachers do not", async () => {
    for (const role of ALL_ROLES) {
      const n = await inRollback(ctx(role), (tx) => count(tx, "referral"));
      expect(n, role).toBe({ owner: 2, branch_manager: 1, accountant: 2, sales: 1, hr: 0, teacher: 0 }[role]);
    }
  });

  it("owner, branch manager and sales record; the accountant, HR and teachers cannot", async () => {
    for (const role of ["accountant", "hr", "teacher"] as const) {
      const r = await inRollback(ctx(role), async (tx) => {
        await tx.execute(sql`delete from referral where student_id = ${LEAD2.studentId}`);
        return fails(tx, sql`insert into referral (tenant_id, branch_id, student_id, referring_guardian_id)
                             values (${A.id}, ${B2}, ${LEAD2.studentId}, ${LEAD2.referringGuardianId})`);
      });
      expect(r, role).toMatchObject({ code: "42501" });
    }
    const ok = await inRollback(ctx("owner"), async (tx) => {
      await tx.execute(sql`delete from referral where student_id = ${LEAD2.studentId}`);
      await as(tx, ctx("sales"));
      const [x] = await rows<{ status: string; created_by: string }>(
        tx,
        sql`insert into referral (tenant_id, branch_id, student_id, referring_guardian_id, status, reward_kind)
            values (${A.id}, ${B2}, ${LEAD2.studentId}, ${LEAD2.referringGuardianId}, 'rewarded', 'gift') returning status, created_by`,
      );
      return x;
    });
    expect(ok).toEqual({ status: "recorded", created_by: SALES }); // a new referral is always just recorded
  });

  it("refuses a referral at another branch than the student's, a student's own guardian, and a second referral", async () => {
    const own = A.records.studentGuardians.find((l) => l.studentId === LEAD2.studentId)!.guardianId;
    const r = await inRollback(ctx("owner"), async (tx) => ({
      second: await fails(tx, sql`insert into referral (tenant_id, branch_id, student_id, referring_guardian_id)
                                  values (${A.id}, ${B2}, ${LEAD2.studentId}, ${LEAD2.referringGuardianId})`),
      wrongBranch: await (async () => {
        await tx.execute(sql`delete from referral where student_id = ${LEAD2.studentId}`);
        return fails(tx, sql`insert into referral (tenant_id, branch_id, student_id, referring_guardian_id)
                             values (${A.id}, ${B1}, ${LEAD2.studentId}, ${LEAD2.referringGuardianId})`);
      })(),
      ownGuardian: await fails(tx, sql`insert into referral (tenant_id, branch_id, student_id, referring_guardian_id)
                                       values (${A.id}, ${B2}, ${LEAD2.studentId}, ${own})`),
      notALead: await fails(tx, sql`insert into referral (tenant_id, branch_id, student_id, referring_guardian_id)
                                    values (${A.id}, ${B2}, ${PAY2.enrolmentId}, ${LEAD2.referringGuardianId})`),
    }));
    expect(r.second).toMatchObject({ code: "23505", constraint: "referral_tenant_student_key" });
    expect(r.wrongBranch).toMatchObject({ code: "23514", constraint: "referral_student_branch" });
    expect(r.ownGuardian).toMatchObject({ code: "23514", constraint: "referral_own_guardian" });
    expect(r.notALead.code).toMatch(/23503|23514/);
  });

  // Since 0149 (#149) only the reward job (app_referral_reward_pending) rewards a referral: a plain
  // UPDATE, even by the system actor, is refused. The reward fields, finality and the job are tested
  // in tests/db/referral-rewards.test.ts.
  it("a referral is not marked rewarded by a plain update, not even by the system actor (0149)", async () => {
    const r = await inRollback(SYSTEM, async (tx) => ({
      system: await fails(
        tx,
        sql`update referral set status = 'rewarded', reward_kind = 'gift' where student_id = ${LEAD2.studentId}`,
      ),
    }));
    expect(r.system).toMatchObject({ code: "42501", constraint: "referral_reward_by_job" });
  });
});

describe("voucher (AC1, #148)", () => {
  const V1 = g.vouchers.find((v) => v.branchId === B1)!;
  const V2 = g.vouchers.find((v) => v.branchId === B2)!;

  it("tuition roles of the branch read vouchers; HR and teachers do not", async () => {
    for (const role of ALL_ROLES) {
      const n = await inRollback(ctx(role), (tx) => count(tx, "voucher"));
      expect(n, role).toBe({ owner: 2, branch_manager: 1, accountant: 2, sales: 1, hr: 0, teacher: 0 }[role]);
    }
  });

  it("only the owner creates one (code upper-cased, unique per center); value and code never change", async () => {
    const insert = (code: string, branchId = B2) =>
      sql`insert into voucher (tenant_id, branch_id, code, discount_type, amount_vnd, expires_on, used_count)
          values (${A.id}, ${branchId}, ${code}, 'amount', 50000, '2027-06-30', 5) returning code, used_count, created_by`;
    for (const role of ["branch_manager", "accountant", "sales"] as const) {
      expect(await inRollback(ctx(role), (tx) => fails(tx, insert("  he-2027 ", role === "branch_manager" ? B1 : B2))), role).toMatchObject(RLS);
    }
    const r = await inRollback(ctx("owner"), async (tx) => ({
      made: (await rows(tx, insert("  he-2027 ")))[0],
      dup: await fails(tx, insert(V1.code.toLowerCase())),
      bad: await fails(tx, insert("x")),
      value: await fails(tx, sql`update voucher set amount_vnd = 1 where id = ${V1.id}`),
    }));
    expect(r.made).toEqual({ code: "HE-2027", used_count: 0, created_by: OWNER });
    expect(r.dup).toMatchObject({ code: "23505", constraint: "voucher_tenant_code_key" });
    expect(r.bad).toMatchObject({ code: "23514", constraint: "voucher_code_check" });
    expect(r.value).toMatchObject(DENIED);
  });

  it("sales use a voucher one at a time within its limit; only the owner withdraws or extends it", async () => {
    const r = await inRollback(ctx("sales"), async (tx) => {
      // The seeded voucher has a fixed expiry date; make sure it is valid whatever today is.
      await as(tx, ctx("owner"));
      await tx.execute(sql`update voucher set expires_on = (now() + interval '30 days')::date where id = ${V2.id}`);
      await as(tx, ctx("sales"));
      const [used] = await rows<{ used_count: number }>(tx, sql`update voucher set used_count = used_count + 1 where id = ${V2.id} returning used_count`);
      const twice = await fails(tx, sql`update voucher set used_count = used_count + 2 where id = ${V2.id}`);
      const back = await fails(tx, sql`update voucher set used_count = used_count - 1 where id = ${V2.id}`);
      const extend = await fails(tx, sql`update voucher set expires_on = '2030-01-01' where id = ${V2.id}`);
      const other = await rows(tx, sql`update voucher set used_count = used_count + 1 where id = ${V1.id} returning 1`);
      await as(tx, ctx("owner"));
      await tx.execute(sql`update voucher set usage_limit = 1 where id = ${V2.id}`);
      await as(tx, ctx("sales"));
      const over = await fails(tx, sql`update voucher set used_count = used_count + 1 where id = ${V2.id}`);
      await as(tx, ctx("owner"));
      await tx.execute(sql`update voucher set usage_limit = 10, expires_on = (now() - interval '2 days')::date where id = ${V2.id}`);
      await as(tx, ctx("sales"));
      const expired = await fails(tx, sql`update voucher set used_count = used_count + 1 where id = ${V2.id}`);
      return { used, twice, back, extend, other, over, expired };
    });
    expect(r.used).toEqual({ used_count: 1 });
    expect(r.twice).toMatchObject({ code: "23514", constraint: "voucher_used_count_step" });
    expect(r.back).toMatchObject({ code: "23514", constraint: "voucher_used_count_step" });
    expect(r.extend).toMatchObject({ code: "42501", constraint: "voucher_owner_only" });
    expect(r.other).toEqual([]); // branch 1 is not the salesperson's
    expect(r.over).toMatchObject({ code: "23514", constraint: "voucher_usage_check" });
    expect(r.expired).toMatchObject({ code: "23514", constraint: "voucher_unavailable" });
  });

  it("HR and teachers cannot use a voucher (zero rows)", async () => {
    for (const role of ["hr", "teacher"] as const) {
      expect(await inRollback(ctx(role), (tx) => rows(tx, sql`update voucher set used_count = used_count + 1 returning 1`))).toEqual([]);
    }
  });
});

describe("enrolment_gift (AC1, #148 AC3)", () => {
  it("tuition roles of the branch read gifts; owner, branch manager and sales record them; the accountant only reads", async () => {
    for (const role of ALL_ROLES) {
      const n = await inRollback(ctx(role), (tx) => count(tx, "enrolment_gift"));
      expect(n, role).toBe({ owner: 2, branch_manager: 1, accountant: 2, sales: 1, hr: 0, teacher: 0 }[role]);
    }
    const insert = sql`insert into enrolment_gift (tenant_id, branch_id, enrolment_id, description) values (${A.id}, ${B2}, ${PAY2.enrolmentId}, ' Áo đồng phục ') returning description, created_by`;
    expect(await inRollback(ctx("sales"), (tx) => rows(tx, insert))).toEqual([{ description: "Áo đồng phục", created_by: SALES }]);
    for (const role of ["accountant", "hr", "teacher"] as const) {
      expect(await inRollback(ctx(role), (tx) => fails(tx, insert)), role).toMatchObject(RLS);
    }
  });

  it("a gift is marked given once; a voucher's gift stays at the voucher's branch; given gifts are not deleted", async () => {
    const V1 = g.vouchers.find((v) => v.branchId === B1)!;
    const r = await inRollback(ctx("owner"), async (tx) => {
      const [gift] = await rows<{ id: string }>(tx, sql`select id from enrolment_gift where branch_id = ${B2}`);
      await tx.execute(sql`update enrolment_gift set given_at = now() where id = ${gift.id}`);
      return {
        again: await fails(tx, sql`update enrolment_gift set given_at = now() - interval '1 day' where id = ${gift.id}`),
        crossBranch: await fails(
          tx,
          sql`insert into enrolment_gift (tenant_id, branch_id, enrolment_id, description, voucher_id) values (${A.id}, ${B2}, ${PAY2.enrolmentId}, 'Sách', ${V1.id})`,
        ),
        deleted: await rows(tx, sql`delete from enrolment_gift where id = ${gift.id} returning 1`),
      };
    });
    expect(r.again).toMatchObject({ code: "23514", constraint: "enrolment_gift_given_final" });
    expect(r.crossBranch.code).toBe("23503");
    expect(r.deleted).toEqual([]);
  });
});

// ===== AC2: discount requests (defaults row 36) ====================================================

describe("discount_request (AC2, #147, defaults row 36)", () => {
  it("owner, branch managers and accountants read their branches; sales only on their own enrolments; HR and teachers nothing", async () => {
    for (const role of ALL_ROLES) {
      const n = await inRollback(ctx(role), (tx) => count(tx, "discount_request"));
      expect(n, role).toBe({ owner: 2, branch_manager: 1, accountant: 2, sales: 1, hr: 0, teacher: 0 }[role]);
    }
    // A request on a branch-2 enrolment credited to someone else is hidden from sales.
    const r = await inRollback(ctx("owner"), async (tx) => {
      const e = await newEnrolment(tx, B2, OWNER);
      await price(tx, B2, e, 1_000_000); // 0151: a request needs a current price
      await tx.execute(sql`insert into discount_request (tenant_id, branch_id, enrolment_id, requested_amount_vnd, reason)
                           values (${A.id}, ${B2}, ${e}, 100000, 'Học bổng (mẫu)')`);
      await as(tx, ctx("sales"));
      return rows<{ enrolment_id: string }>(tx, sql`select enrolment_id from discount_request`);
    });
    expect(r).toEqual([{ enrolment_id: PAY2.enrolmentId }]);
  });

  it("a branch manager proposes (one pending per enrolment); sales, the accountant, HR and teachers cannot", async () => {
    const insert = (branchId: string, enrolmentId: string) =>
      sql`insert into discount_request (tenant_id, branch_id, enrolment_id, requested_amount_vnd, reason, status, proposed_by)
          values (${A.id}, ${branchId}, ${enrolmentId}, 250000, ' Hoàn cảnh khó khăn ', 'approved', ${OWNER})
          returning status, proposed_by, reason`;
    const r = await inRollback(ctx("branch_manager"), async (tx) => {
      const e = await (async () => {
        await as(tx, ctx("owner"));
        const id = await newEnrolment(tx, B1, SALES);
        await price(tx, B1, id, 1_000_000); // 0151: a request needs a current price
        await as(tx, ctx("branch_manager"));
        return id;
      })();
      return {
        made: (await rows(tx, insert(B1, e)))[0],
        second: await fails(tx, insert(B1, e)),
        otherBranch: await fails(tx, insert(B2, PAY2.enrolmentId)),
      };
    });
    expect(r.made).toEqual({ status: "pending", proposed_by: user("branch_manager"), reason: "Hoàn cảnh khó khăn" });
    expect(r.second).toMatchObject({ code: "23505", constraint: "discount_request_tenant_enrolment_pending_key" });
    expect(r.otherBranch).toMatchObject(RLS);
    for (const role of ["sales", "accountant", "hr", "teacher"] as const) {
      const branchId = role === "sales" ? B2 : B1;
      const enrolmentId = role === "sales" ? PAY2.enrolmentId : PAY1.enrolmentId;
      const x = await inRollback(ctx(role), async (tx) => {
        await tx.execute(sql`select 1`);
        return fails(tx, insert(branchId, enrolmentId));
      });
      expect(x, role).toMatchObject({ code: "42501" });
    }
  });

  it("only the owner approves (the requested amount or less) or declines with a note; the proposer withdraws; decisions are final", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const e1 = await newEnrolment(tx, B1, SALES);
      await price(tx, B1, e1, 1_000_000); // 0151: a request needs a current price
      await as(tx, ctx("branch_manager"));
      const [req] = await rows<{ id: string }>(
        tx,
        sql`insert into discount_request (tenant_id, branch_id, enrolment_id, requested_amount_vnd, reason)
            values (${A.id}, ${B1}, ${e1}, 400000, 'Anh chị em cùng học (mẫu)') returning id`,
      );
      const bmDecides = await fails(tx, sql`update discount_request set status = 'approved' where id = ${req.id}`);
      const changeAmount = await fails(tx, sql`update discount_request set requested_amount_vnd = 1 where id = ${req.id}`);
      await as(tx, ctx("owner"));
      const noNote = await fails(tx, sql`update discount_request set status = 'declined' where id = ${req.id}`);
      const more = await fails(tx, sql`update discount_request set status = 'approved', decided_amount_vnd = 400001 where id = ${req.id}`);
      // 0151 (#147): approving goes through app_discount_request_decide, which also writes the next
      // price revision (2) with its manual line and records it (tests/db/manual-discounts.test.ts).
      await rows(tx, sql`select * from app_discount_request_decide(${req.id}::uuid, 1, 'approved', 300000, 'Giảm một phần')`);
      const [approved] = await rows<{ status: string; decided_amount_vnd: string; decided_by: string; stamped: boolean }>(
        tx,
        sql`select status, decided_amount_vnd, decided_by, decided_at = now() as stamped from discount_request where id = ${req.id}`,
      );
      const reopen = await fails(tx, sql`update discount_request set status = 'declined', decided_amount_vnd = null, decision_note = 'x' where id = ${req.id}`);
      const [priced] = await rows<{ price_revision: number }>(tx, sql`select price_revision from discount_request where id = ${req.id}`);
      const twice = await fails(tx, sql`update discount_request set price_revision = 1 where id = ${req.id}`);
      // Withdrawal: by the proposer (the branch manager), not by another branch manager's hand here: the owner may too.
      const e2 = await newEnrolment(tx, B1, SALES);
      await price(tx, B1, e2, 1_000_000);
      await as(tx, ctx("branch_manager"));
      const [req2] = await rows<{ id: string }>(
        tx,
        sql`insert into discount_request (tenant_id, branch_id, enrolment_id, requested_amount_vnd, reason)
            values (${A.id}, ${B1}, ${e2}, 100000, 'Thử (mẫu)') returning id`,
      );
      const [withdrawn] = await rows<{ status: string; decided_by: string }>(
        tx,
        sql`update discount_request set status = 'withdrawn' where id = ${req2.id} returning status, decided_by`,
      );
      const deleted = await fails(tx, sql`delete from discount_request where id = ${req2.id}`);
      return { bmDecides, changeAmount, noNote, more, approved, reopen, priced, twice, withdrawn, deleted };
    });
    expect(r.bmDecides).toMatchObject({ code: "42501", constraint: "discount_request_decide_role" });
    expect(r.changeAmount).toMatchObject(DENIED);
    expect(r.noNote).toMatchObject({ code: "23514", constraint: "discount_request_decision_check" });
    expect(r.more).toMatchObject({ code: "23514", constraint: "discount_request_decided_exceeds_requested" });
    expect(r.approved).toEqual({ status: "approved", decided_amount_vnd: "300000", decided_by: OWNER, stamped: true });
    expect(r.reopen).toMatchObject({ code: "23514", constraint: "discount_request_final" });
    expect(r.priced).toEqual({ price_revision: 2 });
    expect(r.twice).toMatchObject({ code: "23514", constraint: "discount_request_final" });
    expect(r.withdrawn).toEqual({ status: "withdrawn", decided_by: user("branch_manager") });
    expect(r.deleted).toMatchObject(DENIED);
  });
});

// ===== AC3: targets, rules, statements (commission family) ========================================

describe("commission helpers (AC3, architecture.md §5)", () => {
  const helper = (tx: Tx, branchId: string, salesUserId: string | null) =>
    rows<{ r: boolean; w: boolean }>(
      tx,
      sql`select app_can_read_commission(${branchId}::uuid, ${salesUserId}::uuid) as r, app_can_write_commission(${branchId}::uuid) as w`,
    ).then((x) => x[0]);

  it("read: owner, branch manager, accountant of the branch, sales own rows only, the system actor; write: owner, accountant, system", async () => {
    const expected: Record<StaffRole, { own: { r: boolean; w: boolean }; other: { r: boolean; w: boolean } }> = {
      owner: { own: { r: true, w: true }, other: { r: true, w: true } },
      branch_manager: { own: { r: true, w: false }, other: { r: true, w: false } },
      accountant: { own: { r: true, w: true }, other: { r: true, w: true } },
      sales: { own: { r: true, w: false }, other: { r: false, w: false } },
      hr: { own: { r: false, w: false }, other: { r: false, w: false } },
      teacher: { own: { r: false, w: false }, other: { r: false, w: false } },
    };
    for (const role of ALL_ROLES) {
      const branchId = role === "branch_manager" ? B1 : B2;
      const r = await inRollback(ctx(role), async (tx) => ({
        own: await helper(tx, branchId, user(role)),
        other: await helper(tx, branchId, OWNER === user(role) ? SALES : OWNER),
      }));
      expect(r, role).toEqual(expected[role]);
    }
    expect(await inRollback(SYSTEM, (tx) => helper(tx, B1, SALES))).toEqual({ r: true, w: true });
    expect(await inRollback(anonymousContext(A.id), (tx) => helper(tx, B1, null))).toEqual({ r: false, w: false });
    // Branch limit (row 34): the accountant restricted to branch 1 neither reads nor writes branch 2.
    expect(await inRollback(ctx("accountant", [B1]), (tx) => helper(tx, B2, SALES))).toEqual({ r: false, w: false });
    expect(await inRollback(ctx("branch_manager"), (tx) => helper(tx, B2, SALES))).toEqual({ r: false, w: false });
  });
});

describe("sales_target (AC3, #150)", () => {
  it("owner, branch managers and accountants of the branch read targets; sales only their own (not the branch target); HR and teachers nothing", async () => {
    for (const role of ALL_ROLES) {
      const r = await inRollback(ctx(role), (tx) => rows<{ sales_user_id: string | null }>(tx, sql`select sales_user_id from sales_target order by branch_id`));
      const expected = { owner: [null, SALES], branch_manager: [null], accountant: [null, SALES], sales: [SALES], hr: [], teacher: [] }[role];
      expect(r.map((x) => x.sales_user_id), role).toEqual(expected);
    }
  });

  it("the owner sets targets; a branch manager only when the center allows it; the accountant, sales, HR and teachers never", async () => {
    const insert = (branchId: string, who: string | null) =>
      sql`insert into sales_target (tenant_id, branch_id, month, sales_user_id, revenue_target_vnd, enrolment_target)
          values (${A.id}, ${branchId}, '2027-01-01', ${who}, 40000000, 8) returning updated_by`;
    expect(await inRollback(ctx("owner"), (tx) => rows(tx, insert(B2, SALES)))).toEqual([{ updated_by: OWNER }]);
    for (const role of ["branch_manager", "accountant", "sales", "hr", "teacher"] as const) {
      const branchId = role === "branch_manager" ? B1 : B2;
      expect(await inRollback(ctx(role), (tx) => fails(tx, insert(branchId, null))), role).toMatchObject(RLS);
    }
    const allowed = await inRollback(ctx("owner"), async (tx) => {
      await setting(tx, "sales.targets_branch_manager_edit", true);
      await as(tx, ctx("branch_manager"));
      return {
        mine: await rows(tx, insert(B1, null)),
        other: await fails(tx, insert(B2, null)),
        update: await rows(tx, sql`update sales_target set revenue_target_vnd = 1 where branch_id = ${B1} and month = '2026-12-01' returning 1`),
      };
    });
    expect(allowed.mine).toEqual([{ updated_by: user("branch_manager") }]);
    expect(allowed.other).toMatchObject(RLS);
    expect(allowed.update).toHaveLength(1);
  });

  it("a salesperson's target names an active user of the branch; one target per branch, month and person", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => ({
      notAtBranch: await fails(
        tx,
        sql`insert into sales_target (tenant_id, branch_id, month, sales_user_id, enrolment_target) values (${A.id}, ${B2}, '2027-01-01', ${user("branch_manager")}, 1)`,
      ),
      dupBranch: await fails(
        tx,
        sql`insert into sales_target (tenant_id, branch_id, month, sales_user_id, enrolment_target) values (${A.id}, ${B1}, '2026-12-01', null, 1)`,
      ),
      midMonth: await fails(
        tx,
        sql`insert into sales_target (tenant_id, branch_id, month, enrolment_target) values (${A.id}, ${B1}, '2027-01-15', 1)`,
      ),
    }));
    expect(r.notAtBranch).toMatchObject({ code: "23514", constraint: "sales_target_user" });
    expect(r.dupBranch).toMatchObject({ code: "23505", constraint: "sales_target_tenant_branch_month_user_key" });
    expect(r.midMonth).toMatchObject({ code: "23514", constraint: "sales_target_month_check" });
  });
});

describe("commission_rule (AC3, #151, defaults row 36)", () => {
  it("owner, branch managers and accountants read rules; sales only when the center allows it; HR and teachers never", async () => {
    for (const role of ALL_ROLES) {
      const n = await inRollback(ctx(role), (tx) => count(tx, "commission_rule"));
      expect(n, role).toBe({ owner: 3, branch_manager: 1, accountant: 3, sales: 0, hr: 0, teacher: 0 }[role]);
    }
    const allowed = await inRollback(ctx("owner"), async (tx) => {
      await setting(tx, "commission.sales_see_rules", true);
      await as(tx, ctx("sales"));
      const sales = await count(tx, "commission_rule");
      await as(tx, ctx("hr"));
      return { sales, hr: await count(tx, "commission_rule") };
    });
    expect(allowed).toEqual({ sales: 2, hr: 0 });
  });

  it("only the owner writes rules; a rule only gets an end month; a rule in use is not deleted", async () => {
    const insert = sql`insert into commission_rule (tenant_id, branch_id, kind, percent_bp, from_month) values (${A.id}, ${B1}, 'percent', 300, '2027-01-01') returning created_by`;
    for (const role of ["branch_manager", "accountant", "sales", "hr", "teacher"] as const) {
      expect(await inRollback(ctx(role, [B1, B2]), (tx) => fails(tx, insert)), role).toMatchObject(RLS);
    }
    const rule = g.commissionRules.find((x) => x.branchId === B1)!;
    const r = await inRollback(ctx("owner"), async (tx) => ({
      made: await rows(tx, insert),
      ended: await rows(tx, sql`update commission_rule set to_month = '2026-12-01' where id = ${rule.id} returning to_month`),
      rate: await fails(tx, sql`update commission_rule set percent_bp = 900 where id = ${rule.id}`),
      inUse: await fails(tx, sql`delete from commission_rule where id = ${rule.id}`),
      badShape: await fails(tx, sql`insert into commission_rule (tenant_id, branch_id, kind, amount_vnd, from_month) values (${A.id}, ${B1}, 'percent', 1, '2027-01-01')`),
    }));
    expect(r.made).toEqual([{ created_by: OWNER }]);
    expect(r.ended).toEqual([{ to_month: "2026-12-01" }]);
    expect(r.rate).toMatchObject(DENIED);
    expect(r.inUse.code).toBe("23503");
    expect(r.badShape).toMatchObject({ code: "23514", constraint: "commission_rule_shape_check" });
  });
});

describe("commission_statement (AC3, #153)", () => {
  it("sales read only their own approved statements; the accountant builds, only the owner approves, then it is locked", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      // The seed's lines are earned on the day the seed ran or in its fixed months, so the statements are made for the
      // line's own month and the month before it, not for fixed months.
      const [line] = await rows<{ id: string; earned_on: string; month: string; prev_month: string }>(
        tx,
        sql`select id, earned_on::text, date_trunc('month', earned_on)::date::text as month,
                   (date_trunc('month', earned_on) - interval '1 month')::date::text as prev_month
              from commission_line where branch_id = ${B2} order by id limit 1`,
      );
      const [s] = await rows<{ id: string; created_by: string }>(
        tx,
        sql`insert into commission_statement (tenant_id, branch_id, sales_user_id, period_month, status)
            values (${A.id}, ${B2}, ${SALES}, ${line.month}::date, 'approved') returning id, status, created_by`,
      );
      const accountantApproves = await fails(tx, sql`update commission_statement set status = 'approved' where id = ${s.id}`);
      // A line joins the draft of its month (or later); not an earlier month's statement.
      // An open (draft) statement of an earlier month than the line's: the line cannot join it. (The seed has only
      // approved statements, which would refuse with the lock instead.)
      await tx.execute(sql`insert into commission_statement (tenant_id, branch_id, sales_user_id, period_month) values (${A.id}, ${B2}, ${SALES}, ${line.prev_month}::date)`);
      const early = await fails(tx, sql`update commission_line set statement_id = (select id from commission_statement where branch_id = ${B2} and sales_user_id = ${SALES} and period_month = ${line.prev_month}::date) where id = ${line.id}`);
      await tx.execute(sql`update commission_line set statement_id = ${s.id} where id = ${line.id}`);
      await as(tx, ctx("sales"));
      const salesDraft = await count(tx, "commission_statement");
      await as(tx, ctx("owner"));
      const [approved] = await rows<{ status: string; approved_by: string }>(
        tx,
        sql`update commission_statement set status = 'approved', tier_bonus_vnd = 0 where id = ${s.id} returning status, approved_by`,
      );
      const locked = await fails(tx, sql`update commission_statement set tier_bonus_vnd = 0 where id = ${s.id}`);
      const lineMoves = await fails(tx, sql`update commission_line set statement_id = null where id = ${line.id}`);
      const deleted = await rows(tx, sql`delete from commission_statement where id = ${s.id} returning 1`);
      await as(tx, ctx("sales"));
      const salesSees = await rows<{ id: string }>(tx, sql`select id from commission_statement`);
      await as(tx, ctx("branch_manager"));
      const bm = await count(tx, "commission_statement");
      return { s, accountantApproves, early, salesDraft, approved, locked, lineMoves, deleted, salesSees, bm, lineEarned: line.earned_on };
    });
    expect(r.s.created_by).toBe(user("accountant"));
    expect(r.accountantApproves).toMatchObject({ code: "42501", constraint: "commission_statement_approve_role" });
    expect(r.early).toMatchObject({ code: "23514", constraint: "commission_line_statement_month" });
    expect(r.salesDraft).toBe(0);
    expect(r.approved).toEqual({ status: "approved", approved_by: OWNER });
    expect(r.locked).toMatchObject({ code: "23514", constraint: "commission_statement_locked" });
    expect(r.lineMoves).toMatchObject({ code: "23514", constraint: "commission_line_statement_locked" });
    expect(r.deleted).toEqual([]);
    expect(r.salesSees).toEqual([{ id: r.s.id }]);
    expect(r.bm).toBe(1); // the branch manager's own branch only (the seed's draft at branch 1)
  });

  it("a statement's tier bonus names a tier_bonus rule only", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const percent = g.commissionRules.find((x) => x.branchId === B2)!.id;
      const [tier] = await rows<{ id: string }>(
        tx,
        sql`insert into commission_rule (tenant_id, branch_id, kind, threshold_vnd, amount_vnd, from_month)
            values (${A.id}, ${B2}, 'tier_bonus', 50000000, 1000000, '2026-01-01') returning id`,
      );
      const insertWith = (ruleId: string) =>
        sql`insert into commission_statement (tenant_id, branch_id, sales_user_id, period_month, tier_bonus_vnd, tier_rule_id)
            values (${A.id}, ${B2}, ${SALES}, '2027-03-01', 1000000, ${ruleId}) returning id`;
      const wrongKind = await fails(tx, insertWith(percent));
      const [s] = await rows<{ id: string }>(tx, insertWith(tier.id));
      const moved = await fails(tx, sql`update commission_statement set tier_rule_id = ${percent} where id = ${s.id}`);
      return { wrongKind, ok: !!s.id, moved };
    });
    expect(r.wrongKind).toMatchObject({ code: "23514", constraint: "commission_statement_tier_rule_kind" });
    expect(r.ok).toBe(true);
    expect(r.moved).toMatchObject({ code: "23514", constraint: "commission_statement_tier_rule_kind" });
  });

  it("branch managers, sales, HR and teachers cannot build statements", async () => {
    for (const role of ["branch_manager", "sales", "hr", "teacher"] as const) {
      const branchId = role === "branch_manager" ? B1 : B2;
      const r = await inRollback(ctx(role), (tx) =>
        fails(tx, sql`insert into commission_statement (tenant_id, branch_id, sales_user_id, period_month) values (${A.id}, ${branchId}, ${SALES}, '2027-01-01')`),
      );
      expect(r, role).toMatchObject(RLS);
    }
  });
});

// ===== AC4: the accrual job =======================================================================

describe("commission accrual (AC4, #152, defaults rows 9, 120, 140)", () => {
  it("a payment becomes one line for the credited salesperson, as the system actor; running again changes nothing", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const [p] = await rows<{ payment_id: string }>(tx, record(PAY2.enrolmentId, 1_234_567));
      await as(tx, SYSTEM);
      const first = await accrue(tx);
      const second = await accrue(tx);
      const l = await lines(tx, sql`payment_id = ${p.payment_id}`);
      return { first, second, l };
    });
    expect(r.first.map((x) => [x.event, x.outcome])).toEqual([["payment_recorded", "accrued"]]);
    expect(r.second).toEqual([]);
    // 5 % of 1 234 567 = 61 728.35, rounded half up to whole đồng; the fixed amount per new
    // enrolment was already earned by the seeded payment of the same enrolment.
    expect(r.l).toEqual([
      { kind: "payment", sales_user_id: SALES, branch_id: B2, base_vnd: "1234567", amount_vnd: "61728", percent_bp: 500, fixed_vnd: null, enrolment_kind: "new" },
    ]);
  });

  it("only the system actor may run it; nobody inserts or deletes lines directly; staff cannot change amounts", async () => {
    for (const role of ALL_ROLES) {
      expect(await inRollback(ctx(role), (tx) => fails(tx, sql`select * from app_commission_accrue_pending(10)`)), role).toMatchObject({
        code: "42501",
        constraint: "commission_accrual_actor",
      });
    }
    expect(await inRollback(anonymousContext(A.id), (tx) => fails(tx, sql`select * from app_commission_accrue_pending(10)`))).toMatchObject({ code: "42501" });
    const insert = sql`insert into commission_line (tenant_id, branch_id, sales_user_id, enrolment_id, kind, payment_id, accrual_job_id, earned_on, base_vnd, amount_vnd, enrolment_kind)
                       select tenant_id, branch_id, sales_user_id, enrolment_id, 'payment_void', payment_id, accrual_job_id, earned_on, -base_vnd, -amount_vnd, enrolment_kind
                         from commission_line limit 1`;
    for (const c of [SYSTEM, ctx("owner"), ctx("accountant"), ctx("sales")]) {
      expect(await inRollback(c, (tx) => fails(tx, insert)), c.role ?? "system").toMatchObject(DENIED);
    }
    for (const c of [SYSTEM, ctx("owner"), ctx("sales")]) {
      const r = await inRollback(c, async (tx) => ({
        amount: await fails(tx, sql`update commission_line set amount_vnd = 0`),
        del: await rows(tx, sql`delete from commission_line returning 1`).catch((e: { cause?: { code?: string } }) => e.cause?.code),
      }));
      expect(r.amount, c.role ?? "system").toMatchObject(DENIED);
      expect(r.del, c.role ?? "system").toBe("42501");
    }
    // Sales may not file their own lines into a statement: the update policy hides every row.
    const salesMoves = await inRollback(ctx("sales"), (tx) => rows(tx, sql`update commission_line set statement_id = null returning 1`));
    expect(salesMoves).toEqual([]);
  });

  it("a void mirrors the payment's line on the day of the void; a refund takes back its share; then nothing is left to reverse", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const e = await newEnrolment(tx, B2, SALES);
      await price(tx, B2, e, 4_000_000);
      await tx.execute(record(e, 2_000_000, new Date(Date.now() - 3 * 3600_000).toISOString()));
      const [p2] = await rows<{ payment_id: string }>(tx, record(e, 1_000_000, new Date(Date.now() - 2 * 3600_000).toISOString()));
      await as(tx, SYSTEM);
      const firstRun = await accrue(tx);
      await as(tx, ctx("owner"));
      await tx.execute(sql`select * from app_void_payment(${p2.payment_id}::uuid, 'Nhập sai (mẫu)')`);
      const [refund] = await rows<{ refund_id: string; status: string }>(
        tx,
        sql`select refund_id, status from app_request_refund(${e}::uuid, 500000::bigint, 0::bigint, null::integer, false, current_date,
              'Hoàn một phần (mẫu)', 'cash', now(), ${crypto.randomUUID()}::uuid)`,
      );
      if (refund.status !== "approved") {
        await setting(tx, "refunds.allow_self_approval", true);
        await tx.execute(sql`select * from app_decide_refund(${refund.refund_id}::uuid, true, 'cash', now(), null::text)`);
      }
      await as(tx, SYSTEM);
      const secondRun = await accrue(tx);
      const all = await lines(tx, sql`enrolment_id = ${e}`);
      return { firstRun: firstRun.map((x) => x.outcome), secondRun: secondRun.map((x) => [x.event, x.outcome]), all };
    });
    expect(r.firstRun).toEqual(["accrued", "accrued"]);
    expect(r.secondRun).toEqual([
      ["payment_voided", "accrued"],
      ["refund_recorded", "accrued"],
    ]);
    // Payment 1: 5 % + the fixed 100 000 per new enrolment (first payment); payment 2: 5 % only.
    // The void mirrors payment 2. The refund of 500 000 out of 2 000 000 still paid takes back a
    // quarter of the 200 000 base... of the salesperson's net base 2 000 000 and net amount 200 000,
    // and (0064, #264) a quarter of the fixed 100 000 still held, as the refund line's fixed part.
    expect(r.all.map((l) => [l.kind, l.base_vnd, l.amount_vnd, l.fixed_vnd])).toEqual([
      ["payment", "2000000", "200000", "100000"],
      ["payment", "1000000", "50000", null],
      ["payment_void", "-1000000", "-50000", null],
      ["refund", "-500000", "-50000", "-25000"],
    ]);
  });

  it("a voided payment's fixed amount is earned again by the next payment; a payment without a salesperson is left unassigned", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const e = await newEnrolment(tx, B2, SALES);
      const [p1] = await rows<{ payment_id: string }>(tx, record(e, 100_000));
      await as(tx, SYSTEM);
      await accrue(tx);
      await as(tx, ctx("owner"));
      await tx.execute(sql`select * from app_void_payment(${p1.payment_id}::uuid, 'Nhập sai (mẫu)')`);
      await tx.execute(record(e, 100_000, new Date(Date.now() - 60_000).toISOString()));
      const orphan = await newEnrolment(tx, B1, null);
      const [p3] = await rows<{ payment_id: string }>(tx, record(orphan, 300_000));
      await as(tx, SYSTEM);
      const run = await accrue(tx);
      const fixed = await lines(tx, sql`enrolment_id = ${e}`);
      const none = await lines(tx, sql`payment_id = ${p3.payment_id}`);
      const [job] = await rows<{ outcome: string }>(tx, sql`select outcome from commission_accrual_job where payment_id = ${p3.payment_id}`);
      return { run: run.map((x) => x.outcome).sort(), fixed: fixed.map((l) => [l.kind, l.fixed_vnd]), none, job };
    });
    expect(r.run).toEqual(["accrued", "accrued", "no_salesperson"]);
    // Lines of one transaction share created_at, so they list by kind: both payments earned it.
    expect(r.fixed).toEqual([
      ["payment", "100000"],
      ["payment", "100000"],
      ["payment_void", "-100000"],
    ]);
    expect(r.none).toEqual([]);
    expect(r.job).toEqual({ outcome: "no_salesperson" });
  });

  it("rules: the course rule and the renewal rule win; the month of the payment decides; refunds are kept when the center says so", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const course = A.records.courses.find((c) => c.branchIds.includes(B2))!;
      await tx.execute(sql`insert into commission_rule (tenant_id, branch_id, kind, course_id, percent_bp, from_month)
                           values (${A.id}, ${B2}, 'percent', ${course.id}, 1000, '2026-01-01')`);
      await tx.execute(sql`insert into commission_rule (tenant_id, branch_id, kind, course_id, enrolment_kind, percent_bp, from_month)
                           values (${A.id}, ${B2}, 'percent', ${course.id}, 'renewal', 2000, '2026-01-01')`);
      await tx.execute(sql`insert into commission_rule (tenant_id, branch_id, kind, percent_bp, from_month)
                           values (${A.id}, ${B2}, 'percent', 100, '2099-01-01')`);
      // The seeded student of PAY2 already has an enrolment: a second one is a renewal.
      const student = A.records.enrolments.find((x) => x.id === PAY2.enrolmentId)!.studentId;
      await setting(tx, "payments.overdue_blocks_enrolment", false); // seeded students can be overdue; the #120 block is not tested here
      const [renewal] = await rows<{ id: string }>(
        tx,
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, salesperson_user_id)
            values (${A.id}, ${B2}, ${student}, ${course.id}, current_date + 30, ${course.sessionCount}, ${SALES}) returning id`,
      );
      await tx.execute(record(renewal.id, 1_000_000));
      await setting(tx, "commission.refund_reversal", "none");
      const [refund] = await rows<{ refund_id: string; status: string }>(
        tx,
        sql`select refund_id, status from app_request_refund(${renewal.id}::uuid, 100000::bigint, 0::bigint, null::integer, false, current_date,
              'Hoàn (mẫu)', 'cash', now(), ${crypto.randomUUID()}::uuid)`,
      );
      if (refund.status !== "approved") {
        await setting(tx, "refunds.allow_self_approval", true);
        await tx.execute(sql`select * from app_decide_refund(${refund.refund_id}::uuid, true, 'cash', now(), null::text)`);
      }
      await as(tx, SYSTEM);
      const run = await accrue(tx);
      const l = await lines(tx, sql`enrolment_id = ${renewal.id}`);
      return { run: run.map((x) => [x.event, x.outcome]), l: l.map((x) => [x.kind, x.enrolment_kind, x.percent_bp, x.amount_vnd, x.fixed_vnd]) };
    });
    expect(r.run).toEqual([
      ["payment_recorded", "accrued"],
      ["refund_recorded", "reversal_off"],
    ]);
    // 20 % renewal rule for the course; no fixed amount (that rule is for new enrolments only).
    expect(r.l).toEqual([["payment", "renewal", 2000, "200000", null]]);
  });

  it("a refund's share is fixed when the refund is approved: payments and voids before the job runs change nothing", async () => {
    // 10 000 000 paid on a new enrolment at branch 2 earns 5 % + the fixed 100 000 = 600 000.
    // A refund of 5 000 000 takes back half of it, however much is paid or voided before the job runs.
    const scenario = (between: boolean) =>
      inRollback(ctx("owner"), async (tx) => {
        const e = await newEnrolment(tx, B2, SALES);
        await price(tx, B2, e, 40_000_000);
        await tx.execute(record(e, 10_000_000, new Date(Date.now() - 3 * 3600_000).toISOString()));
        await as(tx, SYSTEM);
        await accrue(tx);
        await as(tx, ctx("owner"));
        const refundId = await refundNow(tx, e, 5_000_000);
        if (between) {
          await tx.execute(record(e, 10_000_000, new Date(Date.now() - 2 * 3600_000).toISOString()));
          const [p3] = await rows<{ payment_id: string }>(tx, record(e, 3_000_000, new Date(Date.now() - 3600_000).toISOString()));
          await tx.execute(sql`select * from app_void_payment(${p3.payment_id}::uuid, 'Nhập sai (mẫu)')`);
        }
        const [job] = await rows<{ paid_before_vnd: string }>(
          tx,
          sql`select paid_before_vnd from commission_accrual_job where refund_id = ${refundId}`,
        );
        await as(tx, SYSTEM);
        const run = await accrue(tx);
        const refundLine = await rows<{ base_vnd: string; amount_vnd: string }>(
          tx,
          sql`select base_vnd, amount_vnd from commission_line where refund_id = ${refundId}`,
        );
        const net = await rows<{ base: string; amount: string }>(
          tx,
          sql`select sum(base_vnd) as base, sum(amount_vnd) as amount from commission_line where enrolment_id = ${e}`,
        );
        return { paidBefore: job.paid_before_vnd, run: run.map((x) => [x.event, x.outcome]), refundLine, net: net[0] };
      });
    const now = await scenario(false);
    const later = await scenario(true);
    expect(now.paidBefore).toBe("10000000");
    expect(later.paidBefore).toBe("10000000");
    expect(now.refundLine).toEqual([{ base_vnd: "-5000000", amount_vnd: "-300000" }]);
    expect(later.refundLine).toEqual(now.refundLine);
    expect(later.run).toEqual([
      ["refund_recorded", "accrued"],
      ["payment_recorded", "accrued"],
      ["payment_recorded", "accrued"],
      ["payment_voided", "accrued"],
    ]);
    expect(now.net).toEqual({ base: "5000000", amount: "300000" });
    // Later: + 10 000 000 at 5 % (the fixed amount is earned once); the 3 000 000 paid and voided nets to zero.
    expect(later.net).toEqual({ base: "15000000", amount: "800000" });
  });

  it("a void after a refund takes back only what is still held: the net never goes below zero", async () => {
    const scenario = (accrueBetween: boolean) =>
      inRollback(ctx("owner"), async (tx) => {
        const e = await newEnrolment(tx, B2, SALES);
        await price(tx, B2, e, 40_000_000);
        const [p1] = await rows<{ payment_id: string }>(tx, record(e, 10_000_000, new Date(Date.now() - 3 * 3600_000).toISOString()));
        const step = async () => {
          if (!accrueBetween) return;
          await as(tx, SYSTEM);
          await accrue(tx);
          await as(tx, ctx("owner"));
        };
        await step();
        await refundNow(tx, e, 5_000_000);
        await step();
        await tx.execute(sql`select * from app_void_payment(${p1.payment_id}::uuid, 'Nhập sai (mẫu)')`);
        await as(tx, SYSTEM);
        await accrue(tx);
        const all = await lines(tx, sql`enrolment_id = ${e}`);
        return all.map((l) => [l.kind, l.base_vnd, l.amount_vnd, l.fixed_vnd]).sort();
      });
    // The refund takes back half, fixed part included (-50 000 of the fixed 100 000, 0064); the
    // void reverses only the fixed 50 000 still held, not the whole 100 000 again (#264).
    const expected = [
      ["payment", "10000000", "600000", "100000"],
      ["payment_void", "-5000000", "-300000", "-50000"],
      ["refund", "-5000000", "-300000", "-50000"],
    ];
    expect(await scenario(true)).toEqual(expected);
    expect(await scenario(false)).toEqual(expected);
  });

  it("an invalid commission setting reads as its default: accrual goes on and rule reads do not fail", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await setting(tx, "commission.refund_reversal", "sometimes");
      await setting(tx, "commission.sales_see_rules", "yes");
      await setting(tx, "sales.targets_branch_manager_edit", 1);
      const e = await newEnrolment(tx, B2, SALES);
      await price(tx, B2, e, 40_000_000);
      await tx.execute(record(e, 10_000_000, new Date(Date.now() - 3600_000).toISOString()));
      await refundNow(tx, e, 5_000_000);
      await as(tx, SYSTEM);
      const run = await accrue(tx);
      const refundLines = await rows<{ amount_vnd: string }>(tx, sql`select amount_vnd from commission_line where enrolment_id = ${e} and kind = 'refund'`);
      await as(tx, ctx("sales"));
      const salesRules = await count(tx, "commission_rule");
      await as(tx, ctx("branch_manager"));
      const bmTarget = await fails(
        tx,
        sql`insert into sales_target (tenant_id, branch_id, month, revenue_target_vnd) values (${A.id}, ${B1}, '2027-05-01', 1000000)`,
      );
      return { run: run.map((x) => [x.event, x.outcome]), refundLines, salesRules, bmTarget };
    });
    expect(r.run).toEqual([
      ["payment_recorded", "accrued"],
      ["refund_recorded", "accrued"], // proportional, the default
    ]);
    expect(r.refundLines).toEqual([{ amount_vnd: "-300000" }]);
    expect(r.salesRules).toBe(0); // sales_see_rules: default false
    expect(r.bmTarget).toMatchObject(RLS); // targets_branch_manager_edit: default false
  });

  it("a job for tenant A never touches tenant B's requests; the worker wrapper counts outcomes only", async () => {
    const r = await inRollback(
      { tenantId: B.id, userId: B.users.find((u) => u.role === "owner")!.id, role: "owner", branchIds: B.branches.map((b) => b.id) },
      async (tx) => {
        const bPay = B.records.payments[0];
        await tx.execute(record(bPay.enrolmentId, 10_000));
        await as(tx, SYSTEM); // tenant A's system actor, same transaction
        const runA = await accrue(tx);
        await as(tx, { actorType: "system", tenantId: B.id, userId: null, role: null, branchIds: B.branches.map((b) => b.id) });
        const pendingB = await rows(tx, sql`select 1 from commission_accrual_job where status = 'pending'`);
        return { runA, pendingB: pendingB.length };
      },
    );
    expect(r).toEqual({ runA: [], pendingB: 1 });
    // The wrapper runs in its own transaction: nothing pending in the seed, so nothing to do.
    expect(await accrueCommissionTenant(A.id, { db: app.db })).toEqual({ handled: 0, accrued: 0, unassigned: 0 });
  });
});

// ===== #264: fixed amount on refunds and voids (migration 0064) =====================================

describe("commission reversal fix (#264, drizzle/0064_commission_reversal_fix.sql)", () => {
  type SeqLine = { kind: string; base_vnd: string; amount_vnd: string; fixed_vnd: string | null; fixed_rule_id: string | null };
  /** The enrolment's lines in request order (lines of one transaction share created_at). */
  const bySeq = (tx: Tx, enrolmentId: string) =>
    rows<SeqLine>(
      tx,
      sql`select l.kind, l.base_vnd, l.amount_vnd, l.fixed_vnd, l.fixed_rule_id
            from commission_line l join commission_accrual_job j on j.tenant_id = l.tenant_id and j.id = l.accrual_job_id
           where l.enrolment_id = ${enrolmentId} order by j.seq`,
    );
  const net = async (tx: Tx, enrolmentId: string) =>
    (
      await rows<{ base: string; amount: string; fixed: string }>(
        tx,
        sql`select sum(base_vnd) as base, sum(amount_vnd) as amount, coalesce(sum(fixed_vnd), 0) as fixed
              from commission_line where enrolment_id = ${enrolmentId}`,
      )
    )[0];
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
  const voidPayment = (tx: Tx, paymentId: string) => tx.execute(sql`select * from app_void_payment(${paymentId}::uuid, 'Nhập sai (mẫu)')`);
  const short = (l: SeqLine[]) => l.map((x) => [x.kind, x.base_vnd, x.amount_vnd, x.fixed_vnd]);

  // #264's example at branch 2 (5 % and a fixed 100 000 per new enrolment): A 10 000 000 earns
  // 600 000 (fixed 100 000), B 10 000 000 earns 500 000; refunds of 2 000 000 and 3 000 000, then A
  // is voided. The salesperson nets 250 000 (B's 500 000 less half of it refunded), fixed 0.
  const example = (accrueEachStep: boolean) =>
    inRollback(ctx("owner"), async (tx) => {
      const e = await newEnrolment(tx, B2, SALES);
      await price(tx, B2, e, 40_000_000);
      const step = async () => {
        if (!accrueEachStep) return;
        await as(tx, SYSTEM);
        await accrue(tx);
        await as(tx, ctx("owner"));
      };
      const [a] = await rows<{ payment_id: string }>(tx, record(e, 10_000_000, hoursAgo(4)));
      await step();
      await tx.execute(record(e, 10_000_000, hoursAgo(3)));
      await step();
      await refundNow(tx, e, 2_000_000);
      await step();
      await refundNow(tx, e, 3_000_000);
      await step();
      await voidPayment(tx, a.payment_id);
      await as(tx, SYSTEM);
      await accrue(tx);
      const l = await bySeq(tx, e);
      const [rule] = await rows<{ fixed_rule_id: string }>(
        tx,
        sql`select fixed_rule_id from commission_line where payment_id = ${a.payment_id} and kind = 'payment'`,
      );
      // Idempotent: a second run finds nothing to do and adds no line.
      const again = await accrue(tx);
      const after = await bySeq(tx, e);
      return { l, rule: rule.fixed_rule_id, net: await net(tx, e), again, after };
    });

  it("#264's example: refunds take their share of the fixed amount and the void reverses only the rest", async () => {
    const r = await example(false);
    expect(short(r.l)).toEqual([
      ["payment", "10000000", "600000", "100000"],
      ["payment", "10000000", "500000", null],
      ["refund", "-2000000", "-110000", "-10000"], // 2 000 000 of 20 000 000 paid
      ["refund", "-3000000", "-165000", "-15000"], // 3 000 000 of 18 000 000 paid
      ["payment_void", "-10000000", "-575000", "-75000"], // A's 500 000 percent part + the 75 000 fixed still held
    ]);
    expect(r.net).toEqual({ base: "5000000", amount: "250000", fixed: "0" });
    // Refund lines name the rule of the payment line whose fixed amount they take back.
    expect(r.l.filter((x) => x.fixed_vnd !== null).map((x) => x.fixed_rule_id)).toEqual([r.rule, r.rule, r.rule, r.rule]);
    expect(r.again).toEqual([]);
    expect(r.after).toEqual(r.l);
  });

  it("the result does not depend on when the job runs", async () => {
    const eachStep = await example(true);
    const once = await example(false);
    expect(short(eachStep.l)).toEqual(short(once.l));
    expect(eachStep.net).toEqual(once.net);
  });

  it("a void after a full refund reverses nothing again; the fixed amount is earned again only after the void", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      // Enrolment 1: A fully refunded, then voided, then C paid.
      const e1 = await newEnrolment(tx, B2, SALES);
      await price(tx, B2, e1, 40_000_000);
      const [a] = await rows<{ payment_id: string }>(tx, record(e1, 10_000_000, hoursAgo(4)));
      await refundNow(tx, e1, 10_000_000);
      await voidPayment(tx, a.payment_id);
      await tx.execute(record(e1, 5_000_000, hoursAgo(2)));
      // Enrolment 2: A fully refunded, not voided, then D paid: A's line still stands.
      const e2 = await newEnrolment(tx, B2, SALES);
      await price(tx, B2, e2, 40_000_000);
      await tx.execute(record(e2, 10_000_000, hoursAgo(4)));
      await refundNow(tx, e2, 10_000_000);
      await tx.execute(record(e2, 4_000_000, hoursAgo(2)));
      await as(tx, SYSTEM);
      await accrue(tx);
      return { l1: short(await bySeq(tx, e1)), net1: await net(tx, e1), l2: short(await bySeq(tx, e2)) };
    });
    expect(r.l1).toEqual([
      ["payment", "10000000", "600000", "100000"],
      ["refund", "-10000000", "-600000", "-100000"],
      ["payment_void", "0", "0", "0"], // nothing of A is still held (0055/0057 reversed the fixed 100 000 again)
      ["payment", "5000000", "350000", "100000"], // A is voided: C earns the fixed amount
    ]);
    expect(r.net1).toEqual({ base: "5000000", amount: "350000", fixed: "100000" });
    // A refund does not make the fixed amount earnable again (0055/0057: the fixed sum was 0, so D earned it).
    expect(r.l2).toEqual([
      ["payment", "10000000", "600000", "100000"],
      ["refund", "-10000000", "-600000", "-100000"],
      ["payment", "4000000", "200000", null],
    ]);
  });

  it("after a void, the next payment's fixed amount is the one later refunds take their share of", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const e = await newEnrolment(tx, B2, SALES);
      await price(tx, B2, e, 40_000_000);
      const [a] = await rows<{ payment_id: string }>(tx, record(e, 10_000_000, hoursAgo(5)));
      await refundNow(tx, e, 2_000_000);
      await voidPayment(tx, a.payment_id);
      const [c] = await rows<{ payment_id: string }>(tx, record(e, 10_000_000, hoursAgo(3)));
      await refundNow(tx, e, 4_000_000);
      await as(tx, SYSTEM);
      await accrue(tx);
      const [cRule] = await rows<{ fixed_rule_id: string }>(
        tx,
        sql`select fixed_rule_id from commission_line where payment_id = ${c.payment_id} and kind = 'payment'`,
      );
      const l = await bySeq(tx, e);
      return { l: short(l), lastRule: l[l.length - 1].fixed_rule_id, cRule: cRule.fixed_rule_id, net: await net(tx, e) };
    });
    expect(r.l).toEqual([
      ["payment", "10000000", "600000", "100000"],
      ["refund", "-2000000", "-120000", "-20000"], // 2 000 000 of 10 000 000
      ["payment_void", "-8000000", "-480000", "-80000"], // what is still held of A
      ["payment", "10000000", "600000", "100000"], // A is voided: C earns the fixed amount
      ["refund", "-5000000", "-300000", "-50000"], // 4 000 000 of 8 000 000 paid: half of C
    ]);
    expect(r.lastRule).toBe(r.cRule);
    expect(r.net).toEqual({ base: "5000000", amount: "300000", fixed: "50000" });
  });

  it("paid_before_vnd has a lower bound only; the unassigned-payments index exists", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const [chk] = await rows<{ def: string }>(
        tx,
        sql`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'commission_accrual_job_paid_before_check'`,
      );
      const [idx] = await rows<{ def: string }>(
        tx,
        sql`select indexdef as def from pg_indexes where indexname = 'commission_accrual_job_tenant_branch_unassigned_idx'`,
      );
      return { chk: chk.def, idx: idx.def };
    });
    expect(r.chk).toMatch(/paid_before_vnd >= 1/);
    expect(r.chk).not.toMatch(/999999999999/);
    expect(r.idx).toMatch(/\(tenant_id, branch_id, created_at\) WHERE \(outcome = 'no_salesperson'::text\)/);
  });
});

// ===== AC5: the leaderboard =======================================================================

describe("sales leaderboard (AC5, #164)", () => {
  const board = (tx: Tx, branches: string[] | null = null) =>
    rows<{ branch_id: string; sales_user_id: string; rank: number; revenue_vnd: string | null; is_me: boolean }>(
      tx,
      sql`select * from app_sales_leaderboard((now() at time zone 'Asia/Ho_Chi_Minh')::date, ${branches === null ? null : `{${branches.join(",")}}`}::uuid[])`,
    );

  it("sales get ranks of everyone at their branches without amounts; managers get revenue; HR and teachers are refused", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      // A second salesperson at branch 2 (the owner, credited by hand) with more revenue.
      const e = await newEnrolment(tx, B2, OWNER);
      await tx.execute(record(e, 9_000_000));
      await as(tx, SYSTEM);
      await accrue(tx);
      await as(tx, ctx("sales"));
      const salesBoard = await board(tx);
      const salesLines = await lines(tx, sql`true`);
      await as(tx, ctx("owner"));
      const ownerBoard = await board(tx, [B2]);
      await as(tx, ctx("branch_manager"));
      const bmBoard = await board(tx);
      return { salesBoard, salesLines, ownerBoard, bmBoard };
    });
    expect(r.salesBoard).toEqual([
      { branch_id: B2, sales_user_id: OWNER, rank: 1, revenue_vnd: null, is_me: false },
      { branch_id: B2, sales_user_id: SALES, rank: 2, revenue_vnd: null, is_me: true },
    ]);
    // AC6: the salesperson's own lines only, never the other salesperson's.
    expect(r.salesLines.map((l) => l.sales_user_id)).toEqual([SALES]);
    expect(r.ownerBoard.map((x) => [x.sales_user_id, x.rank, x.revenue_vnd])).toEqual([
      [OWNER, 1, "9000000"],
      [SALES, 2, String(PAY2.instalments.sort((a, b) => a.sequence - b.sequence)[0].amountVnd)],
    ]);
    expect(r.bmBoard.map((x) => [x.branch_id, x.sales_user_id, x.rank])).toEqual([[B1, SALES, 1]]);
    for (const role of ["hr", "teacher"] as const) {
      expect(await inRollback(ctx(role), (tx) => fails(tx, sql`select * from app_sales_leaderboard((now() at time zone 'Asia/Ho_Chi_Minh')::date, null)`)), role).toMatchObject({
        code: "42501",
        constraint: "sales_leaderboard_role",
      });
    }
    expect(await inRollback(SYSTEM, (tx) => fails(tx, sql`select * from app_sales_leaderboard((now() at time zone 'Asia/Ho_Chi_Minh')::date, null)`))).toMatchObject({ code: "42501" });
  });
});

// ===== AC6: sales see only their own commission ===================================================

describe("commission lines (AC6): sales own only, managers their branches, HR and teachers nothing", () => {
  it("per role, the seeded lines (both credited to the sales user, who works at branch 2 only)", async () => {
    for (const role of ALL_ROLES) {
      const r = await inRollback(ctx(role), (tx) => rows<{ branch_id: string }>(tx, sql`select branch_id from commission_line order by branch_id`));
      const expected = { owner: [B1, B2], branch_manager: [B1], accountant: [B1, B2], sales: [B2], hr: [], teacher: [] }[role];
      expect(r.map((x) => x.branch_id), role).toEqual(expected);
    }
    // Defaults row 34: an accountant assigned to branch 1 only sees branch 1's commission, and a
    // branch manager never sees the commission of a salesperson who works only at another branch.
    expect(await inRollback(ctx("accountant", [B1]), (tx) => rows(tx, sql`select branch_id from commission_line where branch_id = ${B2}`))).toEqual([]);
  });

  it("sales cannot read another salesperson's line at their own branch, nor the other branch's line of their own", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const e = await newEnrolment(tx, B2, OWNER);
      await tx.execute(record(e, 500_000));
      await as(tx, SYSTEM);
      await accrue(tx);
      await as(tx, ctx("sales"));
      return {
        others: await rows(tx, sql`select 1 from commission_line where sales_user_id <> ${SALES}`),
        b1: await rows(tx, sql`select 1 from commission_line where branch_id = ${B1}`),
        update: await rows(tx, sql`update commission_line set statement_id = null where sales_user_id = ${SALES} returning 1`),
      };
    });
    expect(r).toEqual({ others: [], b1: [], update: [] });
  });

  it("the accrual requests stay readable by the system actor and tuition roles, with their outcome", async () => {
    const r = await withSystemActor(A.id, (tx) => rows<{ outcome: string }>(tx, sql`select outcome from commission_accrual_job order by created_at`), app.db);
    expect(r.every((x) => x.outcome === "accrued")).toBe(true);
  });
});

// ===== Definers reading commission_line (architecture.md §5) =======================================

describe("definers that read commission tables", () => {
  it("are exactly the accrual job, the leaderboard, the owner alerts measures and the weekly summary", async () => {
    const r = await inRollback(ctx("owner"), (tx) =>
      rows<{ proname: string }>(
        tx,
        sql`select proname::text from pg_proc
             where pronamespace = 'public'::regnamespace and prosecdef
               and prosrc ~ '(commission_line|commission_rule|commission_statement|sales_target|app_commission_accrue_job)'
             order by 1`,
      ),
    );
    // 0155 (#161): app_owner_alert_measures (system actor only) sums credited sales and reads targets per branch.
    // 0183 (#162): app_owner_weekly_summary_measures (system actor only) counts draft statements waiting for approval.
    expect(r.map((x) => x.proname)).toEqual(["app_commission_accrue_pending", "app_owner_alert_measures", "app_owner_weekly_summary_measures", "app_sales_leaderboard"]);
  });
});

// ===== Rollback =====================================================================================

describe("rollback of 0055 (drizzle/down/0055_commission_referrals.sql)", () => {
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  const upSql = readFileSync(path.join(DIR, "0055_commission_referrals.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
  const downSql = readFileSync(path.join(DIR, "down", "0055_commission_referrals.sql"), "utf8");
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

  it("refuses while rows exist", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx.unsafe(downSql);
      return "ran";
    });
    expect((err as Error).message).toMatch(/remove them by hand before rolling back 0055/);
  });

  it("runs down and up again once the rows are gone", async () => {
    const out = await ownerRolledBack(async (tx) => {
      await tx.unsafe(ROLLBACK_0057); // 0057 builds on 0055: newest first, as `pnpm db:rollback` would
      for (const t of ["commission_line", "commission_statement", "commission_rule", "sales_target", "discount_request", "enrolment_gift", "voucher", "referral"]) {
        await tx.unsafe(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY; DELETE FROM ${t};`);
      }
      await tx.unsafe(downSql);
      const tables = async () =>
        (await tx<{ n: number }[]>`select count(*)::int as n from pg_class where relnamespace = 'public'::regnamespace
            and relname in ('referral', 'voucher', 'enrolment_gift', 'discount_request', 'sales_target', 'commission_rule',
                            'commission_statement', 'commission_line')`)[0].n;
      const [col] = await tx<{ n: number }[]>`select count(*)::int as n from information_schema.columns where table_name = 'commission_accrual_job' and column_name in ('outcome', 'seq')`;
      const [fns] = await tx<{ n: number }[]>`select count(*)::int as n from pg_proc where proname like any (array['app_%commission%', 'app_sales_%', 'app_can_set_sales_target', 'app_can_read_discount_request'])`;
      const down = { tables: await tables(), outcome: col.n, functions: fns.n };
      await tx.unsafe(upSql);
      return { down, up: await tables() };
    });
    if (out instanceof Error) throw out;
    expect(out).toEqual({ down: { tables: 0, outcome: 0, functions: 0 }, up: 8 });
  });
});

describe("rollback of 0064 (drizzle/down/0064_commission_reversal_fix.sql)", () => {
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  const src0057 = readFileSync(path.join(DIR, "0057_commission_rule_preview.sql"), "utf8");
  const job0057 = /CREATE OR REPLACE FUNCTION app_commission_accrue_job\(p_job_id uuid\) RETURNS text[\s\S]*?AS \$\$([\s\S]*?)\$\$;/.exec(src0057)![1];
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
      await tx<{ job_src: string; chk: string; idx: number }[]>`
        select (select prosrc from pg_proc where proname = 'app_commission_accrue_job') as job_src,
               (select pg_get_constraintdef(oid) from pg_constraint where conname = 'commission_accrual_job_paid_before_check') as chk,
               (select count(*)::int from pg_indexes where indexname = 'commission_accrual_job_tenant_branch_unassigned_idx') as idx`
    )[0];

  it("refuses while a refund request's paid_before_vnd is above 0055's bound", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx.unsafe(`ALTER TABLE refund NO FORCE ROW LEVEL SECURITY`); // the seed's refunds, read as the owner role
      const [refund] = await tx<{ id: string; branch_id: string }[]>`select id, branch_id from refund where tenant_id = ${A.id} limit 1`;
      await tx.unsafe(`ALTER TABLE commission_accrual_job NO FORCE ROW LEVEL SECURITY;
                       ALTER TABLE commission_accrual_job DISABLE TRIGGER commission_accrual_job_guard;`);
      await tx`insert into commission_accrual_job (tenant_id, branch_id, refund_id, event, paid_before_vnd)
               values (${A.id}, ${refund.branch_id}, ${refund.id}, 'refund_recorded', 1000000000000)`;
      await tx.unsafe(ROLLBACK_0064); // newest first: 0077, 0075, 0073, 0072, 0070, 0068, 0067, then 0064
      return "ran";
    });
    expect((err as Error).message).toMatch(/resolve by hand before rolling back 0064/);
  });

  it("restores 0057's accrual job verbatim, the old check and no index; the up file restores them", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      await tx.unsafe(ROLLBACK_0064); // newest first: 0077, 0075, 0073, 0072, 0070, 0068, 0067, then 0064
      const down = await state(tx);
      await tx.unsafe(REAPPLY_0064); // 0064, 0067, 0068, 0070, 0072, 0073, 0075, then 0077
      return { before, down, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.down.job_src).toBe(job0057);
    expect(out.before.job_src).not.toBe(job0057);
    expect(out.down.chk).toMatch(/999999999999/);
    expect(out.down.idx).toBe(0);
    expect(out.before.idx).toBe(1);
    expect(out.up).toEqual(out.before);
  });
});
