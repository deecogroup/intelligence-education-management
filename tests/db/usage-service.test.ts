// The usage service and jobs (issue #182) against the seeded database as the APP role: the audit
// rule of recalculateUsageMonth (an ended month that changed, every manual run, never the daily
// refresh of the current month, never a count), the owner's read through getUsageSummary, the
// refusals (a month that has not started, a caller that is not the system actor, any role but the
// owner) and a center that is not active. Cases roll back; the job case recalculates idempotently.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { withSystemActor, withTenant } from "@/db/tenant";
import { countUsageTenant, recalculateUsageTenant } from "@/jobs/usage-count";
import { recalculateUsageMonth, tenantUsageMonth } from "@/features/usage/recalculate";
import { getUsageSummary } from "@/features/usage/summary";
import { listTenantUsage } from "@/features/usage/platform";
import { isForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const owner = A.users.find((u) => u.role === "owner")!;
const ownerCtx = { actorType: "user" as const, tenantId: A.id, userId: owner.id, role: "owner" as const, branchIds: A.branches.map((b) => b.id) };

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function asSystem<T>(tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withSystemActor(
    tenantId,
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
const audits = async (tx: Tx) =>
  (await tx.execute(sql`select actor_type, entity_type, entity_id, branch_id, data as metadata from audit_log where action = 'usage.recalculated' order by occurred_at, id`)) as unknown as {
    actor_type: string;
    entity_type: string;
    entity_id: string;
    branch_id: string | null;
    metadata: Record<string, unknown>;
  }[];

describe("recalculateUsageMonth", () => {
  it("scheduled run of an ended month that changed is audited with the month, trigger and number of changed branches, never a count", async () => {
    const out = await asSystem(A.id, async (tx) => {
      const first = await recalculateUsageMonth(tx, "2025-01", "schedule");
      const second = await recalculateUsageMonth(tx, "2025-01", "schedule");
      return { first, second, log: await audits(tx) };
    });
    expect(out.first.rows).toHaveLength(A.branches.length);
    expect(out.first.rows.every((r) => r.previousCount === null)).toBe(true);
    expect(out.first.changedBranchCount).toBe(A.branches.length);
    // A repeat stores the same counts: nothing changed, nothing more audited.
    expect(out.second.changedBranchCount).toBe(0);
    expect(out.log).toHaveLength(1);
    expect(out.log[0]).toMatchObject({ actor_type: "system", entity_type: "tenant", entity_id: A.id, branch_id: null });
    expect(out.log[0]!.metadata).toEqual({ month: "2025-01", trigger: "schedule", changedBranchCount: A.branches.length });
  });

  it("the scheduled refresh of the current month is not audited, even when it changed", async () => {
    const log = await asSystem(A.id, async (tx) => {
      await recalculateUsageMonth(tx, await tenantUsageMonth(tx, 0), "schedule");
      return audits(tx);
    });
    expect(log).toEqual([]);
  });

  it("a manual run is always audited, changed or not", async () => {
    const log = await asSystem(A.id, async (tx) => {
      const month = await tenantUsageMonth(tx, -1);
      await recalculateUsageMonth(tx, month, "manual");
      const again = await recalculateUsageMonth(tx, month, "manual");
      expect(again.changedBranchCount).toBe(0);
      return audits(tx);
    });
    expect(log).toHaveLength(2);
    expect(log.map((l) => l.metadata.trigger)).toEqual(["manual", "manual"]);
    expect(log[1]!.metadata.changedBranchCount).toBe(0);
  });

  it("refuses a month that has not started (22023) and a caller that is not the system actor (42501)", async () => {
    const future = await asSystem<{ cause?: { code?: string } }>(A.id, async (tx) => {
      const next = (await tx.execute(sql`select to_char(date_trunc('month', app_tenant_today()) + interval '1 month', 'YYYY-MM') as m`)) as unknown as { m: string }[];
      return recalculateUsageMonth(tx, next[0]!.m, "schedule").then(() => ({}), (e) => e as { cause?: { code?: string } });
    });
    // The failed statement aborts the transaction; the error carries the database's code.
    expect((future as { cause?: { code?: string } }).cause?.code).toBe("22023");
    const err = await withTenant(ownerCtx, (tx) => recalculateUsageMonth(tx, "2025-01", "manual"), app.db).then(() => ({} as { cause?: { code?: string } }), (e) => e as { cause?: { code?: string } });
    expect(err.cause?.code).toBe("42501");
  });

  it("rejects a malformed month before any query", async () => {
    await expect(asSystem(A.id, (tx) => recalculateUsageMonth(tx, "2025-1", "manual"))).rejects.toThrow(RangeError);
  });
});

describe("getUsageSummary", () => {
  it("shows the owner the seeded counts of both branches, totals adding up", async () => {
    const s = await withTenant(ownerCtx, (tx) => getUsageSummary(tx, ownerCtx), app.db);
    expect(s.months).toHaveLength(12);
    expect(s.months.at(-1)).toBe(s.currentMonth);
    expect(s.branches.map((b) => b.id).sort()).toEqual(A.branches.map((b) => b.id).sort());
    expect(s.lastCalculatedAt).not.toBeNull();
    for (const t of s.totals) expect(t.count).toBe(s.cells.filter((c) => c.month === t.month).reduce((n, c) => n + c.count, 0));
    expect(s.current.count).toBe(s.totals.at(-1)!.count);
  });

  it("refuses every other role before any query", async () => {
    for (const role of ["branch_manager", "accountant", "hr", "sales", "teacher"] as const) {
      const u = A.users.find((x) => x.role === role)!;
      const ctx = { actorType: "user" as const, tenantId: A.id, userId: u.id, role, branchIds: u.branchIds };
      const denied = await withTenant(ctx, (tx) => getUsageSummary(tx, ctx).then(() => false, (e) => isForbiddenError(e)), app.db);
      expect(denied, role).toBe(true);
    }
  });

  it("never mixes centers: the other center's owner sees only its own branches", async () => {
    const o = B.users.find((u) => u.role === "owner")!;
    const ctx = { actorType: "user" as const, tenantId: B.id, userId: o.id, role: "owner" as const, branchIds: B.branches.map((b) => b.id) };
    const s = await withTenant(ctx, (tx) => getUsageSummary(tx, ctx), app.db);
    expect(s.branches.map((b) => b.id).sort()).toEqual(B.branches.map((b) => b.id).sort());
  });
});

describe("jobs and the platform read", () => {
  it("the daily job recalculates the previous and the current month of a center, idempotently", async () => {
    const r = await countUsageTenant(A.id, { db: app.db });
    expect(r).toEqual({ tenants: 1, months: 2, changedBranchRows: 0 });
  });

  it("a center that is not active is skipped, by the daily job, the manual job and the platform read", async () => {
    const none = "00000000-0000-4000-8000-00000000dead";
    expect(await countUsageTenant(none, { db: app.db })).toEqual({ tenants: 0, months: 0, changedBranchRows: 0 });
    expect(await recalculateUsageTenant(none, "2025-01", "manual", { db: app.db })).toBe(false);
    expect(await listTenantUsage(none, 12, { db: app.db })).toEqual([]);
  });

  it("the platform read gives the same figures as the owner sees, with the subdomain", async () => {
    const [summary, rows] = await Promise.all([withTenant(ownerCtx, (tx) => getUsageSummary(tx, ownerCtx), app.db), listTenantUsage(A.id, 12, { db: app.db })]);
    expect(rows).toHaveLength(12 * A.branches.length);
    expect(new Set(rows.map((r) => r.subdomain))).toEqual(new Set([A.subdomain]));
    for (const t of summary.totals) expect(rows.find((r) => r.month === t.month)!.centerTotal).toBe(t.count);
  });
});
