// Owner branch comparison (issue #160), end to end as the APP role (or the table owner for fixtures) with fake data. Every case
// runs in a rolled-back transaction; nothing is committed.
// * The comparison's rows equal the money and students tabs' own figures for the same month (one month read, not thirteen).
// * Who: owner both branches; branch manager and accountant get their branches only and ForbiddenError for another; HR, sales
//   and teachers are refused before any query; no row, name or amount of another branch or center appears.
// * The Excel file: one `finance_report.exported` per branch (`owner_comparison`, no amounts), nothing for a refused call.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { COMPARE_FIGURES } from "@/features/owner-overview/compare-figures";
import { buildComparisonFile, comparisonOf, getComparisonFlows } from "@/features/owner-overview/compare-service";
import { makeCompareExportLabels } from "@/features/owner-overview/compare-labels";
import { buildMoneyOverview } from "@/features/owner-overview/money-model";
import { getOverviewEarned, getOverviewFlows } from "@/features/owner-overview/money-service";
import { overviewMonths } from "@/features/owner-overview/params";
import { buildStudentsOverview } from "@/features/owner-overview/students-model";
import { attendanceRate, buildTeachingOverview, consentRate, fillRate, roomUsage, sameDayReportRate } from "@/features/owner-overview/teaching-model";
import { getOverviewParents, getOverviewTeaching } from "@/features/owner-overview/teaching-service";
import { getOverviewGrowth, getOverviewStudents } from "@/features/owner-overview/students-service";
import type { StaffContext } from "@/lib/auth/session";
import { ForbiddenError } from "@/lib/permissions/map";
import vi from "../../messages/vi.json";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, t = A): StaffContext => ({
  actorType: "user",
  tenantId: t.id,
  userId: user(role, t).id,
  role,
  branchIds: role === "owner" ? t.branches.map((b) => b.id) : user(role, t).branchIds,
});
const STARTERS = A.records.courses.find((c) => c.billingUnit === "sessions" && c.branchIds.includes(B1) && c.branchIds.includes(B2))!;
const OWNER = ctx("owner");
const M = "2026-02";
const CURRENT = "2026-12";
const NAMES = Object.fromEntries(A.branches.map((b) => [b.id, b.name]));

let app: { db: Db; close: () => Promise<void> };
let owner: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 4 });
  owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
  await owner?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: StaffContext, fn: (tx: Tx) => Promise<T>, viaOwner = false): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
    async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    },
    viaOwner ? owner.db : app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
const forbidden = async (p: Promise<unknown>) => {
  await expect(p).rejects.toBeInstanceOf(ForbiddenError);
};

let seq = 0;
async function enrolAt(tx: Tx, branchId: string, start: string) {
  const code = `OC-${++seq}-${Date.now().toString(36)}`;
  const [s] = await rows<{ id: string }>(tx, sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${branchId}, ${code}, ${`Học Viên So Sánh ${code} (Mẫu)`}) returning id`);
  await tx.execute(sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, end_date, sessions_purchased, status) values (${A.id}, ${branchId}, ${s.id}, ${STARTERS.id}, ${start}::date, null, 10, 'active')`);
}

const q = (branchIds: string[], month = M) => ({ branchIds, month });
const valuesOf = (c: ReturnType<typeof comparisonOf>, branchId: string) => c.rows.find((r) => r.branchId === branchId)!.values;

describe("the comparison equals the tabs it links to", () => {
  it("every figure of every branch is the money tab's or the students tab's own figure for the same month", async () => {
    await inRollback(OWNER, async (tx) => {
      // Three active students at branch 1 and one at branch 2 in the month, so the figures are not all zero.
      for (const b of [B1, B1, B1, B2]) await enrolAt(tx, b, "2026-02-03");
      const branches = A.branches.map((b) => ({ id: b.id, name: b.name }));
      const flows = await getComparisonFlows(tx, OWNER, q([B1, B2]));
      const c = comparisonOf(flows, { month: M, currentMonth: CURRENT, branches });

      const months = overviewMonths(M);
      const [earned, moneyFlows, students, growth] = await Promise.all([getOverviewEarned(tx, OWNER, q([B1, B2])), getOverviewFlows(tx, OWNER, q([B1, B2])), getOverviewStudents(tx, OWNER, q([B1, B2])), getOverviewGrowth(tx, OWNER, q([B1, B2]))]);
      const money = buildMoneyOverview({ month: M, currentMonth: CURRENT, branches, earned, flows: moneyFlows });
      const overview = buildStudentsOverview({ month: M, currentMonth: CURRENT, months, branches, students, growth, earned });
      const mm = money.months.find((m) => m.month === M)!;
      const sm = overview.months.find((m) => m.month === M)!;
      for (const id of [B1, B2]) {
        const v = valuesOf(c, id);
        expect(v.earnedVnd).toBe(mm.byBranch[id].earnedVnd);
        expect(v.collectedVnd).toBe(mm.byBranch[id].collectedVnd);
        expect(v.receivedNotEarnedVnd).toBe(mm.byBranch[id].receivedNotEarnedVnd);
        expect(v.outstandingVnd).toBe(mm.byBranch[id].outstandingVnd);
        expect(v.refundVnd).toBe(mm.byBranch[id].refundVnd);
        expect(v.discountVnd).toBe(mm.byBranch[id].discountVnd);
        expect(v.overdueVnd).toBe(money.overdue.byBranch[id].total.amountVnd);
        expect(v.active).toBe(sm.byBranch[id].active);
        expect(v.new).toBe(sm.byBranch[id].newCount);
        expect(v.left).toBe(sm.byBranch[id].leftCount);
        expect(v.leads).toBe(sm.byBranch[id].leads);
      }
      expect(valuesOf(c, B1).active as number).toBeGreaterThanOrEqual(3);
      expect(c.drills[B1].active).toContain(`branch=${B1}`);
    }, true);
  });

  it("the ten teaching and parents figures of every branch are the teaching tab's own figures for the same month (#158)", async () => {
    await inRollback(OWNER, async (tx) => {
      for (const b of [B1, B2]) await enrolAt(tx, b, "2026-02-03");
      const branches = A.branches.map((b) => ({ id: b.id, name: b.name }));
      const flows = await getComparisonFlows(tx, OWNER, q([B1, B2]));
      const c = comparisonOf(flows, { month: M, currentMonth: CURRENT, branches });
      const [teaching, parents] = await Promise.all([getOverviewTeaching(tx, OWNER, q([B1, B2])), getOverviewParents(tx, OWNER, q([B1, B2]))]);
      const overview = buildTeachingOverview({ month: M, currentMonth: CURRENT, months: overviewMonths(M), branches, teaching, parents });
      const tm = overview.months.find((m) => m.month === M)!;
      for (const id of [B1, B2]) {
        const v = valuesOf(c, id);
        const f = tm.byBranch[id];
        expect(v.fillRate).toBe(fillRate(f));
        expect(v.roomUsage).toBe(roomUsage(f));
        expect(v.attendanceRate).toBe(attendanceRate(f));
        expect(v.cancelled).toBe(f.cancelled);
        expect(v.substituted).toBe(f.substituted);
        expect(v.sameDayReports).toBe(sameDayReportRate(f));
        expect(v.makeupOutstanding).toBe(f.makeupOutstanding);
        expect(v.makeupExpired).toBe(f.makeupExpired);
        expect(v.portalSignIns).toBe(f.portalAccounts);
        expect(v.consentRate).toBe(consentRate(f));
      }
      expect(valuesOf(c, B1).consentRate).toBe(0); // three active students, no consent recorded
    }, true);
  });

  it("reads one month: the earned report holds a single month end", async () => {
    await inRollback(OWNER, async (tx) => {
      const flows = await getComparisonFlows(tx, OWNER, q([B1, B2]));
      expect(flows.earned.map((e) => e.month)).toEqual([M]);
      expect(flows.branches.map((b) => b.id).sort()).toEqual([B1, B2].sort());
    });
  });
});

describe("who may read the comparison and what stays inside the tenant", () => {
  it("owner reads both branches", async () => {
    await inRollback(OWNER, async (tx) => {
      const flows = await getComparisonFlows(tx, OWNER, q([B1, B2]));
      expect(comparisonOf(flows, { month: M, currentMonth: CURRENT }).rows.map((r) => r.branchId).sort()).toEqual([B1, B2].sort());
    });
  });

  it("a branch manager and an accountant get their branches only: no other branch id, name or amount", async () => {
    for (const role of ["branch_manager", "accountant"] as const) {
      const c = ctx(role);
      const mine = c.branchIds[0];
      const other = [B1, B2].find((b) => !c.branchIds.includes(b));
      await inRollback(c, async (tx) => {
        const flows = await getComparisonFlows(tx, c, q([mine]));
        const out = comparisonOf(flows, { month: M, currentMonth: CURRENT });
        expect(out.rows.map((r) => r.branchId)).toEqual([mine]);
        expect(flows.branches.map((b) => b.id)).toEqual([mine]);
        if (other) {
          const text = JSON.stringify({ out, flows });
          expect(text).not.toContain(other);
          expect(text).not.toContain(NAMES[other]);
          await forbidden(getComparisonFlows(tx, c, q([other])));
          await forbidden(getComparisonFlows(tx, c, q([mine, other])));
        }
      });
    }
  });

  it("HR, sales and teachers are refused before any query, even with no branches", async () => {
    for (const role of ["hr", "sales", "teacher"] as const) {
      const c = ctx(role);
      for (const branchIds of [c.branchIds, []])
        await inRollback(c, async (tx) => {
          await forbidden(getComparisonFlows(tx, c, q(branchIds)));
        });
    }
  });

  it("another center's owner is refused this center's branches", async () => {
    const other = ctx("owner", B);
    await inRollback(other, async (tx) => {
      await forbidden(getComparisonFlows(tx, other, q([B1, B2])));
    });
    await forbidden(inRollback(OWNER, (tx) => getComparisonFlows(tx, OWNER, q([randomUUID()]))));
  });

  it("no restricted figure: no commission, pay or margin key or amount", async () => {
    for (const f of COMPARE_FIGURES) expect(f.key.toLowerCase()).not.toMatch(/commission|pay(?!ment)|margin/);
    await inRollback(OWNER, async (tx) => {
      const flows = await getComparisonFlows(tx, OWNER, q([B1, B2]));
      expect(JSON.stringify(comparisonOf(flows, { month: M, currentMonth: CURRENT })).toLowerCase()).not.toContain("commission");
    });
  });
});

describe("the Excel file and its audit entries", () => {
  const labels = makeCompareExportLabels((k, v) => {
    let s: unknown = vi.ownerOverview.compare;
    for (const part of k.split(".")) s = (s as Record<string, unknown>)[part];
    return String(s).replace(/\{(\w+)\}/g, (_, n) => String(v?.[n] ?? ""));
  });
  const exported = (tx: Tx) => rows<{ branch_id: string; metadata: Record<string, unknown> }>(tx, sql`select branch_id, data as metadata from audit_log where action = 'finance_report.exported' and data->>'report' = 'owner_comparison'`);

  it("writes one entry per branch with the month and counts, never an amount or a name", async () => {
    await inRollback(OWNER, async (tx) => {
      const file = await buildComparisonFile(tx, OWNER, { ...q([B1, B2]), sort: "earnedVnd", dir: "desc" }, labels);
      expect(file.fileName).toMatch(/^so-sanh-chi-nhanh-2026-02-\d{8}\.xlsx$/);
      expect(file.bytes.length).toBeGreaterThan(500);
      const entries = await exported(tx);
      expect(entries.map((e) => e.branch_id).sort()).toEqual([B1, B2].sort());
      for (const e of entries) {
        expect(e.metadata).toMatchObject({ report: "owner_comparison", month: M, rows: 1, branchCount: 2, truncated: false });
        expect(JSON.stringify(e.metadata)).not.toMatch(/Vnd|name/i);
      }
    });
  });

  it("a branch manager's file covers their branch only, and a refused role writes nothing", async () => {
    const bm = ctx("branch_manager");
    const mine = bm.branchIds[0];
    await inRollback(bm, async (tx) => {
      await buildComparisonFile(tx, bm, { ...q([mine]), sort: "earnedVnd", dir: "desc" }, labels);
      expect((await exported(tx)).map((e) => e.branch_id)).toEqual([mine]);
    });
    const hr = ctx("hr");
    await inRollback(hr, async (tx) => {
      await forbidden(buildComparisonFile(tx, hr, { ...q(hr.branchIds), sort: "earnedVnd", dir: "desc" }, labels));
      expect(await exported(tx)).toHaveLength(0);
    });
  });
});
