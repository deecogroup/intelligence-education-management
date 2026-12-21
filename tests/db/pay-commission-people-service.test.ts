// Pay and commission per person, service (issue #414, migration 0157; defaults rows 400, 401), as
// the APP role with the seed (pay: 2020-01 approved parts, 2020-02 drafts; one teacher has parts at
// both branches in 2020-01). Every case rolls back.
// * Who: sales and teachers ForbiddenError before any read; HR gets the pay panel and
//   `commission: null`; the settings take a panel away from a role (no 403); the owner always.
// * Payload: no person id (teacher id or user id) anywhere in what the page receives.
// * Audit: one view entry per branch per panel shown, months and counts only.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { getPayCommissionPeople, payCommissionPeopleAccess, recordPayCommissionPeopleView } from "@/features/finance-reports/pay-commission-people-service";
import { getPayCommissionReport } from "@/features/finance-reports/pay-commission-service";
import type { StaffContext } from "@/lib/auth/session";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, branchIds?: string[]): StaffContext => ({
  actorType: "user",
  tenantId: A.id,
  userId: user(role).id,
  role,
  branchIds: branchIds ?? (role === "owner" ? [B1, B2] : user(role).branchIds),
});
const P = A.records.pay;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: StaffContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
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
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
const q = (branchIds: string[], from = "2020-01", to = "2020-02") => ({ branchIds, from, to });
/** As the owner role inside the app transaction: 0015 lets only the owner write tenant_setting. */
const putSetting = (tx: Tx, key: string, value: unknown) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);

describe("who sees the panels (#414; defaults row 400)", () => {
  it("sales and teachers are refused before any read, with or without branches", async () => {
    for (const role of ["sales", "teacher"] as const)
      for (const branchIds of [[B1], []])
        await inRollback(ctx(role), async (tx) => {
          await expect(getPayCommissionPeople(tx, ctx(role), q(branchIds))).rejects.toBeInstanceOf(ForbiddenError);
        });
  });

  it("by default: owner, branch manager and accountant get both panels, HR the pay panel only", async () => {
    const got: Record<string, { pay: boolean; commission: boolean }> = {};
    for (const role of ["owner", "branch_manager", "accountant", "hr"] as const) {
      const c = ctx(role);
      const r = await inRollback(c, (tx) => getPayCommissionPeople(tx, c, q(c.branchIds)));
      got[role] = { pay: r.pay !== null, commission: r.commission !== null };
    }
    expect(got).toEqual({
      owner: { pay: true, commission: true },
      branch_manager: { pay: true, commission: true },
      accountant: { pay: true, commission: true },
      hr: { pay: true, commission: false },
    });
  });

  it("the settings take a panel away from a role without a refusal; the owner keeps both", async () => {
    const run = (role: StaffRole) =>
      inRollback(ctx("owner"), async (tx) => {
        await putSetting(tx, "pay.report_people_roles", ["hr"]);
        await putSetting(tx, "commission.report_people_roles", []);
        const c = ctx(role);
        await setRequestContext(tx, c);
        return { access: await payCommissionPeopleAccess(tx, c), people: await getPayCommissionPeople(tx, c, q(c.branchIds)) };
      });
    const owner = await run("owner");
    expect({ pay: owner.people.pay !== null, commission: owner.people.commission !== null }).toEqual({ pay: true, commission: true });
    for (const role of ["branch_manager", "accountant"] as const) {
      const r = await run(role);
      expect(r.access, role).toEqual({ pay: false, commission: false });
      expect({ pay: r.people.pay, commission: r.people.commission }, role).toEqual({ pay: null, commission: null });
    }
    const hr = await run("hr");
    expect(hr.access).toEqual({ pay: true, commission: false });
    expect(hr.people.pay).not.toBeNull();
  });
});

describe("figures and payload (#414)", () => {
  it("the owner's panels add up to the report's approved and provisional totals, ranked by approved", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => ({
      people: await getPayCommissionPeople(tx, ctx("owner"), q([B1, B2])),
      report: await getPayCommissionReport(tx, ctx("owner"), q([B1, B2])),
    }));
    const pay = r.people.pay!;
    expect(pay.totalApprovedVnd).toBe(r.report.pay.total.approvedVnd);
    expect(pay.totalProvisionalVnd).toBe(r.report.pay.total.draftVnd);
    expect(pay.personCount).toBe(new Set(P.statements.map((s) => s.teacherId)).size);
    expect(pay.all.map((p) => p.approvedVnd)).toEqual([...pay.all.map((p) => p.approvedVnd)].sort((a, b) => b - a));
    const commission = r.people.commission!;
    expect(commission.totalApprovedVnd).toBe(r.report.commission!.total.approvedVnd);
    expect(commission.totalProvisionalVnd).toBe(r.report.commission!.total.provisionalVnd);
  });

  it("a branch manager's panel holds only their branch's parts", async () => {
    const c = ctx("branch_manager");
    const r = await inRollback(c, async (tx) => ({ people: await getPayCommissionPeople(tx, c, q(c.branchIds)), report: await getPayCommissionReport(tx, c, q(c.branchIds)) }));
    expect(c.branchIds).toEqual([B1]);
    expect(r.people.pay!.totalApprovedVnd).toBe(r.report.pay.total.approvedVnd);
    expect(r.people.pay!.personCount).toBe(new Set(P.statements.filter((s) => s.branchId === B1).map((s) => s.teacherId)).size);
    await inRollback(c, async (tx) => {
      await expect(getPayCommissionPeople(tx, c, q([B2]))).rejects.toBeInstanceOf(ForbiddenError);
    });
  });

  it("carries no teacher id or user id, only names, ranks and figures", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => ({
      people: await getPayCommissionPeople(tx, ctx("owner"), q([B1, B2]), 1),
      ids: await rows<{ id: string }>(tx, sql`select id from teacher union all select id from app_user`),
    }));
    const text = JSON.stringify({ pay: r.people.pay, commission: r.people.commission });
    for (const { id } of r.ids) expect(text).not.toContain(id);
    expect(r.people.pay!.top).toHaveLength(1);
    expect(r.people.pay!.rest!.count).toBe(r.people.pay!.personCount - 1);
  });
});

describe("view audit (#414; defaults row 401)", () => {
  it("writes one entry per branch per panel shown, months and counts only; HR writes no commission entry", async () => {
    const run = (role: StaffRole) =>
      inRollback(ctx(role), async (tx) => {
        const c = ctx(role);
        const people = await getPayCommissionPeople(tx, c, q(c.branchIds));
        await recordPayCommissionPeopleView(tx, people);
        return {
          people,
          entries: await rows<{ action: string; branch_id: string; entity_id: string; data: Record<string, unknown> }>(
            tx,
            sql`select action, branch_id, entity_id, data from audit_log
                 where action in ('pay_report.people_viewed', 'commission_report.people_viewed') and actor_user_id = ${c.userId}
                 order by action, branch_id`,
          ),
        };
      });
    const owner = await run("owner");
    expect(owner.entries.map((e) => [e.action, e.branch_id])).toEqual(
      ["commission_report.people_viewed", "pay_report.people_viewed"].flatMap((a) => [B1, B2].sort().map((b) => [a, b])),
    );
    for (const e of owner.entries) {
      expect(e.entity_id).toBe(e.branch_id);
      const panel = e.action === "pay_report.people_viewed" ? owner.people.pay! : owner.people.commission!;
      expect(e.data).toEqual({ month: "2020-01", toMonth: "2020-02", rows: panel.personCount, branchCount: 2 });
    }
    const hr = await run("hr");
    expect(new Set(hr.entries.map((e) => e.action))).toEqual(new Set(["pay_report.people_viewed"]));
  });
});
