// Owner alerts, schema part (issue #161, drizzle/0155_owner_alerts.sql; defaults rows 72 and 388-390;
// architecture.md §4 "Migrated: owner alerts (#161)"): owner_alert is written by the system actor only,
// one open alert per center, kind and branch; the insert notifies the owner and the branch's managers
// (and its accountants when the alert says so); who reads which alert; app_owner_alert_measures is the
// alerts job's alone; the system actor still reads neither discount requests nor payroll periods
// directly; rollback. Rolled-back transactions on the seeded database as the APP role (the owner role
// for the notification counts and the rollback). Fixtures are generated and obviously fake.
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0154, ROLLBACK_0154 } from "./rollback-0154";
import { DOWN_0155, REAPPLY_0155, ROLLBACK_0155, UP_0155 } from "./rollback-0155";
import { REAPPLY_0156, ROLLBACK_0156 } from "./rollback-0156";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
type Tenant = (typeof SEED_TENANTS)[number];
const staff = (role: StaffRole, t: Tenant = A): RequestContext => {
  const u = t.users.find((x) => x.role === role)!;
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
};
const system = (t: Tenant = A): RequestContext => ({ tenantId: t.id, actorType: "system", userId: null, role: null, branchIds: t.branches.map((b) => b.id) });

let app: { db: Db; close: () => Promise<void> };
let owner: postgres.Sql;
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
});
afterAll(async () => {
  await app?.close();
  await owner?.end();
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
    const err = e as { message: string; cause?: { message: string; code?: string; constraint_name?: string } };
    const c = (err.cause ?? err) as { message: string; code?: string; constraint_name?: string };
    return { code: c.code, constraint: c.constraint_name, message: c.message };
  }
  throw new Error("expected the statement to fail");
}
// A kind the seed does not open, so each test starts from no open alert of that kind.
const open = (tx: Tx, branchId: string | null, kind = branchId ? "overdue_high" : "approvals_waiting", accountantVisible = false) =>
  rows<{ id: string }>(
    tx,
    sql`insert into owner_alert (tenant_id, branch_id, kind, opened_on, last_seen_on, accountant_visible)
        values (${A.id}, ${branchId}, ${kind}, '2026-12-01', '2026-12-01', ${accountantVisible}) returning id::text as id`,
  ).then((r) => r[0].id);

describe("owner_alert writes (system actor only, once per condition)", () => {
  it("the seed opened one class alert per branch and the approvals alert in every center", async () => {
    for (const t of [A, B]) {
      const r = await inRollback(system(t), (tx) =>
        rows<{ kind: string; branch_id: string | null }>(tx, sql`select kind, branch_id::text from owner_alert where cleared_at is null order by kind, branch_id`),
      );
      expect(r.map((x) => x.kind).sort()).toEqual(["approvals_waiting", "class_under_minimum", "class_under_minimum"]);
    }
  });

  it("refuses a second open alert of the same kind and branch, allows one after it cleared", async () => {
    const out = await inRollback(system(), async (tx) => {
      const id = await open(tx, B1);
      const dup = await fails(tx, sql`insert into owner_alert (tenant_id, branch_id, kind, opened_on, last_seen_on) values (${A.id}, ${B1}, 'overdue_high', '2026-12-02', '2026-12-02')`);
      const other = await open(tx, B2); // another branch: its own condition
      await tx.execute(sql`update owner_alert set last_seen_on = '2026-12-03', cleared_on = '2026-12-04', clear_reason = 'condition_ended' where id = ${id}::uuid`);
      const again = await open(tx, B1);
      const center = await fails(tx, sql`insert into owner_alert (tenant_id, branch_id, kind, opened_on, last_seen_on) values (${A.id}, null, 'approvals_waiting', '2026-12-02', '2026-12-02')`);
      return { dup, other, again, center };
    });
    expect(out.dup.constraint).toBe("owner_alert_tenant_open_branch_key");
    expect(out.other).toMatch(/^[0-9a-f-]{36}$/);
    expect(out.again).toMatch(/^[0-9a-f-]{36}$/);
    expect(out.center.constraint).toBe("owner_alert_tenant_open_center_key"); // the seed's approvals alert is open
  });

  it("checks shape: the center kind has no branch, branch kinds have one, a cleared alert is final", async () => {
    const out = await inRollback(system(), async (tx) => {
      const noBranch = await fails(tx, sql`insert into owner_alert (tenant_id, branch_id, kind, opened_on, last_seen_on) values (${A.id}, null, 'leavers_spike', '2026-12-01', '2026-12-01')`);
      const withBranch = await fails(tx, sql`insert into owner_alert (tenant_id, branch_id, kind, opened_on, last_seen_on) values (${A.id}, ${B1}, 'approvals_waiting', '2026-12-01', '2026-12-01')`);
      const clearedInsert = await fails(
        tx,
        sql`insert into owner_alert (tenant_id, branch_id, kind, opened_on, last_seen_on, cleared_on, cleared_at, clear_reason)
            values (${A.id}, ${B1}, 'leavers_spike', '2026-12-01', '2026-12-01', '2026-12-02', now(), 'condition_ended')`,
      );
      const id = await open(tx, B1);
      const moved = await fails(tx, sql`update owner_alert set opened_on = '2026-11-01' where id = ${id}::uuid`);
      await tx.execute(sql`update owner_alert set cleared_on = '2026-12-02', clear_reason = 'turned_off' where id = ${id}::uuid`);
      const [row] = await rows<{ cleared_at: string | null }>(tx, sql`select cleared_at::text from owner_alert where id = ${id}::uuid`);
      const reopened = await fails(tx, sql`update owner_alert set last_seen_on = '2026-12-05' where id = ${id}::uuid`);
      const deleted = await rows<{ id: string }>(tx, sql`delete from owner_alert where id = ${id}::uuid returning id`).catch((e: Error) => e);
      return { noBranch, withBranch, clearedInsert, moved, clearedAt: row.cleared_at, reopened, deleted };
    });
    expect(out.noBranch.constraint).toBe("owner_alert_branch_check");
    expect(out.withBranch.constraint).toBe("owner_alert_branch_check");
    expect(out.clearedInsert.constraint).toBe("owner_alert_opened");
    expect(out.moved.message).toMatch(/column "opened_on"|permission denied/);
    expect(out.clearedAt).not.toBeNull();
    expect(out.reopened.constraint).toBe("owner_alert_final");
    expect(out.deleted).toBeInstanceOf(Error); // no DELETE grant
  });

  it("no signed-in user writes an alert, not even the owner", async () => {
    for (const role of ["owner", "branch_manager", "accountant"] as const) {
      const f = await inRollback(staff(role), (tx) =>
        fails(tx, sql`insert into owner_alert (tenant_id, branch_id, kind, opened_on, last_seen_on) values (${A.id}, ${B1}, 'overdue_high', '2026-12-01', '2026-12-01')`),
      );
      expect(f.code).toBe("42501");
      const u = await inRollback(staff(role), (tx) =>
        rows<{ id: string }>(tx, sql`update owner_alert set last_seen_on = last_seen_on where kind = 'class_under_minimum' returning id`),
      );
      expect(u).toEqual([]);
    }
  });

  it("a job of center B writes nothing into center A", async () => {
    const f = await inRollback(system(B), (tx) =>
      fails(tx, sql`insert into owner_alert (tenant_id, branch_id, kind, opened_on, last_seen_on) values (${A.id}, ${B1}, 'overdue_high', '2026-12-01', '2026-12-01')`),
    );
    expect(f.code).toBe("42501");
  });
});

describe("who reads an alert", () => {
  const visible = (c: RequestContext, accountantVisible = false) =>
    inRollback(system(), async (tx) => {
      const b1 = await open(tx, B1, "overdue_high", accountantVisible);
      const b2 = await open(tx, B2, "overdue_high", accountantVisible);
      await setRequestContext(tx, c);
      const seen = await rows<{ id: string; kind: string }>(tx, sql`select id::text, kind from owner_alert where cleared_at is null`);
      return {
        b1: seen.some((r) => r.id === b1),
        b2: seen.some((r) => r.id === b2),
        center: seen.some((r) => r.kind === "approvals_waiting"),
      };
    });

  it("the owner reads every alert, the center one included", async () => {
    expect(await visible(staff("owner"))).toEqual({ b1: true, b2: true, center: true });
  });
  it("a branch manager reads the alerts of their branches only, never the center one", async () => {
    const bm = staff("branch_manager");
    expect(bm.branchIds).toEqual([B1]);
    expect(await visible(bm)).toEqual({ b1: true, b2: false, center: false });
  });
  it("an accountant reads nothing unless the alert says the owner allows it, then their branches only", async () => {
    const acc = staff("accountant");
    expect(await visible(acc)).toEqual({ b1: false, b2: false, center: false });
    expect(await visible(acc, true)).toEqual({ b1: acc.branchIds.includes(B1), b2: acc.branchIds.includes(B2), center: false });
  });
  it("HR, sales and teachers read none", async () => {
    for (const role of ["hr", "sales", "teacher"] as const) {
      const u = A.users.find((x) => x.role === role);
      if (!u) continue;
      expect(await visible(staff(role), true)).toEqual({ b1: false, b2: false, center: false });
    }
  });
  it("center B's owner reads none of center A's alerts", async () => {
    const r = await inRollback(staff("owner", B), (tx) => rows<{ n: number }>(tx, sql`select count(*)::int as n from owner_alert where tenant_id = ${A.id}`));
    expect(r[0].n).toBe(0);
  });
});

describe("notifications of an opened alert", () => {
  async function recipients(fn: (tx: postgres.TransactionSql) => Promise<void>): Promise<Record<string, string[]>> {
    let out: Record<string, string[]> = {};
    await owner
      .begin(async (tx) => {
        await tx`select set_config('app.tenant_id', ${A.id}, true), set_config('app.actor_type', 'system', true),
                        set_config('app.user_id', '', true), set_config('app.role', '', true),
                        set_config('app.branch_ids', ${A.branches.map((b) => b.id).join(",")}, true)`;
        await tx`alter table notification no force row level security`;
        await tx`delete from notification where entity_type = 'owner_alert'`;
        await fn(tx);
        const r = await tx<{ kind: string; role: string; n: number }[]>`
          select o.kind || ':' || coalesce(o.branch_id::text, 'center') as kind, u.role, count(*)::int as n
            from notification n
            join owner_alert o on o.tenant_id = n.tenant_id and o.id = n.entity_id
            join app_user u on u.tenant_id = n.tenant_id and u.id = n.recipient_user_id
           where n.entity_type = 'owner_alert' and n.kind = 'owner_alert.opened'
           group by 1, 2 order by 1, 2`;
        out = Object.fromEntries([...new Set(r.map((x) => x.kind))].map((k) => [k, r.filter((x) => x.kind === k).flatMap((x) => Array(x.n).fill(x.role))]));
        throw new Rollback();
      })
      .catch((e) => {
        if (!(e instanceof Rollback)) throw e;
      });
    return out;
  }
  const ins = (tx: postgres.TransactionSql, branchId: string | null, kind: string, accountantVisible = false) =>
    tx`insert into owner_alert (tenant_id, branch_id, kind, opened_on, last_seen_on, accountant_visible)
       values (${A.id}, ${branchId}, ${kind}, '2026-12-01', '2026-12-01', ${accountantVisible})`;
  const activeAt = (role: StaffRole, branchId: string) => A.users.filter((u) => u.role === role && u.branchIds.includes(branchId)).length;

  it("a branch alert goes once to each active owner and each active branch manager of that branch", async () => {
    const r = await recipients(async (tx) => {
      await ins(tx, B1, "overdue_high");
    });
    const owners = A.users.filter((u) => u.role === "owner").length;
    expect(r[`overdue_high:${B1}`]?.filter((x) => x === "owner")).toHaveLength(owners);
    expect(r[`overdue_high:${B1}`]?.filter((x) => x === "branch_manager")).toHaveLength(activeAt("branch_manager", B1));
    expect(r[`overdue_high:${B1}`]).not.toContain("accountant");
    expect(r[`overdue_high:${B1}`]).not.toContain("hr");
    expect(r[`overdue_high:${B1}`]).not.toContain("sales");
    expect(r[`overdue_high:${B1}`]).not.toContain("teacher");
  });
  it("the branch's accountants only when the alert says the owner allows it", async () => {
    const r = await recipients(async (tx) => {
      await ins(tx, B1, "leavers_spike", true);
    });
    expect(r[`leavers_spike:${B1}`]?.filter((x) => x === "accountant")).toHaveLength(activeAt("accountant", B1));
  });
  it("the center alert goes to the owner only; clearing and later days notify nobody", async () => {
    const r = await recipients(async (tx) => {
      await tx`update owner_alert set cleared_on = app_tenant_today(), clear_reason = 'condition_ended' where kind = 'approvals_waiting' and cleared_at is null`;
      await ins(tx, null, "approvals_waiting");
      await tx`update owner_alert set last_seen_on = '2026-12-02' where kind = 'approvals_waiting' and cleared_at is null`;
    });
    expect(new Set(r["approvals_waiting:center"])).toEqual(new Set(["owner"]));
    expect(Object.keys(r)).toEqual(["approvals_waiting:center"]);
  });
});

describe("app_owner_alert_measures", () => {
  it("is the alerts job's alone: every signed-in role is refused", async () => {
    for (const role of ["owner", "branch_manager", "accountant"] as const) {
      const f = await inRollback(staff(role), (tx) => fails(tx, sql`select * from app_owner_alert_measures(null, 14)`));
      expect(f.constraint).toBe("owner_alert_measures_actor");
    }
  });
  it("returns one row per active branch and one center row, for the job's center only", async () => {
    const r = await inRollback(system(), (tx) =>
      rows<{ branch_id: string | null; approvals_waiting: number | null; classes_under_minimum: number | null; sales_month_vnd: string | null }>(
        tx,
        sql`select branch_id::text, approvals_waiting, classes_under_minimum, sales_month_vnd from app_owner_alert_measures(null, 14)`,
      ),
    );
    expect(r.map((x) => x.branch_id).sort()).toEqual([...A.branches.map((b) => b.id)].sort().concat([null as unknown as string]).sort());
    const center = r.find((x) => x.branch_id === null)!;
    expect(center.approvals_waiting).toBeGreaterThan(0);
    expect(center.classes_under_minimum).toBeNull();
    for (const b of r.filter((x) => x.branch_id !== null)) {
      expect(b.approvals_waiting).toBeNull();
      expect(b.classes_under_minimum).toBeGreaterThanOrEqual(0);
    }
  });
  it("refuses a days-ahead outside 0 to 366", async () => {
    const f = await inRollback(system(), (tx) => fails(tx, sql`select * from app_owner_alert_measures(null, 400)`));
    expect(f.code).toBe("22023");
  });
  it("the system actor still reads neither discount requests nor payroll periods directly", async () => {
    const r = await inRollback(system(), async (tx) => ({
      d: (await rows<{ n: number }>(tx, sql`select count(*)::int as n from discount_request`))[0].n,
      p: (await rows<{ n: number }>(tx, sql`select count(*)::int as n from payroll_period`))[0].n,
    }));
    expect(r).toEqual({ d: 0, p: 0 });
  });
});

describe("rollback of 0155", () => {
  async function ownerRolledBack<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
    let out: T | undefined;
    await owner
      .begin(async (tx) => {
        await tx`select set_config('app.tenant_id', ${A.id}, true)`;
        out = await fn(tx);
        throw new Rollback();
      })
      .catch((e) => {
        if (!(e instanceof Rollback)) throw e;
      });
    return out as T;
  }
  const state = async (tx: postgres.TransactionSql) => ({
    table: (await tx`select to_regclass('public.owner_alert') is not null as t`)[0].t as boolean,
    functions: (await tx`select count(*)::int as n from pg_proc where proname in
                         ('app_owner_alert_measures', 'app_can_write_owner_alert', 'owner_alert_guard', 'owner_alert_notify')`)[0].n as number,
    payrollRoles: (await tx`select roles::text as r from pg_policies where tablename = 'payroll_period' and policyname = 'payroll_period_select'`)[0].r as string,
    twin: (await tx`select count(*)::int as n from pg_policies where tablename = 'payroll_period' and policyname = 'payroll_period_owner_select'`)[0].n as number,
    kinds: (await tx`select pg_get_constraintdef(oid) as d from pg_constraint where conname = 'notification_kind_check'`)[0].d as string,
  });

  it("drops the table, functions and twins, restores 0154's state, and the up file re-applies it", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      await tx.unsafe(ROLLBACK_0155);
      const down = await state(tx);
      await tx.unsafe(REAPPLY_0155);
      return { before, down, up: await state(tx) };
    });
    expect(out.before).toMatchObject({ table: true, functions: 4, payrollRoles: "{iem_app}", twin: 1 });
    expect(out.before.kinds).toContain("owner_alert.opened");
    expect(out.down).toMatchObject({ table: false, functions: 0, payrollRoles: "{public}", twin: 0 });
    expect(out.down.kinds).not.toContain("owner_alert.opened");
    expect(out.up).toEqual(out.before);
  });

  it("chains: ROLLBACK_0154 rolls 0155 back first and REAPPLY_0154 re-applies it last", () => {
    expect(ROLLBACK_0154.startsWith(ROLLBACK_0155)).toBe(true);
    expect(REAPPLY_0154.endsWith(REAPPLY_0155)).toBe(true);
    // 0156 (portal sign-in index, #158) is newer: rolled back first, re-applied last.
    expect(ROLLBACK_0155).toBe(`SET CONSTRAINTS ALL IMMEDIATE;\n${ROLLBACK_0156}\n${DOWN_0155}`);
    expect(REAPPLY_0155).toBe(`${UP_0155}\n${REAPPLY_0156}`);
  });
});
