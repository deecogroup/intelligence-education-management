// Teacher availability (issue #103, migration 0105): app_teacher_availability_elsewhere, the
// teacher's `available` ranges at the OTHER branches for the cross-branch overlap and travel-buffer
// check of a save (AC2), read through the owner-role marker policy teacher_availability_reader; the
// availability.saved audit action; the rollback. Runs as the APP role (attacks included); the
// rollback case runs as the owner role. Seed (scripts/db/seed-lib.mts seedStaffTime): every teacher
// is available Tuesdays 08:00-12:00 from 2026-11-01 at each branch they teach at; teacher 1 teaches
// at branches 1 and 2, teacher 2 at branch 1 only, teacher 3 at branch 2 only; teacher 1 has a
// Sunday day off at branch 1.
import postgres from "postgres";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { anonymousContext, type RequestContext, type UserContext } from "@/db/context";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";
import { REAPPLY_0103, ROLLBACK_0103 } from "./rollback-0103";
import { REAPPLY_0104, ROLLBACK_0104 } from "./rollback-0104";
import { CLEAR_0105, DOWN_0105, REAPPLY_0105, ROLLBACK_0105, UP_0105 } from "./rollback-0105";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;
function ctx(role: StaffRole, overrides: Partial<UserContext> = {}, t = A): UserContext {
  const u = user(role, t);
  return {
    tenantId: t.id,
    userId: u.id,
    role,
    branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds,
    ...overrides,
  };
}
const owner = () => ctx("owner");
const teacherCtx = () => ctx("teacher"); // teacher 1's login, branches 1 and 2
const bmB1 = () => ctx("branch_manager"); // branch 1 only
const hrB1 = () => ctx("hr", { branchIds: [B1] });
const accountant = () => ctx("accountant");
const salesB2 = () => ctx("sales");
const system = (): RequestContext => ({ actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] });

const [T1, T2, T3] = A.records.schedule.teachers;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

async function rows<T>(db: Db | Tx, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}
type PgErr = { code?: string; constraint?: string; message: string };
async function pgError(p: Promise<unknown>): Promise<PgErr> {
  try {
    await p;
  } catch (e) {
    const err = e as { message: string; cause?: { message?: string; code?: string; constraint_name?: string } };
    return { code: err.cause?.code, constraint: err.cause?.constraint_name, message: err.cause?.message ?? err.message };
  }
  throw new Error("expected the query to fail");
}
class Rollback extends Error {}
async function inRolledBack<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let result: T | undefined;
  try {
    await withTenant(
      c,
      async (tx) => {
        result = await fn(tx);
        throw new Rollback();
      },
      app.db,
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result as T;
}

type Elsewhere = { branch_id: string | null; weekday: number; start_time: string; end_time: string; valid_from: string; valid_to: string | null };
const elsewhere = (teacherId: string, branchId: string, from: string | null = "2026-12-01") =>
  sql`select branch_id::text, weekday, start_time::text, end_time::text, valid_from::text, valid_to::text
      from app_teacher_availability_elsewhere(${teacherId}::uuid, ${branchId}::uuid, ${from}::date)`;
const fails = (c: RequestContext, q: ReturnType<typeof sql>) => pgError(inRolledBack(c, (tx) => tx.execute(q)));
const SEEDED = { weekday: 2, start_time: "08:00:00", end_time: "12:00:00", valid_from: "2026-11-01", valid_to: null };

describe("app_teacher_availability_elsewhere (0105, #103 AC2)", () => {
  it("returns the teacher's available ranges at the other branches; the branch only when the caller holds it", async () => {
    const got = {
      // A branch-1 manager cannot read teacher 1's branch-2 rows under the branch policy, but the
      // check needs their times: the branch comes back NULL ("another branch").
      bm: await inRolledBack(bmB1(), (tx) => rows<Elsewhere>(tx, elsewhere(T1.id, B1))),
      hr: await inRolledBack(hrB1(), (tx) => rows<Elsewhere>(tx, elsewhere(T1.id, B1))),
      owner: await inRolledBack(owner(), (tx) => rows<Elsewhere>(tx, elsewhere(T1.id, B1))),
      self: await inRolledBack(teacherCtx(), (tx) => rows<Elsewhere>(tx, elsewhere(T1.id, B2))),
      // Teacher 2 teaches at branch 1 only: nothing elsewhere.
      only: await inRolledBack(bmB1(), (tx) => rows<Elsewhere>(tx, elsewhere(T2.id, B1))),
    };
    expect(got).toEqual({
      bm: [{ branch_id: null, ...SEEDED }],
      hr: [{ branch_id: null, ...SEEDED }],
      owner: [{ branch_id: B2, ...SEEDED }],
      self: [{ branch_id: B1, ...SEEDED }], // the Sunday day off at branch 1 is not returned
      only: [],
    });
  });

  it("leaves out day-off rows and rows that ended before the first day", async () => {
    const got = await inRolledBack(owner(), async (tx) => {
      await tx.execute(sql`insert into teacher_availability (tenant_id, teacher_id, branch_id, weekday, kind, start_time, end_time, valid_from, valid_to)
        values (${A.id}, ${T1.id}, ${B2}, 4, 'available', '14:00', '16:00', '2026-01-01', '2026-11-30'),
               (${A.id}, ${T1.id}, ${B2}, 5, 'available', '14:00', '16:00', '2026-01-01', '2026-12-01'),
               (${A.id}, ${T1.id}, ${B2}, 6, 'day_off', null, null, '2026-01-01', null)`);
      return rows<Elsewhere>(tx, elsewhere(T1.id, B1));
    });
    expect(got.map((r) => [r.weekday, r.valid_to])).toEqual([
      [2, null],
      [5, "2026-12-01"],
    ]);
  });

  it("refuses callers who may not write the teacher's availability at that branch", async () => {
    const outcomes = {
      sales: await fails(salesB2(), elsewhere(T1.id, B2)),
      accountant: await fails(accountant(), elsewhere(T1.id, B1)),
      // the branch-1 manager for a branch they do not hold
      bmOtherBranch: await fails(bmB1(), elsewhere(T1.id, B2)),
      // the teacher login for another teacher
      otherTeacher: await fails(teacherCtx(), elsewhere(T2.id, B1)),
      portal: await fails(anonymousContext(A.id), elsewhere(T1.id, B1)),
      job: await fails(system(), elsewhere(T1.id, B1)),
      // another center's owner, with this center's ids
      otherTenant: await fails(ctx("owner", {}, B), elsewhere(T1.id, B1)),
    };
    for (const [k, e] of Object.entries(outcomes)) {
      expect({ k, code: e.code, constraint: e.constraint }).toEqual({ k, code: "42501", constraint: "availability_elsewhere_role" });
    }
  });

  it("refuses a teacher who does not teach at the branch and a missing first day", async () => {
    // Teacher 3 teaches at branch 2 only.
    const notThere = await fails(bmB1(), elsewhere(T3.id, B1));
    expect({ code: notThere.code, constraint: notThere.constraint }).toEqual({ code: "23514", constraint: "availability_teacher_branch" });
    const noFrom = await fails(owner(), elsewhere(T1.id, B1, null));
    expect({ code: noFrom.code, constraint: noFrom.constraint }).toEqual({ code: "22023", constraint: "availability_elsewhere_from" });
  });

  it("the marker never widens the app role's own reads and is put back after the call", async () => {
    const got = await inRolledBack(bmB1(), async (tx) => {
      await tx.execute(sql`select set_config('app.availability_reader', 'on', true)`);
      const direct = await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from teacher_availability where teacher_id = ${T1.id} and branch_id = ${B2}`,
      );
      await tx.execute(sql`select set_config('app.availability_reader', 'mine', true)`);
      await tx.execute(elsewhere(T1.id, B1));
      const [after] = await rows<{ v: string }>(tx, sql`select current_setting('app.availability_reader', true) as v`);
      return { direct: direct[0].n, after: after.v };
    });
    expect(got).toEqual({ direct: 0, after: "mine" });
  });

  it("is a pinned-search_path definer that only the app role may execute", async () => {
    const [f] = await withTenant(owner(), (tx) =>
      rows<{ secdef: boolean; config: string[]; app: boolean; pub: boolean }>(
        tx,
        sql`select p.prosecdef as secdef, p.proconfig as config,
                   has_function_privilege('iem_app', p.oid, 'execute') as app,
                   coalesce(p.proacl::text ~ '(^[{]|,)=X/', false) as pub
            from pg_proc p where p.proname = 'app_teacher_availability_elsewhere'`,
      ),
      app.db,
    );
    expect(f).toEqual({ secdef: true, config: ["search_path=pg_catalog, public, pg_temp"], app: true, pub: false });
  });
});

describe("availability.saved audit action (0105)", () => {
  it("is allowed by the database and not restricted", async () => {
    const got = await inRolledBack(bmB1(), async (tx) => {
      const [cat] = await rows<{ c: string | null }>(tx, sql`select app_audit_action_category('availability.saved') as c`);
      const [def] = await rows<{ ok: boolean }>(
        tx,
        sql`select pg_get_constraintdef(oid) like '%''availability.saved''%' as ok
            from pg_constraint where conname = 'audit_log_action_check'`,
      );
      return { category: cat.c, inCheck: def.ok };
    });
    expect(got).toEqual({ category: null, inCheck: true });
  });
});

describe("rollback of 0105 (drizzle/down/0105_teacher_availability.sql)", () => {
  class Done extends Error {}
  it("refuses while availability.saved entries exist; drops the function, the policy and the action; the up file restores them", async () => {
    const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    const state = async (tx: postgres.TransactionSql) =>
      (
        await tx<{ fn: number; policy: number; action: boolean; older: boolean }[]>`
          select (select count(*)::int from pg_proc where proname = 'app_teacher_availability_elsewhere') as fn,
                 (select count(*)::int from pg_policies where tablename = 'teacher_availability'
                    and policyname = 'teacher_availability_reader') as policy,
                 (select pg_get_constraintdef(oid) like '%''availability.saved''%'
                    from pg_constraint where conname = 'audit_log_action_check') as action,
                 (select pg_get_constraintdef(oid) like '%''class_session.added''%'
                    from pg_constraint where conname = 'audit_log_action_check') as older`
      )[0];
    let out: Record<string, unknown> | undefined;
    try {
      await pg.begin(async (tx) => {
        const before = await state(tx);
        // An entry of the new action blocks the rollback (audit history is never deleted by it).
        // Entries of later migrations' actions committed by other files (e.g. the password reset
        // and sign-in suites) would fail 0104's restored list: remove them (rolled back); which
        // files ran first depends on the scheduler (#413).
        await dropAuditRowsOutside(tx, ROLLBACK_0103);
        await tx`alter table audit_log no force row level security`;
        await tx`insert into audit_log (tenant_id, actor_type, action, entity_type, entity_id, branch_id)
                 values (${A.id}, 'system', 'availability.saved', 'teacher', ${T1.id}, ${B1})`;
        await tx`alter table audit_log force row level security`;
        const refused = await tx
          .savepoint((sp) => sp.unsafe(DOWN_0105))
          .then(() => "ran")
          .catch((e: Error) => (/availability\.saved entries/.test(e.message) ? "refused" : e.message));
        await tx.unsafe(CLEAR_0105);
        await tx.unsafe(DOWN_0105);
        const down = await state(tx);
        await tx.unsafe(UP_0105);
        const up = await state(tx);
        await tx.unsafe(ROLLBACK_0105);
        await tx.unsafe(REAPPLY_0105);
        await tx.unsafe(ROLLBACK_0103);
        const at0099 = await state(tx);
        await tx.unsafe(REAPPLY_0103);
        out = { before, refused, down, up, at0099, last: await state(tx) };
        throw new Done();
      });
    } catch (e) {
      if (!(e instanceof Done)) throw e;
    } finally {
      await pg.end({ timeout: 5 });
    }
    // `older`: 0104's class_session.* actions. DOWN_0105 restores 0104's list (they stay); the
    // chain back to 0099 removes them too.
    const on = { fn: 1, policy: 1, action: true, older: true };
    const off = { fn: 0, policy: 0, action: false, older: true };
    expect(out).toEqual({
      before: on,
      refused: "refused",
      down: off,
      up: on,
      at0099: { ...off, older: false },
      last: on,
    });
    expect(ROLLBACK_0104.startsWith(`${ROLLBACK_0105}\n`)).toBe(true);
    expect(REAPPLY_0104.endsWith(`\n${REAPPLY_0105}`)).toBe(true);
    expect(ROLLBACK_0103.startsWith(`${ROLLBACK_0104}\n`)).toBe(true);
    expect(REAPPLY_0103.endsWith(`\n${REAPPLY_0104}`)).toBe(true);
  });
});
