// Promotion setup (issue #110, drizzle/0079_promotions.sql on top of 0051's promotion tables;
// defaults rows 33, 36, 56, 126): the derived state (app_promotion_state), what may be applied
// today (app_promotions_applicable), the amount-within-list-price check (#110 AC2,
// promotion_amount_within_fees), the promotion.* audit actions (owner-only family) and the
// rollback of 0079. Attacked as the APP role (iem_app) against the seed
// (scripts/db/seed-data.mts): tenant A, the branch manager works at branch 1, sales at branch 2,
// accountant, HR and teacher at both; an active amount promotion (200 000 đ, all courses, both
// branches) and a branch-1 percent draft for the first course. Every case rolls back, except the
// commit case, whose commit is refused (nothing stays).
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext } from "@/db/context";
import { PROMOTION_STATES, type StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { writeAudit } from "@/lib/audit";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";
import { CLEAR_0079, DOWN_0079, REAPPLY_0079, ROLLBACK_0079 } from "./rollback-0079";
import { DOWN_0082 } from "./rollback-0082";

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
const ACTIVE = g.promotions.find((p) => p.status === "active")!;
const DRAFT = g.promotions.find((p) => p.status === "draft")!;
const course0 = A.records.courses[0]; // offered at both branches
const OVER_FEE = { code: "23514", constraint: "promotion_amount_over_fee" };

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
async function inRollback<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>, db?: Db): Promise<T> {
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
async function rows<T = Record<string, unknown>>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
type PgFailure = { code?: string; constraint?: string; message: string; detail?: string };
/** Runs `q` inside a savepoint (so the transaction goes on) and returns the Postgres error. */
async function fails(tx: Tx, q: ReturnType<typeof sql>): Promise<PgFailure> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
  } catch (e) {
    const err = e as { message: string; code?: string; constraint_name?: string; detail?: string; cause?: { message: string; code?: string; constraint_name?: string; detail?: string } };
    const c = err.cause ?? err;
    return { code: c.code, constraint: c.constraint_name, message: c.message, detail: c.detail };
  }
  throw new Error("expected the statement to fail");
}
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
/** The deferred fee check, now (as a service would after its last row). */
const CHECK_NOW = sql`set constraints promotion_amount_within_fees immediate`;
/** Runs the pending deferred checks in a savepoint; returns the failure or null. */
async function checkNow(tx: Tx): Promise<PgFailure | null> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(CHECK_NOW);
      await sp.execute(sql`set constraints promotion_amount_within_fees deferred`);
    });
    return null;
  } catch (e) {
    const err = e as { message: string; code?: string; constraint_name?: string; detail?: string; cause?: { message: string; code?: string; constraint_name?: string; detail?: string } };
    const c = err.cause ?? err;
    return { code: c.code, constraint: c.constraint_name, message: c.message, detail: c.detail };
  }
}

type Promo = {
  status?: string;
  type?: "amount" | "percent";
  value?: number;
  allCourses?: boolean;
  from?: string;
  to?: string | null;
  limit?: number | null;
  courses?: string[];
  branches?: string[];
  name?: string;
};
/** Inserts a promotion with its branches and courses in the caller's context; returns its id. */
async function promo(tx: Tx, p: Promo = {}): Promise<string> {
  const type = p.type ?? "amount";
  const [row] = await rows<{ id: string }>(
    tx,
    sql`insert into promotion (tenant_id, name, discount_type, percent_bp, amount_vnd, all_courses, valid_from, valid_to, usage_limit, status)
        values (${A.id}, ${p.name ?? "Ưu đãi thử (Mẫu)"}, ${type}, ${type === "percent" ? (p.value ?? 1000) : null},
                ${type === "amount" ? (p.value ?? 100_000) : null}, ${p.allCourses ?? false}, ${p.from ?? "2026-01-01"},
                ${p.to ?? null}, ${p.limit ?? null}, ${p.status ?? "active"})
        returning id`,
  );
  for (const b of p.branches ?? [B1, B2]) {
    await tx.execute(sql`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${A.id}, ${row.id}, ${b})`);
  }
  for (const c of p.courses ?? []) {
    await tx.execute(sql`insert into promotion_course (tenant_id, promotion_id, course_id) values (${A.id}, ${row.id}, ${c})`);
  }
  return row.id;
}
/** As the owner: a course offered at these branches with this fee at each (none when null). */
async function courseAt(tx: Tx, branchIds: string[], fee: number | null, status = "active"): Promise<string> {
  const [c] = await rows<{ id: string }>(
    tx,
    sql`insert into course (tenant_id, name, billing_unit, session_count, session_minutes, status)
        values (${A.id}, ${`Khoá thử ${fee ?? "chưa có học phí"} (Mẫu)`}, 'sessions', 24, 90, ${status}) returning id`,
  );
  for (const b of branchIds) {
    await tx.execute(sql`insert into course_branch (tenant_id, course_id, branch_id) values (${A.id}, ${c.id}, ${b})`);
    if (fee !== null) {
      await tx.execute(sql`insert into course_fee (tenant_id, course_id, branch_id, fee_vnd, updated_by)
                           values (${A.id}, ${c.id}, ${b}, ${fee}, ${user("owner")})`);
    }
  }
  return c.id;
}
const applicable = async (tx: Tx, branchId: string, courseId: string | null = null) =>
  (
    await rows<{ promotion_id: string }>(
      tx,
      sql`select promotion_id from app_promotions_applicable(${branchId}::uuid, ${courseId}::uuid)`,
    )
  ).map((r) => r.promotion_id);
const today = async (tx: Tx) => (await rows<{ d: string }>(tx, sql`select app_tenant_today()::text as d`))[0].d;
const addDays = (d: string, n: number) => {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};

// ===== State ==========================================================================================

describe("app_promotion_state (#110 AC3, AC5)", () => {
  it("derives draft / scheduled / active / expired / used_up / withdrawn; its values are PROMOTION_STATES", async () => {
    const out = await inRollback(ctx("owner"), (tx) =>
      rows<{ label: string; state: string | null }>(
        tx,
        sql`select label, app_promotion_state(s, f::date, t::date, l, u, d::date) as state
              from (values ('draft', 'draft', '2026-01-01', null, null, 0, '2026-06-01'),
                           ('draft in its dates', 'draft', '2026-01-01', '2026-12-31', null, 0, '2026-06-01'),
                           ('withdrawn', 'withdrawn', '2026-01-01', null, null, 0, '2026-06-01'),
                           ('scheduled', 'active', '2026-07-01', null, null, 0, '2026-06-30'),
                           ('first day', 'active', '2026-07-01', '2026-07-31', null, 0, '2026-07-01'),
                           ('last day', 'active', '2026-07-01', '2026-07-31', 5, 4, '2026-07-31'),
                           ('expired', 'active', '2026-07-01', '2026-07-31', null, 0, '2026-08-01'),
                           ('used up', 'active', '2026-07-01', null, 5, 5, '2026-07-02'),
                           ('expired and used up', 'active', '2026-07-01', '2026-07-31', 5, 5, '2026-08-01'),
                           ('no day', 'active', '2026-07-01', null, null, 0, null))
                   as v(label, s, f, t, l, u, d)`,
      ),
    );
    expect(Object.fromEntries(out.map((r) => [r.label, r.state]))).toEqual({
      draft: "draft",
      "draft in its dates": "draft",
      withdrawn: "withdrawn",
      scheduled: "scheduled",
      "first day": "active",
      "last day": "active",
      expired: "expired",
      "used up": "used_up",
      "expired and used up": "expired",
      "no day": null,
    });
    const src = await inRollback(ctx("owner"), (tx) =>
      rows<{ src: string }>(tx, sql`select prosrc as src from pg_proc where proname = 'app_promotion_state'`),
    );
    const values = [...src[0].src.matchAll(/THEN '([a-z_]+)'|ELSE '([a-z_]+)'/g)].map((m) => m[1] ?? m[2]);
    expect(new Set(values)).toEqual(new Set(PROMOTION_STATES));
  });

  it("app_tenant_today is the center's calendar day (Asia/Ho_Chi_Minh), NULL without a tenant", async () => {
    const out = await inRollback(ctx("owner"), async (tx) => ({
      today: await today(tx),
      zone: (await rows<{ d: string }>(tx, sql`select (now() at time zone 'Asia/Ho_Chi_Minh')::date::text as d`))[0].d,
    }));
    expect(out.today).toBe(out.zone);
    const none = await owner.db.transaction(async (tx) => (await rows<{ d: string | null }>(tx, sql`select app_tenant_today() as d`))[0].d);
    expect(none).toBeNull();
  });
});

// ===== What may be applied today ======================================================================

describe("app_promotions_applicable (#110 AC3, AC6; for #111)", () => {
  it("per role: owner, branch manager, accountant and sales of the branch see the active one; never a draft; HR and teachers nothing", async () => {
    const seen: Record<string, { b1: string[]; b2: string[] }> = {};
    for (const role of ALL_ROLES) {
      seen[role] = await inRollback(ctx(role, role === "sales" ? [B1, B2] : undefined), async (tx) => ({
        b1: await applicable(tx, B1, course0.id),
        b2: await applicable(tx, B2, course0.id),
      }));
    }
    expect(seen).toEqual({
      owner: { b1: [ACTIVE.id], b2: [ACTIVE.id] },
      branch_manager: { b1: [ACTIVE.id], b2: [] }, // branch 2 is not theirs
      accountant: { b1: [ACTIVE.id], b2: [ACTIVE.id] },
      sales: { b1: [ACTIVE.id], b2: [ACTIVE.id] },
      hr: { b1: [], b2: [] },
      teacher: { b1: [], b2: [] },
    });
  });

  it("system, anonymous and the other center's branch get nothing", async () => {
    expect(await inRollback(SYSTEM, (tx) => applicable(tx, B1))).toEqual([]);
    expect(await inRollback(anonymousContext(A.id), (tx) => applicable(tx, B1))).toEqual([]);
    const otherBranch = B.branches[0].id;
    expect(await inRollback(ctx("owner"), (tx) => applicable(tx, otherBranch))).toEqual([]);
  });

  it("drops scheduled, expired, used-up, withdrawn and draft promotions without anyone acting; keeps the last day", async () => {
    // As the owner role (bound by the tenant policy, not by the app's TO iem_app write policies),
    // because the usage counter has no app grant: it is set directly here.
    const got = await inRollback(
      ctx("owner"),
      async (tx) => {
        const d = await today(tx);
        const ids = {
          lastDay: await promo(tx, { allCourses: true, from: addDays(d, -10), to: d }),
          expired: await promo(tx, { allCourses: true, from: addDays(d, -10), to: addDays(d, -1) }),
          scheduled: await promo(tx, { allCourses: true, from: addDays(d, 1) }),
          withdrawn: await promo(tx, { allCourses: true, status: "withdrawn" }),
          draft: await promo(tx, { allCourses: true, status: "draft" }),
          usedUp: await promo(tx, { allCourses: true, limit: 2 }),
          oneLeft: await promo(tx, { allCourses: true, limit: 2 }),
        };
        await tx.execute(sql`update promotion set times_used = 2 where id = ${ids.usedUp}`);
        await tx.execute(sql`update promotion set times_used = 1 where id = ${ids.oneLeft}`);
        const list = await applicable(tx, B1, course0.id);
        const states = await rows<{ id: string; state: string }>(
          tx,
          sql`select id, app_promotion_state(status, valid_from, valid_to, usage_limit, times_used, app_tenant_today()) as state
                from promotion where id in ${sql.raw(`(${Object.values(ids).map((x) => `'${x}'`).join(", ")})`)}`,
        );
        return { ids, list, states: Object.fromEntries(states.map((s) => [s.id, s.state])) };
      },
      owner.db,
    );
    expect([...got.list].sort()).toEqual([ACTIVE.id, got.ids.lastDay, got.ids.oneLeft].sort());
    expect(got.states).toEqual({
      [got.ids.lastDay]: "active",
      [got.ids.expired]: "expired",
      [got.ids.scheduled]: "scheduled",
      [got.ids.withdrawn]: "withdrawn",
      [got.ids.draft]: "draft",
      [got.ids.usedUp]: "used_up",
      [got.ids.oneLeft]: "active",
    });
  });

  it("course scope: chosen courses only; 'all courses' includes a course added later (defaults row 126); branch rows decide the branch", async () => {
    const out = await inRollback(ctx("owner"), async (tx) => {
      const other = A.records.courses[1].id; // branch 1 only
      const chosen = await promo(tx, { courses: [course0.id], branches: [B1] });
      const all = await promo(tx, { allCourses: true, branches: [B1, B2] });
      const later = await courseAt(tx, [B1], 5_000_000);
      return {
        chosen,
        all,
        course0: await applicable(tx, B1, course0.id),
        other: await applicable(tx, B1, other),
        later: await applicable(tx, B1, later),
        anyCourse: await applicable(tx, B1),
        b2: await applicable(tx, B2, course0.id),
      };
    }, owner.db);
    expect(out.course0).toEqual(expect.arrayContaining([out.chosen, out.all, ACTIVE.id]));
    expect(out.other).toEqual(expect.arrayContaining([out.all, ACTIVE.id]));
    expect(out.other).not.toContain(out.chosen);
    expect(out.later).toEqual(expect.arrayContaining([out.all, ACTIVE.id]));
    expect(out.later).not.toContain(out.chosen);
    expect(out.anyCourse).toEqual(expect.arrayContaining([out.chosen, out.all, ACTIVE.id]));
    expect(out.b2).not.toContain(out.chosen);
  });

  it("sales: an active promotion today yes; the same one scheduled, or a draft at their branch, no", async () => {
    const out = await inRollback(ctx("owner"), async (tx) => {
      const d = await today(tx);
      const now = await promo(tx, { allCourses: true, branches: [B2] });
      const later = await promo(tx, { allCourses: true, branches: [B2], from: addDays(d, 3) });
      const draft = await promo(tx, { allCourses: true, branches: [B2], status: "draft" });
      await as(tx, ctx("sales"));
      return {
        now,
        later,
        draft,
        list: await applicable(tx, B2),
        branch1: await applicable(tx, B1),
      };
    });
    expect(out.list).toContain(out.now);
    expect(out.list).not.toContain(out.later);
    expect(out.list).not.toContain(out.draft);
    expect(out.branch1).toEqual([]); // not their branch
  });
});

// ===== Amount within the list price ==================================================================

describe("promotion_amount_within_fees (#110 AC2)", () => {
  it("refuses an amount above a chosen course's fee at a chosen branch; equal passes; percent above 100 is 0051's CHECK", async () => {
    const out = await inRollback(ctx("owner"), async (tx) => {
      const cheap = await courseAt(tx, [B1], 1_000_000);
      const ok = await promo(tx, { value: 1_000_000, courses: [cheap], branches: [B1] });
      const okCheck = await checkNow(tx);
      const over = await promo(tx, { value: 1_000_001, courses: [cheap], branches: [B1] });
      const overCheck = await checkNow(tx);
      return {
        ok,
        okCheck,
        over,
        overCheck,
        cheap,
        percent: await fails(
          tx,
          sql`insert into promotion (tenant_id, name, discount_type, percent_bp, valid_from, status)
              values (${A.id}, 'Ưu đãi thử (Mẫu)', 'percent', 10001, '2026-01-01', 'active')`,
        ),
      };
    });
    expect(out.okCheck).toBeNull();
    expect(out.overCheck).toMatchObject(OVER_FEE);
    expect(out.overCheck!.detail).toBe(`course_id=${out.cheap} branch_id=${B1}`); // never the fee
    expect(out.percent).toMatchObject({ code: "23514", constraint: "promotion_value_check" });
  });

  it("checks every chosen branch, 'all courses' (active ones), later branch and course rows and value changes; percent and fee-less courses are not checked", async () => {
    const out = await inRollback(ctx("owner"), async (tx) => {
      const r: Record<string, PgFailure | null> = {};
      const cheapAt2 = await courseAt(tx, [B2], 300_000);
      // Only at branch 1: the course has no fee there, so it passes; adding branch 2 then fails.
      const p = await promo(tx, { value: 500_000, courses: [cheapAt2], branches: [B1] });
      r.noFeeAtBranch = await checkNow(tx);
      await tx.execute(sql`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${A.id}, ${p}, ${B2})`);
      r.branchAdded = await checkNow(tx);
      await tx.execute(sql`delete from promotion where id = ${p}`);
      // A course added later to the promotion.
      const q = await promo(tx, { value: 500_000, courses: [course0.id], branches: [B2] });
      r.course0 = await checkNow(tx);
      await tx.execute(sql`insert into promotion_course (tenant_id, promotion_id, course_id) values (${A.id}, ${q}, ${cheapAt2})`);
      r.courseAdded = await checkNow(tx);
      await tx.execute(sql`delete from promotion where id = ${q}`);
      // "All courses" at branch 2 includes the cheap active course; a retired cheap course is ignored.
      await promo(tx, { value: 500_000, allCourses: true, branches: [B1] });
      const retired = await courseAt(tx, [B1], 100_000, "retired");
      r.allCoursesRetiredOnly = await checkNow(tx);
      const all2 = await promo(tx, { value: 500_000, allCourses: true, branches: [B2] });
      r.allCourses = await checkNow(tx);
      await tx.execute(sql`delete from promotion where id = ${all2}`); // a refused row stays pending until removed
      // Raising the value later; switching percent -> amount.
      const s = await promo(tx, { value: 100_000, courses: [cheapAt2], branches: [B2] });
      r.small = await checkNow(tx);
      await tx.execute(sql`update promotion set amount_vnd = 400000 where id = ${s}`);
      r.raised = await checkNow(tx);
      await tx.execute(sql`delete from promotion where id = ${s}`);
      const pc = await promo(tx, { type: "percent", value: 10_000, courses: [cheapAt2], branches: [B2] });
      r.percent = await checkNow(tx);
      await tx.execute(sql`update promotion set discount_type = 'amount', percent_bp = null, amount_vnd = 300001 where id = ${pc}`);
      r.toAmount = await checkNow(tx);
      await tx.execute(sql`delete from promotion where id = ${pc}`);
      // A course without any fee.
      const nofee = await courseAt(tx, [B1, B2], null);
      await promo(tx, { value: 999_999_999, courses: [nofee] });
      r.noFee = await checkNow(tx);
      return { r, retired };
    });
    expect(out.r.noFeeAtBranch).toBeNull();
    expect(out.r.branchAdded).toMatchObject(OVER_FEE);
    expect(out.r.course0).toBeNull();
    expect(out.r.courseAdded).toMatchObject(OVER_FEE);
    expect(out.r.allCoursesRetiredOnly).toBeNull();
    expect(out.r.allCourses).toMatchObject(OVER_FEE);
    expect(out.r.small).toBeNull();
    expect(out.r.raised).toMatchObject(OVER_FEE);
    expect(out.r.percent).toBeNull();
    expect(out.r.toAmount).toMatchObject(OVER_FEE);
    expect(out.r.noFee).toBeNull();
  });

  it("a branch manager's draft is checked against their branch's fees; activation re-checks today's fees", async () => {
    const out = await inRollback(ctx("owner"), async (tx) => {
      const c = await courseAt(tx, [B1], 800_000);
      await as(tx, ctx("branch_manager"));
      const over = await promo(tx, { status: "draft", value: 900_000, courses: [c], branches: [B1] });
      const overCheck = await checkNow(tx);
      await tx.execute(sql`delete from promotion where id = ${over}`);
      const draft = await promo(tx, { status: "draft", value: 700_000, courses: [c], branches: [B1] });
      const draftCheck = await checkNow(tx);
      // The owner lowers the fee, then activates the draft: refused.
      await as(tx, ctx("owner"));
      await tx.execute(sql`update course_fee set fee_vnd = 600000, version = version + 1 where course_id = ${c}`);
      const feeLowered = await checkNow(tx); // a fee change alone re-checks nothing
      await tx.execute(sql`update promotion set status = 'active', version = version + 1 where id = ${draft}`);
      const activated = await checkNow(tx);
      return { overCheck, draftCheck, feeLowered, activated };
    });
    expect(out.overCheck).toMatchObject(OVER_FEE);
    expect(out.draftCheck).toBeNull();
    expect(out.feeLowered).toBeNull();
    expect(out.activated).toMatchObject(OVER_FEE);
  });

  it("after a fee cut: withdrawal and edits of other fields pass; a new amount, type or 'all courses' and activation are refused", async () => {
    const out = await inRollback(ctx("owner"), async (tx) => {
      const r: Record<string, PgFailure | null> = {};
      const c = await courseAt(tx, [B1], 800_000);
      const active = await promo(tx, { value: 800_000, courses: [c], branches: [B1] });
      const draft = await promo(tx, { status: "draft", value: 800_000, courses: [c], branches: [B1] });
      r.saved = await checkNow(tx);
      await tx.execute(sql`update course_fee set fee_vnd = 500000, version = version + 1 where course_id = ${c}`);
      r.feeCut = await checkNow(tx);
      // Every column SET to its own value (as the services do), with a new name and dates.
      await tx.execute(sql`update promotion set name = 'Đổi tên (Mẫu)', discount_type = discount_type, amount_vnd = amount_vnd,
                             all_courses = all_courses, status = status, valid_to = '2027-12-31', usage_limit = 9,
                             version = version + 1 where id = ${active}`);
      r.renamed = await checkNow(tx);
      await tx.execute(sql`update promotion set status = 'withdrawn', version = version + 1 where id = ${active}`);
      r.withdrawn = await checkNow(tx);
      // Re-activating the withdrawn promotion is an activation: re-checked.
      await tx.execute(sql`update promotion set status = 'active', version = version + 1 where id = ${active}`);
      r.reactivated = await checkNow(tx);
      await tx.execute(sql`delete from promotion where id = ${active}`); // a refused row stays pending until removed
      // A draft: activation refused; a renamed draft passes; a new amount (even lower but still over) is refused.
      await tx.execute(sql`update promotion set status = 'active', version = version + 1 where id = ${draft}`);
      r.activated = await checkNow(tx);
      await tx.execute(sql`delete from promotion where id = ${draft}`);
      const d2 = await promo(tx, { status: "draft", value: 500_000, courses: [c], branches: [B1] });
      await tx.execute(sql`update promotion set name = 'Bản nháp (Mẫu)' where id = ${d2}`);
      r.draftRenamed = await checkNow(tx);
      await tx.execute(sql`update promotion set amount_vnd = 600000 where id = ${d2}`);
      r.draftRaised = await checkNow(tx);
      await tx.execute(sql`delete from promotion where id = ${d2}`);
      // Switching to "all courses" is a real change: re-checked (a cheaper active course joins).
      const cheap = await courseAt(tx, [B1], 400_000);
      const d3 = await promo(tx, { status: "draft", value: 500_000, courses: [c], branches: [B1] });
      r.beforeAll = await checkNow(tx);
      await tx.execute(sql`update promotion set all_courses = true where id = ${d3}`);
      r.allCourses = await checkNow(tx);
      await tx.execute(sql`delete from promotion where id = ${d3}`);
      return { r, cheap };
    });
    expect(out.r.saved).toBeNull();
    expect(out.r.feeCut).toBeNull();
    expect(out.r.renamed).toBeNull();
    expect(out.r.withdrawn).toBeNull();
    expect(out.r.reactivated).toMatchObject(OVER_FEE);
    expect(out.r.activated).toMatchObject(OVER_FEE);
    expect(out.r.draftRenamed).toBeNull();
    expect(out.r.draftRaised).toMatchObject(OVER_FEE);
    expect(out.r.beforeAll).toBeNull();
    expect(out.r.allCourses).toMatchObject(OVER_FEE);
  });

  it("is deferred: refused at commit when nothing asked for it earlier (nothing is saved)", async () => {
    let id: string | null = null;
    const err = await withTenant(
      ctx("owner"),
      async (tx) => {
        const c = await courseAt(tx, [B1], 200_000);
        id = await promo(tx, { value: 250_000, courses: [c], branches: [B1] });
      },
      app.db,
    ).then(
      () => null,
      (e: { cause?: { code?: string; constraint_name?: string }; code?: string; constraint_name?: string }) => e.cause ?? e,
    );
    expect(err).toMatchObject({ code: "23514", constraint_name: "promotion_amount_over_fee" });
    const left = await inRollback(ctx("owner"), (tx) => rows(tx, sql`select 1 from promotion where id = ${id}`));
    expect(left).toEqual([]);
  });
});

// ===== Writes (0051's policies, re-attacked for #110 AC4, AC6) ==========================================

describe("who writes (#110 AC4, AC6; 0051's policies)", () => {
  it("only the owner activates or withdraws; a branch manager's draft stays a draft; others write nothing", async () => {
    const out = await inRollback(ctx("branch_manager"), async (tx) => {
      const r: Record<string, unknown> = {};
      const draft = await promo(tx, { status: "draft", type: "percent", value: 1500, courses: [course0.id], branches: [B1] });
      r.activate = (await fails(tx, sql`update promotion set status = 'active' where id = ${draft}`)).code;
      r.withdraw = (await fails(tx, sql`update promotion set status = 'withdrawn' where id = ${draft}`)).code;
      r.insertActive = (await fails(tx, sql`insert into promotion (tenant_id, name, discount_type, percent_bp, valid_from, status)
                                              values (${A.id}, 'x', 'percent', 100, '2026-01-01', 'active')`)).code;
      r.otherBranch = (await fails(tx, sql`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${A.id}, ${draft}, ${B2})`)).code;
      r.activeTouched = await rows(tx, sql`update promotion set name = 'x' where id = ${ACTIVE.id} returning 1`);
      for (const role of ["accountant", "sales", "hr", "teacher"] as const) {
        await as(tx, ctx(role, [B1, B2]));
        r[`${role}Update`] = await rows(tx, sql`update promotion set status = 'active' where id = ${draft} returning 1`);
        r[`${role}Delete`] = await rows(tx, sql`delete from promotion where id = ${DRAFT.id} returning 1`);
      }
      await as(tx, ctx("owner"));
      r.ownerActivates = await rows(tx, sql`update promotion set status = 'active', version = version + 1 where id = ${draft} returning 1`);
      r.ownerWithdraws = await rows(tx, sql`update promotion set status = 'withdrawn', version = version + 1 where id = ${draft} returning 1`);
      return r;
    });
    expect(out).toMatchObject({
      activate: "42501",
      withdraw: "42501",
      insertActive: "42501",
      otherBranch: "42501",
      activeTouched: [],
      accountantUpdate: [],
      accountantDelete: [],
      salesUpdate: [],
      salesDelete: [],
      hrUpdate: [],
      hrDelete: [],
      teacherUpdate: [],
      teacherDelete: [],
      ownerActivates: [{ "?column?": 1 }],
      ownerWithdraws: [{ "?column?": 1 }],
    });
  });

  it("a usage limit below the uses so far is refused; a used promotion cannot be deleted", async () => {
    const out = await inRollback(ctx("owner"), async (tx) => ({
      used: ACTIVE.id,
      limit: await fails(tx, sql`update promotion set usage_limit = 1 where id = ${ACTIVE.id}`),
      del: await fails(tx, sql`delete from promotion where id = ${ACTIVE.id}`),
    }));
    expect(out.limit).toMatchObject({ code: "23514", constraint: "promotion_usage_check" });
    expect(out.del).toMatchObject({ code: "23503" });
  });
});

// ===== Audit ==========================================================================================

describe("promotion.* audit actions (0079)", () => {
  it("are `promotion` entries: the owner reads them; branch managers, accountants, sales, HR, teachers and jobs do not", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const terms = {
        status: "active",
        kind: "standard",
        discountType: "amount",
        percentBp: null,
        amountVnd: 200000,
        allCourses: true,
        courseCount: 0,
        branchIds: [B1, B2],
        validFrom: "2026-01-01",
        validTo: null,
        combinable: false,
        usageLimit: null,
      } as const;
      await writeAudit(tx, { action: "promotion.created", entityType: "promotion", entityId: ACTIVE.id, metadata: terms });
      await writeAudit(tx, {
        action: "promotion.updated",
        entityType: "promotion",
        entityId: ACTIVE.id,
        metadata: { ...terms, fields: ["value"], version: 2 },
      });
      await writeAudit(tx, { action: "promotion.activated", entityType: "promotion", entityId: ACTIVE.id, metadata: { previousStatus: "draft", timesUsed: 0, version: 3 } });
      await writeAudit(tx, { action: "promotion.withdrawn", entityType: "promotion", entityId: ACTIVE.id, metadata: { timesUsed: 4, version: 4 } });
      await writeAudit(tx, {
        action: "promotion.deleted",
        entityType: "promotion",
        entityId: DRAFT.id,
        metadata: { status: "draft", discountType: "percent", percentBp: 1000, amountVnd: null, timesUsed: 0 },
      });
      const seen: Record<string, number> = {};
      const q = sql`select count(*)::int as n from audit_log where action like 'promotion.%' and entity_id in (${ACTIVE.id}, ${DRAFT.id})`;
      for (const role of ALL_ROLES) {
        await as(tx, ctx(role, role === "sales" ? [B1, B2] : undefined));
        seen[role] = (await rows<{ n: number }>(tx, q))[0].n;
      }
      await as(tx, SYSTEM);
      seen.system = (await rows<{ n: number }>(tx, q))[0].n;
      await as(tx, ctx("owner"));
      const stored = await rows<{ action: string; branch_id: string | null; data: Record<string, unknown> }>(
        tx,
        sql`select action, branch_id, data from audit_log where action = 'promotion.updated' and entity_id = ${ACTIVE.id}`,
      );
      const [cat] = await rows<{ c: string[] }>(
        tx,
        sql`select array_agg(distinct app_audit_action_category(a)) as c
              from unnest(array['promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted']) a`,
      );
      return { seen, stored, cat: cat.c };
    });
    expect(r.seen).toEqual({ owner: 5, branch_manager: 0, accountant: 0, hr: 0, sales: 0, teacher: 0, system: 0 });
    expect(r.cat).toEqual(["promotion"]);
    expect(r.stored).toHaveLength(1);
    expect(r.stored[0].branch_id).toBeNull();
    expect(r.stored[0].data).toMatchObject({ fields: ["value"], amountVnd: 200000, version: 2 });
  });

  it("the read rule of the other families is unchanged (0034's)", async () => {
    const out = await inRollback(ctx("sales", [B1, B2]), async (tx) => ({
      tuition: (await rows<{ ok: boolean }>(tx, sql`select app_can_read_audit_category('tuition', ${B2}::uuid) as ok`))[0].ok,
      commission: (await rows<{ ok: boolean }>(tx, sql`select app_can_read_audit_category('commission', ${B2}::uuid) as ok`))[0].ok,
      unknown: (await rows<{ ok: boolean }>(tx, sql`select app_can_read_audit_category('nope', null) as ok`))[0].ok,
    }));
    expect(out).toEqual({ tuition: true, commission: false, unknown: false });
  });
});

// ===== Rollback =========================================================================================

describe("rollback of 0079 (drizzle/down/0079_promotions.sql)", () => {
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
      await tx<{ cat: string | null; read: string; actions: string; fns: number; trg: number; student: string | null }[]>`
        select app_audit_action_category('promotion.created') as cat,
               app_audit_action_category('student_report.exported') as student,
               (select prosrc from pg_proc where proname = 'app_can_read_audit_category') as read,
               (select pg_get_constraintdef(oid) from pg_constraint where conname = 'audit_log_action_check') as actions,
               (select count(*)::int from pg_proc where proname in ('app_tenant_today', 'app_promotion_state',
                  'app_promotions_applicable', 'app_promotion_check_fees')) as fns,
               (select count(*)::int from pg_trigger where tgname = 'promotion_amount_within_fees') as trg`
    )[0];

  it("refuses while a promotion audit entry exists", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`);
      await tx`insert into audit_log (tenant_id, actor_type, action, entity_type, entity_id)
               values (${A.id}, 'system', 'promotion.created', 'promotion', ${ACTIVE.id})`;
      await tx.unsafe(`ALTER TABLE audit_log FORCE ROW LEVEL SECURITY`);
      await tx.unsafe(DOWN_0079);
      return "ran";
    });
    expect((err as Error).message).toMatch(/audit_log has promotion entries; remove them by hand before rolling back 0079/);
  });

  it("drops the helpers and triggers, restores 0077's lists and 0034's read rule; promotions stay; REAPPLY_0079 restores 0079 and 0082", async () => {
    const out = await ownerRolledBack(async (tx) => {
      await dropAuditRowsOutside(tx, [DOWN_0082, DOWN_0079]);
      const before = await state(tx);
      const [{ n: promos }] = await tx<{ n: number }[]>`select count(*)::int as n from promotion`;
      await tx.unsafe(ROLLBACK_0079);
      const down = await state(tx);
      const [{ n: promosAfter }] = await tx<{ n: number }[]>`select count(*)::int as n from promotion`;
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`);
      const refused = await tx
        .savepoint((sp) => sp`insert into audit_log (tenant_id, actor_type, action, entity_type, entity_id)
                              values (${A.id}, 'system', 'promotion.created', 'promotion', 'x')`)
        .then(() => "inserted")
        .catch((e: { constraint_name?: string }) => e.constraint_name);
      await tx.unsafe(`ALTER TABLE audit_log FORCE ROW LEVEL SECURITY`);
      await tx.unsafe(REAPPLY_0079); // 0079, then 0082 (make-up credits, #125), 0083 (#290) and 0084 (#111)
      return { before, down, refused, promos, promosAfter, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.before).toMatchObject({ cat: "promotion", student: "tuition", fns: 4, trg: 3 });
    expect(out.before.read).toMatch(/WHEN 'promotion' THEN ARRAY\['owner'\]/);
    expect(out.before.actions).toContain("'promotion.deleted'");
    expect(out.down).toMatchObject({ cat: null, student: "tuition", fns: 0, trg: 0 });
    expect(out.down.read).not.toMatch(/promotion/);
    expect(out.down.actions).not.toContain("promotion.");
    expect(out.down.actions).toContain("'student_report.exported'");
    expect(out.refused).toBe("audit_log_action_check");
    expect(out.promosAfter).toBe(out.promos);
    expect(out.up).toEqual(out.before);
    expect(CLEAR_0079).toMatch(/promotion\.%/);
  });
});
