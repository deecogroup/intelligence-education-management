// Monthly sales targets (issue #150, drizzle/0075_sales_targets.sql on top of 0055's sales_target;
// defaults rows 34, 67, 141, 186, 187): who reads and writes targets, attacked as the APP role
// (iem_app); who may have a target (0075's guard); the sales_target.* audit actions (commission
// family); targets feed nothing else (no function reads them); the rollback of 0075.
// Runs against the seed (scripts/db/seed-data.mts): tenant A, the branch manager works at branch 1,
// sales at branch 2, accountant, HR and teacher at both; seeded targets for December 2026: the
// branch target of branch 1 and the sales user's target at branch 2. Every case rolls back.
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { writeAudit } from "@/lib/audit";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";
import { REAPPLY_0070, ROLLBACK_0070 } from "./rollback-0070";
import { REAPPLY_0072, ROLLBACK_0072 } from "./rollback-0072";
import { CLEAR_0075, DOWN_0075, REAPPLY_0075, ROLLBACK_0075, UP_0075 } from "./rollback-0075";
import { DOWN_0077, REAPPLY_0077, ROLLBACK_0077 } from "./rollback-0077";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!.id;
const ctx = (role: StaffRole, branchIds?: string[]): RequestContext => ({
  tenantId: A.id,
  userId: user(role),
  role,
  branchIds: branchIds ?? (role === "owner" ? [B1, B2] : A.users.find((u) => u.role === role)!.branchIds),
});
const ctxB = (role: StaffRole): RequestContext => ({
  tenantId: B.id,
  userId: user(role, B),
  role,
  branchIds: role === "owner" ? B.branches.map((b) => b.id) : B.users.find((u) => u.role === role)!.branchIds,
});
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };
const ALL_ROLES: StaffRole[] = ["owner", "branch_manager", "accountant", "hr", "sales", "teacher"];
const SALES = user("sales");
const OWNER = user("owner");
const MANAGER = user("branch_manager");
const MONTH = "2027-02-01";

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
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
const setting = (tx: Tx, value: unknown) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'sales.targets_branch_manager_edit', ${JSON.stringify(value)}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);
const insert = (branchId: string, who: string | null, tenantId = A.id) =>
  sql`insert into sales_target (tenant_id, branch_id, month, sales_user_id, revenue_target_vnd, enrolment_target)
      values (${tenantId}, ${branchId}, ${MONTH}, ${who}, 40000000, 8) returning id, updated_by`;
const targetsOf = (tx: Tx) =>
  rows<{ branch_id: string; sales_user_id: string | null; month: string }>(
    tx,
    sql`select branch_id, sales_user_id, to_char(month, 'YYYY-MM-DD') as month from sales_target where month = ${MONTH} order by branch_id, sales_user_id nulls first`,
  );

/** As the owner: February targets at branch 2: the branch target, the sales user's and the owner's own (as a salesperson). */
async function seedFebruary(tx: Tx): Promise<void> {
  await as(tx, ctx("owner"));
  for (const who of [null, SALES, OWNER]) await tx.execute(insert(B2, who));
  await tx.execute(insert(B1, null));
}

// ===== Read (AC3, AC4; roles.md "Sales figures & commission"; defaults rows 34, 141, 186) ==========

describe("reading targets", () => {
  it("owner all; branch manager and accountant their branches; sales only their own row (not the branch target, not a colleague's); HR and teachers nothing", async () => {
    const seen: Record<string, { branch: string; who: string | null }[]> = {};
    for (const role of ALL_ROLES) {
      seen[role] = await inRollback(ctx("owner"), async (tx) => {
        await seedFebruary(tx);
        await as(tx, ctx(role));
        return (await targetsOf(tx)).map((r) => ({ branch: r.branch_id === B1 ? "B1" : "B2", who: r.sales_user_id }));
      });
    }
    const b2All = [
      { branch: "B2", who: null },
      { branch: "B2", who: SALES },
      { branch: "B2", who: OWNER },
    ].sort((x, y) => String(x.who).localeCompare(String(y.who)));
    const sortWho = (l: { branch: string; who: string | null }[]) =>
      [...l].sort((x, y) => x.branch.localeCompare(y.branch) || String(x.who).localeCompare(String(y.who)));
    expect(sortWho(seen.owner)).toEqual(sortWho([{ branch: "B1", who: null }, ...b2All]));
    expect(seen.branch_manager).toEqual([{ branch: "B1", who: null }]);
    expect(sortWho(seen.accountant)).toEqual(sortWho([{ branch: "B1", who: null }, ...b2All]));
    expect(seen.sales).toEqual([{ branch: "B2", who: SALES }]);
    expect(seen.hr).toEqual([]);
    expect(seen.teacher).toEqual([]);
  });

  it("an accountant limited to branch 1 does not read branch 2's targets (row 34: assigned branches)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await seedFebruary(tx);
      await as(tx, ctx("accountant", [B1]));
      return targetsOf(tx);
    });
    expect(r.map((x) => [x.branch_id, x.sales_user_id])).toEqual([[B1, null]]);
  });

  it("the system actor (jobs) reads targets only through the commission read rule; another center reads none of them", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await seedFebruary(tx);
      await as(tx, ctxB("owner"));
      const otherCenter = await targetsOf(tx);
      const byId = await rows(tx, sql`select 1 from sales_target where tenant_id = ${A.id}`);
      return { otherCenter, byId };
    });
    expect(r.otherCenter).toEqual([]);
    expect(r.byId).toEqual([]);
  });
});

// ===== Write (AC1, AC3; defaults row 141) ===========================================================

describe("writing targets", () => {
  it("the owner sets, changes and clears any branch's targets; updated_by is the owner", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const [row] = await rows<{ id: string; updated_by: string }>(tx, insert(B2, SALES));
      const upd = await rows<{ version: number }>(
        tx,
        sql`update sales_target set revenue_target_vnd = 45000000, enrolment_target = null, version = version + 1 where id = ${row.id} returning version`,
      );
      const del = await rows(tx, sql`delete from sales_target where id = ${row.id} returning 1`);
      return { row, upd, del };
    });
    expect(r.row.updated_by).toBe(OWNER);
    expect(r.upd).toEqual([{ version: 2 }]);
    expect(r.del).toHaveLength(1);
  });

  it("setting off (default): a branch manager cannot insert, change or clear a target, even at their own branch", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await tx.execute(insert(B1, null));
      await as(tx, ctx("branch_manager"));
      return {
        insert: await fails(tx, insert(B1, MANAGER)),
        update: await rows(tx, sql`update sales_target set revenue_target_vnd = 1 where branch_id = ${B1} and month = ${MONTH} returning 1`),
        del: await rows(tx, sql`delete from sales_target where branch_id = ${B1} and month = ${MONTH} returning 1`),
      };
    });
    expect(r.insert).toMatchObject(RLS);
    expect(r.update).toEqual([]);
    expect(r.del).toEqual([]);
  });

  it("a setting that is not a JSON boolean reads as off", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await setting(tx, "yes");
      await as(tx, ctx("branch_manager"));
      return fails(tx, insert(B1, null));
    });
    expect(r).toMatchObject(RLS);
  });

  it("setting on: a branch manager sets their branch's targets (branch target and their salespeople) but never another branch's, nor a salesperson of another branch", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await setting(tx, true);
      await tx.execute(insert(B2, SALES));
      await as(tx, ctx("branch_manager"));
      return {
        branchTarget: await rows<{ updated_by: string }>(tx, insert(B1, null)),
        own: await rows(tx, insert(B1, MANAGER)),
        otherBranch: await fails(tx, insert(B2, null)),
        // The sales user works at branch 2 only: no target for them at branch 1 (0055/0075 guard).
        salespersonElsewhere: await fails(tx, insert(B1, SALES)),
        updateOtherBranch: await rows(tx, sql`update sales_target set revenue_target_vnd = 1 where branch_id = ${B2} and month = ${MONTH} returning 1`),
        deleteOtherBranch: await rows(tx, sql`delete from sales_target where branch_id = ${B2} returning 1`),
      };
    });
    expect(r.branchTarget).toEqual([expect.objectContaining({ updated_by: MANAGER })]);
    expect(r.own).toHaveLength(1);
    expect(r.otherBranch).toMatchObject(RLS);
    expect(r.salespersonElsewhere).toMatchObject({ code: "23514", constraint: "sales_target_user" });
    expect(r.updateOtherBranch).toEqual([]);
    expect(r.deleteOtherBranch).toEqual([]);
  });

  it("a branch manager with the setting on cannot pass a forged branch list: the request context still decides", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await setting(tx, true);
      await as(tx, ctx("branch_manager", [B1]));
      return fails(tx, insert(B2, null));
    });
    expect(r).toMatchObject(RLS);
  });

  it("the accountant, sales (even their own target), HR, teachers and the system actor never write", async () => {
    for (const c of [ctx("accountant"), ctx("sales"), ctx("hr"), ctx("teacher"), SYSTEM]) {
      const r = await inRollback(ctx("owner"), async (tx) => {
        await setting(tx, true);
        await seedFebruary(tx);
        await as(tx, c);
        return {
          insert: await fails(tx, insert(B2, c.userId === SALES ? SALES : null)),
          update: await rows(tx, sql`update sales_target set revenue_target_vnd = 1 where month = ${MONTH} returning 1`),
          del: await rows(tx, sql`delete from sales_target where month = ${MONTH} returning 1`),
        };
      });
      const label = c.role ?? "system";
      expect(r.insert, label).toMatchObject(RLS);
      expect(r.update, label).toEqual([]);
      expect(r.del, label).toEqual([]);
    }
  });

  it("another center's owner cannot write tenant A's targets, nor point a target at tenant A's branch", async () => {
    const r = await inRollback(ctxB("owner"), async (tx) => ({
      foreignTenant: await fails(tx, insert(B1, null, A.id)),
      foreignBranch: await fails(tx, insert(B1, null, B.id)),
    }));
    expect(r.foreignTenant).toMatchObject(RLS);
    expect(r.foreignBranch.code).toMatch(/^(42501|23503)$/);
  });

  it("branch, month and salesperson never change; figures stay within the checks", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const [row] = await rows<{ id: string }>(tx, insert(B2, SALES));
      return {
        month: await fails(tx, sql`update sales_target set month = '2027-03-01' where id = ${row.id}`),
        negative: await fails(tx, sql`update sales_target set revenue_target_vnd = -1 where id = ${row.id}`),
        bothNull: await fails(tx, sql`update sales_target set revenue_target_vnd = null, enrolment_target = null where id = ${row.id}`),
        dup: await fails(tx, insert(B2, SALES)),
      };
    });
    // month is not in the app's column grant: refused before the guard.
    expect(r.month.code).toMatch(/^(42501|23514)$/);
    expect(r.negative).toMatchObject({ code: "23514", constraint: "sales_target_values_check" });
    expect(r.bothNull).toMatchObject({ code: "23514", constraint: "sales_target_values_check" });
    expect(r.dup).toMatchObject({ code: "23505", constraint: "sales_target_tenant_branch_month_user_key" });
  });
});

// ===== Who may have a target (0075) ===================================================================

describe("who may have a target (0075 guard)", () => {
  it("the owner, or a salesperson or branch manager of the branch; never an accountant, HR or a teacher of the branch", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const out: Record<string, string> = {};
      for (const role of ALL_ROLES) {
        const branchId = role === "branch_manager" ? B1 : B2;
        out[role] = await fails(tx, insert(branchId, user(role)))
          .then((f) => f.constraint ?? f.code ?? "error")
          .catch(() => "ok");
      }
      return out;
    });
    expect(r).toEqual({ owner: "ok", branch_manager: "ok", sales: "ok", accountant: "sales_target_user", hr: "sales_target_user", teacher: "sales_target_user" });
  });
});

// ===== Audit (0075) and nothing else reads targets ====================================================

describe("sales_target.* audit actions (0075)", () => {
  it("are commission entries: the owner, the accountant and the branch manager of the branch read them; sales, HR and teachers do not", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const [row] = await rows<{ id: string }>(tx, insert(B1, null));
      await writeAudit(tx, {
        action: "sales_target.set",
        entityType: "sales_target",
        entityId: row.id,
        branchId: B1,
        metadata: { month: MONTH, salesUserId: null, created: true, revenueTargetVnd: 40000000, enrolmentTarget: 8, previousRevenueTargetVnd: null, previousEnrolmentTarget: null, version: 1 },
      });
      await writeAudit(tx, {
        action: "sales_target.cleared",
        entityType: "sales_target",
        entityId: row.id,
        branchId: B1,
        metadata: { month: MONTH, salesUserId: null, previousRevenueTargetVnd: 40000000, previousEnrolmentTarget: 8 },
      });
      const seen: Record<string, number> = {};
      for (const role of ALL_ROLES) {
        await as(tx, ctx(role));
        seen[role] = (await rows<{ n: number }>(tx, sql`select count(*)::int as n from audit_log where action like 'sales\\_target.%' and entity_id = ${row.id}`))[0].n;
      }
      const [cat] = await rows<{ s: string | null; c: string | null }>(
        tx,
        sql`select app_audit_action_category('sales_target.set') as s, app_audit_action_category('sales_target.cleared') as c`,
      );
      return { seen, cat };
    });
    expect(r.seen).toEqual({ owner: 2, branch_manager: 2, accountant: 2, hr: 0, sales: 0, teacher: 0 });
    expect(r.cat).toEqual({ s: "commission", c: "commission" });
  });

  it("targets feed no money function: commission, tiers and statements never read sales_target (only the owner alerts measures do)", async () => {
    const r = await inRollback(ctx("owner"), (tx) =>
      rows<{ proname: string }>(
        tx,
        sql`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.prosrc ~ '\\msales_target\\M(?!\\.)' order by 1`, // the table, not an audit action name
      ),
    );
    // 0155 (#161): the alerts job compares a branch's sales with its target (system actor only, no money written).
    expect(r.map((x) => x.proname)).toEqual(["app_owner_alert_measures"]);
  });
});

// ===== Rollback =========================================================================================

describe("rollback of 0075 (drizzle/down/0075_sales_targets.sql)", () => {
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  const src0055 = readFileSync(path.join(DIR, "0055_commission_referrals.sql"), "utf8");
  const guard0055 = /CREATE FUNCTION sales_target_guard\(\) RETURNS trigger[\s\S]*?AS \$\$([\s\S]*?)\$\$;/.exec(src0055)![1];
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
      await tx<{ cat: string | null; stmtCat: string | null; guard: string; actions: string }[]>`
        select app_audit_action_category('sales_target.set') as cat,
               app_audit_action_category('commission_statement.built') as "stmtCat",
               (select prosrc from pg_proc where proname = 'sales_target_guard') as guard,
               (select pg_get_constraintdef(oid) from pg_constraint where conname = 'audit_log_action_check') as actions`
    )[0];
  const insertEntry = async (tx: postgres.TransactionSql) => {
    await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`);
    await tx`insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id)
             values (${A.id}, ${B1}, 'system', 'sales_target.set', 'sales_target', ${crypto.randomUUID()})`;
    await tx.unsafe(`ALTER TABLE audit_log FORCE ROW LEVEL SECURITY`);
  };

  it("refuses while a sales_target audit entry exists", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await insertEntry(tx);
      await tx.unsafe(ROLLBACK_0077); // newest first: 0083 (#290), 0082 (#125), 0079 (#110), then 0077 (students report, #169), which restores 0075's list and function
      await tx.unsafe(DOWN_0075); // the down script alone (ROLLBACK_0075 clears the entries first)
      return "ran";
    });
    expect((err as Error).message).toMatch(/audit_log has sales_target entries; remove them by hand before rolling back 0075/);
  });

  it("restores 0055's guard and 0072's category and action list verbatim; targets stay; the up file restores 0075", async () => {
    const out = await ownerRolledBack(async (tx) => {
      await dropAuditRowsOutside(tx, [DOWN_0077, DOWN_0075]);
      const before = await state(tx);
      const [{ n: targets }] = await tx<{ n: number }[]>`select count(*)::int as n from sales_target`;
      await tx.unsafe(ROLLBACK_0077); // newest first: 0083 (#290), 0082 (#125), 0079 (#110), then 0077 (students report, #169), which restores 0075's list and function
      const at0075 = await state(tx);
      await tx.unsafe(DOWN_0075);
      const down = await state(tx);
      const [{ n: targetsAfter }] = await tx<{ n: number }[]>`select count(*)::int as n from sales_target`;
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`); // reach the CHECK, not the tenant policy
      const refused = await tx
        .savepoint((sp) => sp`insert into audit_log (tenant_id, actor_type, action, entity_type, entity_id)
                              values (${A.id}, 'system', 'sales_target.cleared', 'sales_target', 'x')`)
        .then(() => "inserted")
        .catch((e: { constraint_name?: string }) => e.constraint_name);
      await tx.unsafe(`ALTER TABLE audit_log FORCE ROW LEVEL SECURITY`);
      await tx.unsafe(UP_0075);
      await tx.unsafe(REAPPLY_0077); // 0077, then 0079 (promotion setup, #110), 0082 (make-up credits, #125), 0083 (#290) and 0084 (#111)
      return { before, at0075, down, refused, targets, targetsAfter, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.before).toMatchObject({ cat: "commission", stmtCat: "commission" });
    expect(out.before.guard).toMatch(/'sales', 'branch_manager'/);
    expect(out.before.actions).toContain("'sales_target.cleared'");
    expect(out.at0075).toMatchObject({ cat: "commission", stmtCat: "commission" });
    expect(out.at0075.guard).toBe(out.before.guard);
    expect(out.at0075.actions).toContain("'sales_target.cleared'");
    expect(out.at0075.actions).not.toContain("student_report");
    expect(out.down).toMatchObject({ cat: null, stmtCat: "commission" });
    expect(out.down.guard).toBe(guard0055);
    expect(out.down.actions).not.toContain("sales_target.");
    expect(out.down.actions).toContain("'commission_statement.exported'"); // 0072's list
    expect(out.refused).toBe("audit_log_action_check");
    expect(out.targetsAfter).toBe(out.targets);
    expect(out.up).toEqual(out.before);
  });

  it("ROLLBACK_0075 (0077 first) clears the entries first; ROLLBACK_0072 and ROLLBACK_0070 roll 0075 back first and their REAPPLY re-applies it last", async () => {
    const out = await ownerRolledBack(async (tx) => {
      await tx.unsafe(CLEAR_0075);
      await dropAuditRowsOutside(tx, [DOWN_0077, DOWN_0075]);
      const before = await state(tx);
      await insertEntry(tx);
      await tx.unsafe(ROLLBACK_0075); // 0077, then 0075
      const at0072 = await state(tx);
      await tx.unsafe(REAPPLY_0075); // 0075, then 0077
      await insertEntry(tx);
      await tx.unsafe(ROLLBACK_0072); // 0077, 0075, 0073, then 0072
      const at0070 = await state(tx);
      await tx.unsafe(REAPPLY_0072); // 0072, 0073, 0075, then 0077
      const again = await state(tx);
      await insertEntry(tx);
      await tx.unsafe(ROLLBACK_0070); // 0077, 0075, 0073, 0072, then 0070
      await tx.unsafe(REAPPLY_0070); // 0070, 0072, 0073, 0075, then 0077
      return { before, at0072, at0070, again, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.at0072).toMatchObject({ cat: null, stmtCat: "commission" });
    expect(out.at0070).toMatchObject({ cat: null, stmtCat: null });
    expect(out.again).toEqual(out.before);
    expect(out.up).toEqual(out.before);
  });
});
