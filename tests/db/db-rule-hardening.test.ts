// Database write and read rules for user branches and the portal context (issue #196, migration
// 0129; ADR 0006 §4, ADR 0013), as the APP role unless a case says otherwise:
// * AC1, user_branch writes: the owner, HR or a branch manager (a teacher login, at a branch they
//   hold) write; every other role and actor is refused, and nobody updates a row (0118's policies,
//   unchanged by 0129; this suite covers the actors staff-invitations.test.ts does not);
// * AC2, the anonymous context reads no teacher, no course and only the portal's settings, while
//   staff and system actors and the portal definers read as before;
// * AC3, an enrolment is finished or cancelled only once its roster places are closed (deferred
//   constraint trigger enrolment_roster_closed, 23514 enrolment_roster_open);
// * the rollback of 0129.
// Every case runs in one transaction that is rolled back; deferred checks are made to fire with
// SET CONSTRAINTS ... IMMEDIATE inside it.
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext } from "@/db/tenant";
import type { RequestContext } from "@/db/context";
import { getTenantSetting, SettingNotReadableError } from "@/lib/settings";
import { PORTAL_READABLE_SETTING_KEYS, SETTING_KEYS } from "@/lib/settings/registry";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { DOWN_0129, REAPPLY_0129, ROLLBACK_0129, UP_0129 } from "./rollback-0129";
import { REAPPLY_0130, ROLLBACK_0130 } from "./rollback-0130";
import { endEnrolment } from "./end-enrolment";

const [A, B] = SEED_TENANTS;
type SeedTenant = (typeof SEED_TENANTS)[number];
const [B1, B2] = A.branches.map((b) => b.id);

const userOf = (role: StaffRole, t: SeedTenant = A) => t.users.find((x) => x.role === role)!;
function staff(role: StaffRole, t: SeedTenant = A, branchIds?: string[]): RequestContext {
  const u = userOf(role, t);
  return { tenantId: t.id, userId: u.id, role, branchIds: branchIds ?? (role === "owner" ? t.branches.map((b) => b.id) : u.branchIds) };
}
const system = (t: SeedTenant = A): RequestContext => ({ actorType: "system", tenantId: t.id, userId: null, role: null, branchIds: t.branches.map((b) => b.id) });
const anonymous = (t: SeedTenant = A): RequestContext => ({ actorType: "anonymous", tenantId: t.id, userId: null, role: null, branchIds: [] });
/** withTenant() refuses `platform` contexts; set by hand, the database resolves them to no actor (0185, ADR 0027). */
async function asPlatform(tx: Tx, t: SeedTenant = A): Promise<void> {
  await tx.execute(sql`select set_config('app.tenant_id', ${t.id}, true), set_config('app.actor_type', 'platform', true),
                              set_config('app.user_id', '', true), set_config('app.role', '', true),
                              set_config('app.branch_ids', ${t.branches.map((b) => b.id).join(",")}, true)`);
}
/** A context whose actor type does not resolve (app_current_actor_type() is NULL). */
async function asBroken(tx: Tx, t: SeedTenant = A): Promise<void> {
  await tx.execute(sql`select set_config('app.tenant_id', ${t.id}, true), set_config('app.actor_type', 'anonymous', true),
                              set_config('app.user_id', '', true), set_config('app.role', '', true),
                              set_config('app.branch_ids', ${B1}, true)`);
}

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
class Rollback extends Error {}
type As = (c: RequestContext) => Promise<void>;
async function scenario<T>(fn: (tx: Tx, as: As) => Promise<T>): Promise<T> {
  let result: T | undefined;
  try {
    await app.db.transaction(async (tx) => {
      result = await fn(tx, (c) => setRequestContext(tx, c));
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result as T;
}
type Failure = { code: string; constraint?: string } | null;
async function attempt(tx: Tx, fn: (sp: Tx) => Promise<unknown>): Promise<Failure> {
  try {
    await tx.transaction(async (sp) => {
      await fn(sp);
    });
    return null;
  } catch (e) {
    const c = ((e as { cause?: unknown }).cause ?? e) as { code?: string; constraint_name?: string };
    return c.constraint_name ? { code: String(c.code), constraint: c.constraint_name } : { code: String(c.code) };
  }
}
const code = async (tx: Tx, fn: (sp: Tx) => Promise<unknown>) => (await attempt(tx, fn))?.code ?? null;
async function affected(tx: Tx, query: ReturnType<typeof sql>): Promise<number> {
  return (await rows<{ n: number }>(tx, sql`with x as (${query} returning 1) select count(*)::int as n from x`))[0].n;
}
const count = async (tx: Tx, table: "teacher" | "course" | "tenant_setting") =>
  (await rows<{ n: number }>(tx, sql`select count(*)::int as n from ${sql.identifier(table)}`))[0].n;

// ===== AC1: user_branch =========================================================================
describe("user_branch writes (#196 AC1; 0118's policies)", () => {
  // The seed teacher login is linked to the teacher profile T1 (branches 1 and 2), so the HR /
  // branch-manager exception applies with 0118's rule and with 0130's (#370, linked profile).
  const teacherLogin = userOf("teacher").id;
  const salesLogin = userOf("sales").id;
  const add = (t: SeedTenant, u: string, b: string) => sql`insert into user_branch (tenant_id, user_id, branch_id) values (${t.id}, ${u}, ${b})`;
  const remove = (u: string, b: string) => sql`delete from user_branch where user_id = ${u} and branch_id = ${b}`;

  it("HR and a branch manager write a teacher login's row at their branch; every other role and actor is refused", async () => {
    const out = await scenario(async (tx, as) => {
      const r: Record<string, unknown> = {};
      // Start from no row at branch 1 for the teacher login, a row at branch 2.
      await as(staff("owner"));
      await tx.execute(remove(teacherLogin, B1));
      const fixture = await rows<{ b: string }>(tx, sql`select branch_id as b from user_branch where user_id = ${teacherLogin} order by 1`);
      r.fixture = fixture.map((x) => x.b);

      for (const [label, ctx] of [
        ["hr", staff("hr", A, [B1])],
        ["branch_manager", staff("branch_manager", A, [B1])],
      ] as const) {
        await as(ctx);
        r[label] = {
          addHeld: await code(tx, (sp) => sp.execute(add(A, teacherLogin, B1))),
          removeHeld: await affected(tx, remove(teacherLogin, B1)),
          addOther: await code(tx, (sp) => sp.execute(add(A, teacherLogin, B2))),
          removeOther: await affected(tx, remove(teacherLogin, B2)),
          addSalesLogin: await code(tx, (sp) => sp.execute(add(A, salesLogin, B1))),
          removeSalesLogin: await affected(tx, sql`delete from user_branch where user_id = ${salesLogin}`),
          addSelf: await code(tx, (sp) => sp.execute(add(A, ctx.userId!, B2))),
        };
      }

      const refused: [string, () => Promise<void>][] = [
        ["sales", () => as(staff("sales"))],
        ["accountant", () => as(staff("accountant"))],
        ["teacher", () => as(staff("teacher"))],
        ["anonymous", () => as(anonymous())],
        ["system", () => as(system())],
        ["platform", () => asPlatform(tx)],
        ["broken", () => asBroken(tx)],
      ];
      for (const [label, set] of refused) {
        await set();
        r[label] = {
          add: await code(tx, (sp) => sp.execute(add(A, teacherLogin, B1))),
          addSelfOrSales: await code(tx, (sp) => sp.execute(add(A, label === "teacher" ? teacherLogin : salesLogin, B1))),
          remove: await affected(tx, sql`delete from user_branch where user_id in (${teacherLogin}, ${salesLogin})`),
        };
      }
      // Another center's owner reaches no row of this one and cannot add one.
      await as(staff("owner", B));
      r.otherCenterOwner = {
        add: await code(tx, (sp) => sp.execute(add(A, teacherLogin, B1))),
        remove: await affected(tx, sql`delete from user_branch where user_id = ${teacherLogin}`),
      };
      // Nobody updates a row (no UPDATE grant), not even the owner.
      await as(staff("owner"));
      r.ownerUpdate = await code(tx, (sp) => sp.execute(sql`update user_branch set branch_id = ${B1} where user_id = ${teacherLogin}`));
      r.ownerAddsAndRemoves = {
        add: await code(tx, (sp) => sp.execute(add(A, teacherLogin, B1))),
        remove: await affected(tx, remove(teacherLogin, B1)),
      };
      r.after = (await rows<{ b: string }>(tx, sql`select branch_id as b from user_branch where user_id = ${teacherLogin} order by 1`)).map((x) => x.b);
      return r;
    });
    expect(out.fixture).toEqual([B2]);
    for (const label of ["hr", "branch_manager"]) {
      expect(out[label], label).toEqual({
        addHeld: null,
        removeHeld: 1,
        addOther: "42501",
        removeOther: 0,
        addSalesLogin: "42501",
        removeSalesLogin: 0,
        addSelf: "42501",
      });
    }
    for (const label of ["sales", "accountant", "teacher", "anonymous", "system", "platform", "broken"]) {
      expect(out[label], label).toEqual({ add: "42501", addSelfOrSales: "42501", remove: 0 });
    }
    expect(out.otherCenterOwner).toEqual({ add: "42501", remove: 0 });
    expect(out.ownerUpdate).toBe("42501");
    expect(out.ownerAddsAndRemoves).toEqual({ add: null, remove: 1 });
    expect(out.after).toEqual([B2]);
  });
});

// ===== AC2: the anonymous context ===============================================================
describe("the anonymous context reads no teacher, course or non-portal setting (#196 AC2)", () => {
  it("staff and system actors read every row; the anonymous actor none, or the portal keys only", async () => {
    const out = await scenario(async (tx, as) => {
      await as(staff("owner"));
      // One stored portal key and one staff-only key (values inside the registry's ranges).
      await tx.execute(sql`delete from tenant_setting where key in ('absence.portal_max_days_ahead', 'pauses.max_days')`);
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values
        (${A.id}, 'absence.portal_max_days_ahead', '30'::jsonb), (${A.id}, 'pauses.max_days', '45'::jsonb)`);
      const r: Record<string, unknown> = {};
      const read = async () => ({
        teacher: await count(tx, "teacher"),
        course: await count(tx, "course"),
        keys: (await rows<{ key: string }>(tx, sql`select key from tenant_setting order by key`)).map((x) => x.key),
        absenceDays: await getTenantSetting(tx, "absence.portal_max_days_ahead"),
        pauseDays: await getTenantSetting(tx, "pauses.max_days"),
      });
      for (const role of ["owner", "branch_manager", "accountant", "hr", "sales", "teacher"] as const) {
        await as(staff(role));
        r[role] = await read();
      }
      await as(system());
      r.system = await read();
      await as(anonymous());
      // Outside production a staff-only key read in the anonymous context throws (#417); the raw
      // rows show what the database lets through.
      r.anonymousHiddenRead = await getTenantSetting(tx, "pauses.max_days").then(
        () => "read",
        (e: unknown) => (e instanceof SettingNotReadableError ? "refused" : String(e)),
      );
      r.anonymous = {
        teacher: await count(tx, "teacher"),
        course: await count(tx, "course"),
        keys: (await rows<{ key: string }>(tx, sql`select key from tenant_setting order by key`)).map((x) => x.key),
        absenceDays: await getTenantSetting(tx, "absence.portal_max_days_ahead"),
      };
      r.anonymousById = {
        teacher: (await rows<{ n: number }>(tx, sql`select count(*)::int as n from teacher where id = ${A.records.schedule.teachers[0].id}`))[0].n,
        course: (await rows<{ n: number }>(tx, sql`select count(*)::int as n from course where id = ${A.records.courses[0].id}`))[0].n,
      };
      for (const [label, set] of [["broken", asBroken], ["platform", asPlatform]] as const) {
        await set(tx);
        r[label] = {
          teacher: await count(tx, "teacher"),
          course: await count(tx, "course"),
          keys: (await rows<{ key: string }>(tx, sql`select key from tenant_setting order by key`)).map((x) => x.key),
          hiddenRead: await getTenantSetting(tx, "pauses.max_days").then(
            () => "read",
            (e: unknown) => (e instanceof SettingNotReadableError ? "refused" : String(e)),
          ),
        };
      }
      return r;
    });
    const staffView = out.owner as { teacher: number; course: number; keys: string[] };
    expect(staffView.teacher).toBeGreaterThan(0);
    expect(staffView.course).toBeGreaterThan(0);
    expect(staffView.keys).toEqual(expect.arrayContaining(["absence.portal_max_days_ahead", "pauses.max_days"]));
    for (const label of ["branch_manager", "accountant", "hr", "sales", "teacher", "system"]) {
      expect(out[label], label).toEqual({ ...staffView, absenceDays: 30, pauseDays: 45 });
    }
    expect(out.owner).toEqual({ ...staffView, absenceDays: 30, pauseDays: 45 });
    const anon = out.anonymous as { teacher: number; course: number; keys: string[]; absenceDays: number };
    expect({ teacher: anon.teacher, course: anon.course }).toEqual({ teacher: 0, course: 0 });
    expect(anon.keys.every((k) => (PORTAL_READABLE_SETTING_KEYS as readonly string[]).includes(k))).toBe(true);
    expect(anon.keys).toContain("absence.portal_max_days_ahead");
    // The portal's own setting reads the stored value; a staff-only one is not visible, and asking
    // for it is refused outside production (#417; production reads the default).
    expect(anon.absenceDays).toBe(30);
    expect(anon.keys).not.toContain("pauses.max_days");
    expect(out.anonymousHiddenRead).toBe("refused");
    expect(out.anonymousById).toEqual({ teacher: 0, course: 0 });
    // An unresolved actor is refused like the anonymous one, tenant_setting included (#417).
    const broken = out.broken as { teacher: number; course: number; keys: string[]; hiddenRead: string };
    expect({ teacher: broken.teacher, course: broken.course }).toEqual({ teacher: 0, course: 0 });
    expect(broken.keys.every((k) => (PORTAL_READABLE_SETTING_KEYS as readonly string[]).includes(k))).toBe(true);
    expect(broken.keys).not.toContain("pauses.max_days");
    expect(broken.hiddenRead).toBe("refused");
    // `platform` is an unresolved actor too (0185).
    expect(out.platform).toEqual(broken);
  });

  it("the anonymous context writes no setting, portal key or not (0015's owner-only writes stay)", async () => {
    const out = await scenario(async (tx, as) => {
      await as(anonymous());
      return {
        portalKey: await code(tx, (sp) => sp.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'portal.link_valid_days', '3'::jsonb)`)),
        otherKey: await code(tx, (sp) => sp.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'pauses.max_days', '3'::jsonb)`)),
      };
    });
    expect(out).toEqual({ portalKey: "42501", otherKey: "42501" });
  });

  it("app_setting_portal_readable() and PORTAL_READABLE_SETTING_KEYS name the same registered keys", async () => {
    const out = await scenario(async (tx, as) => {
      await as(anonymous());
      const keys = [...SETTING_KEYS, "not.a.key"];
      const r = await rows<{ key: string; ok: boolean }>(
        tx,
        sql`select k as key, app_setting_portal_readable(k) as ok from unnest(${`{${keys.join(",")}}`}::text[]) k`,
      );
      return r.filter((x) => x.ok).map((x) => x.key).sort();
    });
    expect(out).toEqual([...PORTAL_READABLE_SETTING_KEYS].sort());
  });

  it("the owner role (portal definers) still reads teacher and course in the anonymous context", async () => {
    // app_portal_* definers run as iem_owner; the new policies are `TO iem_app` only. The definers
    // themselves are exercised by the portal suites (portal-timetable, portal-lessons, ...).
    const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    class Done extends Error {}
    let out: Record<string, number> | undefined;
    try {
      await pg.begin(async (tx) => {
        await tx`select set_config('app.tenant_id', ${A.id}, true), set_config('app.actor_type', 'anonymous', true),
                        set_config('app.user_id', '', true), set_config('app.role', '', true), set_config('app.branch_ids', '', true)`;
        const [t] = await tx<{ n: number }[]>`select count(*)::int as n from teacher`;
        const [c] = await tx<{ n: number }[]>`select count(*)::int as n from course`;
        out = { teacher: t.n, course: c.n };
        throw new Done();
      });
    } catch (e) {
      if (!(e instanceof Done)) throw e;
    } finally {
      await pg.end({ timeout: 5 });
    }
    expect(out!.teacher).toBeGreaterThan(0);
    expect(out!.course).toBeGreaterThan(0);
  });
});

// ===== AC3: ending an enrolment closes its roster places first ==================================
describe("an enrolment is finished or cancelled only with its roster places closed (#196 AC3)", () => {
  type Place = { ce: string; e: string; joined: string };
  async function openPlace(tx: Tx): Promise<Place> {
    const [p] = await rows<Place>(
      tx,
      sql`select ce.id as ce, e.id as e, ce.joined_on::text as joined
            from class_enrolment ce join enrolment e on e.tenant_id = ce.tenant_id and e.id = ce.enrolment_id
           where ce.branch_id = ${B1} and e.status = 'active' and ce.left_on is null and ce.tag = 'regular'
           order by ce.id limit 1`,
    );
    return p;
  }
  // SET CONSTRAINTS outlives a savepoint's rollback: each attempt starts deferred again.
  const deferred = (sp: Tx) => sp.execute(sql`set constraints enrolment_roster_closed deferred`);
  const immediate = (sp: Tx) => sp.execute(sql`set constraints enrolment_roster_closed immediate`);

  it("the app role cannot cancel or finish an enrolment while a place is open; once closed it can", async () => {
    const out = await scenario(async (tx, as) => {
      await as(staff("owner"));
      const p = await openPlace(tx);
      const setStatus = (s: "finished" | "cancelled") => endEnrolment(p.e, s);
      const r: Record<string, Failure> = {
        cancel: await attempt(tx, async (sp) => {
          await sp.execute(setStatus("cancelled"));
          await immediate(sp);
        }),
        finish: await attempt(tx, async (sp) => {
          await sp.execute(setStatus("finished"));
          await immediate(sp);
        }),
      };
      // A branch manager of the branch: the same rule.
      await as(staff("branch_manager", A, [B1]));
      r.managerCancel = await attempt(tx, async (sp) => {
        await deferred(sp);
        await sp.execute(setStatus("cancelled"));
        await immediate(sp);
      });
      await as(staff("owner"));
      // Order inside a transaction does not matter: status first, then the place closed.
      r.cancelThenClose = await attempt(tx, async (sp) => {
          await deferred(sp);
          await sp.execute(setStatus("cancelled"));
          await sp.execute(sql`update class_enrolment set left_on = ${p.joined}::date where id = ${p.ce}`);
          await immediate(sp);
        });
      return r;
    });
    const refused = { code: "23514", constraint: "enrolment_roster_open" };
    expect(out).toEqual({ cancel: refused, finish: refused, cancelThenClose: null, managerCancel: refused });
  });

  it("an end date before a place's left date is refused; app_enrolment_end (refunds, transfers) passes", async () => {
    const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    class Done extends Error {}
    const o = staff("owner");
    let out: Record<string, string> | undefined;
    const run = async (tx: postgres.TransactionSql, fn: (sp: postgres.TransactionSql) => Promise<unknown>) =>
      tx
        .savepoint(async (sp) => {
          await sp`set constraints enrolment_roster_closed deferred`;
          await fn(sp);
          await sp`set constraints enrolment_roster_closed immediate`;
        })
        .then(() => "ok")
        .catch((e: { code?: string; constraint_name?: string; message?: string }) => (e.code ? `${e.code}:${e.constraint_name ?? ""}` : String(e.message)));
    try {
      await pg.begin(async (tx) => {
        await tx`select set_config('app.tenant_id', ${A.id}, true), set_config('app.actor_type', 'user', true),
                        set_config('app.user_id', ${o.userId!}, true), set_config('app.role', 'owner', true),
                        set_config('app.branch_ids', ${o.branchIds.join(",")}, true)`;
        const [p] = await tx<Place[]>`select ce.id as ce, e.id as e, ce.joined_on::text as joined
            from class_enrolment ce join enrolment e on e.tenant_id = ce.tenant_id and e.id = ce.enrolment_id
           where ce.branch_id = ${B1} and e.status = 'active' and ce.left_on is null and ce.tag = 'regular'
           order by ce.id limit 1`;
        const [p2] = await tx<Place[]>`select ce.id as ce, e.id as e, ce.joined_on::text as joined
            from class_enrolment ce join enrolment e on e.tenant_id = ce.tenant_id and e.id = ce.enrolment_id
           where ce.branch_id = ${B1} and e.status = 'active' and ce.left_on is null and ce.tag = 'regular'
             and ce.id <> ${p.ce}
           order by ce.id limit 1`;
        out = {
          // Place left later than the end date the enrolment is given (future dates: no attendance yet).
          lateLeft: await run(tx, async (sp) => {
            await sp`update class_enrolment set left_on = current_date + 30 where id = ${p.ce}`;
            await sp`update enrolment set status = 'finished', end_date = current_date + 20 where id = ${p.e}`;
          }),
          // Changed back within the transaction (the owner role only, 0165): judged as it is at the check.
          cancelThenActive: await run(tx, async (sp) => {
            await sp`update enrolment set status = 'cancelled' where id = ${p.e}`;
            await sp`update enrolment set status = 'active' where id = ${p.e}`;
          }),
          onTime: await run(tx, async (sp) => {
            await sp`update class_enrolment set left_on = current_date + 20 where id = ${p.ce}`;
            await sp`update enrolment set status = 'finished', end_date = current_date + 20 where id = ${p.e}`;
          }),
          // The refund and transfer path: status, end date and places in one function.
          enrolmentEnd: await run(tx, (sp) => sp`select app_enrolment_end(${p2.e}::uuid, current_date + 7)`),
        };
        throw new Done();
      });
    } catch (e) {
      if (!(e instanceof Done)) throw e;
    } finally {
      await pg.end({ timeout: 5 });
    }
    expect(out).toEqual({ lateLeft: "23514:enrolment_roster_open", cancelThenActive: "ok", onTime: "ok", enrolmentEnd: "ok" });
  });
});

// ===== Rollback =================================================================================
describe("rollback of 0129", () => {
  it("removes the policies, the function and the trigger; REAPPLY_0129 restores them", async () => {
    const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    class Done extends Error {}
    const state = async (tx: postgres.TransactionSql) =>
      (
        await tx<{ policies: number; fn: boolean; trigger: boolean; userBranch: number }[]>`
          select (select count(*)::int from pg_policies where policyname in ('teacher_not_anonymous', 'course_not_anonymous', 'tenant_setting_anonymous_read')) as policies,
                 exists (select 1 from pg_proc where proname = 'app_setting_portal_readable') as fn,
                 exists (select 1 from pg_trigger where tgname = 'enrolment_roster_closed') as trigger,
                 (select count(*)::int from pg_policies where tablename = 'user_branch') as "userBranch"`
      )[0];
    let out: Record<string, unknown> | undefined;
    try {
      await pg.begin(async (tx) => {
        const before = await state(tx);
        await tx.unsafe(DOWN_0129);
        const down = await state(tx);
        await tx.unsafe(UP_0129);
        const up = await state(tx);
        await tx.unsafe(ROLLBACK_0129);
        await tx.unsafe(REAPPLY_0129);
        out = { before, down, up, last: await state(tx) };
        throw new Done();
      });
    } catch (e) {
      if (!(e instanceof Done)) throw e;
    } finally {
      await pg.end({ timeout: 5 });
    }
    const on = { policies: 3, fn: true, trigger: true, userBranch: 3 };
    expect(out).toEqual({ before: on, down: { policies: 0, fn: false, trigger: false, userBranch: 3 }, up: on, last: on });
    // 0130 (#370) is newer: ROLLBACK_0129 runs it first and REAPPLY_0129 re-applies it last.
    expect(ROLLBACK_0129).toBe(`${ROLLBACK_0130}\n${DOWN_0129}`);
    expect(REAPPLY_0129).toBe(`${UP_0129}\n${REAPPLY_0130}`);
  });
});
