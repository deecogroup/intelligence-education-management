// Teacher pay rates (issue #141, drizzle/0089_pay_rate_pick.sql; defaults row 64): which rate
// applies (app_pay_rate_pick: course > level > general, then the latest start day on or before the
// day), who the pick shows rates to (it is SECURITY INVOKER: pay readers of the branch, a teacher
// their own rates, nobody else), the pay_rate.* audit actions (restricted as `pay`), and the
// rollback. Runs as the APP role (iem_app) against the seed (scripts/db/seed-data.mts, makePay):
// tenant A; teacher 1 (the teacher login) teaches at both branches with a general per-session rate
// of 250 000 from 2020-01-01 at each; teacher 2 (branch 1) has a "B1" level rate; teacher 3
// (branch 2) a course rate for the Starters course. Courses: Starters (level "Starters", both
// branches), "Giao tiếp B1" (level "B1", branch 1). Every case rolls back.
import { sql, type SQL } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { AUDIT_RESTRICTED_ACTIONS } from "@/lib/audit/actions";
import { can, type PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0087, ROLLBACK_0087 } from "./rollback-0087";
import { CLEAR_0089, DOWN_0089, REAPPLY_0089, ROLLBACK_0089, UP_0089 } from "./rollback-0089";
import { REAPPLY_0090, ROLLBACK_0090 } from "./rollback-0090";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!.id;
const ctx = (role: StaffRole): RequestContext => ({
  tenantId: A.id,
  userId: user(role),
  role,
  branchIds: role === "owner" ? [B1, B2] : A.users.find((u) => u.role === role)!.branchIds,
});
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };
const OWNER_B: RequestContext = {
  tenantId: B.id,
  userId: B.users.find((u) => u.role === "owner")!.id,
  role: "owner",
  branchIds: B.branches.map((b) => b.id),
};

const [T1, T2, T3] = A.records.schedule.teachers.map((t) => t.id);
const [STARTERS, COURSE_B1] = A.records.courses.map((c) => c.id);
const rateOf = (teacherId: string, branchId: string) => A.records.pay.rates.find((r) => r.teacherId === teacherId && r.branchId === branchId)!;
const PAY_ACTIONS = ["pay_rate.created", "pay_rate.changed", "pay_rate.deleted"] as const;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 4 });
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
async function rows<T = Record<string, unknown>>(tx: Tx, q: SQL): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
type PgFailure = { code?: string; constraint?: string; message: string };
async function fails(tx: Tx, q: SQL): Promise<PgFailure> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
  } catch (e) {
    type E = { message: string; code?: string; constraint_name?: string };
    const err = e as E & { cause?: E };
    const c = err.cause ?? err;
    return { code: c.code, constraint: c.constraint_name, message: c.message };
  }
  throw new Error("expected the statement to fail");
}

type Picked = { id: string | null; amount_vnd: number | null; unit: string | null };
async function pick(tx: Tx, teacherId: string, branchId: string, courseId: string | null, day: string): Promise<Picked> {
  const [r] = await rows<Picked>(
    tx,
    sql`select p.id, p.amount_vnd::int as amount_vnd, p.unit
          from app_pay_rate_pick(${teacherId}::uuid, ${branchId}::uuid, ${courseId}::uuid, ${day}::date) p`,
  );
  return r;
}
async function addRate(tx: Tx, v: { teacher: string; branch: string; amount: number; from: string; course?: string; level?: string; unit?: string }) {
  const [r] = await rows<{ id: string }>(
    tx,
    sql`insert into pay_rate (tenant_id, branch_id, teacher_id, unit, amount_vnd, course_id, level, effective_from)
        values (${A.id}, ${v.branch}, ${v.teacher}, ${v.unit ?? "per_session"}, ${v.amount}, ${v.course ?? null}, ${v.level ?? null}, ${v.from})
        returning id`,
  );
  return r.id;
}

// ===== Which rate applies =========================================================================

describe("app_pay_rate_pick (#141 AC2, AC3; defaults row 64)", () => {
  it("picks course > level > general, each from its own start day, and the latest start within a scope", async () => {
    const r = await inRollback(ctx("hr"), async (tx) => {
      const general2027 = await addRate(tx, { teacher: T1, branch: B1, amount: 300_000, from: "2027-01-01" });
      const level = await addRate(tx, { teacher: T1, branch: B1, amount: 280_000, from: "2026-06-01", level: "Starters" });
      const course = await addRate(tx, { teacher: T1, branch: B1, amount: 400_000, from: "2027-03-01", course: STARTERS, unit: "per_hour" });
      const at = (courseId: string | null, day: string, branch = B1) => pick(tx, T1, branch, courseId, day);
      return {
        ids: { general2027, level, course },
        beforeAny: await at(STARTERS, "2019-12-31"),
        generalOnly: await at(STARTERS, "2026-05-31"),
        levelFrom: await at(STARTERS, "2026-06-01"),
        levelKeepsAfterGeneralRaise: await at(STARTERS, "2027-02-28"),
        courseFrom: await at(STARTERS, "2027-03-01"),
        otherLevelCourse: await at(COURSE_B1, "2027-03-01"),
        noCourse: await at(null, "2027-03-01"),
        noCourseBeforeRaise: await at(null, "2026-12-31"),
        otherBranch: await at(STARTERS, "2027-03-01", B2),
      };
    });
    const seeded = rateOf(T1, B1).id;
    expect(r.beforeAny).toEqual({ id: null, amount_vnd: null, unit: null });
    expect(r.generalOnly).toEqual({ id: seeded, amount_vnd: 250_000, unit: "per_session" });
    expect(r.levelFrom).toEqual({ id: r.ids.level, amount_vnd: 280_000, unit: "per_session" });
    // A later general raise does not override the more specific level rate.
    expect(r.levelKeepsAfterGeneralRaise.id).toBe(r.ids.level);
    expect(r.courseFrom).toEqual({ id: r.ids.course, amount_vnd: 400_000, unit: "per_hour" });
    // Course "B1" has another level: the general rate of the day.
    expect(r.otherLevelCourse.id).toBe(r.ids.general2027);
    expect(r.noCourse.id).toBe(r.ids.general2027);
    expect(r.noCourseBeforeRaise.id).toBe(seeded);
    // Rates are per branch: branch 2 has only its own general rate.
    expect(r.otherBranch.id).toBe(rateOf(T1, B2).id);
  });

  it("uses the seed's level and course rates, and another teacher's rates never", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => ({
      t2Level: await pick(tx, T2, B1, COURSE_B1, "2026-11-15"),
      t2OtherLevel: await pick(tx, T2, B1, STARTERS, "2026-11-15"),
      t3Course: await pick(tx, T3, B2, STARTERS, "2026-11-15"),
      t3NoCourse: await pick(tx, T3, B2, null, "2026-11-15"),
      t2AtB2: await pick(tx, T2, B2, COURSE_B1, "2026-11-15"),
    }));
    expect(r.t2Level.id).toBe(rateOf(T2, B1).id);
    expect(r.t2OtherLevel.id).toBeNull(); // teacher 2 has no general rate
    expect(r.t3Course.id).toBe(rateOf(T3, B2).id);
    expect(r.t3NoCourse.id).toBeNull(); // teacher 3 has no general rate
    expect(r.t2AtB2.id).toBeNull();
  });

  it("refuses a missing teacher, branch or day (22023 pay_rate_pick_args)", async () => {
    const r = await inRollback(ctx("hr"), async (tx) => ({
      teacher: await fails(tx, sql`select app_pay_rate_pick(null, ${B1}::uuid, null, '2027-01-01')`),
      branch: await fails(tx, sql`select app_pay_rate_pick(${T1}::uuid, null, null, '2027-01-01')`),
      day: await fails(tx, sql`select app_pay_rate_pick(${T1}::uuid, ${B1}::uuid, null, null)`),
    }));
    for (const f of Object.values(r)) expect(f).toMatchObject({ code: "22023", constraint: "pay_rate_pick_args" });
  });

  it("shows only the rates the caller may read (#141 AC4): pay readers of the branch, a teacher their own, nobody else", async () => {
    const at = (c: RequestContext, teacherId: string, branchId: string) => inRollback(c, async (tx) => (await pick(tx, teacherId, branchId, null, "2026-11-15")).id);
    const t1b1 = rateOf(T1, B1).id;
    const t1b2 = rateOf(T1, B2).id;
    for (const role of ["owner", "accountant", "hr"] as const) {
      expect(await at(ctx(role), T1, B1), role).toBe(t1b1);
      expect(await at(ctx(role), T1, B2), role).toBe(t1b2);
    }
    // The branch manager works at branch 1 only.
    expect(await at(ctx("branch_manager"), T1, B1)).toBe(t1b1);
    expect(await at(ctx("branch_manager"), T1, B2)).toBeNull();
    // The teacher login is teacher 1: own rates only, read-only.
    expect(await at(ctx("teacher"), T1, B1)).toBe(t1b1);
    expect(await at(ctx("teacher"), T3, B2)).toBeNull();
    expect(
      await inRollback(ctx("teacher"), async (tx) => (await pick(tx, T3, B2, STARTERS, "2026-11-15")).id),
    ).toBeNull();
    // Sales, background jobs and another center read no rate.
    expect(await at(ctx("sales"), T1, B2)).toBeNull();
    expect(await at(SYSTEM, T1, B1)).toBeNull();
    expect(await at(OWNER_B, T1, B1)).toBeNull();
    // The application map says the same for teacher pay (src/lib/permissions/map.ts `teacher_pay`).
    const pc = (role: StaffRole): PermissionContext => ({ tenantId: A.id, userId: user(role), role, branchIds: ctx(role).branchIds });
    expect(can(pc("sales"), "read", "teacher_pay", B2)).toBe(false);
    expect(can(pc("branch_manager"), "read", "teacher_pay", B1)).toBe(true);
    expect(can(pc("branch_manager"), "write", "teacher_pay", B1)).toBe(false);
    expect(can(pc("teacher"), "write", "teacher_pay", B1)).toBe(false);
    for (const role of ["owner", "accountant", "hr"] as const) expect(can(pc(role), "write", "teacher_pay", B1), role).toBe(true);
  });

  it("is SECURITY INVOKER with a pinned search_path, executable by the app role and not by PUBLIC", async () => {
    const [f] = await inRollback(ctx("owner"), (tx) =>
      rows<{ definer: boolean; config: string[]; app: boolean; pub: boolean; volatile: string }>(
        tx,
        sql`select p.prosecdef as definer, p.proconfig as config, p.provolatile as volatile,
                   has_function_privilege('iem_app', p.oid, 'EXECUTE') as app,
                   coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a where a.privilege_type = 'EXECUTE'), false) as pub
              from pg_proc p where p.proname = 'app_pay_rate_pick'`,
      ),
    );
    expect(f).toEqual({ definer: false, config: ["search_path=pg_catalog, public, pg_temp"], volatile: "s", app: true, pub: false });
  });
});

// ===== Audit entries ==============================================================================

describe("pay_rate.* audit entries are restricted as pay (#141 AC5)", () => {
  it("are in the `pay` family in the database and in AUDIT_RESTRICTED_ACTIONS", async () => {
    const cats = await inRollback(ctx("owner"), (tx) =>
      rows<{ action: string; cat: string }>(
        tx,
        sql`select a as action, app_audit_action_category(a) as cat from unnest(${sql.raw(`ARRAY[${PAY_ACTIONS.map((a) => `'${a}'`).join(", ")}]`)}) a order by a`,
      ),
    );
    expect(cats).toEqual([...PAY_ACTIONS].sort().map((action) => ({ action, cat: "pay" })));
    for (const a of PAY_ACTIONS) expect(AUDIT_RESTRICTED_ACTIONS[a]).toBe("pay");
  });

  it("are read by the owner, accountants, HR and branch managers of the entry's branch only", async () => {
    const MARK = `t141-${crypto.randomUUID()}`;
    const seen = async (viewer: RequestContext) =>
      inRollback(ctx("owner"), async (tx) => {
        for (const [action, branch] of [
          ["pay_rate.created", B1],
          ["pay_rate.changed", B2],
          ["pay_rate.deleted", B2],
        ] as const) {
          await tx.execute(sql`insert into audit_log (tenant_id, branch_id, actor_type, actor_user_id, action, entity_type, entity_id, data)
            values (${A.id}, ${branch}, 'user', ${user("owner")}, ${action}, 'pay_rate', ${MARK}, '{"amountVnd": 250000}'::jsonb)`);
        }
        await setRequestContext(tx, viewer);
        const [c] = await rows<{ b1: number; b2: number }>(
          tx,
          sql`select count(*) filter (where branch_id = ${B1})::int as b1, count(*) filter (where branch_id = ${B2})::int as b2
                from audit_log where entity_id = ${MARK}`,
        );
        return c;
      });
    for (const role of ["owner", "accountant", "hr"] as const) expect(await seen(ctx(role)), role).toEqual({ b1: 1, b2: 2 });
    expect(await seen(ctx("branch_manager"))).toEqual({ b1: 1, b2: 0 });
    for (const role of ["sales", "teacher"] as const) expect(await seen(ctx(role)), role).toEqual({ b1: 0, b2: 0 });
    expect(await seen(SYSTEM)).toEqual({ b1: 0, b2: 0 });
  });
});

// ===== Rollback ===================================================================================

describe("rollback of 0089 (drizzle/down/0089_pay_rate_pick.sql)", () => {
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
      await tx<{ fns: number; cat: string | null; makeup: string | null; actions: string; pay_rate: number }[]>`
        select (select count(*)::int from pg_proc where proname = 'app_pay_rate_pick') as fns,
               app_audit_action_category('pay_rate.created') as cat,
               app_audit_action_category('makeup_credit.created') as makeup,
               (select pg_get_constraintdef(oid) from pg_constraint where conname = 'audit_log_action_check') as actions,
               (select count(*)::int from pg_class where relname = 'pay_rate' and relkind = 'r') as pay_rate`
    )[0];
  const insertEntry = (tx: postgres.TransactionSql) =>
    tx`insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id)
       values (${A.id}, ${B1}, 'system', 'pay_rate.created', 'pay_rate', gen_random_uuid()::text)`;

  it("refuses while a pay_rate audit entry exists", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`);
      await insertEntry(tx);
      await tx.unsafe(DOWN_0089);
      return "ran";
    });
    expect((err as Error).message).toMatch(/audit_log has pay rate entries; remove them by hand before rolling back 0089/);
  });

  it("drops the pick, restores 0082's audit list and category; the up file restores them; ROLLBACK_0089 rolls 0090 back first, ROLLBACK_0087 rolls 0089 back first", async () => {
    const out = await ownerRolledBack(async (tx) => {
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`);
      await insertEntry(tx);
      await tx.unsafe(`ALTER TABLE audit_log FORCE ROW LEVEL SECURITY`);
      const before = await state(tx);
      // 0090 (#107), 0092 (#100) and 0093 (#142) rebuild the audit list (0093 also the category)
      // on top of 0089's: ROLLBACK_0090 rolls back 0093, 0092 then 0090, and REAPPLY_0090
      // re-applies them after UP_0089, newest first as `pnpm db:rollback` would.
      await tx.unsafe(ROLLBACK_0090);
      await tx.unsafe(CLEAR_0089);
      await tx.unsafe(DOWN_0089);
      const down = await state(tx);
      await tx.unsafe(UP_0089);
      await tx.unsafe(REAPPLY_0090);
      const up = await state(tx);
      await tx.unsafe(ROLLBACK_0089);
      const again = await state(tx);
      await tx.unsafe(REAPPLY_0089);
      await tx.unsafe(ROLLBACK_0087);
      const at0086 = await state(tx);
      await tx.unsafe(REAPPLY_0087);
      return { before, down, up, again, at0086, last: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.before.actions).toContain("'pay_statement.rebuilt'");
    expect(out.before.actions).toContain("'room_booking.cancelled'");
    expect(out.before).toMatchObject({ fns: 1, cat: "pay", makeup: "tuition", pay_rate: 1 });
    expect(out.before.actions).toContain("'pay_rate.deleted'");
    expect(out.down).toMatchObject({ fns: 0, cat: null, makeup: "tuition", pay_rate: 1 });
    expect(out.down.actions).not.toContain("pay_rate.");
    expect(out.down.actions).toContain("'makeup_credit.cancelled'");
    expect(out.up).toEqual(out.before);
    expect(out.again).toEqual(out.down);
    expect(out.at0086).toMatchObject({ fns: 0, cat: null, pay_rate: 0 });
    expect(out.last).toEqual(out.before);
  });

  it("is chained newest first: ROLLBACK_0089 starts with ROLLBACK_0090, ROLLBACK_0087 with ROLLBACK_0089; the reapplies end the other way round", () => {
    expect(ROLLBACK_0089).toBe(`${ROLLBACK_0090}\n${CLEAR_0089}\n${DOWN_0089}`);
    expect(REAPPLY_0089).toBe(`${UP_0089}\n${REAPPLY_0090}`);
    expect(ROLLBACK_0087.startsWith(`${ROLLBACK_0089}\n`)).toBe(true);
    expect(REAPPLY_0087.endsWith(`\n${REAPPLY_0089}`)).toBe(true);
  });
});
